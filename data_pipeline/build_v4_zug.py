import os
import glob
import json
import math
import re
import struct
import unicodedata
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter
import mapbox_vector_tile
import shapely
from shapely.geometry import Polygon, Point, LineString, box as shp_box
from shapely.ops import unary_union, polygonize, split as shp_split
from shapely.strtree import STRtree
from shapely import constrained_delaunay_triangles
import hero_extras as HX
import tall_windows as TW
import region as R
from build_av_structures import build_av_structures, push_quad, subdivide_ring

# The map being built (python build_v4_zug.py --region <id>, default zug): world box, raw data and
# output folder all come from regions.json through region.py. Nothing below names a place.
RAW_DIR = R.RAW_DIR
OUT_DIR = R.OUT_DIR
CHUNK_DIR = R.CHUNK_DIR
os.makedirs(CHUNK_DIR, exist_ok=True)
CITYGML_DIR = os.path.join(R.RAW_DIR, "citygml")  # bake_heroes.py points this at a cut-down copy

E_MIN, E_MAX, N_MIN, N_MAX = R.E_MIN, R.E_MAX, R.N_MIN, R.N_MAX
ORIGIN_E, ORIGIN_N = R.ORIGIN_E, R.ORIGIN_N
MIN_X, MAX_X, MIN_Z, MAX_Z = R.MIN_X, R.MAX_X, R.MIN_Z, R.MAX_Z
CHUNK_SIZE = R.CHUNK_SIZE
CX_RANGE, CZ_RANGE = R.CX_RANGE, R.CZ_RANGE  # 500 m chunks covering the world box
# Height (local y) of the mountain line: above it meadows are sub-alpine pasture (spruce groups, timber
# chalets, gravel trails, split-rail fences). inf on a map without 'mountainY' in regions.json.
MOUNTAIN_Y = R.MOUNTAIN_Y


def wgs84_to_lv95(lat: float, lon: float):
    lat_aux = (lat * 3600.0 - 169028.66) / 10000.0
    lon_aux = (lon * 3600.0 - 26782.5) / 10000.0
    e = (
        2600072.37
        + 211455.93 * lon_aux
        - 10938.51 * lon_aux * lat_aux
        - 0.36 * lon_aux * (lat_aux ** 2)
        - 44.54 * (lon_aux ** 3)
    )
    n = (
        1200147.07
        + 308807.95 * lat_aux
        + 3745.25 * (lon_aux ** 2)
        + 76.63 * (lat_aux ** 2)
        - 194.56 * (lon_aux ** 2) * lat_aux
        + 119.79 * (lat_aux ** 3)
    )
    return e, n


def lv95_to_local(e: float, n: float):
    return (e - ORIGIN_E, -(n - ORIGIN_N))


def tile_xy_to_wgs84(z: int, x: int, y: int, px: float, py: float, extent: int = 4096):
    n_tiles = 2.0 ** z
    lon_deg = ((x + px / extent) / n_tiles) * 360.0 - 180.0
    ty = y + (1.0 - py / extent)
    lat_rad = math.atan(math.sinh(math.pi * (1.0 - 2.0 * ty / n_tiles)))
    return math.degrees(lat_rad), lon_deg


def chunk_of(lx: float, lz: float):
    cx = int(math.floor(lx / CHUNK_SIZE))
    cz = int(math.floor(lz / CHUNK_SIZE))
    if cx not in CX_RANGE or cz not in CZ_RANGE:
        return None
    return (cx, cz)


def load_raw_4m_dem():
    """Stitch swissALTI3D 2m tiles into a crisp 4m heightmap; y = 0 is the lake surface (or, on a
    map without a lake, 2 m below the lowest ground, so nothing is ever under water)."""
    alti_dir = os.path.join(RAW_DIR, "swissalti3d")
    step = 4.0
    cols = int(round((E_MAX - E_MIN) / step)) + 1  # Zug: 751
    rows = int(round((N_MAX - N_MIN) / step)) + 1  # Zug: 1126

    grid = np.zeros((rows, cols), dtype=np.float64)
    counts = np.zeros((rows, cols), dtype=np.int32)

    xyz_files = sorted(glob.glob(os.path.join(alti_dir, "*.xyz")))
    loaded_tiles = 0
    for path in xyz_files:
        # Quick tile-name filter: only read the 1 km tiles overlapping the world
        bn = os.path.basename(path)
        if not any(f"_{te}_" in bn for te in range(int(E_MIN // 1000), int((E_MAX - 1) // 1000) + 1)):
            continue
        if not any(f"_{tn}." in bn for tn in range(int(N_MIN // 1000), int((N_MAX - 1) // 1000) + 1)):
            continue
        loaded_tiles += 1
        arr = np.loadtxt(path, skiprows=1, dtype=np.float32)
        e, n, z = arr[:, 0], arr[:, 1], arr[:, 2]
        mask = (e >= E_MIN) & (e <= E_MAX) & (n >= N_MIN) & (n <= N_MAX)
        e, n, z = e[mask], n[mask], z[mask]
        if len(z) == 0:
            continue
        ci = np.clip(np.round((e - E_MIN) / step).astype(np.int32), 0, cols - 1)
        ri = np.clip(np.round((N_MAX - n) / step).astype(np.int32), 0, rows - 1)
        np.add.at(grid, (ri, ci), z)
        np.add.at(counts, (ri, ci), 1)

    filled = counts > 0
    if not filled.any():
        raise SystemExit(f"[dem] no swissALTI3D tiles for '{R.ID}' in {alti_dir}: run fetch_region.py {R.ID}")
    grid[filled] /= counts[filled]
    grid[~filled] = float(grid[filled].min())
    grid = gaussian_filter(grid.astype(np.float32), sigma=0.55)

    global LAKE_MASK
    lake_mask = LAKE_MASK = surveyed_lake_mask(grid, cols, rows, step) if R.LAKE else None
    if lake_mask is not None:
        lake_level = float(np.percentile(grid[lake_mask], 10))
    elif R.LAKE:
        # no surveyed outline: the lake is the one large flat part of the terrain model
        vals, cnt = np.unique(np.round(grid, 2), return_counts=True)
        lake_level = float(vals[int(np.argmax(cnt))])
    else:
        lake_level = math.floor(float(grid.min())) - 2.0
    rel = grid - lake_level
    if lake_mask is not None:
        n_pos = int((lake_mask & (rel > 0.0)).sum())
        n_dry = int((lake_mask & (rel > 0.14)).sum())
        max_over = float(rel[lake_mask].max())
        rel[lake_mask] = np.minimum(rel[lake_mask], 0.0)
        print(f"[dem] clamped {n_pos:,} {R.LAKE_NAME} cells to water level ({n_dry:,} were >0.14m dry threshold, max +{max_over:.2f}m)")
    what = f"{R.LAKE_NAME}={lake_level:.2f}m" if R.LAKE else f"no lake, y=0 at {lake_level:.2f}m"
    print(f"[dem] stitched {loaded_tiles} tiles into {cols}x{rows} (4m) grid | {what} | ground {lake_level + rel.min():.1f} .. {lake_level + rel.max():.1f}m a.s.l. (median {lake_level + float(np.median(rel)):.1f}, max y=+{rel.max():.1f}m)")
    return lake_level, rel, cols, rows, step


LAKE_FLOOR = R.LAKE_FLOOR
LAKE_MASK = None  # 4 m cells inside the surveyed lake outline (set by load_raw_4m_dem)
HAS_LOWLAND = False  # the map has dry land below the lake (set by settle_lake_level)


def above_lake(h, m):
    """h, but never lower than m (the lake surface plus a margin): low ground there is lake bed. Dry land
    below the lake (see settle_lake_level) keeps its own height."""
    return h if h <= LAKE_FLOOR else max(m, h)


def av_water_mask(cols, rows, step):
    """4 m cells inside surveyed open water (AV ground cover Gewaesser_stehendes / Gewaesser_fliessendes)."""
    img = Image.new("L", (cols, rows), 0)
    draw = ImageDraw.Draw(img)
    gml = "{http://www.opengis.net/gml}"

    def px(text):
        n = [float(v) for v in text.split()]
        return [((n[k] - ORIGIN_E - MIN_X) / step, (-(n[k + 1] - ORIGIN_N) - MIN_Z) / step) for k in range(0, len(n) - 1, 2)]

    for gml_path in sorted(glob.glob(os.path.join(R.AV_DIR, "lcsf_*.gml"))):
        for elem in ET.parse(gml_path).getroot().iter():
            if elem.tag.split("}")[-1] != "LCSF":
                continue
            art = next((c.text.strip() for c in elem if c.tag.split("}")[-1] == "Art" and c.text), "")
            if art not in ("Gewaesser_stehendes", "Gewaesser_fliessendes"):
                continue
            for pg in elem.iter(gml + "Polygon"):
                ext = pg.find(f"{gml}exterior/{gml}LinearRing/{gml}posList")
                if ext is None or not ext.text:
                    continue
                pts = px(ext.text)
                if len(pts) >= 3:
                    draw.polygon(pts, fill=1)
                for hole in pg.findall(f"{gml}interior/{gml}LinearRing/{gml}posList"):
                    if hole.text and len(px(hole.text)) >= 3:
                        draw.polygon(px(hole.text), fill=0)
    return np.array(img) > 0


def settle_lake_level(rel, cols, rows, step):
    """Make 'LAKE_FLOOR < y <= 0.14' mean lake and nothing else: there the game sinks the ground under
    the lake surface, lets the boat sail and keeps walkers out.

    Where a river leaves the lake inside the map, the ground goes on at lake level (marsh, meadows) and
    then below it (the valley downstream). More than 12 m from the surveyed lake:
      - surveyed water lying at lake level (a moat, a pond on the outlet) is lake: set into [-0.3, 0]
      - other ground in the band moves out of it: just under the lake level it becomes dry land (0.3),
        ground already on its way down (and water running off) goes to just under LAKE_FLOOR
    The shoreline band itself is left as it is. Ground below LAKE_FLOOR keeps its real height.

    A map with no land below its lake is left alone (every y <= 0.14 is lake there, meta.lakeFloor null)."""
    global HAS_LOWLAND
    if LAKE_MASK is None:
        return
    from scipy import ndimage
    shore = ndimage.binary_dilation(LAKE_MASK, iterations=3)
    n_low = int(((rel <= LAKE_FLOOR) & ~shore).sum())
    if not n_low:
        return
    HAS_LOWLAND = True
    rel[LAKE_MASK] = np.maximum(rel[LAKE_MASK], -0.3)
    band = (rel > LAKE_FLOOR) & (rel <= 0.14) & ~shore
    water = av_water_mask(cols, rows, step)
    # Surveyed water bodies whose surface is the lake's (it stands up to ~0.4 m lower in the terrain
    # model, flown at another water level): connected water cells in the band, most of them near the top
    pools = water & band
    lab, n = ndimage.label(pools, structure=np.ones((3, 3)))
    at_lake_level = np.zeros(rel.shape, dtype=bool)
    if n:
        idx = np.arange(1, n + 1)
        med = ndimage.median(rel, lab, idx)
        size = ndimage.sum(pools, lab, idx)
        at_lake_level = np.isin(lab, idx[(med > -0.45) & (size >= 6)])
    rel[at_lake_level] = np.clip(rel[at_lake_level], -0.3, 0.0)
    rest = band & ~at_lake_level
    up = rest & ~water & (rel > -0.25)
    down = rest & ~up
    rel[up] = 0.3
    rel[down] = LAKE_FLOOR - 0.05
    print(f"[dem] ground at / below lake level away from the lake: {int(at_lake_level.sum()):,} cells of surveyed water kept as lake, "
          f"{int(up.sum()):,} cells of marsh / meadow raised to dry land, {int(down.sum()):,} lowered under the lake floor; "
          f"{n_low:,} cells ({n_low * step * step / 1e4:.1f} ha) are dry land below the lake (down to {rel.min():.1f} m)")


def surveyed_lake_mask(grid, cols, rows, step):
    """4m DEM cells inside the surveyed swissTLM3D outline of the map's lake (regions.json 'lake'), or None.
    They are forced to water level (<= 0.0 m) so the shoreline is where the survey has it."""
    path = R.tlm_file("stehendes_gewaesser")
    if os.environ.get("ZUGOPIA_NO_TLM_LAKE") or not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    zug_lines, island_lines = [], []
    for feat in data.get("features", []):
        a = feat.get("attrs", {})
        oa, name = a.get("OBJEKTART", ""), a.get("NAME") or ""
        if oa == "See" and R.LAKE_NAME in name:
            for p in feat.get("paths", []):
                zug_lines.append([lv95_to_local(pt[0], pt[1]) for pt in p])
        elif oa == "Seeinsel":
            for p in feat.get("paths", []):
                island_lines.append([lv95_to_local(pt[0], pt[1]) for pt in p])
    if not zug_lines:
        return None

    # Chain shoreline segments end-to-end across the world box
    segs = [list(l) for l in zug_lines if len(l) >= 2]
    chains = []
    while segs:
        cur = segs.pop(0)
        changed = True
        while changed:
            changed = False
            for i, l in enumerate(segs):
                if math.dist(cur[-1], l[0]) <= 1.0:
                    cur += l[1:]
                elif math.dist(cur[-1], l[-1]) <= 1.0:
                    cur += l[::-1][1:]
                elif math.dist(cur[0], l[-1]) <= 1.0:
                    cur = l[:-1] + cur
                elif math.dist(cur[0], l[0]) <= 1.0:
                    cur = l[::-1][:-1] + cur
                else:
                    continue
                segs.pop(i)
                changed = True
                break
        chains.append(cur)

    pad_box = shp_box(MIN_X - 80.0, MIN_Z - 80.0, MAX_X + 80.0, MAX_Z + 80.0)
    pieces = shp_split(pad_box, unary_union([LineString(c) for c in chains if len(c) >= 2]))
    xs = MIN_X + np.arange(cols, dtype=np.float64) * step
    zs = MIN_Z + np.arange(rows, dtype=np.float64) * step
    gx, gz = np.meshgrid(xs, zs)
    # The shoreline cuts the world into water and land: water is the side where the terrain model is level
    lake_parts = []
    for g in getattr(pieces, "geoms", [pieces]):
        if g.geom_type != "Polygon" or g.area < 2000.0:
            continue
        inside = shapely.contains_xy(g, gx, gz)
        if int(inside.sum()) < 60:
            continue
        v = grid[inside]
        if float(np.mean(np.abs(v - np.percentile(v, 10)) < 0.25)) > 0.8:
            lake_parts.append(g)
    if not lake_parts:
        return None
    lake_poly = unary_union(lake_parts)
    if island_lines:
        # Stitch any island rings and subtract them if inside the world
        isegs = [list(l) for l in island_lines if len(l) >= 2]
        while isegs:
            icur = isegs.pop(0)
            for i, l in enumerate(isegs):
                if math.dist(icur[-1], l[0]) <= 1.0:
                    icur += l[1:]; isegs.pop(i); break
                if math.dist(icur[-1], l[-1]) <= 1.0:
                    icur += l[::-1][1:]; isegs.pop(i); break
            if len(icur) >= 4 and math.dist(icur[0], icur[-1]) <= 1.5:
                ipg = Polygon(icur).buffer(0)
                if not ipg.is_empty:
                    lake_poly = lake_poly.difference(ipg)

    lake_mask = shapely.contains_xy(lake_poly, gx, gz)
    return lake_mask if lake_mask.any() else None


def make_sampler(rel, cols, rows, step):
    def sample_h(lx: float, lz: float) -> float:
        fx = np.clip((lx - MIN_X) / step, 0, cols - 1.001)
        fz = np.clip((lz - MIN_Z) / step, 0, rows - 1.001)
        x0, z0 = int(fx), int(fz)
        dx, dz = fx - x0, fz - z0
        return float(
            rel[z0, x0] * (1 - dx) * (1 - dz)
            + rel[z0, x0 + 1] * dx * (1 - dz)
            + rel[z0 + 1, x0] * (1 - dx) * dz
            + rel[z0 + 1, x0 + 1] * dx * dz
        )
    return sample_h


def stitch_polylines(raw_lines, snap_dist=6.0, max_lateral=None):
    """
    Stitches fragmented vector-tile polylines into true ordered continuous lines!
    Matches endpoints within snap_dist meters (preferring collinear continuations).

    `max_lateral` (rails): a join across a gap must continue the line, i.e. the other end may lie at
    most this far sideways of the tangent. Parallel tracks run ~4.5 m apart, closer than snap_dist,
    so without it a piece whose true continuation is in another list (surface <-> bridge) is joined
    to the neighbouring track instead.
    """
    # Pieces repeated in the buffer of neighbouring tiles are stitched only once
    segs = []
    seen = set()
    for pts in raw_lines:
        if len(pts) < 2:
            continue
        key = tuple((round(x, 1), round(z, 1)) for x, z in pts)
        if max_lateral is not None:
            if key in seen or key[::-1] in seen:
                continue
            seen.add(key)
        segs.append(list(pts))
    stitched = []

    def joins(ex, ez, tx, tz, cx, cz, d):
        if max_lateral is None or d <= 0.5:
            return True
        return abs((cx - ex) * tz - (cz - ez) * tx) <= max_lateral

    while segs:
        cur = segs.pop(0)
        changed = True
        while changed:
            changed = False
            # Try extending end of cur
            ex, ez = cur[-1]
            tx = ex - cur[-2][0]
            tz = ez - cur[-2][1]
            tlen = math.hypot(tx, tz) + 1e-6
            tx /= tlen; tz /= tlen

            best_idx = -1
            best_rev = False
            best_score = 1e9

            for i, cand in enumerate(segs):
                for is_rev, (cx, cz, nx, nz) in [
                    (False, (cand[0][0], cand[0][1], cand[1][0], cand[1][1])),
                    (True, (cand[-1][0], cand[-1][1], cand[-2][0], cand[-2][1])),
                ]:
                    d = math.hypot(cx - ex, cz - ez)
                    if d <= snap_dist and joins(ex, ez, tx, tz, cx, cz, d):
                        dx, dz = nx - cx, nz - cz
                        dl = math.hypot(dx, dz) + 1e-6
                        dot = (dx / dl) * tx + (dz / dl) * tz
                        if dot > 0.25:  # avoid sharp 180-deg switchback onto parallel track!
                            score = d - dot * 2.0
                            if score < best_score:
                                best_score = score
                                best_idx = i
                                best_rev = is_rev

            if best_idx >= 0:
                cand = segs.pop(best_idx)
                if best_rev:
                    cand.reverse()
                cur.extend(cand[1:])
                changed = True
                continue

            # Try prepending to start of cur
            sx, sz = cur[0]
            tx = sx - cur[1][0]
            tz = sz - cur[1][1]
            tlen = math.hypot(tx, tz) + 1e-6
            tx /= tlen; tz /= tlen

            for i, cand in enumerate(segs):
                for is_rev, (cx, cz, nx, nz) in [
                    (False, (cand[-1][0], cand[-1][1], cand[-2][0], cand[-2][1])),
                    (True, (cand[0][0], cand[0][1], cand[1][0], cand[1][1])),
                ]:
                    d = math.hypot(cx - sx, cz - sz)
                    if d <= snap_dist and joins(sx, sz, tx, tz, cx, cz, d):
                        dx, dz = nx - cx, nz - cz
                        dl = math.hypot(dx, dz) + 1e-6
                        dot = (dx / dl) * tx + (dz / dl) * tz
                        if dot > 0.25:
                            score = d - dot * 2.0
                            if score < best_score:
                                best_score = score
                                best_idx = i
                                best_rev = is_rev

            if best_idx >= 0:
                cand = segs.pop(best_idx)
                if best_rev:
                    cand.reverse()
                cur = cand[:-1] + cur
                changed = True

        stitched.append(cur)

    return stitched


def resample_polyline(pts, spacing=6.0):
    out = [pts[0]]
    acc = 0.0
    for i in range(len(pts) - 1):
        x0, z0 = pts[i]
        x1, z1 = pts[i + 1]
        seg = math.hypot(x1 - x0, z1 - z0)
        if seg < 1e-3:
            continue
        pos = spacing - acc
        while pos <= seg:
            t = pos / seg
            out.append((x0 + (x1 - x0) * t, z0 + (z1 - z0) * t))
            pos += spacing
        acc = seg - (pos - spacing)
    if math.hypot(out[-1][0] - pts[-1][0], out[-1][1] - pts[-1][1]) > 0.5:
        out.append(pts[-1])
    return out


class RailAxisHeights:
    """Spatial hash of 3D line segments: nearest axis height (and tag) for a point."""

    def __init__(self, cell=24.0):
        self.cell = cell
        self.cells = {}
        self.count = 0

    def add_line(self, pts3, tag=None):
        """pts3 = [(x, y, z), ...] in local metres."""
        c = self.cell
        for (x0, y0, z0), (x1, y1, z1) in zip(pts3, pts3[1:]):
            if (x1 - x0) ** 2 + (z1 - z0) ** 2 < 1e-6:
                continue
            seg = (x0, y0, z0, x1, y1, z1, tag)
            self.count += 1
            for gx in range(int(math.floor(min(x0, x1) / c)), int(math.floor(max(x0, x1) / c)) + 1):
                for gz in range(int(math.floor(min(z0, z1) / c)), int(math.floor(max(z0, z1) / c)) + 1):
                    self.cells.setdefault((gx, gz), []).append(seg)

    def query(self, x, z, max_d):
        """Returns (dist, y, tag) of the nearest axis within max_d, else None."""
        c = self.cell
        r = int(math.ceil(max_d / c))
        gx0, gz0 = int(math.floor(x / c)), int(math.floor(z / c))
        best = None
        for gx in range(gx0 - r, gx0 + r + 1):
            for gz in range(gz0 - r, gz0 + r + 1):
                for (x0, y0, z0, x1, y1, z1, tag) in self.cells.get((gx, gz), ()):
                    dx, dz = x1 - x0, z1 - z0
                    t = max(0.0, min(1.0, ((x - x0) * dx + (z - z0) * dz) / (dx * dx + dz * dz)))
                    d = math.hypot(x - (x0 + t * dx), z - (z0 + t * dz))
                    if d <= max_d and (best is None or d < best[0]):
                        best = (d, y0 + t * (y1 - y0), tag)
        return best


def load_tlm_rail_heights(lake_level):
    """
    swisstopo swissTLM3D TLM_EISENBAHN: surveyed 3D track axes (cached by fetch_v4_tlm_rail.py).
    Unlike the bare-earth swissALTI3D terrain these keep the real rail level across bridges and underpasses.
    Tunnels and the funicular are left out: the funicular's sparse vertices on a 40-60 % grade are
    coarser than the terrain. Returns None when the cache is missing (deck heights are then derived).
    """
    path = R.tlm_file("eisenbahn")
    if os.environ.get("ZUGOPIA_NO_TLM_RAIL") or not os.path.exists(path):
        print("[rail] no swissTLM3D rail cache -> deriving bridge deck heights from the terrain profile")
        return None
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    axes = RailAxisHeights()
    n_bridge = 0
    for feat in data.get("features", []):
        a = feat.get("attrs", {})
        if a.get("KUNSTBAUTE") == "Tunnel" or a.get("STANDSEILB") == "Wahr":
            continue
        is_bridge = a.get("KUNSTBAUTE") == "Bruecke"
        n_bridge += 1 if is_bridge else 0
        for p in feat.get("paths", []):
            axes.add_line([(e - ORIGIN_E, h - lake_level, -(n - ORIGIN_N)) for e, n, h in p], tag=is_bridge)
    print(f"[rail] loaded swissTLM3D 3D rail axes ({data.get('source')}): {axes.count} segments, {n_bridge} bridge objects")
    return axes


RAIL_SPAN_GAP = 1.5  # rail level this far above the bare ground = the track is on a bridge deck
RAIL_SPAN_GAP_TAGGED = 0.6  # same, where the data already flags a bridge


def derive_rail_profile(kind, is_bridge, dense, ground, tlm_axes, sample_ground):
    """
    Rail level and bridge-span mask for one resampled track.
    Returns (level, span, source): level[i] is only meaningful where span[i] (or as the carve floor).
    Primary source is the surveyed swissTLM3D axis; without it the deck is worked out from the
    ground profile itself (a dip between two rims within ~100 m is bridged straight across).
    """
    n = len(dense)
    ground = np.asarray(ground, dtype=np.float64)

    if tlm_axes is not None and kind == "rail":
        hits = [tlm_axes.query(x, z, 1.5) for x, z in dense]
        have = [i for i, h in enumerate(hits) if h is not None]
        if len(have) >= max(2, int(0.6 * n)):
            level = np.interp(np.arange(n), have, [hits[i][1] for i in have])
            tagged = np.array([is_bridge or (h is not None and bool(h[2])) for h in hits])
            gap = level - ground
            span = (gap > RAIL_SPAN_GAP) | (tagged & (gap > RAIL_SPAN_GAP_TAGGED))
            return level, span, "tlm"

    # Fallback: morphological closing of the ground profile along the track.
    k = 8  # 8 x 6 m -> bridges dips up to ~96 m long
    # Vector-tile pieces often end in the middle of a dip, so the profile is continued straight past
    # both ends to find the far rim.
    def beyond(p_end, p_prev):
        dx, dz = p_end[0] - p_prev[0], p_end[1] - p_prev[1]
        dl = math.hypot(dx, dz) + 1e-6
        return [max(0.45, sample_ground(p_end[0] + dx / dl * 6.0 * s, p_end[1] + dz / dl * 6.0 * s)) for s in range(1, k + 1)]

    ext = np.array(beyond(dense[0], dense[1])[::-1] + list(ground) + beyond(dense[-1], dense[-2]))
    closing = np.array([
        min(ext[i: i + k + 1].max(), ext[i + k: i + 2 * k + 1].max()) for i in range(n)
    ])
    if is_bridge and n >= 2:
        # A bridge-tagged piece spans from end to end: level between its two (highest) end samples.
        a = ground[: min(2, n)].max()
        b = ground[max(0, n - 2):].max()
        closing = np.maximum(closing, np.linspace(a, b, n))
    span = (closing - ground) > (RAIL_SPAN_GAP_TAGGED if is_bridge else RAIL_SPAN_GAP)
    level = closing.copy()
    i = 0
    while i < n:  # straight deck between the two rims of every span run
        if not span[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and span[j + 1]:
            j += 1
        a, b = max(0, i - 1), min(n - 1, j + 1)
        if b > a:
            level[a: b + 1] = np.linspace(closing[a], closing[b], b - a + 1)
        i = j + 1
    return level, span, "derived"


def carve_terrain_for_rails(rel, cols, rows, step, rail_lines_with_kind, tlm_axes=None, info=None):
    """
    Carves & levels the 4m terrain heightmap smoothly underneath every stitched rail & funicular line.
    Where the rail level lies well above the bare ground (swissALTI3D has no bridge decks, so an underpass
    or viaduct shows the road below) the track is a bridge SPAN: it keeps the real rail level and the
    ground under it is left alone, so the road still passes underneath.
    Returns tracks {kind, bridge, pts [[x, y, z]], span [bool]} matching the carved terrain bed 1:1.
    """
    sample_raw = make_sampler(rel, cols, rows, step)
    carved_tracks = []
    # Blend accumulator for clean multi-track junctions
    target_sum = np.zeros_like(rel, dtype=np.float64)
    weight_sum = np.zeros_like(rel, dtype=np.float64)
    # Distance of every cell to the nearest carved (surface) / spanning track point
    d_surf = np.full(rel.shape, 1e9, dtype=np.float32)
    d_span = np.full(rel.shape, 1e9, dtype=np.float32)
    stats = {"tlm": 0, "derived": 0, "span_pts": 0}
    span_runs = []

    for kind, is_bridge, pts2d in rail_lines_with_kind:
        dense = resample_polyline(pts2d, spacing=6.0)
        if len(dense) < 2:
            continue
        ground = np.array([above_lake(sample_raw(x, z), 0.45) for x, z in dense], dtype=np.float64)
        level, span, source = derive_rail_profile(kind, is_bridge, dense, ground, tlm_axes, sample_raw)
        stats[source] += len(dense)
        stats["span_pts"] += int(span.sum())

        # Bed target: the surveyed rail level where there is one (the ground is carved to it, so the smoothed
        # 4 m terrain cannot drag a track into the dip next to a span); otherwise the natural ground, with
        # the derived deck level across spans.
        target = level if source == "tlm" else np.where(span, level, ground)
        ys = target.astype(np.float32)
        if len(ys) >= 5:
            # Longitudinal smoothing (gentle grade transitions!)
            ys = gaussian_filter(ys, sigma=2.2, mode="nearest")

        i = 0
        while i < len(dense):
            if span[i]:
                j = i
                while j + 1 < len(dense) and span[j + 1]:
                    j += 1
                span_runs.append((dense[i], dense[j], (j - i) * 6.0, float((level - ground)[i:j + 1].max()), source))
                i = j
            i += 1

        pts3d = []
        for idx, ((x, z), y) in enumerate(zip(dense, ys)):
            pts3d.append([round(x, 2), round(float(y), 2), round(z, 2)])
            on_span = bool(span[idx])
            # Carve a flat ±5m rail bed blending smoothly to natural ground at 14m!
            c0 = max(0, int(math.floor((x - 14.0 - MIN_X) / step)))
            c1 = min(cols - 1, int(math.ceil((x + 14.0 - MIN_X) / step)))
            r0 = max(0, int(math.floor((z - 14.0 - MIN_Z) / step)))
            r1 = min(rows - 1, int(math.ceil((z + 14.0 - MIN_Z) / step)))
            for rr in range(r0, r1 + 1):
                gz = MIN_Z + rr * step
                dz = gz - z
                for cc in range(c0, c1 + 1):
                    gx = MIN_X + cc * step
                    d = math.hypot(gx - x, dz)
                    if d >= 14.0:
                        continue
                    if on_span:
                        # bridges span over terrain without carving the valley floor!
                        if d < d_span[rr, cc]:
                            d_span[rr, cc] = d
                        continue
                    if d < d_surf[rr, cc]:
                        d_surf[rr, cc] = d
                    if d <= 5.2:
                        w = 1.0
                    else:
                        t = (d - 5.2) / (14.0 - 5.2)
                        w = 0.5 * (1.0 + math.cos(t * math.pi))
                    if rel[rr, cc] > 0.2 or rel[rr, cc] <= LAKE_FLOOR:  # never carve into lake water!
                        target_sum[rr, cc] += float(y) * w
                        weight_sum[rr, cc] += w

        carved_tracks.append({"kind": kind, "bridge": is_bridge, "pts": pts3d, "span": [bool(s) for s in span], "surveyed": source == "tlm"})

    # Ground that lies closer to a spanning track than to any surface track stays untouched: the
    # approach embankments must not fill the road or valley under the deck.
    weight_sum[d_span < d_surf] = 0.0
    if info is not None:
        info["d_surf"] = d_surf  # distance to the nearest carved rail bed point (road/stream carving keep off)

    # Apply carved rail beds cleanly onto the 4m DEM!
    carve_mask = weight_sum > 0.01
    blend = np.clip(weight_sum[carve_mask], 0.0, 1.0)
    avg_target = target_sum[carve_mask] / np.maximum(weight_sum[carve_mask], 1e-6)
    rel[carve_mask] = rel[carve_mask] * (1.0 - blend) + avg_target * blend

    # Re-sample surface tracks onto the finalized carved DEM so rails sit flush at +0.00m reference.
    # Spans keep the rail level. Surveyed tracks, and the few points next to a span, keep at least their
    # bed target, because the 4 m grid blends towards the untouched ground under a nearby deck.
    sample_carved = make_sampler(rel, cols, rows, step)
    for tr in carved_tracks:
        span = tr["span"]
        n = len(span)
        for i, p in enumerate(tr["pts"]):
            if span[i]:
                continue
            y = max(0.45, sample_carved(p[0], p[2]))
            if tr["surveyed"] or any(span[max(0, i - 3): min(n, i + 4)]):
                y = max(y, p[1])
            p[1] = round(y, 2)

    print(f"[carve] carved smooth rail beds across {int(carve_mask.sum()):,} 4m DEM cells for {len(carved_tracks)} stitched rail lines!")
    print(f"[carve] rail level source: swissTLM3D {stats['tlm']} pts, derived from terrain {stats['derived']} pts; "
          f"{stats['span_pts']} pts on {len(span_runs)} bridge spans")
    for a, b, length, gap, source in span_runs:
        print(f"         span ({a[0]:7.1f},{a[1]:8.1f}) -> ({b[0]:7.1f},{b[1]:8.1f})  {length:5.0f} m  up to {gap:4.1f} m above ground  [{source}]")
    return carved_tracks


def make_track_height(carved_tracks, sample_h):
    """Height function for things that ride the rails: the track level near a track, else the terrain."""
    axes = RailAxisHeights()
    for tr in carved_tracks:
        axes.add_line([(p[0], p[1], p[2]) for p in tr["pts"]])

    def track_h(x, z):
        hit = axes.query(x, z, 1.5)
        return hit[1] if hit is not None else sample_h(x, z)

    return track_h


def split_tracks_at_spans(tracks):
    """Cuts each track into surface and bridge pieces (sharing their end point) for the renderer."""
    out = []
    for tr in tracks:
        pts, span = tr["pts"], tr.get("span") or [tr["bridge"]] * len(tr["pts"])
        # A segment belongs to the bridge when either end is on the span (covers the abutment gap).
        seg = [span[i] or span[i + 1] for i in range(len(pts) - 1)]
        i = 0
        while i < len(seg):
            j = i
            while j + 1 < len(seg) and seg[j + 1] == seg[i]:
                j += 1
            out.append({"kind": tr["kind"], "bridge": bool(seg[i]), "pts": pts[i: j + 2]})
            i = j + 1
    return out


# ---------------------------------------------------------------------------------------------
# swissTLM3D roads & streams: surveyed 3D axes for road/foot bridges, underpass portals, road
# cuttings and open stream beds (caches written by fetch_v4_tlm_layer.py).
# ---------------------------------------------------------------------------------------------

# Carriageway width (m) per TLM_STRASSE OBJEKTART
TLM_ROAD_WIDTH = {
    "10m Strasse": 10.0, "8m Strasse": 8.0, "6m Strasse": 6.0, "4m Strasse": 4.0, "3m Strasse": 3.0,
    "2m Weg": 2.0, "2m Wegfragment": 2.0, "1m Weg": 1.2, "1m Wegfragment": 1.2,
    "Platz": 6.0, "Verbindung": 4.0, "Markierte Spur": 3.0,
}
# Roads wide enough that their surveyed level is trusted to cut the 4 m terrain (cuttings, ramps)
TLM_CUT_CLASSES = {"10m Strasse", "8m Strasse", "6m Strasse", "4m Strasse", "3m Strasse", "Platz", "Verbindung"}


TERRAIN_CHUNK_SEGS = 62  # must match app/src/v3/types.ts


def make_mesh_sampler(sample_h):
    """
    Height of the chunk terrain mesh as the app draws it (GlobalTerrainSampler.sampleRenderedMesh):
    ~8 m quads split along the (x0, z0+q)-(x0+q, z0) diagonal, coarser than the 4 m heightmap.
    """
    q = CHUNK_SIZE / TERRAIN_CHUNK_SEGS

    def vh(px, pz):
        h = sample_h(px, pz)
        return -1.8 if LAKE_FLOOR < h <= 0.14 else h

    def mesh_h(x, z):
        cx, cz = math.floor(x / CHUNK_SIZE), math.floor(z / CHUNK_SIZE)
        lx, lz = x - cx * CHUNK_SIZE, z - cz * CHUNK_SIZE
        ix = min(TERRAIN_CHUNK_SEGS - 1, int(lx // q))
        iz = min(TERRAIN_CHUNK_SEGS - 1, int(lz // q))
        u, v = lx / q - ix, lz / q - iz
        x0, z0 = cx * CHUNK_SIZE + ix * q, cz * CHUNK_SIZE + iz * q
        a, b, d = vh(x0, z0), vh(x0, z0 + q), vh(x0 + q, z0)
        if u + v <= 1:
            return a + (d - a) * u + (b - a) * v
        c = vh(x0 + q, z0 + q)
        return c + (b - c) * (1 - u) + (d - c) * (1 - v)

    return mesh_h


def _in_world(x, z, pad=0.0):
    return MIN_X - pad <= x <= MAX_X + pad and MIN_Z - pad <= z <= MAX_Z + pad


def load_tlm_lines(name, lake_level, env_off=None):
    """Features of a cached swissTLM3D line layer as [(attrs, [(x, y, z), ...]), ...] in local metres."""
    path = R.tlm_file(name)
    if (env_off and os.environ.get(env_off)) or not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    out = []
    for feat in data.get("features", []):
        for p in feat.get("paths", []):
            pts = [(e - ORIGIN_E, h - lake_level, -(n - ORIGIN_N)) for e, n, h in p]
            if len(pts) >= 2 and any(_in_world(x, z, 60.0) for x, _, z in pts):
                out.append((feat.get("attrs", {}), pts))
    return out


def load_tlm_roads(lake_level):
    """swissTLM3D TLM_STRASSE axes, sorted into surface / bridge / underground pieces."""
    feats = load_tlm_lines("strasse", lake_level, "ZUGOPIA_NO_TLM_ROAD")
    if feats is None:
        print("[road] no swissTLM3D road cache -> road bridges & portals from vector tiles only")
        return None
    roads = []
    for a, pts in feats:
        kb, stufe, oa = a.get("KUNSTBAUTE", ""), a.get("STUFE", "0"), a.get("OBJEKTART", "")
        try:
            stufe = int(stufe)
        except ValueError:
            stufe = 0
        if kb in ("Bruecke", "Steg"):
            level = "bridge"
        elif kb in ("Unterfuehrung", "Tunnel", "Galerie") or stufe < 0:
            level = "under"
        else:
            level = "surface"
        roads.append({"pts": pts, "level": level, "kb": kb, "cls": oa, "stair": kb == "Treppe",
                      "w": TLM_ROAD_WIDTH.get(oa, 3.0), "foot": "Weg" in oa or kb == "Steg"})
    n = {k: sum(1 for r in roads if r["level"] == k) for k in ("surface", "bridge", "under")}
    print(f"[road] loaded swissTLM3D road axes: {len(roads)} pieces ({n['surface']} surface, {n['bridge']} bridge/Steg, {n['under']} underpass/tunnel)")
    return roads


def densify_3d(pts, spacing):
    """Resamples a 3D polyline [(x, y, z)] to ~spacing m, keeping every original vertex."""
    out = [tuple(pts[0])]
    for (x0, y0, z0), (x1, y1, z1) in zip(pts, pts[1:]):
        seg = math.hypot(x1 - x0, z1 - z0)
        k = max(1, int(math.ceil(seg / spacing)))
        for s in range(1, k + 1):
            t = s / k
            out.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, z0 + (z1 - z0) * t))
    return out


def chain_3d(lines, snap=0.6):
    """Joins 3D polylines that share an end point (any direction) into longer chains."""
    segs = [list(l) for l in lines if len(l) >= 2]
    out = []
    while segs:
        cur = segs.pop(0)
        grown = True
        while grown:
            grown = False
            for i, s in enumerate(segs):
                for end_cur in (0, -1):
                    for end_s in (0, -1):
                        if math.hypot(cur[end_cur][0] - s[end_s][0], cur[end_cur][2] - s[end_s][2]) <= snap:
                            s = segs.pop(i)
                            if end_cur == -1:
                                cur = cur + (s[1:] if end_s == 0 else s[::-1][1:])
                            else:
                                cur = (s[:-1] if end_s == -1 else s[::-1][:-1]) + cur
                            grown = True
                            break
                    if grown:
                        break
                if grown:
                    break
        out.append(cur)
    return out


def _cells_near(x, z, radius, cols, rows, step):
    c0 = max(0, int(math.floor((x - radius - MIN_X) / step)))
    c1 = min(cols - 1, int(math.ceil((x + radius - MIN_X) / step)))
    r0 = max(0, int(math.floor((z - radius - MIN_Z) / step)))
    r1 = min(rows - 1, int(math.ceil((z + radius - MIN_Z) / step)))
    for rr in range(r0, r1 + 1):
        gz = MIN_Z + rr * step
        for cc in range(c0, c1 + 1):
            d = math.hypot(MIN_X + cc * step - x, gz - z)
            if d < radius:
                yield rr, cc, d


def underground_ends(roads):
    """End points (x, z) of underpass/tunnel pieces: the surface roads leading there are ramps."""
    return [(p[0], p[2]) for r in roads if r["level"] == "under" for p in (r["pts"][0], r["pts"][-1])]


def carve_terrain_for_roads(rel, raw_rel, cols, rows, step, roads, rail_bed_dist):
    """
    Lowers the 4 m terrain to the surveyed swissTLM3D level along surface roads where it lies above it:
      * every road class: ground the rail-bed blending raised above the road is put back (never below
        the natural bare-earth ground);
      * wide roads (>= 3 m) and the ramps leading to an underpass: cuttings and ramps that the 4 m
        smoothing filled are cut down to the road (flat carriageway, 1:1.5 banks), at most 7 m deep.
    Only lowers; never touches the lake, the flat rail bed, or bridges and underground pieces.
    Returns the number of changed cells and point stats.
    """
    sample = make_sampler(rel, cols, rows, step)
    sample_raw = make_sampler(raw_rel, cols, rows, step)
    ramp_ends = SegmentGrid(cell=20.0)
    for x, z in underground_ends(roads):
        ramp_ends.add_line([(x - 0.01, z), (x + 0.01, z)])
    new = rel.copy()
    stats = {"pts": 0, "rail_fill": 0, "cut": 0, "too_deep": 0}
    for r in roads:
        if r["level"] != "surface" or r["stair"]:
            continue
        near_under = any(ramp_ends.nearest(p[0], p[2], 40.0) for p in (r["pts"][0], r["pts"][-1]))
        cut_ok = r["cls"] in TLM_CUT_CLASSES or near_under
        flat = r["w"] * 0.5 + 0.6
        for x, y, z in densify_3d(r["pts"], 2.0):
            if not _in_world(x, z, -4.0):
                continue
            stats["pts"] += 1
            cur = sample(x, z)
            floor = y if cut_ok else max(y, sample_raw(x, z))
            if cur - floor <= 0.35:
                continue
            if cur - y > 7.0:
                stats["too_deep"] += 1
                continue
            stats["cut" if floor == y and sample_raw(x, z) - y > 0.35 else "rail_fill"] += 1
            excess = cur - floor
            for rr, cc, d in _cells_near(x, z, flat + 6.0, cols, rows, step):
                if LAKE_FLOOR < rel[rr, cc] <= 0.2 or rail_bed_dist[rr, cc] < 6.0:
                    continue
                # banks rise 1:1.5, but no cell drops by more than the road lies under the terrain
                want = max(floor + max(0.0, d - flat) / 1.5, rel[rr, cc] - excess)
                if want < new[rr, cc]:
                    new[rr, cc] = want
    changed = new < rel - 0.01
    rel[changed] = new[changed]
    print(f"[road] carved {int(changed.sum()):,} 4m cells to the surveyed road level: {stats['cut']} pts in cuttings/ramps, "
          f"{stats['rail_fill']} pts restored from rail-bed fill, {stats['too_deep']} pts > 7 m below ground skipped (of {stats['pts']:,})")
    return int(changed.sum()), stats


def build_tlm_road_bridges(roads, sample_h, vt_bridges_2d):
    """
    Road & foot bridge decks at the surveyed swissTLM3D level (KUNSTBAUTE Bruecke / Steg). The ground
    under them is left as it is. Vector-tile bridges are kept only where no TLM road axis exists at all;
    where TLM has a road but no bridge, the vector-tile guess is dropped.
    """
    mesh_h = make_mesh_sampler(sample_h)
    bridges, stats = [], {"tlm_pts": 0, "lifted_pts": 0, "vt_pts": 0, "vt_dropped": 0, "vt_kept": 0}
    groups = {}
    for r in roads:
        if r["level"] == "bridge":
            groups.setdefault((r["foot"], r["w"]), []).append(r["pts"])
    any_road, tlm_bridge = SegmentGrid(cell=20.0), SegmentGrid(cell=20.0)
    for r in roads:
        any_road.add_line([(p[0], p[2]) for p in r["pts"]])
        if r["level"] == "bridge":
            tlm_bridge.add_line([(p[0], p[2]) for p in r["pts"]])
    for (foot, w), lines in groups.items():
        for chain in chain_3d(lines):
            length = sum(math.hypot(b[0] - a[0], b[2] - a[2]) for a, b in zip(chain, chain[1:]))
            if length < 2.5 or not any(_in_world(p[0], p[2]) for p in chain):
                continue
            pts3 = []
            for x, y, z in densify_3d(chain, 4.0):
                g = max(sample_h(x, z), mesh_h(x, z)) + 0.12
                if y < g:  # the 4 m terrain fills the dip under small culvert bridges
                    stats["lifted_pts"] += 1
                stats["tlm_pts"] += 1
                pts3.append([round(x, 2), round(max(y, g), 2), round(z, 2)])
            bridges.append({"kind": "foot" if foot else "road", "w": w, "src": "tlm", "pts": pts3})

    for kind, pts2d in road_bridges_2d_filter(vt_bridges_2d):
        dense = resample_polyline(pts2d, spacing=6.0)
        on_bridge = sum(1 for x, z in dense if tlm_bridge.nearest(x, z, 8.0))
        on_road = sum(1 for x, z in dense if any_road.nearest(x, z, 8.0))
        if on_bridge * 2 >= len(dense):
            continue  # same bridge, surveyed
        if on_road * 2 >= len(dense):
            stats["vt_dropped"] += 1  # TLM has the road here, but not as a bridge
            continue
        stats["vt_kept"] += 1
        stats["vt_pts"] += len(dense)
        bridges.append(vt_bridge_deck(kind, dense, sample_h))
    print(f"[road] bridges: {sum(1 for b in bridges if b['src'] == 'tlm')} from swissTLM3D ({stats['tlm_pts']} pts, "
          f"{stats['lifted_pts']} lifted onto the 4 m terrain), {stats['vt_kept']} vector-tile fallback ({stats['vt_pts']} pts), "
          f"{stats['vt_dropped']} vector-tile bridges dropped (TLM road is not a bridge)")
    return bridges, stats


def road_bridges_2d_filter(vt_bridges_2d, min_len=7.0):
    """Vector-tile bridge pieces long enough to be drawn."""
    return [(kind, p) for kind, p in vt_bridges_2d
            if len(p) >= 2 and sum(math.hypot(q[0] - o[0], q[1] - o[1]) for o, q in zip(p, p[1:])) >= min_len]


def vt_bridge_deck(kind, dense, sample_h):
    """Old 2D vector-tile guess: straight deck between the two abutments plus a slight arch."""
    seg_len = sum(math.hypot(dense[i + 1][0] - dense[i][0], dense[i + 1][1] - dense[i][1]) for i in range(len(dense) - 1))
    y_start = above_lake(sample_h(dense[0][0], dense[0][1]), 0.6) + 0.55
    y_end = above_lake(sample_h(dense[-1][0], dense[-1][1]), 0.6) + 0.55
    pts3, acc = [], 0.0
    for i, (x, z) in enumerate(dense):
        if i > 0:
            acc += math.hypot(x - dense[i - 1][0], z - dense[i - 1][1])
        t = acc / max(1e-3, seg_len)
        arch = math.sin(t * math.pi) * min(1.8, seg_len * 0.035)
        deck_y = max(sample_h(x, z) + 0.35, y_start * (1.0 - t) + y_end * t + arch)
        pts3.append([round(x, 2), round(deck_y, 2), round(z, 2)])
    return {"kind": kind, "w": 6.8 if kind == "road" else 3.3, "src": "vt", "pts": pts3}


def load_tlm_rail_tunnels(lake_level):
    """Tunnel pieces of the swissTLM3D rail axes (3D)."""
    path = R.tlm_file("eisenbahn")
    if os.environ.get("ZUGOPIA_NO_TLM_RAIL") or not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    out = []
    for feat in data.get("features", []):
        if feat.get("attrs", {}).get("KUNSTBAUTE") == "Tunnel":
            for p in feat.get("paths", []):
                out.append([(e - ORIGIN_E, h - lake_level, -(n - ORIGIN_N)) for e, n, h in p])
    return chain_3d(out)


def build_tlm_tunnel_portals(roads, rail_tunnels_3d, sample_h, carved_tracks, bridges, vt_rail_tunnels, vt_road_tunnels):
    """
    Portals at the surveyed ends of swissTLM3D underpasses/tunnels, at the surveyed road level, facing
    into the bore. An end gets a portal only when something lies over the piece (ground > 2.5 m above the
    road, a rail bridge span or a road bridge) and the approach in front of it is open (ground within 2 m
    of the road level 4 m outside). Rail portals come from the swissTLM3D rail tunnels.
    Vector-tile tunnels are used only when the matching TLM layer is missing.
    """
    portals, seen = [], set()
    stats = {"tlm": 0, "vt": 0, "no_cover": 0, "buried": 0, "short": 0, "open_bridge": 0}

    def add(px, py, pz, into_dx, into_dz, kind, w=None, src="tlm"):
        if not _in_world(px, pz, -25.0):
            return
        key = (int(round(px / 6.0)), int(round(pz / 6.0)), kind)
        if key in seen:
            return
        seen.add(key)
        p = {"kind": kind, "x": round(px, 1), "y": round(py, 2), "z": round(pz, 1), "yaw": round(math.atan2(into_dx, into_dz), 3)}
        if w is not None:
            p["w"] = round(w, 1)
        portals.append(p)
        stats[src] += 1

    overhead = SegmentGrid(cell=20.0)
    for tr in carved_tracks:
        pts, span = tr["pts"], tr.get("span") or []
        for i in range(len(pts) - 1):
            if i < len(span) and (span[i] or span[i + 1]):
                overhead.add_line([(pts[i][0], pts[i][2]), (pts[i + 1][0], pts[i + 1][2])])
    for b in bridges:
        overhead.add_line([(p[0], p[2]) for p in b["pts"]])

    def ends(chain):
        a, b = chain[0], chain[1]
        c, d = chain[-1], chain[-2]
        return [(a, b[0] - a[0], b[2] - a[2]), (c, d[0] - c[0], d[2] - c[2])]

    if roads is not None:
        under = [r for r in roads if r["level"] == "under"]
        # Network ends: end points not shared with another underground piece
        endpoints = [(p[0], p[2]) for r in under for p in (r["pts"][0], r["pts"][-1])]
        for foot in (False, True):
            for chain in chain_3d([r["pts"] for r in under if r["foot"] == foot]):
                w = max(r["w"] for r in under if r["foot"] == foot and any(math.hypot(r["pts"][0][0] - q[0], r["pts"][0][2] - q[2]) < 0.6 for q in chain))
                length = sum(math.hypot(b[0] - a[0], b[2] - a[2]) for a, b in zip(chain, chain[1:]))
                if length < 16.0:
                    stats["short"] += 2
                    continue
                dense = densify_3d(chain, 3.0)
                covered = any(sample_h(x, z) - y > 2.5 or overhead.nearest(x, z, 4.0) for x, y, z in dense[1:-1])
                for (px, py, pz), dx, dz in ends(chain):
                    if sum(1 for e in endpoints if math.hypot(e[0] - px, e[1] - pz) < 0.6) > 1:
                        continue  # joins another underground piece
                    if not covered:
                        stats["no_cover"] += 1
                        continue
                    dl = math.hypot(dx, dz) or 1.0
                    ox, oz = px - dx / dl * 4.0, pz - dz / dl * 4.0
                    if sample_h(ox, oz) - py > 2.0:
                        stats["buried"] += 1  # ends inside a building or under a deck: no open approach
                        continue
                    # A portal is a headwall with a dark bore: it needs ground over the road just inside this end.
                    # Where the only cover is a drawn rail/road bridge, the passage is open under the deck
                    # (Gubelstrasse under the Bahnhof tracks) and a portal would plug it.
                    if not any(sample_h(x, z) - y > 2.5 for x, y, z in dense if math.hypot(x - px, z - pz) < 14.0):
                        stats["open_bridge"] += 1
                        continue
                    add(px, py, pz, dx, dz, "road", w=max(3.0, w + 1.6))
    else:
        for tpts in vt_road_tunnels:
            tlen = sum(math.hypot(tpts[i + 1][0] - tpts[i][0], tpts[i + 1][1] - tpts[i][1]) for i in range(len(tpts) - 1))
            if len(tpts) >= 2 and tlen >= 16.0:
                for (px, pz), (qx, qz) in ((tpts[0], tpts[1]), (tpts[-1], tpts[-2])):
                    add(px, sample_h(px, pz), pz, qx - px, qz - pz, "road", src="vt")

    if rail_tunnels_3d:
        for chain in rail_tunnels_3d:
            for (px, py, pz), dx, dz in ends(chain):
                add(px, py, pz, dx, dz, "rail")
    else:
        for tpts in vt_rail_tunnels:
            if len(tpts) >= 2:
                for (px, pz), (qx, qz) in ((tpts[0], tpts[1]), (tpts[-1], tpts[-2])):
                    add(px, sample_h(px, pz), pz, qx - px, qz - pz, "rail", src="vt")

    print(f"[road] tunnel portals: {stats['tlm']} at surveyed swissTLM3D ends, {stats['vt']} from vector tiles; skipped "
          f"{stats['no_cover']} ends with nothing overhead, {stats['buried']} without an open approach, {stats['open_bridge']} open under a bridge deck, {stats['short'] // 2} pieces < 16 m")
    return portals, stats


RIVER_MIN_WIDTH = 5.0  # surveyed banks wider than this make a named stream a river


def surveyed_river_widths(by_name):
    """{name: width in m} of the named streams that are rivers: the median distance between the surveyed
    banks (AV ground cover 'Gewaesser_fliessendes') where the stream axis runs inside them. Brooks narrower
    than RIVER_MIN_WIDTH and streams without surveyed banks keep the default widths."""
    polys, seen = [], set()
    for gml_path in sorted(glob.glob(os.path.join(R.AV_DIR, "lcsf_*.gml"))):
        for elem in ET.parse(gml_path).getroot().iter():
            if elem.tag.split("}")[-1] != "LCSF":
                continue
            art, tid = "", elem.attrib.get("{http://www.opengis.net/gml}id", "")
            for c in elem:
                ct = c.tag.split("}")[-1]
                if ct == "Art" and c.text:
                    art = c.text.strip()
                elif ct == "TID" and c.text:
                    tid = c.text.strip()
            if art != "Gewaesser_fliessendes" or tid in seen:
                continue
            seen.add(tid)
            gml = "{http://www.opengis.net/gml}"
            for pg_el in elem.iter(gml + "Polygon"):
                rings = []
                for pl in [pg_el.find(f"{gml}exterior/{gml}LinearRing/{gml}posList")] + pg_el.findall(f"{gml}interior/{gml}LinearRing/{gml}posList"):
                    if pl is not None and pl.text:
                        nums = [float(v) for v in pl.text.split()]
                        if len(nums) >= 8:
                            rings.append([lv95_to_local(nums[k], nums[k + 1]) for k in range(0, len(nums) - 1, 2)])
                if rings:
                    pg = Polygon(rings[0], rings[1:]).buffer(0)
                    if not pg.is_empty:
                        polys.append(pg)
    if not polys:
        return {}
    water = unary_union(polys)
    banks = water.boundary
    shapely.prepare(water)
    out = {}
    for name, lines in by_name.items():
        if not name:
            continue
        half = []
        n_all = 0
        for pts in lines:
            for p in densify_3d(pts, 6.0):
                if not _in_world(p[0], p[2]):
                    continue
                n_all += 1
                pt = Point(p[0], p[2])
                if water.contains(pt):
                    half.append(banks.distance(pt))
        if n_all >= 8 and len(half) >= 0.3 * n_all:
            w = 2.0 * float(np.median(half))
            if w >= RIVER_MIN_WIDTH:
                out[name] = round(min(w, 60.0), 1)
    if out:
        print("[stream] rivers by surveyed bank width: " + ", ".join(f"{k} {v:.1f} m" for k, v in sorted(out.items())))
    return out


def load_tlm_streams(lake_level):
    """swissTLM3D TLM_FLIESSGEWAESSER: open (Oberirdisch) stream pieces chained, with name; piped pieces counted."""
    feats = load_tlm_lines("fliessgewaesser", lake_level, "ZUGOPIA_NO_TLM_STREAM")
    if feats is None:
        print("[stream] no swissTLM3D stream cache -> rivers from vector tiles")
        return None
    by_name, piped_m = {}, 0.0
    for a, pts in feats:
        if a.get("OBJEKTART") != "Fliessgewaesser":
            continue  # Seeachse: lake axes
        length = sum(math.hypot(b[0] - p[0], b[2] - p[2]) for p, b in zip(pts, pts[1:]))
        if a.get("VERLAUF") != "Oberirdisch":
            piped_m += length
            continue
        by_name.setdefault(a.get("NAME", ""), []).append(pts)
    streams = []
    river_w = surveyed_river_widths(by_name)
    for name, lines in by_name.items():
        w = river_w.get(name) or (3.0 if name else 1.6)
        for chain in chain_3d(lines):
            # clip to the world (keep contiguous inside runs)
            run = []
            for p in densify_3d(chain, 4.0):
                if _in_world(p[0], p[2], -2.0):
                    run.append(p)
                elif run:
                    if len(run) >= 2:
                        streams.append({"name": name, "w": w, "pts": run})
                    run = []
            if len(run) >= 2:
                streams.append({"name": name, "w": w, "pts": run})
    total = sum(sum(math.hypot(b[0] - a[0], b[2] - a[2]) for a, b in zip(s["pts"], s["pts"][1:])) for s in streams)
    print(f"[stream] swissTLM3D streams: {len(streams)} open runs ({total / 1000:.1f} km in the world), {piped_m / 1000:.1f} km piped hidden")
    return streams


def carve_stream_beds(rel, cols, rows, step, streams, roads, rail_bed_dist):
    """
    Shallow bed where the smoothed 4 m terrain buries a surveyed stream: the ground within the bed is
    lowered to 0.15 m under the surveyed water line, banks rise 1:2, at most 3 m deep (deeper means the
    4 m grid misses a narrow gully, or data noise; those points are left alone). Road carriageways,
    the rail bed and the lake are never touched.
    """
    sample = make_sampler(rel, cols, rows, step)
    keep_out = np.zeros(rel.shape, dtype=bool)
    if roads:
        for r in roads:
            if r["level"] != "surface" or r["foot"]:
                continue
            for x, _, z in densify_3d(r["pts"], 3.0):
                if _in_world(x, z):
                    for rr, cc, _ in _cells_near(x, z, r["w"] * 0.5 + 1.0, cols, rows, step):
                        keep_out[rr, cc] = True
    new = rel.copy()
    stats = {"pts": 0, "buried": 0, "carved": 0, "too_deep": 0}
    for s in streams:
        flat = max(1.5, s["w"] * 0.5 + 0.5)
        for x, y, z in s["pts"]:
            stats["pts"] += 1
            depth = sample(x, z) - y
            if depth <= 0.25:
                continue
            stats["buried"] += 1
            if depth > 3.0:
                stats["too_deep"] += 1
                continue
            stats["carved"] += 1
            floor = y - 0.15
            excess = depth + 0.15
            for rr, cc, d in _cells_near(x, z, flat + 7.0, cols, rows, step):
                if LAKE_FLOOR < rel[rr, cc] <= 0.2 or keep_out[rr, cc] or rail_bed_dist[rr, cc] < 6.0:
                    continue
                # banks rise 1:2; steep gully walls are only shifted down by the burial depth, not cut back
                want = max(floor + max(0.0, d - flat) / 2.0, rel[rr, cc] - excess)
                if want < new[rr, cc]:
                    new[rr, cc] = want
    changed = new < rel - 0.01
    rel[changed] = new[changed]
    print(f"[stream] carved {int(changed.sum()):,} 4m cells: {stats['buried']} of {stats['pts']:,} stream pts were buried "
          f"> 0.25 m, {stats['carved']} carved, {stats['too_deep']} > 3 m deep left alone")
    return int(changed.sum()), stats


def build_rivers(streams, sample_h, vt_rivers_2d):
    """Manifest rivers: surveyed open stream runs (water line, never above the final terrain) + widths."""
    if streams is None:
        rivers = []
        for r2d in vt_rivers_2d:
            pts3 = [[round(x, 1), round(above_lake(sample_h(x, z), 0.25), 2), round(z, 1)] for x, z in r2d if _in_world(x, z)]
            if len(pts3) >= 2:
                rivers.append(pts3)
        return rivers, [11.0] * len(rivers), [""] * len(rivers)
    # The water line never sits above the 4 m terrain, but is raised to just under the drawn 8 m mesh
    # where that mesh is too coarse to show the bed (the renderer lifts the ribbon by +0.38 m).
    mesh_h = make_mesh_sampler(sample_h)
    rivers, widths, names = [], [], []
    n_pts = n_raised = 0
    for s in streams:
        pts = s["pts"][::2] + ([s["pts"][-1]] if len(s["pts"]) % 2 == 0 else [])  # 8 m spacing
        pts3 = []
        for x, y, z in pts:
            wl = min(y, sample_h(x, z))
            m = mesh_h(x, z) - 0.30
            n_pts += 1
            n_raised += m > wl
            pts3.append([round(x, 1), round(max(0.25, wl, m), 2), round(z, 1)])
        rivers.append(pts3)
        widths.append(s["w"])
        names.append(s["name"])
    print(f"[stream] rivers: {len(rivers)} lines, {n_pts} pts; {n_raised} raised to the drawn 8 m terrain mesh")
    return rivers, widths, names


def load_tlm_bank_works(lake_level):
    """swissTLM3D TLM_VERBAUUNG (Gewaesserverbauung): stream bank walls as 3D lines."""
    feats = load_tlm_lines("verbauung", lake_level)
    if not feats:
        return []
    return [[[round(x, 2), round(y, 2), round(z, 2)] for x, y, z in pts] for _, pts in feats if any(_in_world(x, z) for x, _, z in pts)]


class SegmentGrid:
    """Spatial hash of 2D line segments for fast nearest-segment queries."""

    def __init__(self, cell=20.0):
        self.cell = cell
        self.cells = {}

    def add_line(self, pts, tag=None):
        for i in range(len(pts) - 1):
            x0, z0 = pts[i][0], pts[i][-1]
            x1, z1 = pts[i + 1][0], pts[i + 1][-1]
            if (x1 - x0) ** 2 + (z1 - z0) ** 2 < 1e-6:
                continue
            seg = (x0, z0, x1, z1, tag)
            c = self.cell
            for gx in range(int(math.floor(min(x0, x1) / c)), int(math.floor(max(x0, x1) / c)) + 1):
                for gz in range(int(math.floor(min(z0, z1) / c)), int(math.floor(max(z0, z1) / c)) + 1):
                    self.cells.setdefault((gx, gz), []).append(seg)

    def nearest(self, x, z, max_d, skip_tag=None):
        """Returns (dist, nearest_x, nearest_z, tangent_dx, tangent_dz) or None if nothing within max_d."""
        c = self.cell
        best = None
        r = int(math.ceil(max_d / c))
        gx0, gz0 = int(math.floor(x / c)), int(math.floor(z / c))
        for gx in range(gx0 - r, gx0 + r + 1):
            for gz in range(gz0 - r, gz0 + r + 1):
                for (x0, z0, x1, z1, tag) in self.cells.get((gx, gz), ()):
                    if skip_tag is not None and tag == skip_tag:
                        continue
                    dx, dz = x1 - x0, z1 - z0
                    t = max(0.0, min(1.0, ((x - x0) * dx + (z - z0) * dz) / (dx * dx + dz * dz)))
                    px, pz = x0 + t * dx, z0 + t * dz
                    d = math.hypot(x - px, z - pz)
                    if d <= max_d and (best is None or d < best[0]):
                        best = (d, px, pz, dx, dz)
        return best


def dedupe_render_tracks(carved_tracks, priority_paths_2d, min_sep=1.8):
    """
    Vector-tile seams and stitching leave rail lines that run on top of (or within a rail gauge of)
    each other, which renders as doubled rails and ballast burying the neighbouring track.
    Keeps one track wherever two run closer than min_sep; real parallel tracks (>= ~3.8 m) are untouched.
    Tracks carrying the animated train/funicular win, then bridges, then longer lines.
    """
    prio = SegmentGrid()
    for path in priority_paths_2d:
        prio.add_line(path)

    def line_len(pts):
        return sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2]) for i in range(len(pts) - 1))

    def on_anim_fraction(pts):
        hits = sum(1 for p in pts if prio.nearest(p[0], p[2], 0.6) is not None)
        return hits / max(1, len(pts))

    order = sorted(
        range(len(carved_tracks)),
        key=lambda i: (
            -round(on_anim_fraction(carved_tracks[i]["pts"]), 1),
            0 if carved_tracks[i]["bridge"] else 1,
            -line_len(carved_tracks[i]["pts"]),
        ),
    )

    accepted = SegmentGrid()
    out = []
    removed_m = 0.0
    for ti in order:
        tr = carved_tracks[ti]
        pts = tr["pts"]
        total = line_len(pts)
        dup = [accepted.nearest(p[0], p[2], min_sep) is not None for p in pts]
        runs = []
        i = 0
        n = len(pts)
        while i < n:
            if dup[i]:
                i += 1
                continue
            j = i
            while j + 1 < n and not dup[j + 1]:
                j += 1
            # Keep one overlapped point on each side so a branch still visibly joins the track it merges into.
            a = max(0, i - 1)
            b = min(n - 1, j + 1)
            run = pts[a:b + 1]
            if len(run) >= 2 and line_len(run) >= 10.0:
                runs.append((run, tr["span"][a:b + 1]))
            i = j + 1
        kept = 0.0
        for run, run_span in runs:
            out.append({"kind": tr["kind"], "bridge": tr["bridge"], "pts": run, "span": run_span})
            accepted.add_line(run)
            kept += line_len(run)
        removed_m += max(0.0, total - kept)

    print(f"[rail] deduped render tracks: {len(carved_tracks)} lines -> {len(out)} runs, removed {removed_m:.0f} m of overlapping track")
    return out


def clip_line_to_box(pts, x0, z0, x1, z1):
    """Inside parts of a 2D polyline, cut exactly at the box edges (a line may leave and re-enter)."""
    if all(x0 <= p[0] <= x1 and z0 <= p[1] <= z1 for p in pts):
        return [list(pts)]
    line = LineString(pts)
    if not line.is_valid or line.length < 1e-6:
        return []
    cut = line.intersection(shp_box(x0, z0, x1, z1))
    parts = [cut] if cut.geom_type == "LineString" else [g for g in getattr(cut, "geoms", []) if g.geom_type == "LineString"]
    return [[(float(x), float(z)) for x, z in g.coords] for g in parts if not g.is_empty and len(g.coords) >= 2]


def extract_vt_features():
    """Decode z14 vector tiles covering City of Zug + Zugerberg for rails, bridges, tunnel portals, roads, forests, rivers."""
    vt_files = sorted(glob.glob(os.path.join(RAW_DIR, "vt_z14", "*.pbf")))
    raw_sbb_surface = []
    raw_sbb_bridge = []
    raw_sbb_tunnel = []
    raw_funicular = []
    road_lines = []  # (cls, pts2d)
    raw_road_bridges = []  # (cls, pts2d)
    raw_road_tunnels = []  # (cls, pts2d)
    forest_polys = []
    rivers = []

    for pbf_path in vt_files:
        parts = os.path.basename(pbf_path).replace(".pbf", "").split("_")
        z_t, x_t, y_t = int(parts[1]), int(parts[2]), int(parts[3])
        with open(pbf_path, "rb") as f:
            tile = mapbox_vector_tile.decode(f.read())

        def conv(px, py, ext):
            lat, lon = tile_xy_to_wgs84(z_t, x_t, y_t, px, py, ext)
            e, n = wgs84_to_lv95(lat, lon)
            return lv95_to_local(e, n)

        def in_region(pts, pad=120.0):
            return not (
                max(p[0] for p in pts) < MIN_X - pad
                or min(p[0] for p in pts) > MAX_X + pad
                or max(p[1] for p in pts) < MIN_Z - pad
                or min(p[1] for p in pts) > MAX_Z + pad
            )

        if "transportation" in tile:
            ext = tile["transportation"].get("extent", 4096)
            for feat in tile["transportation"]["features"]:
                geom = feat["geometry"]
                pr = feat["properties"]
                cls = pr.get("class", "")
                sub = pr.get("subclass", "")
                brunnel = pr.get("brunnel", "")
                lines = [geom["coordinates"]] if geom["type"] == "LineString" else (geom["coordinates"] if geom["type"] == "MultiLineString" else [])
                for coords in lines:
                    pts = [conv(p[0], p[1], ext) for p in coords]
                    if len(pts) < 2 or not in_region(pts):
                        continue
                    # Clip by segment, not by vertex: a long straight segment that leaves the box (the
                    # 440 m rail segment west of x = -1286 towards Cham) must keep its inside part.
                    for clipped in clip_line_to_box(pts, MIN_X - 40, MIN_Z - 40, MAX_X + 40, MAX_Z + 40):
                        if cls == "rail":
                            if brunnel == "tunnel":
                                raw_sbb_tunnel.append(clipped)
                            elif sub == "funicular":
                                raw_funicular.append(clipped)
                            elif brunnel == "bridge":
                                raw_sbb_bridge.append(clipped)
                            else:
                                raw_sbb_surface.append(clipped)
                        elif cls in ("motorway", "primary", "secondary", "tertiary", "minor", "service", "pedestrian", "footway", "path", "track"):
                            if brunnel == "tunnel":
                                raw_road_tunnels.append((cls, clipped))
                            else:
                                road_lines.append((cls, clipped))
                                if brunnel == "bridge" and cls in ("motorway", "primary", "secondary", "tertiary", "minor", "pedestrian", "footway"):
                                    raw_road_bridges.append((cls, clipped))

        if "landcover" in tile:
            ext = tile["landcover"].get("extent", 4096)
            for feat in tile["landcover"]["features"]:
                if feat["properties"].get("class") != "wood":
                    continue
                geom = feat["geometry"]
                polys = [geom["coordinates"][0]] if geom["type"] == "Polygon" else ([p[0] for p in geom["coordinates"]] if geom["type"] == "MultiPolygon" else [])
                for ring in polys:
                    pts = [conv(p[0], p[1], ext) for p in ring]
                    if len(pts) >= 4 and in_region(pts, 40.0):
                        forest_polys.append(pts)

        if "waterway" in tile:
            ext = tile["waterway"].get("extent", 4096)
            for feat in tile["waterway"]["features"]:
                if feat["properties"].get("class") != "river":
                    continue
                geom = feat["geometry"]
                lines = [geom["coordinates"]] if geom["type"] == "LineString" else (geom["coordinates"] if geom["type"] == "MultiLineString" else [])
                for coords in lines:
                    pts = [conv(p[0], p[1], ext) for p in coords]
                    if len(pts) >= 2 and in_region(pts, 20.0):
                        rivers.append(pts)

    # Stitch continuous SBB rail lines and Zugerbergbahn funicular!
    stitched_sbb = stitch_polylines(raw_sbb_surface, snap_dist=8.0, max_lateral=1.5)
    stitched_bridges = stitch_polylines(raw_sbb_bridge, snap_dist=8.0, max_lateral=1.5)
    stitched_fun = stitch_polylines(raw_funicular, snap_dist=12.0)

    rail_lines = []
    for line in stitched_sbb:
        rail_lines.append(("rail", False, line))
    for line in stitched_bridges:
        rail_lines.append(("rail", True, line))
    for line in stitched_fun:
        rail_lines.append(("funicular", False, line))

    # Stitch road bridges by broad width tier (vehicular vs footbridge)
    veh_bridges_2d = stitch_polylines([pts for cls, pts in raw_road_bridges if cls not in ("footway", "pedestrian")], snap_dist=6.0)
    foot_bridges_2d = stitch_polylines([pts for cls, pts in raw_road_bridges if cls in ("footway", "pedestrian")], snap_dist=6.0)
    road_bridges_2d = [("road", b) for b in veh_bridges_2d] + [("foot", b) for b in foot_bridges_2d]

    # Detect exact tunnel portals where stitched tunnel endpoints meet surface tracks/roads!
    stitched_rail_tunnels = stitch_polylines(raw_sbb_tunnel, snap_dist=8.0)
    stitched_road_tunnels = stitch_polylines([pts for cls, pts in raw_road_tunnels if cls in ("motorway", "primary", "secondary", "tertiary", "minor", "footway", "pedestrian")], snap_dist=6.0)

    print(f"[rail] stitched SBB surface={len(stitched_sbb)}, bridges={len(stitched_bridges)}, rail_tunnels={len(stitched_rail_tunnels)}, road_bridges={len(road_bridges_2d)}, road_tunnels={len(stitched_road_tunnels)}, Zugerbergbahn={len(stitched_fun)}")
    return rail_lines, road_lines, forest_polys, rivers, road_bridges_2d, stitched_rail_tunnels, stitched_road_tunnels


def select_bus_and_ship_routes(sample_h, road_lines, transit_stops):
    """
    Extract real continuous bus corridors along the primary/secondary avenues
    and the passenger ship route connecting the BAV ship docks.
    """
    raw_avenues = [pts for cls, pts in road_lines if cls in ("primary", "secondary")]
    stitched_ave = stitch_polylines(raw_avenues, snap_dist=8.0)

    def line_len(pts):
        return sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1))

    stitched_ave.sort(key=line_len, reverse=True)
    bus_routes = []
    for pts2d in stitched_ave:
        if line_len(pts2d) < 420.0:
            continue
        dense = resample_polyline(pts2d, spacing=10.0)
        pts3 = []
        valid = True
        for x, z in dense:
            if not (MIN_X + 20 <= x <= MAX_X - 20 and MIN_Z + 20 <= z <= MAX_Z - 20):
                continue
            y = sample_h(x, z)
            if y < 0.35:
                valid = False
                break
            pts3.append([round(x, 1), round(y, 2), round(z, 1)])
        if valid and len(pts3) >= 35:
            bus_routes.append(pts3)
        if len(bus_routes) >= 3:
            break

    ship_route = []
    if R.CFG.get("shipRoute"):
        # Hand-drawn passenger ship route (regions.json), kept ~34 m offshore so the ship glides past the piers
        for sx, sz in resample_polyline([tuple(p) for p in R.CFG["shipRoute"]], spacing=18.0):
            wx = sx
            while sample_h(wx, sz) > 0.08 and wx > MIN_X + 40:
                wx -= 6.0
            ship_route.append([round(wx, 1), 0.24, round(sz, 1)])
    elif R.LAKE:
        ship_route = ship_route_between_docks(sample_h, [s for s in transit_stops if s["mode"] == "ship"])

    print(f"[living_transit] extracted {len(bus_routes)} stitched bus routes & {len(ship_route)}-pt passenger ship route")
    return bus_routes, ship_route


def ship_route_between_docks(sample_h, docks, clearance=45.0, cell=12.0):
    """Passenger ship route through the map's ship stops, in the order that makes the shortest tour, kept
    `clearance` m off the shore where the lake is wide enough (shortest paths over the open-water cells).
    With fewer than two ship stops in the world there is no ship."""
    if len(docks) < 2:
        return []
    from scipy.ndimage import distance_transform_edt
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import dijkstra
    nx_c, nz_c = int((MAX_X - MIN_X) / cell) + 1, int((MAX_Z - MIN_Z) / cell) + 1
    water = np.array([[sample_h(MIN_X + i * cell, MIN_Z + j * cell) <= 0.02 for i in range(nx_c)] for j in range(nz_c)])
    if not water.any():
        return []
    off = distance_transform_edt(water) * cell  # metres to the nearest shore cell
    idx = -np.ones(water.shape, dtype=np.int64)
    idx[water] = np.arange(int(water.sum()))
    rows_, cols_, costs = [], [], []

    def shifted(arr, dj, di):
        j0, j1 = max(0, -dj), nz_c - max(0, dj)
        i0, i1 = max(0, -di), nx_c - max(0, di)
        return arr[j0:j1, i0:i1], arr[j0 + dj:j1 + dj, i0 + di:i1 + di]
    for dj, di in ((0, 1), (1, 0), (1, 1), (1, -1)):
        a, b = shifted(idx, dj, di)
        oa, ob = shifted(off, dj, di)
        ok = (a >= 0) & (b >= 0)
        near = np.minimum(oa, ob)[ok]
        # sailing closer to the shore than `clearance` costs up to five times the distance
        rows_.append(a[ok])
        cols_.append(b[ok])
        costs.append(math.hypot(dj, di) * cell * (1.0 + 4.0 * np.clip((clearance - near) / clearance, 0.0, 1.0)))
    n = int(water.sum())
    graph = coo_matrix((np.concatenate(costs), (np.concatenate(rows_), np.concatenate(cols_))), shape=(n, n)).tocsr()
    wj, wi = np.nonzero(water)

    def cell_of(d):
        # the open-water cell nearest to the dock, a little off the pier head
        k = int(np.argmin(np.hypot(MIN_X + wi * cell - d["x"], MIN_Z + wj * cell - d["z"]) + np.where(off[wj, wi] < 24.0, 60.0, 0.0)))
        return k
    nodes = [cell_of(d) for d in docks]
    dist, pred = dijkstra(graph, directed=False, indices=nodes, return_predecessors=True)
    # shortest open tour over the docks (few stops: try every start, nearest neighbour)
    best = None
    for start in range(len(docks)):
        order, left, total = [start], set(range(len(docks))) - {start}, 0.0
        while left:
            nxt = min(left, key=lambda k: dist[order[-1], nodes[k]])
            total += dist[order[-1], nodes[nxt]]
            order.append(nxt)
            left.discard(nxt)
        if best is None or total < best[0]:
            best = (total, order)
    if not np.isfinite(best[0]):
        return []
    line = []
    for a, b in zip(best[1], best[1][1:]):
        leg, k = [], nodes[b]
        while k != nodes[a] and k >= 0:
            leg.append((MIN_X + wi[k] * cell, MIN_Z + wj[k] * cell))
            k = pred[a, k]
        leg.append((MIN_X + wi[nodes[a]] * cell, MIN_Z + wj[nodes[a]] * cell))
        line += leg[::-1][(1 if line else 0):]
    # smooth the grid staircase, then resample
    for _ in range(6):
        line = [line[0]] + [((a[0] + 2 * b[0] + c[0]) / 4, (a[1] + 2 * b[1] + c[1]) / 4) for a, b, c in zip(line, line[1:], line[2:])] + [line[-1]]
    route = [[round(x, 1), 0.24, round(z, 1)] for x, z in resample_polyline(line, spacing=18.0) if sample_h(x, z) <= 0.08]
    print(f"[ship] route over {len(docks)} ship stops: " + " -> ".join(docks[k]["name"] for k in best[1]) + f" ({best[0] / 1000:.1f} km)")
    return route


def select_animated_train_paths(carved_tracks):
    """Pick the longest real continuous SBB line (Zug Bahnhof -> Oberwil) and real Zugerbergbahn funicular line!"""
    sbb_lines = [t["pts"] for t in carved_tracks if t["kind"] == "rail" and not t["bridge"] and len(t["pts"]) >= 25]
    # Also try stitching surface + bridge tracks purely for the animated train path so it crosses bridges seamlessly!
    all_sbb_2d = [[(p[0], p[2]) for p in t["pts"]] for t in carved_tracks if t["kind"] == "rail"]
    merged_sbb = stitch_polylines(all_sbb_2d, snap_dist=10.0)
    longest_sbb_2d = max(merged_sbb, key=lambda l: sum(math.hypot(l[i+1][0]-l[i][0], l[i+1][1]-l[i][1]) for i in range(len(l)-1))) if merged_sbb else []

    fun_2d = [[(p[0], p[2]) for p in t["pts"]] for t in carved_tracks if t["kind"] == "funicular"]
    merged_fun = stitch_polylines(fun_2d, snap_dist=15.0)
    longest_fun_2d = max(merged_fun, key=lambda l: sum(math.hypot(l[i+1][0]-l[i][0], l[i+1][1]-l[i][1]) for i in range(len(l)-1))) if merged_fun else []

    print(f"[trains] animated SBB path pts={len(longest_sbb_2d)}, Zugerbergbahn funicular pts={len(longest_fun_2d)}")
    return longest_sbb_2d, longest_fun_2d


def load_wanderwege_lines():
    ww_path = R.tagged("wanderwege")
    if not os.path.exists(ww_path):
        return []
    with open(ww_path, encoding="utf-8") as f:
        items = json.load(f)
    lines = []
    for it in items:
        for path in it.get("paths", []):
            pts = [lv95_to_local(float(p[0]), float(p[1])) for p in path if len(p) >= 2]
            clipped = [p for p in pts if MIN_X - 30 <= p[0] <= MAX_X + 30 and MIN_Z - 30 <= p[1] <= MAX_Z + 30]
            if len(clipped) >= 2:
                lines.append(clipped)
    print(f"[wanderwege] loaded {len(lines)} official swisstopo hiking trail polylines")
    return lines


def ring_area(pts):
    """Area enclosed by a ring of (x, z) points (shoelace)."""
    s = 0.0
    for i in range(len(pts)):
        x0, z0 = pts[i][0], pts[i][1]
        x1, z1 = pts[(i + 1) % len(pts)][0], pts[(i + 1) % len(pts)][1]
        s += x0 * z1 - x1 * z0
    return abs(s) * 0.5


def bake_av_ground_maps(rel, cols, rows, step, road_lines, forest_polys, ww_lines):
    """
    Rasterizes all 50 Amtliche Vermessung (ms:LCSF) tiles + swisstopo Wanderwege into crisp 512x512 (1m/pixel!)
    ground surface maps per 500m x 500m chunk! Also extracts AV forest polygons & a 4m road/building blocked_grid.
    """
    av_dir = R.AV_DIR
    polys_by_chunk = {(cx, cz): [] for cx in CX_RANGE for cz in CZ_RANGE}
    art_counts = {}
    av_forest_polys = []
    seen_av_forest = set()

    for gml_path in sorted(glob.glob(os.path.join(av_dir, "lcsf_*.gml"))):
        tree = ET.parse(gml_path)
        for elem in tree.getroot().iter():
            if elem.tag.split("}")[-1] != "LCSF":
                continue
            art = ""
            tid = elem.attrib.get("{http://www.opengis.net/gml}id", "")
            for c in elem:
                ct = c.tag.split("}")[-1]
                if ct == "Art" and c.text:
                    art = c.text.strip()
                elif ct == "TID" and c.text:
                    tid = c.text.strip()
            art_counts[art] = art_counts.get(art, 0) + 1
            for ext_el in elem.iter("{http://www.opengis.net/gml}exterior"):
                for pl in ext_el.iter("{http://www.opengis.net/gml}posList"):
                    if not pl.text:
                        continue
                    nums = [float(v) for v in pl.text.split()]
                    if len(nums) < 6:
                        continue
                    pts = [lv95_to_local(nums[k], nums[k + 1]) for k in range(0, len(nums) - 1, 2)]
                    if ("Wald" in art or "Gehoelz" in art or "bestockt" in art.lower() or "Wytweide" in art) and tid not in seen_av_forest:
                        seen_av_forest.add(tid)
                        av_forest_polys.append(pts)
                    xs = [p[0] for p in pts]
                    zs = [p[1] for p in pts]
                    c0 = max(CX_RANGE[0], int(math.floor(min(xs) / CHUNK_SIZE)))
                    c1 = min(CX_RANGE[-1], int(math.floor(max(xs) / CHUNK_SIZE)))
                    r0 = max(CZ_RANGE[0], int(math.floor(min(zs) / CHUNK_SIZE)))
                    r1 = min(CZ_RANGE[-1], int(math.floor(max(zs) / CHUNK_SIZE)))
                    for cx in range(c0, c1 + 1):
                        for cz in range(r0, r1 + 1):
                            polys_by_chunk[(cx, cz)].append((art, pts))

    # Also collect narrow surveyed tree copses/hedgerows ('schmale_bestockte_Flaeche') from ms:SOSF!
    for gml_path in sorted(glob.glob(os.path.join(av_dir, "sosf_*.gml"))):
        tree = ET.parse(gml_path)
        for elem in tree.getroot().iter():
            if not elem.tag.endswith("SOSF"):
                continue
            art = ""
            tid = elem.attrib.get("{http://www.opengis.net/gml}id", "")
            for c in elem:
                if c.tag.endswith("Art") and c.text:
                    art = c.text.strip()
                elif c.tag.endswith("TID") and c.text:
                    tid = c.text.strip()
            if art != "schmale_bestockte_Flaeche" or tid in seen_av_forest:
                continue
            seen_av_forest.add(tid)
            for ext_el in elem.iter("{http://www.opengis.net/gml}exterior"):
                for pl in ext_el.iter("{http://www.opengis.net/gml}posList"):
                    if pl.text:
                        nums = [float(v) for v in pl.text.split()]
                        if len(nums) >= 6:
                            av_forest_polys.append([lv95_to_local(nums[k], nums[k + 1]) for k in range(0, len(nums) - 1, 2)])

    print(f"[av] parsed AV ground cover: {len(art_counts)} classes, {sum(art_counts.values()):,} polygons, {len(av_forest_polys)} AV forest/copse polygons")

    SIZE = 512  # ~0.97m per pixel across each 500m chunk -> razor-sharp!
    sub_cells = int(round(CHUNK_SIZE / step))  # 125
    blocked_grid = np.zeros((rows, cols), dtype=np.uint8)

    for cx in CX_RANGE:
        for cz in CZ_RANGE:
            x0, z0 = cx * CHUNK_SIZE, cz * CHUNK_SIZE
            col0 = int(round((x0 - MIN_X) / step))
            row0 = int(round((z0 - MIN_Z) / step))
            sub_h = rel[row0:row0 + sub_cells + 1, col0:col0 + sub_cells + 1]
            if sub_h.max() <= 0.15:
                continue

            h_up = np.array(Image.fromarray(sub_h, mode="F").resize((SIZE, SIZE), Image.BILINEAR), dtype=np.float32)
            gy, gx = np.gradient(h_up)
            slope = np.hypot(gx, gy) / (CHUNK_SIZE / SIZE)

            def to_px(lx, lz):
                return ((lx - x0) / CHUNK_SIZE * (SIZE - 1), (lz - z0) / CHUNK_SIZE * (SIZE - 1))

            img_road = Image.new("L", (SIZE, SIZE), 0)
            img_grass = Image.new("L", (SIZE, SIZE), 255)
            img_pave = Image.new("L", (SIZE, SIZE), 0)
            img_forest = Image.new("L", (SIZE, SIZE), 0)

            d_road = ImageDraw.Draw(img_road)
            d_grass = ImageDraw.Draw(img_grass)
            d_pave = ImageDraw.Draw(img_pave)
            d_forest = ImageDraw.Draw(img_forest)

            # Base forest polygons from VT (Zugerberg slopes)
            for pts in forest_polys:
                if max(p[0] for p in pts) < x0 or min(p[0] for p in pts) > x0 + CHUNK_SIZE:
                    continue
                if max(p[1] for p in pts) < z0 or min(p[1] for p in pts) > z0 + CHUNK_SIZE:
                    continue
                p2 = [to_px(p[0], p[1]) for p in pts]
                d_forest.polygon(p2, fill=235)
                d_grass.polygon(p2, fill=20)

            # Exact centimeter-accurate Amtliche Vermessung polygons! Only outer rings are drawn, and a road
            # network or a wood is often one polygon with everything it encloses as holes. The ground cover
            # is a partition, so painting the largest outlines first lets what lies in a hole paint over it.
            for art, pts in sorted(polys_by_chunk[(cx, cz)], key=lambda ap: -ring_area(ap[1])):
                p2 = [to_px(p[0], p[1]) for p in pts]
                if len(p2) < 3:
                    continue
                if art in ("Strasse_Weg", "Bahn"):
                    d_road.polygon(p2, fill=255)
                    d_grass.polygon(p2, fill=0)
                    d_pave.polygon(p2, fill=0)
                    d_forest.polygon(p2, fill=0)
                elif art in ("Trottoir", "uebrige_befestigte", "Verkehrsinsel", "Gebaeude"):
                    d_pave.polygon(p2, fill=255)
                    d_grass.polygon(p2, fill=0)
                    d_road.polygon(p2, fill=0)
                    d_forest.polygon(p2, fill=0)
                elif art in ("Gartenanlage", "uebrige_humusierte", "Acker_Wiese_Weide", "Reben"):
                    d_grass.polygon(p2, fill=255)
                    d_pave.polygon(p2, fill=0)
                    d_road.polygon(p2, fill=0)
                    d_forest.polygon(p2, fill=0)
                elif "Wald" in art or "Gehoelz" in art or "bestockt" in art.lower() or "Wytweide" in art:
                    d_forest.polygon(p2, fill=245)
                    d_grass.polygon(p2, fill=0)
                    d_road.polygon(p2, fill=0)
                    d_pave.polygon(p2, fill=0)
                elif "Gewaesser" in art or art == "Wasserbecken":
                    d_pave.polygon(p2, fill=180)
                    d_grass.polygon(p2, fill=0)
                    d_road.polygon(p2, fill=0)
                    d_forest.polygon(p2, fill=0)
                elif art in ("Fels", "Geroell_Sand", "Abbau_Deponie"):
                    # bare ground (rock, gravel bank, pit): the earth of the steep / forest-floor class, no grass
                    d_grass.polygon(p2, fill=0)
                    d_pave.polygon(p2, fill=0)
                    d_road.polygon(p2, fill=0)
                    d_forest.polygon(p2, fill=0)
                else:
                    # any other cover (moor, reed belt, orchard, nursery ...): open green ground, and never
                    # what a larger outline around it painted
                    d_grass.polygon(p2, fill=255)
                    d_pave.polygon(p2, fill=0)
                    d_road.polygon(p2, fill=0)
                    d_forest.polygon(p2, fill=0)

            # Bake official swisstopo Wanderwege hiking trails onto mountain meadows (warm golden alpine gravel paths!)
            if sub_h.max() > MOUNTAIN_Y - 40.0:
                for wpts in ww_lines:
                    if max(p[0] for p in wpts) < x0 - 15 or min(p[0] for p in wpts) > x0 + CHUNK_SIZE + 15:
                        continue
                    if max(p[1] for p in wpts) < z0 - 15 or min(p[1] for p in wpts) > z0 + CHUNK_SIZE + 15:
                        continue
                    wp2 = [to_px(p[0], p[1]) for p in wpts]
                    if len(wp2) >= 2:
                        d_pave.line(wp2, fill=235, width=4)
                        d_grass.line(wp2, fill=0, width=5)

            r_arr = gaussian_filter(np.array(img_road, dtype=np.float32) / 255.0, sigma=0.6)
            g_arr = gaussian_filter(np.array(img_grass, dtype=np.float32) / 255.0, sigma=0.6)
            b_arr = gaussian_filter(np.array(img_pave, dtype=np.float32) / 255.0, sigma=0.6)
            f_arr = gaussian_filter(np.array(img_forest, dtype=np.float32) / 255.0, sigma=0.8)

            # Record blocked cells (roads, rails, buildings, paved plazas & trails) into 4m blocked_grid!
            blk_small = np.array(
                Image.fromarray(((r_arr + b_arr) > 0.22).astype(np.uint8) * 255, mode="L").resize((sub_cells + 1, sub_cells + 1), Image.NEAREST)
            ) > 0
            blocked_grid[row0:row0 + sub_cells + 1, col0:col0 + sub_cells + 1] |= blk_small.astype(np.uint8)

            steep = np.clip((slope - 0.42) / 0.32, 0.0, 1.0)
            f_arr = np.maximum(f_arr, steep * 0.8)

            w_f = np.clip(f_arr * (1.0 - r_arr) * (1.0 - b_arr * 0.8), 0.0, 0.95)
            rem = 1.0 - w_f
            tot = np.maximum(1e-4, r_arr + g_arr + b_arr)
            w_r = (r_arr / tot) * rem
            w_g = (g_arr / tot) * rem
            w_b = (b_arr / tot) * rem

            rgb = np.stack([
                np.clip(w_r * 255, 0, 255),
                np.clip(w_g * 255, 0, 255),
                np.clip(w_b * 255, 0, 255),
            ], axis=-1).astype(np.uint8)
            Image.fromarray(rgb, mode="RGB").save(os.path.join(CHUNK_DIR, f"t_{cx}_{cz}.png"), optimize=True)

    return av_forest_polys, blocked_grid


class SwissImageSampler:
    def __init__(self):
        self.tiles = {}
        img_dir = os.path.join(RAW_DIR, "swissimage")
        for path in glob.glob(os.path.join(img_dir, "swissimage_*_2m.tif")):
            parts = os.path.basename(path).split("_")
            te, tn = int(parts[1]), int(parts[2])
            if E_MIN // 1000 <= te <= (E_MAX - 1) // 1000 and N_MIN // 1000 <= tn <= (N_MAX - 1) // 1000:
                self.tiles[(te, tn)] = np.array(Image.open(path).convert("RGB"), dtype=np.float32)
        print(f"[swissIMAGE] loaded {len(self.tiles)} orthophoto tiles")

    def sample_rgb(self, e: float, n: float):
        te = int(math.floor(e / 1000.0))
        tn = int(math.floor(n / 1000.0))
        arr = self.tiles.get((te, tn))
        if arr is None:
            return (165.0, 95.0, 75.0)
        h, w, _ = arr.shape
        px = int(np.clip((e - te * 1000.0) / 1000.0 * w, 0, w - 1))
        py = int(np.clip((1.0 - (n - tn * 1000.0) / 1000.0) * h, 0, h - 1))
        patch = arr[max(0, py - 1):min(h, py + 2), max(0, px - 1):min(w, px + 2)]
        return tuple(float(v) for v in patch.mean(axis=(0, 1)))


def classify_roof_material(rgb, is_flat: bool, is_historic_core: bool):
    r, g, b = rgb
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    if is_flat:
        return 4 if (g > r * 1.04 and g > b * 1.06 and lum > 50) else 3
    redness = r - max(g, b)
    warmth = r - b
    if redness > 10 or (warmth > 18 and r > 85):
        return 0 if lum > 110 else 1
    if b > r * 1.04 and lum > 65:
        return 5
    if is_historic_core and warmth > 8:
        return 1
    if lum < 96:
        return 2
    return 2 if warmth < 10 else 0


def triangulate_3d_ring(pts_3d):
    n = len(pts_3d)
    if n < 3:
        return []
    if math.dist(pts_3d[0], pts_3d[-1]) < 1e-4:
        pts_3d = pts_3d[:-1]
        n = len(pts_3d)
    if n < 3:
        return []
    if n == 3:
        return [(pts_3d[0], pts_3d[1], pts_3d[2])]
    if n == 4:
        return [(pts_3d[0], pts_3d[1], pts_3d[2]), (pts_3d[0], pts_3d[2], pts_3d[3])]

    nx = ny = nz = 0.0
    for i in range(n):
        x1, y1, z1 = pts_3d[i]
        x2, y2, z2 = pts_3d[(i + 1) % n]
        nx += (y1 - y2) * (z1 + z2)
        ny += (z1 - z2) * (x1 + x2)
        nz += (x1 - x2) * (y1 + y2)
    nlen = math.sqrt(nx * nx + ny * ny + nz * nz)
    if nlen < 1e-7:
        return []
    nx /= nlen; ny /= nlen; nz /= nlen

    if abs(ny) < 0.9:
        ux, uy, uz = -nz, 0.0, nx
    else:
        ux, uy, uz = 1.0, 0.0, 0.0
    ulen = math.sqrt(ux * ux + uy * uy + uz * uz)
    ux /= ulen; uy /= ulen; uz /= ulen
    vx = ny * uz - nz * uy; vy = nz * ux - nx * uz; vz = nx * uy - ny * ux

    p0 = pts_3d[0]
    pts2 = [((p[0]-p0[0])*ux + (p[1]-p0[1])*uy + (p[2]-p0[2])*uz,
             (p[0]-p0[0])*vx + (p[1]-p0[1])*vy + (p[2]-p0[2])*vz) for p in pts_3d]

    area2 = sum(pts2[i][0]*pts2[(i+1)%n][1] - pts2[(i+1)%n][0]*pts2[i][1] for i in range(n))
    idxs = list(range(n))
    rev = area2 < 0
    if rev:
        idxs.reverse()

    def cross2(a, b, c):
        return (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0])

    def in_tri(p, a, b, c):
        return cross2(a, b, p) >= -1e-7 and cross2(b, c, p) >= -1e-7 and cross2(c, a, p) >= -1e-7

    tris = []
    guard = 0
    while len(idxs) > 3 and guard < n * n:
        guard += 1
        found = False
        m = len(idxs)
        for i in range(m):
            ia, ib, ic = idxs[(i-1)%m], idxs[i], idxs[(i+1)%m]
            a, b, c = pts2[ia], pts2[ib], pts2[ic]
            if cross2(a, b, c) <= 1e-7:
                continue
            if not any(in_tri(pts2[idxs[j]], a, b, c) for j in range(m) if idxs[j] not in (ia, ib, ic)):
                tris.append((pts_3d[ia], pts_3d[ic], pts_3d[ib]) if rev else (pts_3d[ia], pts_3d[ib], pts_3d[ic]))
                idxs.pop(i)
                found = True
                break
        if not found:
            break
    if len(idxs) == 3:
        ia, ib, ic = idxs
        tris.append((pts_3d[ia], pts_3d[ic], pts_3d[ib]) if rev else (pts_3d[ia], pts_3d[ib], pts_3d[ic]))
    elif len(idxs) > 3:
        ia = idxs[0]
        for i in range(1, len(idxs) - 1):
            ib, ic = idxs[i], idxs[i + 1]
            tris.append((pts_3d[ia], pts_3d[ic], pts_3d[ib]) if rev else (pts_3d[ia], pts_3d[ib], pts_3d[ic]))
    return tris


def load_city_geojson(kind):
    """A town's own open dataset (raw/<kind>_*.geojson: baumkataster, stadtmobiliar, pois), or no features."""
    hits = sorted(glob.glob(os.path.join(RAW_DIR, f"{kind}_*.geojson")))
    if not hits:
        return {"features": []}
    with open(hits[0], encoding="utf-8") as f:
        return json.load(f)


def collect_trees(sample_h, forest_polys, av_forest_polys, blocked_grid, cols, rows, step):
    trees_by_chunk = {(cx, cz): [] for cx in CX_RANGE for cz in CZ_RANGE}
    rng = np.random.default_rng(2026)
    occupied_cells = set()

    def is_clear_of_roads_and_plazas(lx: float, lz: float, pad_cells: int = 1) -> bool:
        cc = int(round((lx - MIN_X) / step))
        rr = int(round((lz - MIN_Z) / step))
        if cc < 2 or cc >= cols - 2 or rr < 2 or rr >= rows - 2:
            return False
        sub = blocked_grid[max(0, rr - pad_cells):min(rows, rr + pad_cells + 1),
                           max(0, cc - pad_cells):min(cols, cc + pad_cells + 1)]
        return int(sub.max()) == 0

    # 1. All real Baumkataster Stadt Zug trees!
    # The 5th value of a tree is its species / habitat code (TREE CODES in tlm_layers/extra_trees.py)
    from tlm_layers.extra_trees import CanopySampler, crown_for_height, forest_code, species_code
    try:
        canopy = CanopySampler()
    except FileNotFoundError:
        canopy = None  # no canopy model / TLM tree cache: unsurveyed crowns stay medium-sized
    # (a town's own tree register; a map without one gets its single trees from swissTLM3D alone)
    bj = load_city_geojson("baumkataster")
    baum_cnt = 0
    for feat in bj.get("features", []):
        geom = feat.get("geometry")
        if not geom or geom.get("type") != "Point":
            continue
        lon, lat = geom["coordinates"][:2]
        e, n = wgs84_to_lv95(lat, lon)
        lx, lz = lv95_to_local(e, n)
        ck = chunk_of(lx, lz)
        if ck is None:
            continue
        ly = sample_h(lx, lz)
        if LAKE_FLOOR < ly < 0.45:
            continue
        props = feat.get("properties", {})
        flag = float(species_code(props.get("typ"), props.get("pflanzennamebotanisch")))
        try:
            crown = float(props.get("kronendurchmesser") or 0.0)
        except (TypeError, ValueError):
            crown = 0.0
        if crown <= 0.0:
            # no surveyed crown: size by the height in the canopy model, else a medium tree
            h = canopy.height_at(lx, lz, 3.0) if canopy else 0.0
            crown = crown_for_height(h, flag) if h >= 2.5 else 6.0
        crown = max(3.5, min(crown, 12.5))
        trees_by_chunk[ck].append((lx, ly, lz, crown, flag))
        occupied_cells.add((int(lx // 7), int(lz // 7)))
        baum_cnt += 1

    # 2. True Surveyed Amtliche Vermessung Forests & Hedgerow Copses + VT Alpine Woods (NO artificial 75-tree cap!)
    forest_cnt = 0
    all_forest_rings = list(av_forest_polys) + list(forest_polys)
    for pts in all_forest_rings:
        pg = Polygon(pts)
        if not pg.is_valid:
            pg = pg.buffer(0)
        if pg.is_empty or pg.area < 120:
            continue
        minx, minz, maxx, maxz = pg.bounds
        # Jittered 14.5m forest grid -> dense, natural alpine forest across Zugerberg & Schönegg!
        g_step = 14.5
        gx = max(MIN_X + 8, minx)
        while gx <= min(MAX_X - 8, maxx):
            gz = max(MIN_Z + 8, minz)
            while gz <= min(MAX_Z - 8, maxz):
                tx = gx + float(rng.uniform(-4.8, 4.8))
                tz = gz + float(rng.uniform(-4.8, 4.8))
                cell7 = (int(tx // 7), int(tz // 7))
                if cell7 not in occupied_cells:
                    ck = chunk_of(tx, tz)
                    if ck is not None and is_clear_of_roads_and_plazas(tx, tz, 1) and pg.contains(Point(tx, tz)):
                        ty = sample_h(tx, tz)
                        if ty > 0.7:
                            if ty <= MOUNTAIN_Y - 30.0:
                                rng.random()  # keeps the placement sequence of the trees that follow
                            code = forest_code(tx, ty, tz)
                            trees_by_chunk[ck].append((tx, ty, tz, float(rng.uniform(5.8, 10.6)), code))
                            occupied_cells.add(cell7)
                            forest_cnt += 1
                gz += g_step
            gx += g_step

    # 3. Scenic Swiss Sub-Alpine Spruce Clusters ('Wytweide Baumgruppen') framing the open mountain meadows!
    cluster_cnt = 0
    travel_spots = [(l["travel"]["x"], l["travel"]["z"]) for l in R.CFG.get("landmarks", []) if l.get("travel")]
    for gx in range(int(MIN_X + 60), int(MAX_X - 60), 72):
        for gz in range(int(MIN_Z + 60), int(MAX_Z - 60), 72):
            cx_c = gx + float(rng.uniform(-22, 22))
            cz_c = gz + float(rng.uniform(-22, 22))
            cy_c = sample_h(cx_c, cz_c)
            if cy_c < MOUNTAIN_Y:
                continue  # only on sub-alpine pastures above the mountain line
            # Keep clear of the fast-travel arrival spots by >= 14m so the player is never occluded!
            if any(math.hypot(cx_c - tx_, cz_c - tz_) < 15 for tx_, tz_ in travel_spots):
                continue
            n_in_cluster = int(rng.integers(2, 5))
            for _ in range(n_in_cluster):
                tx = cx_c + float(rng.uniform(-9.5, 9.5))
                tz = cz_c + float(rng.uniform(-9.5, 9.5))
                cell7 = (int(tx // 7), int(tz // 7))
                if cell7 in occupied_cells:
                    continue
                ck = chunk_of(tx, tz)
                if ck is not None and is_clear_of_roads_and_plazas(tx, tz, 2):
                    ty = sample_h(tx, tz)
                    if ty > MOUNTAIN_Y:
                        trees_by_chunk[ck].append((tx, ty, tz, float(rng.uniform(6.0, 10.4)), 1.0))
                        occupied_cells.add(cell7)
                        cluster_cnt += 1

    # Hand-placed spruces framing a landmark (regions.json 'handTrees': x, z, crown)
    for (sx, sz, cr) in [tuple(float(v) for v in t) for t in R.CFG.get("handTrees", [])]:
        ck = chunk_of(sx, sz)
        if ck is not None and is_clear_of_roads_and_plazas(sx, sz, 1):
            sy = sample_h(sx, sz)
            trees_by_chunk[ck].append((sx, sy, sz, cr, 1.0))
            cluster_cnt += 1

    print(f"[trees] Baumkataster={baum_cnt}, AV+VT forest={forest_cnt}, Wytweide spruce clusters={cluster_cnt}")
    return trees_by_chunk


def load_gwr_lookup():
    gwr_path = R.tagged("gwr")
    if not os.path.exists(gwr_path):
        return {}, {}
    with open(gwr_path, encoding="utf-8") as f:
        by_egid = json.load(f)
    spatial = {}
    for rec in by_egid.values():
        e, n = rec.get("e"), rec.get("n")
        if e and n:
            cell = (int(float(e) // 25), int(float(n) // 25))
            spatial.setdefault(cell, []).append(rec)
    print(f"[gwr] loaded {len(by_egid):,} official BFS GWR records for era/floor/category join")
    return by_egid, spatial


def _clean_footprint(geom):
    out = []
    if geom is None or geom.is_empty:
        return out
    for g in getattr(geom, "geoms", [geom]):
        if g.geom_type != "Polygon" or g.is_empty or g.area < 1.0:
            continue
        holes = [h for h in g.interiors if Polygon(h).area >= 4.0]
        out.append(Polygon(g.exterior, holes))
    return out


def footprint_polygons(roof_rings, wall_rings, open_parts=()):
    """Exact collision footprint of one building in local x/z metres -> (polygons, source).

    swissBUILDINGS3D 3.0 roofs overhang the walls (eaves, 0.3-1.3 m), so the footprint is built
    from the DRAWN WALL lines: every vertical wall face projects to a line in plan, and the
    faces those lines enclose are the building. Only if the walls do not close into a
    plausible shape do we fall back to the roof outline.
    Courtyard holes >= 4 m2 are kept so open inner yards stay walkable.
    open_parts: roof pieces standing on posts (platform roofs, shelters); they are not building body."""
    roof_fp = _roof_footprint(roof_rings)
    if roof_fp is not None and open_parts:
        roof_fp = roof_fp.difference(unary_union(list(open_parts)).buffer(0.05)).buffer(0)
        if roof_fp.is_empty:
            roof_fp = None
    segs = []
    for ring in wall_rings:
        pts = [(round(p[0] - ORIGIN_E, 2), round(-(p[1] - ORIGIN_N), 2)) for p in ring]
        for a, b in zip(pts, pts[1:] + pts[:1]):
            if a != b:
                segs.append((a, b) if a < b else (b, a))
    if segs and roof_fp is not None:
        try:
            noded = unary_union([LineString(s) for s in set(segs)])
            faces = [f for f in polygonize(noded) if f.area > 0.02]
            if faces:
                wall_fp = unary_union(faces).buffer(0.03, join_style=2).buffer(-0.03, join_style=2).simplify(0.1)
                # Plausible = walls enclose most of what the roof covers, and do not stick out of it
                if wall_fp.area >= 0.55 * roof_fp.area and wall_fp.difference(roof_fp.buffer(0.5)).area < 0.05 * wall_fp.area:
                    res = _clean_footprint(wall_fp)
                    if res:
                        return res, "walls"
        except Exception:
            pass
    return _clean_footprint(roof_fp), "roof"


def outline_length(roof_rings):
    """Length of the roof outline (m), good enough to tell how much wall a building has."""
    fp = _roof_footprint(roof_rings)
    return sum(p.exterior.length for p in _polys(fp)) if fp is not None else 0.0


def _roof_footprint(roof_rings):
    polys = []
    for ring in roof_rings:
        pts = [lv95_to_local(p[0], p[1]) for p in ring]
        if len(pts) < 3:
            continue
        try:
            pg = Polygon(pts)
            if not pg.is_valid:
                pg = pg.buffer(0)
        except Exception:
            continue
        if pg.is_empty or pg.area < 0.05:
            continue
        polys.append(pg)
    if not polys:
        return None
    # Tiny close (+6cm / -6cm) welds hairline slivers between adjacent roof faces
    return unary_union(polys).buffer(0.06, join_style=2).buffer(-0.06, join_style=2).simplify(0.15)


def add_collider(chunks, poly, pad=1.0, low=False):
    """Write one footprint polygon as a collider into EVERY chunk it touches (+pad), so a
    single-chunk runtime lookup is always complete even for buildings straddling chunk borders.

    Record (6 floats): aabb_cx, aabb_cz, aabb_half_x, aabb_half_z, edge_offset, edge_count
    Edges (4 floats each, per-chunk buffer): x1, z1, x2, z2 (exterior + hole rings).
    low=True marks a low wall (edge_count stored NEGATIVE): blocks walking, but can be hopped over."""
    minx, minz, maxx, maxz = poly.bounds
    edges = []
    for ring in [poly.exterior] + list(poly.interiors):
        c = list(ring.coords)
        for a, b in zip(c[:-1], c[1:]):
            edges.extend([a[0], a[1], b[0], b[1]])
    if not edges:
        return
    for cx in range(int(math.floor((minx - pad) / CHUNK_SIZE)), int(math.floor((maxx + pad) / CHUNK_SIZE)) + 1):
        for cz in range(int(math.floor((minz - pad) / CHUNK_SIZE)), int(math.floor((maxz + pad) / CHUNK_SIZE)) + 1):
            ch = chunks.get((cx, cz))
            if ch is None:
                continue
            off = len(ch["col_edges"]) // 4
            ch["colliders"].extend([
                0.5 * (minx + maxx), 0.5 * (minz + maxz),
                0.5 * (maxx - minx), 0.5 * (maxz - minz),
                float(off), float(len(edges) // 4) * (-1.0 if low else 1.0),
            ])
            ch["col_edges"].extend(edges)


class AvRoofContext:
    """Amtliche Vermessung polygons that explain roof parts which have no wall beneath them.

    swissBUILDINGS3D 3.0 models every surface seen from the air as a RoofSurface, including the
    lids of underground halls / garages and open shelters, and only drops walls along the building
    body. Without this context those parts render as paper-thin roofs hovering over the terrain.
      footprint   = ms:LCSF 'Gebaeude'                 (surveyed building body)
      underground = ms:SOSF 'unterirdisches_Gebaeude'  (its lid is a ground-level deck, not a roof)
      shelter     = ms:SOSF 'Unterstand'               (open roof standing on posts)"""

    WANT = {("LCSF", "Gebaeude"): "footprint", ("SOSF", "unterirdisches_Gebaeude"): "underground", ("SOSF", "Unterstand"): "shelter"}

    def __init__(self, no_post_lines=()):
        av_dir = R.AV_DIR
        self.layers = {"footprint": [], "underground": [], "shelter": []}
        seen = set()
        for prefix, tag in (("lcsf", "LCSF"), ("sosf", "SOSF")):
            for gml_path in sorted(glob.glob(os.path.join(av_dir, f"{prefix}_*.gml"))):
                for elem in ET.parse(gml_path).getroot().iter():
                    if elem.tag.split("}")[-1] != tag:
                        continue
                    art = ""
                    tid = elem.attrib.get("{http://www.opengis.net/gml}id", "")
                    for c in elem:
                        ct = c.tag.split("}")[-1]
                        if ct == "Art" and c.text:
                            art = c.text.strip()
                        elif ct == "TID" and c.text:
                            tid = c.text.strip()
                    layer = self.WANT.get((tag, art))
                    if layer is None or (tag, tid) in seen:
                        continue
                    seen.add((tag, tid))
                    for ext_el in elem.iter("{http://www.opengis.net/gml}exterior"):
                        for pl in ext_el.iter("{http://www.opengis.net/gml}posList"):
                            if not pl.text:
                                continue
                            nums = [float(v) for v in pl.text.split()]
                            if len(nums) < 8:
                                continue
                            pg = Polygon([lv95_to_local(nums[k], nums[k + 1]) for k in range(0, len(nums) - 1, 2)]).buffer(0)
                            if not pg.is_empty:
                                self.layers[layer].append(pg)
        self.trees = {k: STRtree(v) for k, v in self.layers.items() if v}
        # Posts must never stand in a rail corridor (platform roofs overhang the tracks)
        rails = [LineString([(p[0], p[-1]) for p in ln]) for ln in no_post_lines if len(ln) >= 2]
        self.no_post = unary_union(rails).buffer(3.4) if rails else None
        print(f"[av-roofs] {len(self.layers['footprint'])} surveyed footprints, {len(self.layers['underground'])} underground buildings, {len(self.layers['shelter'])} shelters")

    def over_rail(self, geom):
        return self.no_post is not None and not geom.is_empty and geom.intersects(self.no_post)

    def near(self, layer, geom):
        tree = self.trees.get(layer)
        if tree is None or geom.is_empty:
            return Polygon()
        hits = [self.layers[layer][i] for i in tree.query(geom)]
        return unary_union(hits) if hits else Polygon()


class OldTown:
    """Is a building part of the historic core (colourful plaster, old tiles)? Either the hand-drawn box of
    regions.json ('oldTownBox': local x0, x1, z0, z1) or, on any other map, the same rule as the ground
    detail bake: a dense cluster of buildings that is mostly older than 1919 (GWR building period)."""

    def __init__(self, gwr_by_egid):
        self.box = R.CFG.get("oldTownBox")
        self.all = self.old = None
        if self.box is None and gwr_by_egid:
            from scipy.spatial import cKDTree
            recs = [r for r in gwr_by_egid.values() if r.get("e") and r.get("n")]
            xz = np.array([lv95_to_local(float(r["e"]), float(r["n"])) for r in recs]).reshape(-1, 2)
            is_old = np.array([str(r.get("era")) == "8011" for r in recs], dtype=bool)
            if is_old.any():
                self.all, self.old = cKDTree(xz), cKDTree(xz[is_old])

    def contains(self, lx, lz):
        if self.box is not None:
            x0, x1, z0, z1 = self.box
            return x0 <= lx <= x1 and z0 <= lz <= z1
        if self.old is None:
            return False
        n_old = len(self.old.query_ball_point((lx, lz), 40.0))
        return n_old >= 9 and n_old >= 0.55 * max(1, len(self.all.query_ball_point((lx, lz), 40.0)))


def load_hero_defs():
    """data_pipeline/heroes.json: hand-made extras per building of this map, keyed by EGID, or by the
    swissBUILDINGS3D gml:id where the object carries no EGID (no coordinates)."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "heroes.json")
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        return {str(k): v for k, v in (json.load(f).get("heroes") or {}).items() if v.get("map", "zug") == R.HERO_MAP}


HERO_KEYS = ("sign", "rink", "flags", "door", "banners", "towerFlag", "clock", "finial", "look", "letters", "crest", "sundial", "rose", "mural", "canopies", "portico",
             "pediment", "turrets", "bands", "steppedGable", "quoins", "timber", "dome", "lantern", "belfry", "windows", "landmark")
# A tower gets clock faces only if its sides are this wide (m)
CLOCK_TOWER_SIDE = (2.5, 14.0)


def hero_roof_extras(rec, extras, roof_rings, body, sample_h, lake_level):
    """Hero extras that sit on the roof, worked out from the roof faces alone:
    towerFlag = poles on the highest roof points, finial = ornament on the very top, clock = a face on
    each side of the tower (the roof faces that start in the upper part of the building, around its top)."""
    rings = [[(p[0] - ORIGIN_E, p[2] - lake_level, -(p[1] - ORIGIN_N)) for p in ring] for ring in roof_rings]
    pts = [q for ring in rings for q in ring]
    if not pts:
        return
    apex = max(pts, key=lambda q: q[1])
    cen = body.centroid
    rec["at"] = [round(cen.x, 1), round(cen.y, 1)]
    if "towerFlag" in extras:
        # One pole per tower or ridge end: the highest roof points that are at least 7 m apart
        tops = []
        for q in sorted(pts, key=lambda q: -q[1]):
            if all(math.hypot(q[0] - t[0], q[2] - t[2]) > 7.0 for t in tops):
                tops.append(q)
                if len(tops) >= max(1, int(extras["towerFlag"].get("count", 1))):
                    break
        rec["towerFlag"] = {"pts": [[round(v, 2) for v in t] for t in tops], "colors": extras["towerFlag"].get("colors") or ["#ffffff"]}
    if "finial" in extras:
        if "face" in extras["finial"]:      # a flat top: the middle of its edge on that side
            c = HX.COMPASS[extras["finial"]["face"]]
            top = [q for q in pts if q[1] > apex[1] - 0.15]
            far = max(q[0] * c[0] + q[2] * c[1] for q in top)
            edge = [q for q in top if q[0] * c[0] + q[2] * c[1] > far - 0.35 * (far - min(q[0] * c[0] + q[2] * c[1] for q in top))]
            apex = (sum(q[0] for q in edge) / len(edge) - 0.3 * c[0], apex[1], sum(q[2] for q in edge) / len(edge) - 0.3 * c[1])
        rec["finial"] = {"x": round(apex[0], 2), "y": round(apex[1], 2), "z": round(apex[2], 2), "kind": extras["finial"].get("kind", "orb"),
                         **{k: extras["finial"][k] for k in ("size", "color") if k in extras["finial"]}}
    if "clock" in extras and "face" not in extras["clock"]:     # (a dial on one wall: hero_extras.wall_clock)
        hit = HX.tower_sides(rings, apex, sample_h, CLOCK_TOWER_SIDE)
        if hit is None:
            print(f"[heroes] {rec['egid']}: no tower found under the highest roof point, no clock")
            return
        _, eave, sides = hit
        drop = float(extras["clock"].get("drop", 0.7))   # gap between the tower's eave and the dial
        faces = []
        only = [HX.COMPASS[c] for c in extras["clock"].get("faces", [])]   # dials on these sides only
        for mx, mz, yaw, w in sides:
            if only and not any(math.sin(yaw) * c[0] + math.cos(yaw) * c[1] > 0.7 for c in only):
                continue
            r = min(1.7, 0.36 * w)
            faces.append([round(mx + math.sin(yaw) * 0.18, 2), round(eave - r - drop, 2), round(mz + math.cos(yaw) * 0.18, 2), round(yaw, 4), round(r, 2)])
        if faces:
            rec["clock"] = {"faces": faces}
        else:
            print(f"[heroes] {rec['egid']}: tower sides outside {CLOCK_TOWER_SIDE} m, no clock")


def hero_landmark(rec, spec, body, front, sample_h):
    """A hero with a 'landmark' entry is a named place of its map (written to app/src/maps.json by
    write_maps_index.py): centre = the building, fast-travel point = dry open ground before its entrance."""
    if not spec.get("landmark"):
        return
    cen = body.centroid
    keep_out = body.buffer(2.0)
    cands = []
    if front is not None:
        cands += [(front["x"] + front["nx"] * d, front["z"] + front["nz"] * d) for d in (6.0, 9.0, 12.0, 16.0)]
    reach = math.sqrt(body.area / math.pi)
    for ring_r in (reach + 8.0, reach + 14.0, reach + 22.0, reach + 34.0):
        cands += [(cen.x + ring_r * math.cos(k * math.pi / 8), cen.y + ring_r * math.sin(k * math.pi / 8)) for k in range(16)]
    lm = dict(spec["landmark"], x=round(cen.x, 1), z=round(cen.y, 1))
    for x, z in cands:
        if MIN_X + 20 < x < MAX_X - 20 and MIN_Z + 20 < z < MAX_Z - 20 and sample_h(x, z) > 0.8 and not keep_out.contains(Point(x, z)):
            lm["travel"] = {"x": round(x, 1), "z": round(z, 1)}
            break
    rec["landmark"] = lm


def hero_record(egid, spec, roof_rings, wall_rings, body_polys, sample_h, lake_level, faces_street):
    """Where a hero's extras go, worked out from its real surveyed shape -> manifest.heroes entry.

    canopy = largest roof part with no building body beneath it; entrance wall = longest ground-level
    wall that looks out under the canopy (without a canopy: longest wall facing a street)."""
    extras = spec.get("extras") or {}
    rec = {"egid": egid, "name": spec.get("name", "")}
    body = unary_union(body_polys)
    # Bounding box (centre, half size) of each collider footprint: the game's tag of the building the extras belong to
    rec["fp"] = [[round(0.5 * (b[0] + b[2]), 2), round(0.5 * (b[1] + b[3]), 2), round(0.5 * (b[2] - b[0]), 2), round(0.5 * (b[3] - b[1]), 2)]
                 for b in (p.bounds for p in body_polys)]
    if spec.get("look"):
        rec["look"] = spec["look"]
    roof_fp = _roof_footprint(roof_rings)
    canopy = None
    if roof_fp is not None:
        parts = _polys(roof_fp.difference(body.buffer(1.0)).buffer(-0.5).buffer(0.5), 25.0)
        if parts:
            canopy = max(parts, key=lambda g: g.area)

    hero_roof_extras(rec, extras, roof_rings, body, sample_h, lake_level)

    # Second pass (only if the first finds nothing): any outer ground wall, for buildings off the road
    front = None
    front_strict = False
    for need_street, ring in [(True, r) for r in wall_rings] + [(False, r) for r in wall_rings]:
        if not need_street and front_strict:
            break
        l3 = [(p[0] - ORIGIN_E, p[2] - lake_level, -(p[1] - ORIGIN_N)) for p in ring]
        a = min(l3, key=lambda q: (q[0], q[2]))
        b = max(l3, key=lambda q: (q[0], q[2]))
        length = math.hypot(b[0] - a[0], b[2] - a[2])
        ys = [q[1] for q in l3]
        if length < STATION_FRONT_MIN_LEN or max(ys) - min(ys) < 4.5 or (front is not None and length <= front["len"]):
            continue
        dx, dz = (b[0] - a[0]) / length, (b[2] - a[2]) / length
        mx, mz = 0.5 * (a[0] + b[0]), 0.5 * (a[2] + b[2])
        nx, nz = dz, -dx
        if body.contains(Point(mx + nx * 2.0, mz + nz * 2.0)):
            nx, nz = -nx, -nz
        if body.contains(Point(mx + nx * 2.0, mz + nz * 2.0)):
            continue  # inner wall
        gnd = sample_h(mx + nx * 0.5, mz + nz * 0.5)
        if min(ys) > gnd + 1.0:
            continue
        if canopy is not None:
            if not canopy.buffer(1.5).contains(Point(mx + nx * 3.0, mz + nz * 3.0)):
                continue
        elif need_street and not faces_street(mx, mz, nx, nz):
            continue
        front = {"x": mx, "z": mz, "nx": nx, "nz": nz, "dx": dx, "dz": dz, "len": length, "gnd": gnd, "top": max(ys)}
        front_strict = need_street
    hero_landmark(rec, spec, body, front, sample_h)
    if any(k in extras for k in HX.KEYS) or "face" in extras.get("clock", {}):
        local = [[[(p[0] - ORIGIN_E, p[2] - lake_level, -(p[1] - ORIGIN_N)) for p in ring] for ring in rings] for rings in (roof_rings, wall_rings)]
        shape = HX.HeroShape(local[0], local[1], body, sample_h)
        for x, y, z, _, r in rec.get("clock", {}).get("faces", []):
            shape.block(x, z, y, r, r)
        if "spireFrom" in rec.get("look", {}):     # metres above the ground -> world height
            rec["look"] = {**{k: v for k, v in rec["look"].items() if k != "spireFrom"}, "spireY": round(shape.datum + rec["look"]["spireFrom"], 2)}
        HX.facade_extras(rec, extras, shape, front, local[0], max((q for ring in local[0] for q in ring), key=lambda q: q[1]))
    if front is None:
        print(f"[heroes] {egid} {rec['name']}: no entrance wall found; " + ", ".join(k for k in HERO_KEYS if k in rec))
        return rec
    yaw = math.atan2(front["nx"], front["nz"])
    nx, nz, dx, dz = front["nx"], front["nz"], front["dx"], front["dz"]

    if "sign" in extras:
        # Walls are stacked in several rings, so the height limit is the roof, not this ring's top
        over = canopy if canopy is not None else Point(front["x"], front["z"]).buffer(3.0)
        roof_low = min((min(p[2] for p in ring) - lake_level for ring in roof_rings
                        if Polygon([lv95_to_local(p[0], p[1]) for p in ring]).buffer(0).intersection(over).area > 1.0), default=front["top"])
        sx, sz, sy = front["x"] + nx * 0.25, front["z"] + nz * 0.25, max(front["gnd"] + 3.0, min(roof_low - 2.5, front["gnd"] + 7.0))
        if canopy is not None:
            # A wall under a deep canopy is hidden from above: the sign hangs from the canopy's outer edge
            cen = canopy.centroid
            off = (cen.x - front["x"]) * dx + (cen.y - front["z"]) * dz
            out = max((x - front["x"]) * nx + (z - front["z"]) * nz for x, z in canopy.exterior.coords)
            if out > 6.0:
                sx, sz, sy = front["x"] + dx * off + nx * (out + 0.2), front["z"] + dz * off + nz * (out + 0.2), roof_low - 1.6
        rec["sign"] = dict(extras["sign"], x=round(sx, 2), y=round(sy, 2), z=round(sz, 2), yaw=round(yaw, 4), len=round(front["len"], 1))
    if "banners" in extras:
        # Cloth banners hanging down the entrance wall, spread around its middle
        n = max(1, int(extras["banners"].get("count", 2)))
        top = min(front["top"] - 0.6, front["gnd"] + 9.5)
        drop = min(6.0, top - front["gnd"] - 2.6)
        if drop >= 1.8:
            gap = min(front["len"] * 0.8 / n, 4.5)
            rec["banners"] = {"pts": [[round(front["x"] + dx * (i - (n - 1) / 2) * gap + nx * 0.22, 2), round(top, 2),
                                       round(front["z"] + dz * (i - (n - 1) / 2) * gap + nz * 0.22, 2)] for i in range(n)],
                              "yaw": round(yaw, 4), "h": round(drop, 2), "colors": extras["banners"].get("colors") or ["#ffffff"]}
    if "enter" in extras:
        # In front of the entrance wall; under a deep canopy the roof would hide the door and the
        # player from above, so there it stands at the canopy's outer edge (below the sign)
        bx, bz, reach = front["x"], front["z"], 0.0
        if canopy is not None:
            cen = canopy.centroid
            out = max((x - front["x"]) * nx + (z - front["z"]) * nz for x, z in canopy.exterior.coords)
            if out > 6.0:
                off = (cen.x - front["x"]) * dx + (cen.y - front["z"]) * dz
                bx, bz, reach = front["x"] + dx * off, front["z"] + dz * off, out
        rec["door"] = {"interior": extras["enter"]["interior"],
                       "x": round(bx + nx * (reach + 2.0), 2), "z": round(bz + nz * (reach + 2.0), 2),
                       "exitX": round(bx + nx * (reach + 5.0), 2), "exitZ": round(bz + nz * (reach + 5.0), 2)}
    if canopy is not None:
        cen = canopy.centroid
        depth = max((x - front["x"]) * nx + (z - front["z"]) * nz for x, z in canopy.exterior.coords)
        along = [(x - cen.x) * dx + (z - cen.y) * dz for x, z in canopy.exterior.coords]
        span = max(along) - min(along)
        if "rink" in extras:
            rl, rw = min(60.0, span * 0.7), min(30.0, depth * 0.6)
            inner = canopy.buffer(-1.5)
            for _ in range(12):
                c = [(cen.x + sx * dx * rl / 2 + sz * nx * rw / 2, cen.y + sx * dz * rl / 2 + sz * nz * rw / 2) for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
                if inner.contains(Polygon(c)):
                    hs = [sample_h(x, z) for x, z in c] + [sample_h(cen.x, cen.y)]
                    if max(hs) - min(hs) < 0.6:
                        rec["rink"] = {"x": round(cen.x, 2), "y": round(max(hs), 2), "z": round(cen.y, 2), "yaw": round(yaw, 4), "len": round(rl, 1), "w": round(rw, 1)}
                    else:
                        print(f"[heroes] {egid}: ground under the canopy is not level ({max(hs) - min(hs):.1f} m), no rink")
                    break
                rl *= 0.9
                rw *= 0.9
        if "flags" in extras:
            n = max(1, int(extras["flags"].get("count", 4)))
            off = (cen.x - front["x"]) * dx + (cen.y - front["z"]) * dz
            pts = []
            for i in range(n):
                t = off + ((i + 0.5) / n - 0.5) * span * 0.9
                fx = front["x"] + dx * t + nx * (depth + 3.0)
                fz = front["z"] + dz * t + nz * (depth + 3.0)
                pts.append([round(fx, 2), round(sample_h(fx, fz), 2), round(fz, 2)])
            rec["flags"] = {"pts": pts, "colors": extras["flags"].get("colors") or ["#ffffff"]}
    print(f"[heroes] {egid} {rec['name']}: " + ", ".join(k for k in HERO_KEYS if k in rec)
          + (f"; canopy {canopy.area:.0f} m2" if canopy is not None else "; no canopy"))
    return rec


# Roofs over a rail corridor smaller than this (m2) are not listed in manifest.stationCanopies
STATION_ROOF_MIN_AREA = 45.0
# Shortest street-facing wall (m) of a station building that carries the station sign and clock
STATION_FRONT_MIN_LEN = 8.0


def station_canopy(poly, sample_h, roof_y):
    """manifest.stationCanopies entry: bounding box of one roof piece that covers rail tracks."""
    minx, minz, maxx, maxz = poly.bounds
    c = poly.representative_point()
    return {
        "kind": "canopy",
        "minX": round(minx, 2), "maxX": round(maxx, 2), "minZ": round(minz, 2), "maxZ": round(maxz, 2),
        "groundY": round(above_lake(sample_h(c.x, c.y), 0.45), 2), "roofY": round(roof_y, 2),
    }


def _polys(geom, min_area=0.0):
    if geom is None or geom.is_empty:
        return []
    return [g for g in getattr(geom, "geoms", [geom]) if g.geom_type == "Polygon" and not g.is_empty and g.area >= min_area]


def _flat_tris(poly, y):
    """Constrained triangulation of a (holed) polygon as flat local-space triangles at height y."""
    out = []
    for t in getattr(constrained_delaunay_triangles(poly), "geoms", []):
        c = list(t.exterior.coords)[:3]
        out.extend([c[0][0], y, c[0][1], c[1][0], y, c[1][1], c[2][0], y, c[2][1]])
    return out


def _clearances(poly, y, sample_h, step=4.0):
    """(cell_box, roof height above in-game ground) on a grid over poly."""
    minx, minz, maxx, maxz = poly.bounds
    out = []
    gx = minx
    while gx < maxx:
        gz = minz
        while gz < maxz:
            cell = shp_box(gx, gz, gx + step, gz + step)
            if cell.intersects(poly):
                out.append((cell, y - sample_h(gx + step * 0.5, gz + step * 0.5)))
            gz += step
        gx += step
    return out


def split_unsupported_roofs(roof_rings, av, lake_level, sample_h, stats=None):
    """Sort the flat roof levels of one walled building into real roof / underground lid / shelter.

    Returns (roof_rings_to_draw, extra_flat_roof_tris, lids, shelters): lids and shelters are lists
    of (local polygon, local y). Only parts OUTSIDE the surveyed footprint (+1 m eaves) are touched."""
    levels = {}
    for i, ring in enumerate(roof_rings):
        zs = [p[2] for p in ring]
        if max(zs) - min(zs) < 0.25:
            levels.setdefault(round(sum(zs) / len(zs) * 2.0) / 2.0, []).append(i)

    drop = set()
    extra, lids, shelters = [], [], []
    for _, idxs in levels.items():
        polys, zsum, asum = [], 0.0, 0.0
        for i in idxs:
            pg = Polygon([lv95_to_local(p[0], p[1]) for p in roof_rings[i]]).buffer(0)
            if pg.is_empty:
                continue
            polys.append(pg)
            zsum += roof_rings[i][0][2] * pg.area
            asum += pg.area
        if asum < 20.0:
            continue
        y = zsum / asum - lake_level
        level = unary_union(polys).buffer(0.05, join_style=2).buffer(-0.05, join_style=2)
        cad = av.near("footprint", level)
        if cad.is_empty:
            continue  # building not (yet) in the cadastral survey: nothing to judge against
        outside = level.difference(cad.buffer(1.0))
        if outside.area < 8.0:
            continue

        lid = Polygon()
        ug = av.near("underground", outside)
        if not ug.is_empty:
            cand = outside.intersection(ug.buffer(0.5)).buffer(-0.4).buffer(0.4)
            if cand.area >= 25.0:
                cl = sorted(c for _, c in _clearances(cand, y, sample_h))
                # A lid lies on / just above the ground; a cantilevered storey over a garage does not
                if cl and cl[len(cl) // 2] <= 2.5:
                    lid = cand
                elif stats is not None:
                    stats["ug_high_m2"] += cand.area
            elif stats is not None:
                stats["ug_small_m2"] += cand.area
        if not lid.is_empty:
            drop.update(idxs)
            for pg in _polys(level.difference(lid), 0.5):
                extra.extend(_flat_tris(pg, y))
            lids.extend((pg, y) for pg in _polys(lid.simplify(0.2), 4.0))

        sh = av.near("shelter", outside)
        open_part = outside.difference(lid)
        if not sh.is_empty:
            part = open_part.intersection(sh.buffer(0.3))
            shelters.extend((pg, y) for pg in _polys(part, 6.0))
            open_part = open_part.difference(sh.buffer(0.3))
        # A roof reaching out over the tracks is a platform roof, surveyed as a shelter or not
        shelters.extend((pg, y) for pg in _polys(open_part, 6.0) if av.over_rail(pg))

    kept = [r for i, r in enumerate(roof_rings) if i not in drop]
    return kept, extra, lids, shelters


def emit_podium(chunks, ch, lid, y, sample_h):
    """Underground-building lid: solid deck with retaining skirt down into the terrain.
    Returns False when the lid is flush with / below the ground (terrain already shows it)."""
    cells = _clearances(lid, y, sample_h)
    if not cells or max(c for _, c in cells) < 0.6:
        return False
    ch["roofs"][3].extend(_flat_tris(lid, y))
    for ring in [lid.exterior] + list(lid.interiors):
        pts = subdivide_ring(list(ring.coords)[:-1], 4.0)
        for i in range(len(pts)):
            (x0, z0), (x1, z1) = pts[i], pts[(i + 1) % len(pts)]
            g0, g1 = sample_h(x0, z0), sample_h(x1, z1)
            if g0 >= y and g1 >= y:
                continue
            push_quad(ch["plinth"], (x0, min(g0, y) - 1.2, z0), (x1, min(g1, y) - 1.2, z1), (x1, y, z1), (x0, y, z0))
    # Only the part standing clearly proud of the ground blocks walking
    high = [cell for cell, c in cells if c > 1.0]
    if high:
        solid = unary_union(high).intersection(lid).buffer(0.02).simplify(0.3)
        for fp in _clean_footprint(solid):
            add_collider(chunks, fp)
    return True


def emit_posts(ch, outline, roof_y_at, sample_h, av):
    """Slender square posts along the edge of an open roof (shelter / Flugdach)."""
    ring_src = outline.buffer(-0.45)
    rings = [p.exterior for p in _polys(ring_src, 1.0)] or [outline.exterior]
    n_posts = 0
    for ring in rings:
        simp = ring.simplify(0.8)
        length = simp.length
        if length < 4.0:
            continue
        spots = []
        coords = list(simp.coords)[:-1]
        for i, a in enumerate(coords):
            b = coords[(i + 1) % len(coords)]
            d = math.hypot(b[0] - a[0], b[1] - a[1])
            steps = max(1, int(math.ceil(d / 6.5)))
            for k in range(steps):
                t = k / steps
                spots.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
        for px, pz in spots:
            if av is not None and av.no_post is not None and av.no_post.contains(Point(px, pz)):
                continue
            top = roof_y_at(px, pz) - 0.03
            gnd = sample_h(px, pz)
            if top - gnd < 1.8:
                continue
            h = 0.12
            c = [(px - h, pz - h), (px + h, pz - h), (px + h, pz + h), (px - h, pz + h)]
            for i in range(4):
                (x0, z0), (x1, z1) = c[i], c[(i + 1) % 4]
                push_quad(ch["plinth"], (x0, gnd - 0.4, z0), (x1, gnd - 0.4, z1), (x1, top, z1), (x0, top, z0))
            n_posts += 1
    return n_posts


# Window records per building / per wall face (tall and long buildings: tall_windows.py), and the two ground-floor styles (0-2 are window styles)
MAX_WINDOWS = 180
MAX_COLUMNS = 14
WIN_SHOP = 3
WIN_ENTRANCE = 4


def level_share(rings, min_ny=0.975):
    """Plan-area share of roof rings that are (nearly) level, i.e. flatter than ~13 degrees."""
    level = total = 0.0
    for ring in rings:
        nx = ny = nz = 0.0
        for i in range(len(ring)):
            x1, y1, z1 = ring[i]
            x2, y2, z2 = ring[(i + 1) % len(ring)]
            nx += (y1 - y2) * (z1 + z2)
            ny += (z1 - z2) * (x1 + x2)
            nz += (x1 - x2) * (y1 + y2)
        length = math.sqrt(nx * nx + ny * ny + nz * nz)
        if length < 1e-6:
            continue
        area = abs(nz)  # input is (E, N, height): the z component is the plan area
        total += area
        if abs(nz) / length >= min_ny:
            level += area
    return level / total if total > 0 else 0.0


def parse_citygml_chunks(lake_level, sample_h, trees_by_chunk, wall_colliders=(), no_post_lines=(), street_lines=()):
    img_sampler = SwissImageSampler()
    av_roofs = AvRoofContext(no_post_lines)
    streets = SegmentGrid()
    for line in street_lines:
        streets.add_line(line)

    def faces_street(mx, mz, nx, nz):
        """Is there a street within about 12 m in front of a wall (midpoint, outward normal)?"""
        hit = streets.nearest(mx + nx * 5.0, mz + nz * 5.0, 7.0)
        return hit is not None and (hit[1] - mx) * nx + (hit[2] - mz) * nz > 1.0

    roof_stats = {"lids": 0, "lid_m2": 0.0, "lids_flush": 0, "shelters": 0, "open_roofs": 0, "posts": 0, "parts": 0, "sites": 0, "ug_high_m2": 0.0, "ug_small_m2": 0.0, "open_low": 0, "open_noposts": 0}
    gwr_by_egid, gwr_spatial = load_gwr_lookup()
    gwr_matched = 0
    # every swissBUILDINGS3D sheet cached for this map (buildings outside the world are skipped below)
    gml_files = sorted(glob.glob(os.path.join(CITYGML_DIR, "*.gml")))
    # Monuments with a hand-built model in the game (regions.json 'monuments'): found by EGID or by a
    # tall building at their LV95 position; 'replace' leaves the surveyed building out of the chunk.
    monument_defs = [(key, md, lv95_to_local(float(md["e"]), float(md["n"]))) for key, md in R.CFG.get("monuments", {}).items()]
    monuments = {}
    old_town = OldTown(gwr_by_egid)
    station_canopies = []

    chunks = {}
    for cx in CX_RANGE:
        for cz in CZ_RANGE:
            chunks[(cx, cz)] = {
                "roofs": [[] for _ in range(6)],
                "walls": [[] for _ in range(8)],
                "plinth": [],
                "windows": [],
                "doors": [],
                "colliders": [],
                "col_edges": [],
                "bcount": 0,
            }

    seen_ids = set()
    total_exported = 0
    fp_stats = {}
    station_fronts = []
    hero_defs = load_hero_defs()
    heroes_out = []
    building_dump = [] if os.environ.get("ZUGOPIA_DUMP_BUILDINGS") else None

    def emit_open_roof(ck, roof_rings, z_roof, roof_rise, lx, lz, cx_e, cx_n):
        """Open roof without walls ('Offenes Gebaeude', 'Flugdach'): its REAL surveyed roof shape at its
        real height, standing on posts. A roof over a rail corridor is a station roof: metal sheet,
        listed in manifest.stationCanopies."""
        # Lower than head height = cover / data oddity, not a shelter: skip flat low slabs,
        # but keep pitched/arched canopies ('Flugdach') whose ridge clears >= 2.8 m while eaves dip lower.
        gnd_c = sample_h(lx, lz)
        min_clr = min(z_roof) - lake_level - gnd_c
        max_clr = max(z_roof) - lake_level - gnd_c
        if min_clr < 2.0 and not (roof_rise >= 1.5 and max_clr >= 2.8 and min_clr >= 0.35):
            roof_stats["open_low"] += 1
            return
        ch = chunks[ck]
        rgb = img_sampler.sample_rgb(cx_e, cx_n)
        o_flat = (max(z_roof) - min(z_roof)) < 1.05
        o_mat = classify_roof_material(rgb, o_flat, False) if not o_flat else 3
        low_y = min(z_roof) - lake_level
        faces = []
        o_tris = []
        for ring in roof_rings:
            lp = [(p[0] - ORIGIN_E, p[2] - lake_level, -(p[1] - ORIGIN_N)) for p in ring]
            for a, b, c in triangulate_3d_ring(lp):
                o_tris.extend([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]])
            pg = Polygon([(p[0], p[2]) for p in lp]).buffer(0)
            if not pg.is_empty:
                faces.append((pg, lp))
        if not faces:
            return
        outline = unary_union([f[0] for f in faces]).buffer(0.05, join_style=2).buffer(-0.05, join_style=2)
        if av_roofs.over_rail(outline):
            o_mat = 5
            for pg in _polys(outline, STATION_ROOF_MIN_AREA):
                station_canopies.append(station_canopy(pg, sample_h, low_y))
        rb = ch["roofs"][o_mat]
        rb.extend(o_tris)

        def open_roof_y(px, pz):
            pt = Point(px, pz)
            for pg, lp in faces:
                if pg.buffer(0.5).contains(pt):
                    # plane through the face's first three vertices
                    (x0, y0, z0), (x1, y1, z1), (x2, y2, z2) = lp[0], lp[1], lp[2]
                    nx_ = (y1 - y0) * (z2 - z0) - (z1 - z0) * (y2 - y0)
                    ny_ = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0)
                    nz_ = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
                    if abs(ny_) > 1e-6:
                        return y0 - (nx_ * (px - x0) + nz_ * (pz - z0)) / ny_
            return low_y

        for pg in _polys(outline, 2.0):
            if o_flat:
                # 0.28 m fascia so the slab reads as a roof, not as a sheet of paper
                for ring in [pg.exterior] + list(pg.interiors):
                    pts = list(ring.coords)
                    for a, b in zip(pts[:-1], pts[1:]):
                        push_quad(rb, (a[0], low_y - 0.28, a[1]), (b[0], low_y - 0.28, b[1]), (b[0], low_y, b[1]), (a[0], low_y, a[1]))
                rb.extend(_flat_tris(pg, low_y - 0.28))
            n_p = emit_posts(ch, pg, open_roof_y, sample_h, av_roofs)
            roof_stats["posts"] += n_p
            if n_p == 0:
                roof_stats["open_noposts"] += 1
        roof_stats["open_roofs"] += 1

    for gml_path in gml_files:
        for event, elem in ET.iterparse(gml_path, events=("end",)):
            if elem.tag.split("}")[-1] != "Building":
                continue
            gid = elem.attrib.get("{http://www.opengis.net/gml}id", "")
            if gid and gid in seen_ids:
                elem.clear()
                continue

            roof_rings = []
            wall_rings = []
            obj_art = ""
            egid = ""
            # Walk ALL descendants: complex buildings keep their surfaces (and OBJEKTART) inside
            # consistsOfBuildingPart/BuildingPart instead of directly under the Building.
            has_parts = False
            for child in elem.iter():
                ctag = child.tag.split("}")[-1]
                if ctag == "BuildingPart":
                    has_parts = True
                elif "Attribute" in ctag:
                    aname = child.attrib.get("name", "")
                    if aname in ("OBJEKTART", "EGID"):
                        for v in child:
                            if v.text:
                                # document order: the Building's own value wins over its parts'
                                if aname == "OBJEKTART":
                                    obj_art = obj_art or v.text.strip()
                                else:
                                    egid = egid or v.text.strip()
                elif ctag in ("RoofSurface", "WallSurface"):
                    for ext in child.iter("{http://www.opengis.net/gml}exterior"):
                        for pl in ext.iter("{http://www.opengis.net/gml}posList"):
                            if not pl.text:
                                continue
                            nums = [float(v) for v in pl.text.split()]
                            if len(nums) >= 9:
                                ring = [(nums[k], nums[k + 1], nums[k + 2]) for k in range(0, len(nums) - 2, 3)]
                                (roof_rings if ctag == "RoofSurface" else wall_rings).append(ring)
            elem.clear()

            if not roof_rings:
                continue
            # Skip invisible or purely underground CityGML volumes!
            if obj_art in ("Gebaeude unsichtbar", "Unterirdisches Gebaeude"):
                continue

            all_r = [p for ring in roof_rings for p in ring]
            e_vals = [p[0] for p in all_r]
            n_vals = [p[1] for p in all_r]
            cx_e = 0.5 * (min(e_vals) + max(e_vals))
            cx_n = 0.5 * (min(n_vals) + max(n_vals))
            lx, lz = lv95_to_local(cx_e, cx_n)
            ck = chunk_of(lx, lz)
            if ck is None:
                continue
            if gid:
                seen_ids.add(gid)

            span_x = max(e_vals) - min(e_vals)
            span_z = max(n_vals) - min(n_vals)
            if span_x * span_z < 12.0:
                continue

            z_roof = [p[2] for p in all_r]
            z_wall = [p[2] for ring in wall_rings for p in ring]
            min_elev = min(z_roof + z_wall) if z_wall else min(z_roof)
            max_elev = max(z_roof)
            roof_rise = max(z_roof) - min(z_roof)
            total_h = max_elev - min_elev
            # swissBUILDINGS3D 3.0 extrudes wall bottoms ~2-7 m below ground into foundation skirts / basements
            # (putting 92 lakeside & lowland buildings, e.g. Chamerstrasse 11, Strandbad Zug & Park Tower, at y < -1 m).
            # Only skip volumes whose ROOF TOP itself fails to rise above lake level!
            # (on dry ground below the lake, past its outlet, the roof only has to clear that ground)
            if max_elev - lake_level - min(0.0, sample_h(lx, lz)) < 0.5:
                continue

            if len(wall_rings) == 0:
                emit_open_roof(ck, roof_rings, z_roof, roof_rise, lx, lz, cx_e, cx_n)
                continue

            replaced = False
            for key, md, (m_x, m_z) in monument_defs:
                if (md.get("egid") and egid == md["egid"]) or (math.hypot(lx - m_x, lz - m_z) < md["r"] and total_h > md["minH"]):
                    info = {
                        "cx": round(lx, 2),
                        "cz": round(lz, 2),
                        "baseY": round(min_elev - lake_level, 2),
                        "h": round(total_h, 2),
                    }
                    monuments[key] = info
                    if md.get("replace"):
                        # Collider matches the hand-built model (boxes around its centre), not the CityGML bbox
                        add_collider(chunks, unary_union([shp_box(info["cx"] + a, info["cz"] + b, info["cx"] + c, info["cz"] + d)
                                                          for a, b, c, d in md["collider"]]))
                        replaced = True
                        break
            if replaced:
                continue

            ch = chunks[ck]
            ch["bcount"] += 1
            total_exported += 1

            roof_rgb = img_sampler.sample_rgb(cx_e, cx_n)
            # Stepped flat roofs rise more than a metre yet are not pitched: go by the level area too
            is_flat = roof_rise < 1.05 or level_share(roof_rings) > 0.75
            in_altstadt = old_town.contains(lx, lz)
            bldg_base_y = min_elev - lake_level

            # Join Official Swiss Federal Building & Dwelling Register (BFS GWR) by EGID or <=16m LV95 centroid!
            gwr = gwr_by_egid.get(egid) if egid else None
            if gwr is None and gwr_spatial:
                scx, scy = int(cx_e // 25), int(cx_n // 25)
                best_d = 16.0
                for dx_c in (-1, 0, 1):
                    for dy_c in (-1, 0, 1):
                        for cand in gwr_spatial.get((scx + dx_c, scy + dy_c), ()):
                            d = math.hypot(float(cand["e"]) - cx_e, float(cand["n"]) - cx_n)
                            if d < best_d:
                                best_d = d
                                gwr = cand
            if gwr is not None:
                gwr_matched += 1

            gwr_year = int(gwr["year"]) if (gwr and gwr.get("year")) else None
            gwr_era = int(gwr["era"]) if (gwr and gwr.get("era")) else None
            gwr_floors = int(gwr["floors"]) if (gwr and gwr.get("floors")) else None
            gwr_kat = int(gwr["kat"]) if (gwr and gwr.get("kat")) else None
            gwr_klas = int(gwr["klas"]) if (gwr and gwr.get("klas")) else None

            # Deterministic hash per building so colors feel naturally varied yet 100% reproducible!
            b_hash = int(egid) if (egid and egid.isdigit()) else int(abs(cx_e * 7 + cx_n * 13))

            is_castle_wall = ("Mauer" in obj_art)
            is_sacral = ("Kirche" in obj_art or "Sakral" in obj_art or "Kapelle" in obj_art or "Turm" in obj_art or gwr_klas in (1272, 1273))
            is_alpine_chalet = (gwr_klas in (1271, 1274)) or (bldg_base_y > MOUNTAIN_Y and not is_flat)
            is_pre1946 = in_altstadt or (gwr_year is not None and gwr_year < 1946) or (gwr_era in (8011, 8012))
            is_modern = (
                is_flat
                or "Hochhaus" in obj_art
                or (gwr_year is not None and gwr_year >= 1995 and not in_altstadt)
                or (gwr_era is not None and gwr_era >= 8019 and not in_altstadt)
                or (gwr_kat in (1040, 1060) and span_x * span_z > 280 and not in_altstadt)
                or (span_x * span_z > 500 and not in_altstadt and not is_alpine_chalet)
            )

            is_site = (obj_art == "Im Bau")
            # Roof material by area-weighted vote over every roof face (was: one pixel patch at the
            # bbox centre, which on L-shaped / courtyard buildings often is not roof at all)
            votes = {}
            for ring in roof_rings:
                n_r = len(ring)
                a2 = sum(ring[i][0] * ring[(i + 1) % n_r][1] - ring[(i + 1) % n_r][0] * ring[i][1] for i in range(n_r))
                if abs(a2) < 2.0:
                    continue
                m = classify_roof_material(
                    img_sampler.sample_rgb(sum(p[0] for p in ring) / n_r, sum(p[1] for p in ring) / n_r),
                    is_flat, in_altstadt or is_pre1946)
                votes[m] = votes.get(m, 0.0) + abs(a2)
            roof_mat = max(votes, key=votes.get) if votes else classify_roof_material(roof_rgb, is_flat, in_altstadt or is_pre1946)
            if is_site:
                # Under construction: bare shell (raw stone-grey walls, gravel roof, no windows or doors yet)
                roof_mat = 3
                wall_mat = 4
                win_style = 2
                roof_stats["sites"] += 1
            elif is_castle_wall or is_sacral:
                wall_mat = 4
                win_style = 1
            elif is_alpine_chalet:
                # Schönegg & Zugerberg Swiss alpine cedar timber chalets & barns!
                wall_mat = 5 if (b_hash % 5 != 0) else 0
                win_style = 0
            elif is_pre1946:
                # Colorful historic Swiss Altstadt & pre-1946 townhouses (ochre, apricot, rose, sage, heritage brick)
                hist_palette = (0, 1, 2, 6, 0, 1, 3, 4)
                wall_mat = hist_palette[b_hash % len(hist_palette)]
                win_style = 0
            elif is_modern:
                wall_mat = 3 if (b_hash % 7 == 0) else 7
                win_style = 2
            else:
                # 1946-1994 classic Zug residential villas & town apartments
                res_palette = (0, 6, 1, 4, 0, 6, 3)
                wall_mat = res_palette[b_hash % len(res_palette)]
                win_style = 1

            def to_l3(p):
                x, z = lv95_to_local(p[0], p[1])
                return (x, p[2] - lake_level, z)

            # Roof parts with no wall beneath: underground lids become solid decks, shelters get posts
            draw_rings, extra_tris, lids, shelters = split_unsupported_roofs(roof_rings, av_roofs, lake_level, sample_h, roof_stats)
            for lid, lid_y in lids:
                if emit_podium(chunks, ch, lid, lid_y, sample_h):
                    roof_stats["lids"] += 1
                else:
                    roof_stats["lids_flush"] += 1
                roof_stats["lid_m2"] += lid.area
            is_station = False  # a building whose roof reaches out over the tracks
            front = None        # its longest wall that faces a street: sign and clock go there
            for sh, sh_y in shelters:
                roof_stats["posts"] += emit_posts(ch, sh, lambda px, pz, y=sh_y: y, sample_h, av_roofs)
                roof_stats["shelters"] += 1
                if av_roofs.over_rail(sh):
                    is_station = True
                    if sh.area >= STATION_ROOF_MIN_AREA:
                        station_canopies.append(station_canopy(sh, sample_h, sh_y))
            if has_parts:
                roof_stats["parts"] += 1

            rb = ch["roofs"][roof_mat]
            rb.extend(extra_tris)
            for ring in draw_rings:
                lpts = [to_l3(p) for p in ring]
                # Level parts of a tiled or metal roof (annexes, terraces) are gravel, not tiles
                target = ch["roofs"][3] if roof_mat not in (3, 4) and level_share([ring]) == 1.0 else rb
                for a, b, c in triangulate_3d_ring(lpts):
                    target.extend([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]])

            wb = ch["walls"][wall_mat]
            plinth = ch["plinth"]
            # GWR: flats with a secondary use (kat 1030), shops (1230) and hotels (1211) get shop fronts
            # on the walls that face a street
            has_shops = not is_site and not is_sacral and (gwr_kat == 1030 or gwr_klas in (1211, 1230))
            placed_door = False
            win_used = 0
            # High-rises and long blocks get their windows facade by facade, up to the roof (after the loop)
            vis_tall = max_elev - lake_level - max(bldg_base_y, sample_h(lx, lz))
            tall_floor_h, tall_rows = TW.storeys(gwr_floors, vis_tall, win_style == 2, "Hochhaus" in obj_art)
            is_tall = not is_castle_wall and not is_site and TW.applies(obj_art, is_sacral, outline_length(roof_rings), vis_tall, tall_floor_h, tall_rows)

            for ring in wall_rings:
                lpts = [to_l3(p) for p in ring]
                for a, b, c in triangulate_3d_ring(lpts):
                    wb.extend([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]])

                ys = [p[1] for p in lpts]
                w_min_y, w_max_y = min(ys), max(ys)
                w_h = w_max_y - w_min_y
                p_start = min(lpts, key=lambda p: (p[0], p[2]))
                p_end = max(lpts, key=lambda p: (p[0], p[2]))
                edge_len = math.hypot(p_end[0] - p_start[0], p_end[2] - p_start[2])

                # Only build downward foundation plinth on true ground-level wall bottoms (NEVER on upper gables!)
                # and inset slightly inward (-0.05m) so it never Z-fights with the facade above!
                mx_p = 0.5 * (p_start[0] + p_end[0])
                mz_p = 0.5 * (p_start[2] + p_end[2])
                if edge_len > 1.5 and (w_min_y <= bldg_base_y + 1.6 or w_min_y <= sample_h(mx_p, mz_p) + 0.6):
                    dx_e = (p_end[0] - p_start[0]) / edge_len
                    dz_e = (p_end[2] - p_start[2]) / edge_len
                    nx_p, nz_p = dz_e, -dx_e
                    if (mx_p - lx) * nx_p + (mz_p - lz) * nz_p < 0:
                        nx_p, nz_p = -nx_p, -nz_p
                    ins_x, ins_z = -nx_p * 0.05, -nz_p * 0.05
                    sb = w_min_y - 2.6
                    st = w_min_y + 0.04
                    plinth.extend([
                        p_start[0] + ins_x, sb, p_start[2] + ins_z,
                        p_end[0] + ins_x, sb, p_end[2] + ins_z,
                        p_end[0] + ins_x, st, p_end[2] + ins_z,
                        p_start[0] + ins_x, sb, p_start[2] + ins_z,
                        p_end[0] + ins_x, st, p_end[2] + ins_z,
                        p_start[0] + ins_x, st, p_start[2] + ins_z,
                    ])

                if is_station and edge_len >= STATION_FRONT_MIN_LEN and w_h >= 4.5 and (front is None or edge_len > front[0]):
                    sdx = (p_end[0] - p_start[0]) / edge_len
                    sdz = (p_end[2] - p_start[2]) / edge_len
                    snx, snz = sdz, -sdx
                    if (mx_p - lx) * snx + (mz_p - lz) * snz < 0:
                        snx, snz = -snx, -snz
                    s_gnd = sample_h(mx_p + snx * 0.5, mz_p + snz * 0.5)
                    if w_min_y <= s_gnd + 1.0 and faces_street(mx_p, mz_p, snx, snz):
                        front = (edge_len, mx_p + snx * 0.2, min(w_max_y - 1.3, s_gnd + 6.5), mz_p + snz * 0.2, math.atan2(snx, snz))

                # Never place apartment windows or doors on medieval defensive castle/city walls ('Mauer gross')!
                if not is_tall and not is_castle_wall and not is_site and win_used < MAX_WINDOWS and edge_len >= 4.2 and w_h >= 3.2:
                    dx = (p_end[0] - p_start[0]) / edge_len
                    dz = (p_end[2] - p_start[2]) / edge_len
                    nx, nz = dz, -dx
                    mid_x = 0.5 * (p_start[0] + p_end[0])
                    mid_z = 0.5 * (p_start[2] + p_end[2])
                    if (mid_x - lx) * nx + (mid_z - lz) * nz < 0:
                        nx, nz = -nx, -nz
                    yaw = math.atan2(nx, nz)

                    # Project wall polygon vertices into 2D (u along wall, y vertical) for 100% gable-safe window clipping!
                    proj_uy = [((p[0] - p_start[0]) * dx + (p[2] - p_start[2]) * dz, p[1]) for p in lpts]

                    shop_wall = has_shops and faces_street(mid_x, mid_z, nx, nz)
                    spacing = 3.4 if (win_style == 2 or shop_wall) else 3.1
                    cols = min(MAX_COLUMNS, max(1, int((edge_len - 1.5) / spacing)))
                    local_gnd = sample_h(mid_x + nx * 0.5, mid_z + nz * 0.5)
                    base_floor_y = max(w_min_y, local_gnd)

                    if gwr_floors and gwr_floors >= 1:
                        vis_h = max(3.0, (max_elev - lake_level) - max(bldg_base_y, local_gnd))
                        floor_h = max(2.55, min(3.65, (vis_h - 0.8) / max(1, gwr_floors)))
                        max_floors = min(6, gwr_floors)
                    else:
                        floor_h = 3.25 if win_style == 2 else 2.95
                        max_floors = min(5, max(1, int((w_max_y - 1.0 - base_floor_y) / floor_h)))

                    base_wy = base_floor_y + min(1.85, floor_h * 0.58)

                    for ci in range(cols):
                        if win_used >= MAX_WINDOWS:
                            break
                        t = (ci + 1) / (cols + 1)
                        u_col = t * edge_len

                        # Exact upper & lower wall polygon boundary at horizontal coordinate u_col!
                        col_ys = []
                        n_uy = len(proj_uy)
                        for k in range(n_uy):
                            ua, ya = proj_uy[k]
                            ub, yb = proj_uy[(k + 1) % n_uy]
                            if (ua <= u_col <= ub) or (ub <= u_col <= ua):
                                du = ub - ua
                                if abs(du) > 1e-4:
                                    col_ys.append(ya + (yb - ya) * ((u_col - ua) / du))
                        if len(col_ys) < 2:
                            continue
                        col_bot_y = min(col_ys)
                        col_top_y = max(col_ys)
                        # Also leave generous margin inside sloped gable edges!
                        if col_top_y - col_bot_y < 2.8:
                            continue

                        wx = p_start[0] + (p_end[0] - p_start[0]) * t + nx * 0.14
                        wz = p_start[2] + (p_end[2] - p_start[2]) * t + nz * 0.14
                        for fl in range(max_floors):
                            wy = base_wy + fl * floor_h
                            # Gable-safe ceiling check: window top (+0.95m) & bottom (-0.85m) must stay strictly inside polygon!
                            if wy + 0.95 > col_top_y or wy - 0.85 < col_bot_y:
                                continue
                            ground_floor = fl == 0 and col_bot_y <= max(bldg_base_y, local_gnd) + 1.8
                            floor_y = max(col_bot_y, local_gnd)
                            if ground_floor and not placed_door and ci == cols // 2:
                                placed_door = True
                                if win_style == 2 or has_shops:
                                    ch["windows"].extend([wx, floor_y + 1.25, wz, yaw, float(WIN_ENTRANCE)])
                                    win_used += 1
                                else:
                                    ch["doors"].extend([wx, floor_y + 1.15, wz, yaw])
                                continue
                            # A shop front needs a level pavement and head room under the first floor
                            if ground_floor and shop_wall and floor_y + 2.7 <= col_top_y and abs(local_gnd - sample_h(wx, wz)) < 0.45:
                                ch["windows"].extend([wx, floor_y + 1.45, wz, yaw, float(WIN_SHOP)])
                                win_used += 1
                                continue
                            ch["windows"].extend([wx, wy, wz, yaw, float(win_style)])
                            win_used += 1

            if front is not None:
                station_fronts.append({"x": round(front[1], 2), "y": round(front[2], 2), "z": round(front[3], 2),
                                       "yaw": round(front[4], 4), "len": round(front[0], 1)})

            # Footprint from what is actually drawn as building (lids have their own collider)
            fp_rings = roof_rings
            if lids:
                fp_rings = list(draw_rings)
                for k in range(0, len(extra_tris), 9):
                    fp_rings.append([(extra_tris[k + j] + ORIGIN_E, ORIGIN_N - extra_tris[k + j + 2], extra_tris[k + j + 1] + lake_level) for j in (0, 3, 6)])
            fps, fp_src = footprint_polygons(fp_rings, wall_rings, [sh for sh, _ in shelters])
            fp_stats[fp_src] = fp_stats.get(fp_src, 0) + 1
            if not fps:
                fps = [shp_box(lx - span_x * 0.5, lz - span_z * 0.5, lx + span_x * 0.5, lz + span_z * 0.5)]
            for fp in fps:
                add_collider(chunks, fp)
            if is_tall:
                loc = [[[(p[0] - ORIGIN_E, p[2] - lake_level, -(p[1] - ORIGIN_N)) for p in ring] for ring in rings] for rings in (draw_rings, wall_rings)]
                t_wins, t_doors = TW.place(HX.HeroShape(loc[0], loc[1], unary_union(fps), sample_h), win_style, tall_floor_h, tall_rows,
                                           gwr_klas in (1121, 1122, 1130) or gwr_kat in (1020, 1030), has_shops, faces_street)
                for rec_w in t_wins:
                    ch["windows"].extend(rec_w)
                for rec_d in t_doors:
                    ch["doors"].extend(rec_d)
                roof_stats["tall"] = roof_stats.get("tall", 0) + 1
                roof_stats["tall_recs"] = roof_stats.get("tall_recs", 0) + len(t_wins)
            hero_key = egid if egid in hero_defs else gid
            if hero_key in hero_defs:
                heroes_out.append(hero_record(hero_key, hero_defs[hero_key], roof_rings, wall_rings, fps, sample_h, lake_level, faces_street))
            if building_dump is not None:
                building_dump.append({"egid": egid, "gid": gid, "x": round(lx, 1), "z": round(lz, 1), "h": round(total_h, 1),
                                      "baseY": round(bldg_base_y, 1), "area": round(sum(fp.area for fp in fps)), "art": obj_art,
                                      "addr": (gwr or {}).get("addr"), "klas": gwr_klas, "year": gwr_year})

    for missing in sorted(set(hero_defs) - {h["egid"] for h in heroes_out}):
        print(f"[heroes] {missing} from heroes.json is not a drawn building")
    if building_dump is not None:
        # ZUGOPIA_DUMP_BUILDINGS=<file>: one line per drawn building, to look up the key of a new hero
        with open(os.environ["ZUGOPIA_DUMP_BUILDINGS"], "w", encoding="utf-8") as f:
            json.dump(building_dump, f)

    # Surveyed AV retaining / garden walls: low colliders (hoppable), after all buildings
    for wp in wall_colliders:
        add_collider(chunks, wp, low=True)

    active_chunks = []
    total_kb = 0.0
    total_trees = 0
    for (cx, cz), ch in chunks.items():
        trees = trees_by_chunk[(cx, cz)]
        has_ground = os.path.exists(os.path.join(CHUNK_DIR, f"t_{cx}_{cz}.png"))
        if not has_ground and ch["bcount"] == 0 and len(trees) == 0 and not ch["colliders"]:
            continue

        tree_floats = []
        for tx, ty, tz, cr, fl in trees:
            tree_floats.extend([tx, ty, tz, cr, fl])
        total_trees += len(trees)

        header = [len(b) for b in ch["roofs"]] + [len(b) for b in ch["walls"]] + [
            len(ch["plinth"]),
            len(ch["windows"]) // 5,
            len(ch["doors"]) // 4,
            len(trees),
            len(ch["colliders"]) // 6,
            ch["bcount"],
            len(ch["col_edges"]),  # float count of footprint edge buffer (4 per edge)
        ]
        parts = ch["roofs"] + ch["walls"] + [ch["plinth"], ch["windows"], ch["doors"], tree_floats, ch["colliders"], ch["col_edges"]]
        body = np.concatenate([np.array(p, dtype=np.float32) for p in parts if len(p) > 0]) if any(len(p) > 0 for p in parts) else np.zeros(0, dtype=np.float32)

        bin_path = os.path.join(CHUNK_DIR, f"b_{cx}_{cz}.bin")
        with open(bin_path, "wb") as f:
            f.write(struct.pack(f"<{len(header)}I", *header))
            f.write(body.tobytes())

        kb = os.path.getsize(bin_path) / 1024.0
        total_kb += kb
        active_chunks.append({"cx": cx, "cz": cz, "hasGround": has_ground, "buildings": ch["bcount"], "trees": len(trees), "kb": round(kb, 1)})

    print(f"[citygml] exported {total_exported} surveyed buildings ({gwr_matched} joined to official BFS GWR!) + {len(station_canopies)} open canopies + {total_trees} trees in {len(active_chunks)} 500m chunks ({total_kb/1024:.2f} MB)")
    print(f"[roofs] {roof_stats['lids']} underground lids -> solid decks, {roof_stats['lids_flush']} flush lids left to the terrain ({roof_stats['lid_m2']:.0f} m2 no longer floating); "
          f"{roof_stats['open_roofs']} open roofs + {roof_stats['shelters']} attached shelters on {roof_stats['posts']} posts; "
          f"{roof_stats['parts']} multi-part buildings; {roof_stats['sites']} construction sites")
    print(f"[roofs] left as roof over underground buildings: {roof_stats['ug_high_m2']:.0f} m2 more than 2.5 m above ground (cantilevers), {roof_stats['ug_small_m2']:.0f} m2 in slivers < 25 m2; "
          f"{roof_stats['open_low']} wall-less roofs below 2 m skipped, {roof_stats['open_noposts']} open roof pieces without any post; {len(station_fronts)} station fronts")
    print(f"[windows] {roof_stats.get('tall', 0)} tall or long buildings glazed facade by facade ({roof_stats.get('tall_recs', 0)} records)")
    print(f"[colliders] exact building footprints: {fp_stats.get('walls', 0)} from drawn wall lines, {fp_stats.get('roof', 0)} from roof outline (walls not closed)")
    return active_chunks, monuments, station_canopies, station_fronts, heroes_out


def nearest_tangent_yaw(x, z, lines):
    """Find exact road or railway tangent yaw angle closest to (x, z) so stops align cleanly!"""
    best_d = 1e9
    best_yaw = 0.0
    for pts in lines:
        for i in range(len(pts) - 1):
            x0, z0 = pts[i][0], pts[i][-1]
            x1, z1 = pts[i + 1][0], pts[i + 1][-1]
            dx, dz = x1 - x0, z1 - z0
            l2 = dx * dx + dz * dz
            if l2 < 1.0:
                continue
            t = max(0.0, min(1.0, ((x - x0) * dx + (z - z0) * dz) / l2))
            px, pz = x0 + t * dx, z0 + t * dz
            d = math.hypot(x - px, z - pz)
            if d < best_d:
                best_d = d
                best_yaw = math.atan2(dx, dz)
    return round(best_yaw, 3)


def _norm_stop_name(name: str) -> str:
    s = unicodedata.normalize("NFKD", name)
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    s = s.replace("oberwil bei zug", "oberwil b zug").replace("oberwil b. zug", "oberwil b zug")
    return re.sub(r"[^a-z0-9]+", "", s)


def apply_tlm_stop_corrections(transit_stops, sample_h, rail_2d, major_roads_2d, misplaced=15.0):
    """
    Snap BAV stops that sit >15 m from their surveyed swissTLM3D TLM_HALTESTELLE position to the
    surveyed point, recomputing terrain height y and road/rail tangent yaw at the corrected location.
    """
    path = R.tlm_file("haltestelle")
    if os.environ.get("ZUGOPIA_NO_TLM_STOPS") or not os.path.exists(path):
        return 0
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    mode_map = {"Haltestelle Bus": "bus", "Haltestelle Bahn": "train", "Haltestelle Schiff": "ship"}
    funicular = {"schonegg", "zugerberg"}
    tlm = []
    for feat in data.get("features", []):
        a = feat.get("attrs", {})
        paths = feat.get("paths", [])
        if not paths or not paths[0]:
            continue
        e, n = paths[0][0][0], paths[0][0][1]
        x, z = lv95_to_local(e, n)
        mode = mode_map.get(a.get("OBJEKTART"), "other")
        nm = a.get("NAME", "")
        if mode == "train" and _norm_stop_name(nm) in funicular:
            mode = "funicular"
        tlm.append({"name": nm, "mode": mode, "x": round(x, 2), "z": round(z, 2),
                    "inWorld": MIN_X <= x <= MAX_X and MIN_Z <= z <= MAX_Z})

    def same_kind(a, b):
        rail = {"train", "funicular"}
        return a == b or (a in rail and b in rail)

    used = set()
    corrected = 0
    max_shift = 0.0
    for t in tlm:
        cands = [(i, s) for i, s in enumerate(transit_stops) if i not in used and same_kind(s["mode"], t["mode"])]
        hit = next(((i, s) for i, s in cands if _norm_stop_name(s["name"]) == _norm_stop_name(t["name"])), None)
        if hit is None and cands:
            i, s = min(cands, key=lambda c: math.hypot(c[1]["x"] - t["x"], c[1]["z"] - t["z"]))
            if math.hypot(s["x"] - t["x"], s["z"] - t["z"]) < 60.0:
                hit = (i, s)
        if hit is None:
            anyc = [(i, s) for i, s in enumerate(transit_stops) if i not in used]
            if anyc:
                i, s = min(anyc, key=lambda c: math.hypot(c[1]["x"] - t["x"], c[1]["z"] - t["z"]))
                if math.hypot(s["x"] - t["x"], s["z"] - t["z"]) < misplaced:
                    hit = (i, s)
        if hit is None:
            continue
        i, s = hit
        used.add(i)
        d = math.hypot(s["x"] - t["x"], s["z"] - t["z"])
        if d > misplaced and t["inWorld"]:
            tx, tz = t["x"], t["z"]
            s["x"] = tx
            s["z"] = tz
            s["y"] = round(above_lake(sample_h(tx, tz), 0.35), 2)
            if s["mode"] in ("train", "funicular"):
                s["yaw"] = nearest_tangent_yaw(tx, tz, rail_2d)
            elif s["mode"] == "ship":
                s["yaw"] = 0.0
            else:
                s["yaw"] = nearest_tangent_yaw(tx, tz, major_roads_2d)
            corrected += 1
            max_shift = max(max_shift, d)
    if corrected:
        print(f"[transit] applied {corrected} swissTLM3D TLM_HALTESTELLE stop corrections (>{misplaced:.0f} m, max shift {max_shift:.1f} m)")
    return corrected


def extract_aligned_transit_and_props(sample_h, carved_tracks, road_lines, ww_lines):
    rail_2d = [[(p[0], p[2]) for p in t["pts"]] for t in carved_tracks]
    major_roads_2d = [pts for cls, pts in road_lines if cls in ("primary", "secondary", "tertiary", "minor")]

    raw_stops = []
    if os.path.exists(R.BAV_FILE):
        with open(R.BAV_FILE, encoding="utf-8") as f:
            raw_stops = json.load(f)

    transit_stops = []
    for s in raw_stops:
        a = s.get("attributes", {})
        pts = s.get("geometry", {}).get("points", [])
        if not pts:
            continue
        e, n = float(pts[0][0]), float(pts[0][1])
        lx, lz = lv95_to_local(e, n)
        if not (MIN_X <= lx <= MAX_X and MIN_Z <= lz <= MAX_Z):
            continue
        ly = above_lake(sample_h(lx, lz), 0.35)
        m_de = a.get("verkehrsmittel_de", "")
        if m_de == "Zug":
            mode = "train"
            yaw = nearest_tangent_yaw(lx, lz, rail_2d)
        elif m_de == "Standseilbahn":
            mode = "funicular"
            yaw = nearest_tangent_yaw(lx, lz, rail_2d)
        elif m_de == "Schiff":
            mode = "ship"
            yaw = 0.0
        else:
            mode = "bus"
            yaw = nearest_tangent_yaw(lx, lz, major_roads_2d)
        transit_stops.append({
            "name": str(a.get("name") or a.get("label") or "Haltestelle"),
            "mode": mode,
            "op": str(a.get("tuabkuerzung") or ""),
            "x": round(lx, 1),
            "y": round(ly, 2),
            "z": round(lz, 1),
            "yaw": yaw,
        })

    apply_tlm_stop_corrections(transit_stops, sample_h, rail_2d, major_roads_2d)

    # A town's own street furniture register (Stadtmobiliar), where there is one
    sm = load_city_geojson("stadtmobiliar")
    fountains, benches, playgrounds, bins = [], [], [], []
    for feat in sm.get("features", []):
        geom = feat.get("geometry")
        if not geom or geom.get("type") != "Point":
            continue
        lon, lat = geom["coordinates"][:2]
        e, n = wgs84_to_lv95(lat, lon)
        lx, lz = lv95_to_local(e, n)
        if not (MIN_X <= lx <= MAX_X and MIN_Z <= lz <= MAX_Z):
            continue
        ly = sample_h(lx, lz)
        if LAKE_FLOOR < ly < 0.3:
            continue
        kat = feat.get("properties", {}).get("kategorie", "")
        pt = [round(lx, 1), round(ly, 2), round(lz, 1)]
        if "Brunnen" in kat:
            fountains.append(pt)
        elif "Sitzbaenke" in kat:
            benches.append(pt)
        elif "Spielplaetze" in kat:
            playgrounds.append(pt)
        elif "Abfall" in kat:
            bins.append(pt)

    # The Stadtmobiliar dataset has no bench orientation, so derive one from real surroundings:
    # lakeside benches face the water, all others sit parallel to the nearest road/footpath/trail facing it.
    # Benches with neither nearby are dropped rather than given an invented angle.
    # Runtime bench mesh: seat runs along local Z, backrest on local +X -> at yaw the back points to (cos, -sin).
    path_grid = SegmentGrid(cell=20.0)
    for _cls, pts in road_lines:
        path_grid.add_line(pts)
    for wpts in ww_lines:
        path_grid.add_line(wpts)

    raw_benches = benches
    benches = []
    n_lake = n_path = n_dropped = n_overlap = 0
    for (bx, by, bz) in raw_benches:
        yaw = None
        # Open water within 22 m: average the directions that hit the lake.
        wx = wz = 0.0
        for k in range(24):
            ang = k * (2.0 * math.pi / 24)
            ux, uz = math.sin(ang), math.cos(ang)
            for rad in (6.0, 10.0, 14.0, 18.0, 22.0):
                if sample_h(bx + ux * rad, bz + uz * rad) < 0.2:
                    wx += ux / rad
                    wz += uz / rad
                    break
        if math.hypot(wx, wz) > 0.05:
            # Back points away from the water.
            yaw = math.atan2(wz, -wx)
            n_lake += 1
        else:
            hit = path_grid.nearest(bx, bz, 18.0)
            if hit is not None:
                d, px, pz, tdx, tdz = hit
                yaw = math.atan2(tdx, tdz)
                if d > 0.3:
                    # Flip so the backrest is on the far side from the path.
                    if math.cos(yaw) * (bx - px) - math.sin(yaw) * (bz - pz) < 0.0:
                        yaw += math.pi
                n_path += 1
        if yaw is None:
            n_dropped += 1
            continue
        # Table groups / tight clusters: skip a point whose 2 m bench would intersect one already placed.
        if any(math.hypot(bx - ob[0], bz - ob[2]) < 2.1 for ob in benches):
            n_overlap += 1
            continue
        benches.append([bx, by, bz, round(math.atan2(math.sin(yaw), math.cos(yaw)), 3)])
    print(f"[props] benches oriented: lake-facing={n_lake}, path-aligned={n_path}, dropped (no reference)={n_dropped}, "
          f"skipped (overlapping cluster)={n_overlap}, kept={len(benches)}")

    # A town's own POIs & cafés, where there are any
    pj = load_city_geojson("pois")
    cafes, pois = [], []
    seen_venues = set()
    for feat in pj.get("features", []):
        geom = feat.get("geometry")
        if not geom or geom.get("type") != "Point":
            continue
        c0, c1 = geom["coordinates"][:2]
        e, n = (float(c0), float(c1)) if c0 > 1000000 else wgs84_to_lv95(float(c1), float(c0))
        lx, lz = lv95_to_local(e, n)
        if not (MIN_X <= lx <= MAX_X and MIN_Z <= lz <= MAX_Z):
            continue
        ly = sample_h(lx, lz)
        if LAKE_FLOOR < ly < 0.3:
            continue
        props = feat.get("properties", {})
        kat = str(props.get("kategorie") or "")
        title = str(props.get("name") or props.get("bildbeschreibungen_deutsch") or "").replace("Foto: ", "").replace("Foto:", "").strip()
        if title and "©" not in title and ":" not in title and len(title) <= 30:
            pois.append({"x": round(lx, 1), "y": round(ly, 2), "z": round(lz, 1), "name": title, "kat": kat})
        # The file has one feature per photo: keep each venue once. These are address markers only;
        # the terraces are placed by tlm_layers/bake_cafes.py.
        venue = props.get("poi_id") or (round(lx, 1), round(lz, 1))
        if kat in ("cafe", "restaurant", "bar") and venue not in seen_venues:
            seen_venues.add(venue)
            cafes.append([round(lx, 1), round(ly, 2), round(lz, 1)])

    # Road-edge vintage streetlamps spaced neatly every 36m along primary/secondary streets!
    streetlamps = []
    seen_lamp_cells = set()
    for cls, pts in road_lines:
        if cls not in ("primary", "secondary", "tertiary"):
            continue
        dense = resample_polyline(pts, spacing=36.0)
        for i in range(len(dense) - 1):
            x0, z0 = dense[i]
            x1, z1 = dense[i + 1]
            dx, dz = x1 - x0, z1 - z0
            l = math.hypot(dx, dz) + 1e-6
            nx, nz = -dz / l, dx / l
            lx = x0 + nx * 4.2
            lz = z0 + nz * 4.2
            if not (MIN_X + 20 <= lx <= MAX_X - 20 and MIN_Z + 20 <= lz <= MAX_Z - 20):
                continue
            cell = (int(lx // 24), int(lz // 24))
            if cell in seen_lamp_cells:
                continue
            ly = sample_h(lx, lz)
            if ly < 0.55:
                continue
            seen_lamp_cells.add(cell)
            streetlamps.append([round(lx, 1), round(ly, 2), round(lz, 1)])

    # Official swisstopo Wanderwege Yellow Swiss Trail Signposts ('Gelbe Wegweiser') & Alpine Pasture Split-Rail Fences!
    trail_signs = []
    seen_sign_cells = set()
    alpine_fences = []
    seen_fence_cells = set()

    # Hand-placed trailhead signposts beside mountain stations (regions.json 'handTrailSigns': x, z, yaw)
    for (sx, sz, syaw) in [tuple(float(v) for v in t) for t in R.CFG.get("handTrailSigns", [])]:
        sy = sample_h(sx, sz)
        trail_signs.append({"x": round(sx, 1), "y": round(sy, 2), "z": round(sz, 1), "yaw": syaw, "mountain": True})
        seen_sign_cells.add((int(sx // 60), int(sz // 60)))

    for wpts in ww_lines:
        if len(wpts) < 2:
            continue
        # Trail junction signposts at endpoints
        for idx_pt, idx_nb in ((0, 1), (-1, -2)):
            px, pz = wpts[idx_pt]
            nx_p, nz_p = wpts[idx_nb]
            if not (MIN_X + 25 <= px <= MAX_X - 25 and MIN_Z + 25 <= pz <= MAX_Z - 25):
                continue
            py = sample_h(px, pz)
            if py < 1.5:
                continue
            sc = (int(px // 85), int(pz // 85))
            if sc not in seen_sign_cells:
                seen_sign_cells.add(sc)
                yaw = round(math.atan2(nx_p - px, nz_p - pz), 2)
                trail_signs.append({"x": round(px, 1), "y": round(py, 2), "z": round(pz, 1), "yaw": yaw, "mountain": py > MOUNTAIN_Y - 5.0})

        # Rustic alpine split-rail timber fences bordering mountain Wanderwege above 530m a.s.l.!
        dense_w = resample_polyline(wpts, spacing=3.8)
        for i in range(0, len(dense_w) - 1):
            # Leave pleasing natural gaps so fences come in cozy 15-25m pasture runs!
            if (i // 6) % 3 != 0:
                continue
            x0, z0 = dense_w[i]
            x1, z1 = dense_w[i + 1]
            if not (MIN_X + 30 <= x0 <= MAX_X - 30 and MIN_Z + 30 <= z0 <= MAX_Z - 30):
                continue
            y0 = sample_h(x0, z0)
            if y0 < MOUNTAIN_Y + 10.0:
                continue
            dx, dz = x1 - x0, z1 - z0
            dl = math.hypot(dx, dz) + 1e-6
            nx_f, nz_f = -dz / dl, dx / dl
            fx = x0 + nx_f * 2.8
            fz = z0 + nz_f * 2.8
            fc = (int(round(fx / 3.2)), int(round(fz / 3.2)))
            if fc in seen_fence_cells:
                continue
            seen_fence_cells.add(fc)
            fy = sample_h(fx, fz)
            alpine_fences.append({"x": round(fx, 1), "y": round(fy, 2), "z": round(fz, 1), "yaw": round(math.atan2(dx, dz), 3)})

    # Zebra crossings are derived in tlm_layers/bake_ground_detail.py (tlm/roadmarks.json).
    print(
        f"[props] transit={len(transit_stops)} (aligned!), fountains={len(fountains)}, benches={len(benches)}, "
        f"playgrounds={len(playgrounds)}, cafes={len(cafes)}, road_lamps={len(streetlamps)}, "
        f"trail_signs={len(trail_signs)}, alpine_fences={len(alpine_fences)}"
    )
    return transit_stops, {
        "fountains": fountains,
        "benches": benches,
        "playgrounds": playgrounds,
        "bins": bins,
        "cafes": cafes,
        "pois": pois,
        "streetlamps": streetlamps,
        "trailSigns": trail_signs,
        "alpineFences": alpine_fences,
    }


def main():
    lake_level, rel, cols, rows, step = load_raw_4m_dem()
    R.set_lake_level(lake_level)
    rail_lines, road_lines, forest_polys, rivers_2d, road_bridges_2d, rail_tunnels_2d, road_tunnels_2d = extract_vt_features()

    # 1. CARVE smooth railway beds directly into the 4m DEM!
    raw_rel = rel.copy()
    rail_info = {}
    carved_tracks = carve_terrain_for_rails(rel, cols, rows, step, rail_lines, load_tlm_rail_heights(lake_level), info=rail_info)
    # 1b. swissTLM3D roads & streams: cut road cuttings/ramps and buried stream beds to their surveyed level
    tlm_roads = load_tlm_roads(lake_level)
    if tlm_roads:
        carve_terrain_for_roads(rel, raw_rel, cols, rows, step, tlm_roads, rail_info["d_surf"])
    tlm_streams = load_tlm_streams(lake_level)
    if tlm_streams:
        carve_stream_beds(rel, cols, rows, step, tlm_streams, tlm_roads, rail_info["d_surf"])
    settle_lake_level(rel, cols, rows, step)
    sample_h = make_sampler(rel, cols, rows, step)
    track_h = make_track_height(carved_tracks, sample_h)

    # Save finalized CARVED 4m heightmap (751 x 1126 Uint16 = ~1.65 MB, 2cm precision!)
    q = np.clip(np.round((rel + 10.0) * 50.0), 0, 65535).astype(np.uint16)
    hm_path = os.path.join(OUT_DIR, "terrain_height_4m.bin")
    q.tofile(hm_path)
    print(f"[dem] saved CARVED 4m heightmap -> {hm_path} ({os.path.getsize(hm_path)/1024:.1f} KB)")

    # 2. Extract exact stitched train & funicular animation splines directly on carved terrain!
    sbb_2d, fun_2d = select_animated_train_paths(carved_tracks)
    # Trains follow the rail level (not the terrain) so they stay on the deck across bridge spans.
    sbb_anim = [[round(x, 1), round(max(0.45, track_h(x, z)), 2), round(z, 1)] for x, z in resample_polyline(sbb_2d, 10.0)] if len(sbb_2d) >= 2 else []
    fun_anim = [[round(x, 1), round(max(0.45, track_h(x, z)), 2), round(z, 1)] for x, z in resample_polyline(fun_2d, 10.0)] if len(fun_2d) >= 2 else []

    render_tracks = split_tracks_at_spans(dedupe_render_tracks(carved_tracks, [sbb_2d, fun_2d]))

    rivers_3d, river_widths, river_names = build_rivers(tlm_streams, sample_h, rivers_2d)
    bank_walls = load_tlm_bank_works(lake_level) if tlm_streams else []

    if tlm_roads:
        road_bridges_3d, _ = build_tlm_road_bridges(tlm_roads, sample_h, road_bridges_2d)
    else:
        road_bridges_3d = [vt_bridge_deck(kind, resample_polyline(p, 6.0), sample_h) for kind, p in road_bridges_2d_filter(road_bridges_2d)]
    tunnel_portals, _ = build_tlm_tunnel_portals(tlm_roads, load_tlm_rail_tunnels(lake_level), sample_h, carved_tracks,
                                                 road_bridges_3d, rail_tunnels_2d, road_tunnels_2d)
    ww_lines = load_wanderwege_lines()

    # 3. Bake 100% Amtliche Vermessung 512x512 ground surface maps + swisstopo Wanderwege per 500m chunk!
    av_forest_polys, blocked_grid = bake_av_ground_maps(rel, cols, rows, step, road_lines, forest_polys, ww_lines)

    # 4. Collect trees (Baumkataster + true AV Zugerberg forests + Wytweide spruce clusters) & parse CityGML!
    trees_by_chunk = collect_trees(sample_h, forest_polys, av_forest_polys, blocked_grid, cols, rows, step)
    # Extra single trees from swissTLM3D TLM_EINZELBAUM, sized from the swissSURFACE3D canopy model,
    # deduplicated against the trees above and capped per chunk (see tlm_layers/extra_trees.py).
    if not os.environ.get("ZUGOPIA_NO_TLM_TREES"):
        from tlm_layers.extra_trees import add_extra_trees
        add_extra_trees(trees_by_chunk, sample_h)
    # AV structures are baked first so their wall outlines can go into the chunk collider buffers
    wall_colliders = []
    build_av_structures(sample_h, wall_colliders, road_bridges=road_bridges_3d,
                        rail_bridges=[t["pts"] for t in render_tracks if t["bridge"]])
    active_chunks, monuments, station_canopies, station_fronts, heroes = parse_citygml_chunks(
        lake_level, sample_h, trees_by_chunk, wall_colliders, no_post_lines=[tr["pts"] for tr in carved_tracks],
        street_lines=([r["pts"] for r in tlm_roads if r["level"] == "surface" and not r["foot"] and r["w"] >= 4.0]
                      if tlm_roads else [pts for cls, pts in road_lines if cls not in ("path", "track")]))

    # 5. Extract road/rail-aligned BAV transit stops, Wanderwege signposts/fences & real Zug Stadtmobiliar + 3D AV Einzelobjekte!
    transit_stops, props = extract_aligned_transit_and_props(sample_h, carved_tracks, road_lines, ww_lines)
    bus_routes, ship_route = select_bus_and_ship_routes(sample_h, road_lines, transit_stops)

    manifest = {
        "meta": {
            "id": R.ID,
            "name": f"{R.TITLE} — 3D Diorama",
            "originLV95": [ORIGIN_E, ORIGIN_N],
            "bounds": {"minX": MIN_X, "maxX": MAX_X, "minZ": MIN_Z, "maxZ": MAX_Z},
            "chunkSize": CHUNK_SIZE,
            "lakeLevel": round(lake_level, 2),
            # null on a map without a lake: the game then draws no lake surface, boat or ship
            "lake": R.LAKE["label"] if R.LAKE else None,
            "lakeFloor": LAKE_FLOOR if HAS_LOWLAND else None,
            # local y of the mountain line (alpine gravel, sub-alpine trees), null on a lowland map
            "mountainY": round(MOUNTAIN_Y, 2) if math.isfinite(MOUNTAIN_Y) else None,
            "heightmap": {"cols": cols, "rows": rows, "step": step, "offset": -10.0, "scale": 50.0},
        },
        "chunks": active_chunks,
        "zytturm": monuments.get("zytturm"),
        "burgZug": monuments.get("burgZug"),
        "stOswald": monuments.get("stOswald"),
        "stationCanopies": station_canopies,
        "stationFronts": station_fronts,
        "heroes": heroes,
        "roadBridges": road_bridges_3d,
        "tunnelPortals": tunnel_portals,
        "transitStops": transit_stops,
        "railTracks": render_tracks,
        "sbbTrainPath": sbb_anim,
        "zbbFunicularPath": fun_anim,
        "busRoutes": bus_routes,
        "shipRoute": ship_route,
        "rivers": rivers_3d,
        "riverWidths": river_widths,
        "riverNames": river_names,
        "streamBankWalls": bank_walls,
        "props": props,
    }

    out_manifest = os.path.join(OUT_DIR, "world_manifest.json")
    with open(out_manifest, "w", encoding="utf-8") as f:
        json.dump(manifest, f, separators=(",", ":"))
    print(f"\n[DONE] Wrote {out_manifest} ({os.path.getsize(out_manifest)/1024:.1f} KB)")


if __name__ == "__main__":
    main()
