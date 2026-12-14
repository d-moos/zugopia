"""
Bakes Lake Zug's real lake-bed depth (swissBATHY3D) into a small runtime asset for the water shader,
and checks it against the lake level, the swissALTI3D shore and the swissTLM3D shoreline.

Inputs (all cached, runs offline):
    raw/swissbathy3d/swissbathy3d_zugersee_2056_5728.esriasciigrid.zip   (1 m ESRI ASCII grid, LV95 / LN02)
    raw/swissalti3d/*.xyz                                                  (2 m terrain, for the datum check)
    raw/tlm3d_stehendes_gewaesser_zug_v4.json                             (surveyed 3D shoreline)
    app/public/data/v4/terrain_height_4m.bin + world_manifest.json        (the terrain the game draws)

Fetch the inputs once with:
    curl -o data_pipeline/raw/swissbathy3d/swissbathy3d_zugersee_2056_5728.esriasciigrid.zip \
        https://data.geo.admin.ch/ch.swisstopo.swissbathy3d/swissbathy3d_zugersee/swissbathy3d_zugersee_2056_5728.esriasciigrid.zip
    python data_pipeline/fetch_v4_tlm_layer.py TLM_GEWAESSER/swissTLM3D_TLM_STEHENDES_GEWAESSER

Outputs:
    app/public/data/v4/tlm/lake_depth.bin   Uint16 little-endian, rows x cols, row 0 = minZ (north), col 0 = minX
    app/public/data/v4/tlm/lake_depth.json  sidecar: grid geometry, encoding, stats
Encoding: depth below lake level in metres = v / 100 - 10   (negative = bed above 413.72 m, shore strip).
          Nodes without survey (land, or outside swissBATHY3D) are filled with the nearest surveyed node, so
          bilinear filtering never blends against a sentinel; v == 0 is reserved for "no data" but not written.
Grid node (c, r) sits at local x = minX + c * step, z = minZ + r * step (mean of the 1 m cells within +-step/2).

Usage: python data_pipeline\\tlm_layers\\bake_lake_bathymetry.py [--step 8]
"""
import argparse
import glob
import json
import os
import zipfile

import numpy as np
from scipy.ndimage import distance_transform_edt, map_coordinates

HERE = os.path.dirname(os.path.abspath(__file__))
PIPE = os.path.dirname(HERE)
ROOT = os.path.dirname(PIPE)
RAW = os.path.join(PIPE, "raw")
BATHY_ZIP = os.path.join(RAW, "swissbathy3d", "swissbathy3d_zugersee_2056_5728.esriasciigrid.zip")
TLM_JSON = os.path.join(RAW, "tlm3d_stehendes_gewaesser_zug_v4.json")
DATA_V4 = os.path.join(ROOT, "app", "public", "data", "v4")
OUT_DIR = os.path.join(DATA_V4, "tlm")

ORIGIN_E, ORIGIN_N, LAKE_LEVEL = 2682000.0, 1224000.0, 413.72
# World is E 2680500..2683500, N 1221500..1226000. The lake runs out of the world to the west, and the
# water plane is drawn far beyond, so bake 1.5 km of margin there (the lake only lies at E < 2682000) and
# 200 m north and south. The shader never shows shallows outside the world (no land is drawn there).
BAKE_E0, BAKE_E1 = 2679000, 2682000
BAKE_N0, BAKE_N1 = 1221300, 1226200
WORLD = dict(e0=2680500, e1=2683500, n0=1221500, n1=1226000)
NODATA = -9999.0

SEEPROMENADE = (-496.0, -592.0)
HARBOUR = (-950.0, -1100.0)  # Hafen Zug at the Siehbach / Hafenrestaurant (pois_zug.geojson)


def read_asc(f):
    hdr = {}
    for _ in range(6):
        k, v = f.readline().split()
        hdr[k.decode().lower()] = float(v)
    a = np.array(f.read().split(), dtype=np.float32).reshape(int(hdr["nrows"]), int(hdr["ncols"]))
    return hdr, a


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
    m = json.load(open(os.path.join(DATA_V4, "world_manifest.json"), encoding="utf8"))
    hm, b = m["meta"]["heightmap"], m["meta"]["bounds"]
    t = np.fromfile(os.path.join(DATA_V4, "terrain_height_4m.bin"), dtype="<u2").reshape(hm["rows"], hm["cols"])
    t = t.astype(np.float32) / hm["scale"] + hm["offset"]
    return t, b["minX"], b["minZ"], hm["step"]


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
                                  p10=round(float(np.percentile(vals, 10)), 2), p90=round(float(np.percentile(vals, 90)), 2))
    # 2. bathy vs swissALTI3D 2 m points where both have data
    diffs, lake_alti, alti_land = [], [], []
    for path in sorted(glob.glob(os.path.join(RAW, "swissalti3d", "*.xyz"))):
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
    d = np.concatenate(diffs)
    la = np.concatenate(lake_alti)
    al = np.concatenate(alti_land)
    shore = (al > LAKE_LEVEL + 0.3) & (np.abs(d) < 5.0)  # dry shore strip both surveys cover (alti is bare earth there)
    out["bathyMinusAlti"] = dict(nOverlap=int(len(d)), nDryShoreStrip=int(shore.sum()),
                                 median=round(float(np.median(d[shore])), 3),
                                 mad=round(float(np.median(np.abs(d[shore] - np.median(d[shore])))), 3))
    out["altiOverOpenWater"] = dict(n=int(len(la)), median=round(float(np.median(la)), 2),
                                    p1=round(float(np.percentile(la, 1)), 2), p99=round(float(np.percentile(la, 99)), 2))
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


def shoreline_compare(tlm_lines, terrain, tminX, tminZ, tstep):
    """Signed distance (m) from every surveyed shoreline point to the edge of the terrain's lake mask
    (h <= 0.14, the same test the chunk mesh uses). + = surveyed line lies on the terrain's land side
    (terrain shore sits lakeward of the survey), - = surveyed line lies in the terrain's lake."""
    lake = terrain <= 0.14
    d_land = distance_transform_edt(~lake) * tstep   # inside land: distance to lake
    d_lake = distance_transform_edt(lake) * tstep    # inside lake: distance to land
    sd = np.where(lake, -d_lake, d_land)
    pts = []
    for line in tlm_lines:
        for e, n, _ in densify(line, 1.0):
            x, z = e - ORIGIN_E, -(n - ORIGIN_N)
            if -1500 <= x <= 1500 and -2000 <= z <= 2500:
                pts.append((x, z))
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
                seepromenade150m=near(SEEPROMENADE, 150.0), harbour150m=near(HARBOUR, 150.0))


def depth_at_terrain_edge(depth, step, terrain, tminX, tminZ, tstep):
    """Bathy depth (8 m grid, bilinear) at terrain lake cells that touch land: what the shader sees at the drawn shore."""
    lake = terrain <= 0.14
    edge = lake.copy()
    edge[1:-1, 1:-1] &= ~(lake[:-2, 1:-1] & lake[2:, 1:-1] & lake[1:-1, :-2] & lake[1:-1, 2:])
    edge[[0, -1], :] = False; edge[:, [0, -1]] = False
    rr, cc = np.nonzero(edge)
    x, z = tminX + cc * tstep, tminZ + rr * tstep
    gx, gz = (x - (BAKE_E0 - ORIGIN_E)) / step, (z + (BAKE_N1 - ORIGIN_N)) / step
    d = map_coordinates(np.nan_to_num(depth, nan=-99.0), [gz, gx], order=1, mode="nearest")
    has = d > -20
    dv = d[has]
    return dict(nEdgeCells=int(len(d)), fracWithBathy=round(float(has.mean()), 3),
                p10=round(float(np.percentile(dv, 10)), 2), median=round(float(np.median(dv)), 2),
                p90=round(float(np.percentile(dv, 90)), 2), p99=round(float(np.percentile(dv, 99)), 2))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--step", type=int, default=8)
    args = ap.parse_args()
    step = args.step

    bathy = load_bathy_1m()
    tlm = json.load(open(TLM_JSON, encoding="utf8"))
    tlm_lines = [p for f in tlm["features"]
                 if (f["attrs"].get("OBJEKTART") == "See" and "Zugersee" in (f["attrs"].get("NAME") or ""))
                 or (f["attrs"].get("OBJEKTART") == "Seeinsel" and f["attrs"].get("NAME") == "Lorzeninsel")
                 for p in f["paths"]]
    tlm_z = [v[2] for p in tlm_lines for v in p]
    print(f"[tlm] {len(tlm_lines)} Zugersee shoreline lines, Z {min(tlm_z):.2f}..{max(tlm_z):.2f} m")

    # Deepest point inside the world (1 m data)
    wr0, wr1 = BAKE_N1 - WORLD["n1"], BAKE_N1 - WORLD["n0"]
    wc0, wc1 = WORLD["e0"] - BAKE_E0, WORLD["e1"] - BAKE_E0
    sub = bathy[wr0:wr1, wc0:max(wc0, min(wc1, bathy.shape[1]))]
    i = np.nanargmin(sub)
    r, c = np.unravel_index(i, sub.shape)
    deep_e, deep_n, deep_z = BAKE_E0 + wc0 + c + 0.5, WORLD["n1"] - r - 0.5, float(sub[r, c])
    deepest = dict(zMasl=round(deep_z, 2), depth=round(LAKE_LEVEL - deep_z, 2),
                   local=[round(float(deep_e - ORIGIN_E), 1), round(float(-(deep_n - ORIGIN_N)), 1)],
                   lv95=[float(deep_e), float(deep_n)])
    deepest_bake = round(LAKE_LEVEL - float(np.nanmin(bathy)), 2)
    print(f"[bathy] deepest inside world: {deep_z:.2f} m a.s.l. = {LAKE_LEVEL - deep_z:.1f} m deep at local {deepest['local']}; "
          f"deepest in bake box (with west margin): {deepest_bake} m")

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
    _, (ir, ic) = distance_transform_edt(~surveyed, return_indices=True)
    depth = depth[ir, ic]
    enc = np.where(np.isfinite(depth), np.clip(np.round((depth + 10.0) * 100.0), 1, 65535), 0).astype("<u2")

    os.makedirs(OUT_DIR, exist_ok=True)
    enc.tofile(os.path.join(OUT_DIR, "lake_depth.bin"))
    terrain, tminX, tminZ, tstep = load_terrain()
    shore = shoreline_compare(tlm_lines, terrain, tminX, tminZ, tstep)
    shore["bathyDepthAtTerrainEdge"] = depth_at_terrain_edge(np.where(surveyed, depth, np.nan), step, terrain, tminX, tminZ, tstep)
    print(f"[shore] {json.dumps(shore)}")

    meta = dict(
        source="swisstopo swissBATHY3D (swissbathy3d_zugersee, 1 m ESRI ASCII, LV95/LN02)",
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
