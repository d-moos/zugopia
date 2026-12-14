"""
Bakes the real lake-bed depth of the map's lake (swissBATHY3D) into a small runtime asset for the water
shader, and checks it against the lake level, the swissALTI3D shore and the swissTLM3D shoreline.

The map comes from region.py (--region <id>). A map without a lake (no `lake` in regions.json), or whose
lake has no cached bathymetry, gets no asset: a stale lake_depth.bin / .json in its output folder is
removed and the script ends without an error (the water shader then uses its flat-floor fallback).

Inputs (all cached in the map's raw folder, runs offline; <lake> = regions.json lake.bathy, Zug: zugersee):
    swissbathy3d/swissbathy3d_<lake>_2056_5728.esriasciigrid.zip        (1 m ESRI ASCII grid, LV95 / LN02)
    swissalti3d/*.xyz                                                    (2 m terrain, for the datum check)
    region.tlm_file("stehendes_gewaesser")                               (surveyed 3D shoreline)
    <output folder>/terrain_height_4m.bin + world_manifest.json          (the terrain the game draws)

Fetch the inputs once with (Zug):
    curl -o data_pipeline/raw/swissbathy3d/swissbathy3d_zugersee_2056_5728.esriasciigrid.zip \
        https://data.geo.admin.ch/ch.swisstopo.swissbathy3d/swissbathy3d_zugersee/swissbathy3d_zugersee_2056_5728.esriasciigrid.zip
    python data_pipeline/fetch_v4_tlm_layer.py TLM_GEWAESSER/swissTLM3D_TLM_STEHENDES_GEWAESSER

Outputs (app/public/data/<map>/tlm/):
    lake_depth.bin   Uint16 little-endian, rows x cols, row 0 = minZ (north), col 0 = minX
    lake_depth.json  sidecar: grid geometry, encoding, stats
Encoding: depth below lake level in metres = v / 100 - 10   (negative = bed above the lake level, shore strip).
          Nodes without survey (land, or outside swissBATHY3D) are filled with the nearest surveyed node, so
          bilinear filtering never blends against a sentinel; v == 0 is reserved for "no data" but not written.
Grid node (c, r) sits at local x = minX + c * step, z = minZ + r * step (mean of the 1 m cells within +-step/2).

Usage: python data_pipeline\\tlm_layers\\bake_lake_bathymetry.py [--region <id>] [--step 8]
"""
import argparse
import glob
import json
import math
import os
import sys
import zipfile

import numpy as np
from scipy.ndimage import distance_transform_edt, label, map_coordinates, maximum_filter, minimum_filter

HERE = os.path.dirname(os.path.abspath(__file__))
PIPE = os.path.dirname(HERE)
ROOT = os.path.dirname(PIPE)
sys.path.insert(0, PIPE)
import region as R  # noqa: E402  (the map being built: --region, see region.py)

BATHY_ZIP = (R.raw("swissbathy3d", f"swissbathy3d_{R.LAKE['bathy']}_2056_5728.esriasciigrid.zip")
             if R.LAKE and R.LAKE.get("bathy") else None)
TLM_JSON = R.tlm_file("stehendes_gewaesser")
DATA_DIR = R.OUT_DIR
OUT_DIR = R.TLM_OUT_DIR

ORIGIN_E, ORIGIN_N = R.ORIGIN_E, R.ORIGIN_N
LAKE_LEVEL = None  # height a.s.l. of the lake surface: region.lake_level(), set in main() (needs the manifest)
WORLD = dict(e0=int(R.E_MIN), e1=int(R.E_MAX), n0=int(R.N_MIN), n1=int(R.N_MAX))
# The bake box (LV95, whole metres) is set in main() by bake_box(): the water plane is drawn far beyond the
# world, so where the lake runs out of the world the bake goes on for BAKE_MARGIN. The shader never shows
# shallows outside the world (no land is drawn there).
BAKE_MARGIN = 1500
BAKE_E0 = BAKE_E1 = BAKE_N0 = BAKE_N1 = 0
NODATA = -9999.0
STOP_RADIUS = 150.0  # the shoreline check is also reported around every ship stop of the manifest


def read_header(f):
    hdr = {}
    for _ in range(6):
        k, v = f.readline().split()
        hdr[k.decode().lower()] = float(v)
    return hdr


def read_asc(f):
    hdr = read_header(f)
    a = np.array(f.read().split(), dtype=np.float32).reshape(int(hdr["nrows"]), int(hdr["ncols"]))
    return hdr, a


def bake_box():
    """
    LV95 box (e0, e1, n0, n1) to bake, or None when swissBATHY3D has nothing near the world.
    regions.json `lake.bathyBox` = [e0, e1, n0, n1] fixes it by hand. Otherwise: the world plus BAKE_MARGIN on
    every side where the lake leaves the world, i.e. the world grown by the margin and clipped to where the
    bathymetry has data (the extents of its tiles, rounded outwards to 100 m).
    """
    fixed = R.LAKE.get("bathyBox")
    if fixed:
        return tuple(int(v) for v in fixed)
    c = (WORLD["e0"] - BAKE_MARGIN, WORLD["e1"] + BAKE_MARGIN, WORLD["n0"] - BAKE_MARGIN, WORLD["n1"] + BAKE_MARGIN)
    ext = None
    z = zipfile.ZipFile(BATHY_ZIP)
    for name in z.namelist():
        if not name.endswith(".asc"):
            continue
        with z.open(name) as f:
            hdr = read_header(f)
        e0, n0 = hdr["xllcorner"], hdr["yllcorner"]
        e1, n1 = e0 + hdr["ncols"] * hdr["cellsize"], n0 + hdr["nrows"] * hdr["cellsize"]
        if e0 >= c[1] or e1 <= c[0] or n0 >= c[3] or n1 <= c[2]:
            continue
        ext = (e0, e1, n0, n1) if ext is None else (min(ext[0], e0), max(ext[1], e1), min(ext[2], n0), max(ext[3], n1))
    if ext is None:
        return None
    ext = [int(math.floor(ext[0] / 100.0)) * 100, int(math.ceil(ext[1] / 100.0)) * 100,
           int(math.floor(ext[2] / 100.0)) * 100, int(math.ceil(ext[3] / 100.0)) * 100]
    # ... and every lake cell of the terrain: water at lake level the bathymetry never surveyed (a moat,
    # the first reach of the outlet) is drawn by the same shader and needs depth nodes too
    lake, tminX, tminZ, tstep = terrain_lake_cells()
    rr, cc = np.nonzero(lake)
    if rr.size:
        e = ORIGIN_E + tminX + cc * tstep
        n = ORIGIN_N - (tminZ + rr * tstep)
        ext = [min(ext[0], int(math.floor(e.min() / 100.0)) * 100), max(ext[1], int(math.ceil(e.max() / 100.0)) * 100),
               min(ext[2], int(math.floor(n.min() / 100.0)) * 100), max(ext[3], int(math.ceil(n.max() / 100.0)) * 100)]
    return (max(c[0], ext[0]), min(c[1], ext[1]), max(c[2], ext[2]), min(c[3], ext[3]))


UNSURVEYED_REACH = 16.0  # m: farther than this from surveyed water, lake cells of the terrain get ASSUMED_DEPTH
ASSUMED_DEPTH = 1.0
MIN_BODY_NODES = 8  # (8 m nodes: ~500 m2)
MIN_OPEN_DEPTH = 0.6


def terrain_lake_cells():
    """(mask of the heightmap's lake cells, minX, minZ, step): same rule as the game (region.lake_floor())."""
    terrain, tminX, tminZ, tstep, _ = load_terrain()
    return (terrain <= 0.14) & (terrain > R.lake_floor()), tminX, tminZ, tstep


def load_bathy_1m():
    """1 m mosaic over the bake box; row 0 = north edge (N1), col 0 = west edge (E0). NaN = no data."""
    W, H = BAKE_E1 - BAKE_E0, BAKE_N1 - BAKE_N0
    grid = np.full((H, W), np.nan, dtype=np.float32)
    z = zipfile.ZipFile(BATHY_ZIP)
    n_tiles = 0
    for name in z.namelist():
        if not name.endswith(".asc"):
            continue
        te, tn = int(name[-13:-9]) * 1000, int(name[-8:-4]) * 1000
        if te >= BAKE_E1 or te + 1000 <= BAKE_E0 or tn >= BAKE_N1 or tn + 1000 <= BAKE_N0:
            continue
        with z.open(name) as f:
            hdr, a = read_asc(f)
        assert hdr["cellsize"] == 1.0
        a[a <= NODATA + 1] = np.nan
        xll, yll = int(hdr["xllcorner"]), int(hdr["yllcorner"])
        nr, nc = a.shape
        # cell (i, j): E = xll + j + 0.5, N = yll + nr - i - 0.5
        c0, r0 = xll - BAKE_E0, BAKE_N1 - (yll + nr)
        cs, rs = max(0, -c0), max(0, -r0)
        ce, re_ = min(nc, W - c0), min(nr, H - r0)
        if ce <= cs or re_ <= rs:
            continue
        dst = grid[r0 + rs:r0 + re_, c0 + cs:c0 + ce]
        src = a[rs:re_, cs:ce]
        np.copyto(dst, src, where=~np.isnan(src))
        n_tiles += 1
    print(f"[bathy] mosaicked {n_tiles} swissBATHY3D tiles into a {W}x{H} 1 m grid")
    return grid


def load_terrain():
    m = R.load_manifest()
    hm, b = m["meta"]["heightmap"], m["meta"]["bounds"]
    t = np.fromfile(os.path.join(DATA_DIR, "terrain_height_4m.bin"), dtype="<u2").reshape(hm["rows"], hm["cols"])
    t = t.astype(np.float32) / hm["scale"] + hm["offset"]
    ship_stops = [(s["name"], (s["x"], s["z"])) for s in m.get("transitStops", []) if s.get("mode") == "ship"]
    return t, b["minX"], b["minZ"], hm["step"], ship_stops


def datum_checks(bathy, tlm_lines):
    """Bathy vs lake level (at the surveyed shoreline) and vs raw swissALTI3D (where both cover the shore strip)."""
    out = {}
    # 1. bathy height right at the swissTLM3D shoreline
    vals = []
    for line in tlm_lines:
        for e, n, _ in densify(line, 1.0):
            r, c = int(BAKE_N1 - n), int(e - BAKE_E0)
            if 0 <= r < bathy.shape[0] and 0 <= c < bathy.shape[1]:
                w = bathy[max(0, r - 1):r + 2, max(0, c - 1):c + 2]
                if np.isfinite(w).any():
                    vals.append(float(np.nanmean(w)))
    vals = np.array(vals)
    out["bathyAtTlmShore"] = dict(n=int(len(vals)), median=round(float(np.median(vals)), 2),
                                  p10=round(float(np.percentile(vals, 10)), 2),
                                  p90=round(float(np.percentile(vals, 90)), 2)) if len(vals) else dict(n=0)
    # 2. bathy vs swissALTI3D 2 m points where both have data
    diffs, lake_alti, alti_land = [], [], []
    for path in sorted(glob.glob(R.raw("swissalti3d", "*.xyz"))):
        bn = os.path.basename(path)
        te, tn = int(bn[-13:-9]) * 1000, int(bn[-8:-4]) * 1000
        if te >= BAKE_E1 or te + 1000 <= BAKE_E0 or tn >= BAKE_N1 or tn + 1000 <= BAKE_N0:
            continue
        a = np.loadtxt(path, skiprows=1, dtype=np.float64)
        c = np.floor(a[:, 0] - BAKE_E0).astype(int)
        r = np.floor(BAKE_N1 - a[:, 1]).astype(int)
        ok = (c >= 0) & (c < bathy.shape[1]) & (r >= 0) & (r < bathy.shape[0])
        bz = np.full(len(a), np.nan)
        bz[ok] = bathy[r[ok], c[ok]]
        both = np.isfinite(bz)
        diffs.append(bz[both] - a[both, 2])
        alti_land.append(a[both, 2])
        lake_alti.append(a[both & (bz < LAKE_LEVEL - 3), 2])
    d = np.concatenate(diffs) if diffs else np.zeros(0)
    la = np.concatenate(lake_alti) if diffs else np.zeros(0)
    al = np.concatenate(alti_land) if diffs else np.zeros(0)
    shore = (al > LAKE_LEVEL + 0.3) & (np.abs(d) < 5.0)  # dry shore strip both surveys cover (alti is bare earth there)
    # an empty sample gives counts only: NaN would make the sidecar invalid JSON for the browser
    out["bathyMinusAlti"] = dict(nOverlap=int(len(d)), nDryShoreStrip=int(shore.sum()),
                                 median=round(float(np.median(d[shore])), 3),
                                 mad=round(float(np.median(np.abs(d[shore] - np.median(d[shore])))), 3)
                                 ) if shore.any() else dict(nOverlap=int(len(d)), nDryShoreStrip=0)
    out["altiOverOpenWater"] = dict(n=int(len(la)), median=round(float(np.median(la)), 2),
                                    p1=round(float(np.percentile(la, 1)), 2),
                                    p99=round(float(np.percentile(la, 99)), 2)) if len(la) else dict(n=0)
    return out


def densify(line, step):
    pts = []
    for (e0, n0, z0), (e1, n1, z1) in zip(line[:-1], line[1:]):
        L = max(1, int(np.ceil(np.hypot(e1 - e0, n1 - n0) / step)))
        for k in range(L):
            t = k / L
            pts.append((e0 + (e1 - e0) * t, n0 + (n1 - n0) * t, z0 + (z1 - z0) * t))
    pts.append(tuple(line[-1]))
    return pts


def shoreline_compare(tlm_lines, terrain, tminX, tminZ, tstep, ship_stops):
    """Signed distance (m) from every surveyed shoreline point to the edge of the terrain's lake mask
    (h <= 0.14, the same test the chunk mesh uses). + = surveyed line lies on the terrain's land side
    (terrain shore sits lakeward of the survey), - = surveyed line lies in the terrain's lake.
    Also reported for the shore within STOP_RADIUS of every ship stop (where the player meets the water)."""
    lake = (terrain <= 0.14) & (terrain > R.lake_floor())
    d_land = distance_transform_edt(~lake) * tstep   # inside land: distance to lake
    d_lake = distance_transform_edt(lake) * tstep    # inside lake: distance to land
    sd = np.where(lake, -d_lake, d_land)
    pts = []
    for line in tlm_lines:
        for e, n, _ in densify(line, 1.0):
            x, z = e - ORIGIN_E, -(n - ORIGIN_N)
            if R.in_world(x, z):
                pts.append((x, z))
    if not pts:
        return dict(nPoints=0)
    pts = np.array(pts)
    cc = (pts[:, 0] - tminX) / tstep
    rr = (pts[:, 1] - tminZ) / tstep
    s = map_coordinates(sd, [rr, cc], order=1, mode="nearest")
    # the EDT is cell-centred: a point exactly on the boundary reads about +-step/2; remove that bias
    s = np.sign(s) * np.maximum(0.0, np.abs(s) - tstep * 0.5)
    a = np.abs(s)

    def near(p, rad):
        m = np.hypot(pts[:, 0] - p[0], pts[:, 1] - p[1]) < rad
        if not m.any():
            return None
        i = np.argmax(a * m)
        return dict(n=int(m.sum()), medianSigned=round(float(np.median(s[m])), 2), medianAbs=round(float(np.median(a[m])), 2), p90Abs=round(float(np.percentile(a[m], 90)), 2),
                    maxAbs=round(float(a[i]), 2), maxAt=[round(float(pts[i, 0])), round(float(pts[i, 1]))], signedAtMax=round(float(s[i]), 2))

    order = np.argsort(-a)
    worst, taken = [], []
    for i in order:
        if len(worst) >= 8:
            break
        if any(np.hypot(pts[i, 0] - q[0], pts[i, 1] - q[1]) < 60 for q in taken):
            continue
        taken.append(pts[i])
        worst.append(dict(at=[round(float(pts[i, 0])), round(float(pts[i, 1]))], offset=round(float(s[i]), 1)))
    return dict(nPoints=int(len(pts)), fracTerrainLandOverSurvey=round(float((s > 0.5).mean()), 3),
                fracTerrainWaterOverSurvey=round(float((s < -0.5).mean()), 3), medianSigned=round(float(np.median(s)), 2),
                medianAbs=round(float(np.median(a)), 2), p90Abs=round(float(np.percentile(a, 90)), 2),
                p99Abs=round(float(np.percentile(a, 99)), 2), maxAbs=round(float(a.max()), 2), worst=worst,
                shipStops150m={name: near(p, STOP_RADIUS) for name, p in ship_stops})


def depth_at_terrain_edge(depth, step, terrain, tminX, tminZ, tstep):
    """Bathy depth (8 m grid, bilinear) at terrain lake cells that touch land: what the shader sees at the drawn shore."""
    lake = (terrain <= 0.14) & (terrain > R.lake_floor())
    edge = lake.copy()
    edge[1:-1, 1:-1] &= ~(lake[:-2, 1:-1] & lake[2:, 1:-1] & lake[1:-1, :-2] & lake[1:-1, 2:])
    edge[[0, -1], :] = False; edge[:, [0, -1]] = False
    rr, cc = np.nonzero(edge)
    x, z = tminX + cc * tstep, tminZ + rr * tstep
    gx, gz = (x - (BAKE_E0 - ORIGIN_E)) / step, (z + (BAKE_N1 - ORIGIN_N)) / step
    d = map_coordinates(np.nan_to_num(depth, nan=-99.0), [gz, gx], order=1, mode="nearest")
    has = d > -20
    dv = d[has]
    if not len(dv):
        return dict(nEdgeCells=int(len(d)), fracWithBathy=0.0)
    return dict(nEdgeCells=int(len(d)), fracWithBathy=round(float(has.mean()), 3),
                p10=round(float(np.percentile(dv, 10)), 2), median=round(float(np.median(dv)), 2),
                p90=round(float(np.percentile(dv, 90)), 2), p99=round(float(np.percentile(dv, 99)), 2))


def no_bathymetry(why):
    """No lake_depth asset for this map: drop a stale one, so the water shader takes its flat-floor fallback."""
    for name in ("lake_depth.bin", "lake_depth.json"):
        path = os.path.join(OUT_DIR, name)
        if os.path.exists(path):
            os.remove(path)
    print(f"[bathy] {R.ID}: {why}, no lake_depth asset")


def main():
    global LAKE_LEVEL, BAKE_E0, BAKE_E1, BAKE_N0, BAKE_N1
    ap = argparse.ArgumentParser()
    ap.add_argument("--step", type=int, default=8)
    args = ap.parse_args()
    step = args.step

    if not R.LAKE:
        return no_bathymetry("this map has no lake")
    if not BATHY_ZIP or not os.path.exists(BATHY_ZIP):
        return no_bathymetry(f"no swissBATHY3D cache for {R.LAKE_NAME}")
    box = bake_box()
    if box is None or box[1] - box[0] < step or box[3] - box[2] < step:
        return no_bathymetry(f"swissBATHY3D has no {R.LAKE_NAME} data near the world")
    BAKE_E0, BAKE_E1, BAKE_N0, BAKE_N1 = box
    LAKE_LEVEL = R.lake_level()
    print(f"[bathy] {R.LAKE_NAME}: bake box E {BAKE_E0}..{BAKE_E1}, N {BAKE_N0}..{BAKE_N1}"
          f"{' (regions.json lake.bathyBox)' if R.LAKE.get('bathyBox') else ''}, lake level {LAKE_LEVEL:.2f} m")

    bathy = load_bathy_1m()
    if not np.isfinite(bathy).any():
        return no_bathymetry(f"swissBATHY3D has no {R.LAKE_NAME} data near the world")
    tlm = json.load(open(TLM_JSON, encoding="utf8")) if os.path.exists(TLM_JSON) else {"features": []}
    # the lake's own outline (the NAME is multilingual: 'Zugersee | Lac de Zoug | ...') and every lake island
    tlm_lines = [p for f in tlm["features"]
                 if (f["attrs"].get("OBJEKTART") == "See" and R.LAKE_NAME in (f["attrs"].get("NAME") or ""))
                 or f["attrs"].get("OBJEKTART") == "Seeinsel"
                 for p in f["paths"]]
    tlm_z = [v[2] for p in tlm_lines for v in p]
    print(f"[tlm] {len(tlm_lines)} {R.LAKE_NAME} shoreline lines" + (f", Z {min(tlm_z):.2f}..{max(tlm_z):.2f} m" if tlm_z else ""))

    # Deepest point inside the world (1 m data; the part of the world the bake box covers)
    wr0, wr1 = max(0, BAKE_N1 - WORLD["n1"]), min(bathy.shape[0], BAKE_N1 - WORLD["n0"])
    wc0, wc1 = max(0, WORLD["e0"] - BAKE_E0), min(bathy.shape[1], WORLD["e1"] - BAKE_E0)
    sub = bathy[wr0:max(wr0, wr1), wc0:max(wc0, wc1)]
    deepest_bake = round(LAKE_LEVEL - float(np.nanmin(bathy)), 2)
    if np.isfinite(sub).any():
        i = np.nanargmin(sub)
        r, c = np.unravel_index(i, sub.shape)
        deep_e, deep_n, deep_z = BAKE_E0 + wc0 + c + 0.5, BAKE_N1 - wr0 - r - 0.5, float(sub[r, c])
        deepest = dict(zMasl=round(deep_z, 2), depth=round(LAKE_LEVEL - deep_z, 2),
                       local=[round(float(deep_e - ORIGIN_E), 1), round(float(-(deep_n - ORIGIN_N)), 1)],
                       lv95=[float(deep_e), float(deep_n)])
        print(f"[bathy] deepest inside world: {deep_z:.2f} m a.s.l. = {LAKE_LEVEL - deep_z:.1f} m deep at local {deepest['local']}; "
              f"deepest in bake box (with its margin): {deepest_bake} m")
    else:
        deepest = None
        print(f"[bathy] no surveyed lake bed inside the world; deepest in bake box: {deepest_bake} m")

    checks = datum_checks(bathy, tlm_lines)
    print(f"[datum] {checks}")

    # Downsample to `step` m: node at E0 + c*step, N1 - r*step averages valid 1 m cells within +-step/2
    cols = (BAKE_E1 - BAKE_E0) // step + 1
    rows = (BAKE_N1 - BAKE_N0) // step + 1
    h = step // 2
    pad = np.pad(bathy, ((h, h), (h, h)), constant_values=np.nan)
    valid = np.isfinite(pad)
    vals = np.where(valid, pad, 0.0).astype(np.float64)
    # block sums via integral image
    S = np.zeros((vals.shape[0] + 1, vals.shape[1] + 1)); S[1:, 1:] = vals.cumsum(0).cumsum(1)
    C = np.zeros_like(S); C[1:, 1:] = valid.cumsum(0).cumsum(1)
    r0 = np.arange(rows) * step; c0 = np.arange(cols) * step
    R0, C0 = np.meshgrid(r0, c0, indexing="ij")
    R1, C1 = np.minimum(R0 + step, pad.shape[0]), np.minimum(C0 + step, pad.shape[1])
    bs = S[R1, C1] - S[R0, C1] - S[R1, C0] + S[R0, C0]
    bc = C[R1, C1] - C[R0, C1] - C[R1, C0] + C[R0, C0]
    zmean = np.where(bc > 0, bs / np.maximum(bc, 1), np.nan)
    depth = LAKE_LEVEL - zmean
    surveyed = np.isfinite(depth)
    wet = surveyed & (np.nan_to_num(depth, nan=-1.0) > 0.3)
    _, (ir, ic) = distance_transform_edt(~surveyed, return_indices=True)
    depth = depth[ir, ic]
    far = distance_transform_edt(~wet)  # nodes from the nearest surveyed water
    # Lake the bathymetry does not reach (see bake_box; also harbour basins and reed belts it maps as
    # land): the nearest surveyed node says nothing about it
    lake, tminX, tminZ, tstep = terrain_lake_cells()
    lake = maximum_filter(lake, size=3)  # a node stands for 8 m: any lake cell around it counts
    node_x = BAKE_E0 + np.arange(cols) * step - ORIGIN_E
    node_z = -(BAKE_N1 - np.arange(rows) * step - ORIGIN_N)
    tc = np.round((node_x - tminX) / tstep).astype(int)
    tr = np.round((node_z - tminZ) / tstep).astype(int)
    ok = ((tr >= 0) & (tr < lake.shape[0]))[:, None] & ((tc >= 0) & (tc < lake.shape[1]))[None, :]
    node_lake = ok & lake[np.clip(tr, 0, lake.shape[0] - 1)[:, None], np.clip(tc, 0, lake.shape[1] - 1)[None, :]]
    assumed = node_lake & (far * step > UNSURVEYED_REACH) & ~(depth > 0.0)  # (where the fill says water, keep it)
    lab, n_lab = label(assumed, structure=np.ones((3, 3)))
    if n_lab:  # bodies of water only, not specks of low ground
        sizes = np.bincount(lab.ravel())
        assumed &= sizes[lab] >= MIN_BODY_NODES
    depth[assumed] = ASSUMED_DEPTH
    # Open water of the terrain that the bathymetry maps as dry or barely wet (reed belts, harbour basins,
    # water levels differ between the surveys): the shader would draw it as one sheet of shore foam.
    # Away from the drawn shore (every neighbouring node is lake too) it is at least MIN_OPEN_DEPTH deep.
    inner = node_lake & (minimum_filter(node_lake, size=3, mode="constant", cval=False))
    shallow = inner & ~(depth >= MIN_OPEN_DEPTH)
    depth[shallow] = MIN_OPEN_DEPTH
    if shallow.any():
        print(f"[bathy] {int(shallow.sum())} nodes of open water mapped as dry or under {MIN_OPEN_DEPTH} m: set to {MIN_OPEN_DEPTH} m")
    if assumed.any():
        print(f"[bathy] {int(assumed.sum())} nodes of unsurveyed water at lake level (moat, outlet): assumed {ASSUMED_DEPTH} m deep")
    enc = np.where(np.isfinite(depth), np.clip(np.round((depth + 10.0) * 100.0), 1, 65535), 0).astype("<u2")

    os.makedirs(OUT_DIR, exist_ok=True)
    enc.tofile(os.path.join(OUT_DIR, "lake_depth.bin"))
    terrain, tminX, tminZ, tstep, ship_stops = load_terrain()
    shore = shoreline_compare(tlm_lines, terrain, tminX, tminZ, tstep, ship_stops)
    shore["bathyDepthAtTerrainEdge"] = depth_at_terrain_edge(np.where(surveyed, depth, np.nan), step, terrain, tminX, tminZ, tstep)
    print(f"[shore] {json.dumps(shore)}")

    meta = dict(
        source=f"swisstopo swissBATHY3D (swissbathy3d_{R.LAKE['bathy']}, 1 m ESRI ASCII, LV95/LN02)",
        cols=int(cols), rows=int(rows), step=float(step),
        minX=float(BAKE_E0 - ORIGIN_E), minZ=float(-(BAKE_N1 - ORIGIN_N)),
        lakeLevel=LAKE_LEVEL, encoding="uint16 LE; 0 = no data; depth_m = v / 100 - 10 (below lake level)",
        depthOffset=-10.0, depthScale=0.01,
        deepestInWorld=deepest, deepestInBakeBox=deepest_bake,
        datumChecks=checks, shorelineVsTerrain=shore,
        surveyedNodes=int(surveyed.sum()),
    )
    with open(os.path.join(OUT_DIR, "lake_depth.json"), "w", encoding="utf8") as f:
        json.dump(meta, f, indent=1)
    size = os.path.getsize(os.path.join(OUT_DIR, "lake_depth.bin"))
    print(f"[out] lake_depth.bin {cols}x{rows} @ {step} m = {size / 1024:.0f} KB ({meta['surveyedNodes']} surveyed nodes)")


if __name__ == "__main__":
    main()
