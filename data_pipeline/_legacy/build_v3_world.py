import os
import glob
import json
import math
import struct
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter
import mapbox_vector_tile
from shapely.geometry import Polygon, Point

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "app", "public", "data", "v3")
CHUNK_DIR = os.path.join(OUT_DIR, "chunks")
os.makedirs(CHUNK_DIR, exist_ok=True)

# 6 km x 8 km region: Full Zug + Full Baar + Top of Zugerberg + Lake Zug
E_MIN, E_MAX = 2679000.0, 2685000.0
N_MIN, N_MAX = 1221000.0, 1229000.0
ORIGIN_E = 2682000.0
ORIGIN_N = 1225000.0
MIN_X, MAX_X = E_MIN - ORIGIN_E, E_MAX - ORIGIN_E  # -3000 .. +3000
MIN_Z, MAX_Z = -(N_MAX - ORIGIN_N), -(N_MIN - ORIGIN_N)  # -4000 .. +4000
CHUNK_SIZE = 1000.0

CX_RANGE = range(-3, 3)  # -3..+2 (6 cols)
CZ_RANGE = range(-4, 4)  # -4..+3 (8 rows)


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
    if cx < -3 or cx > 2 or cz < -4 or cz > 3:
        return None
    return (cx, cz)


def build_global_heightmap():
    """Stitch all 48 swissALTI3D 2m tiles into a crisp 10m (601x801) heightmap."""
    alti_dir = os.path.join(RAW_DIR, "swissalti3d")
    step = 10.0
    cols = int(round((E_MAX - E_MIN) / step)) + 1  # 601
    rows = int(round((N_MAX - N_MIN) / step)) + 1  # 801
    # Row 0 = North (N_MAX, z = -4000), Row rows-1 = South (N_MIN, z = +4000)
    grid = np.zeros((rows, cols), dtype=np.float64)
    counts = np.zeros((rows, cols), dtype=np.int32)

    xyz_files = sorted(glob.glob(os.path.join(alti_dir, "*.xyz")))
    print(f"[dem] stitching {len(xyz_files)} swissALTI3D 2m tiles into {cols}x{rows} (10m) grid...")
    for path in xyz_files:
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
    grid[filled] /= counts[filled]
    grid[~filled] = 413.72
    grid = gaussian_filter(grid.astype(np.float32), sigma=0.6)

    # Detect exact Lake Zug surface elevation from southwest lake quadrant
    lake_samples = grid[420:760, 0:140]
    lake_level = float(np.percentile(lake_samples, 10))
    rel = grid - lake_level
    print(f"[dem] Lake Zug level={lake_level:.2f}m | rel min={rel.min():.2f}m | Zugerberg max=+{rel.max():.1f}m ({lake_level+rel.max():.1f}m a.s.l.)")

    # Quantize to Uint16: val = clamp(round((rel + 10.0) * 50.0), 0, 65535) -> 0.02m precision up to +1300m!
    q = np.clip(np.round((rel + 10.0) * 50.0), 0, 65535).astype(np.uint16)
    out_bin = os.path.join(OUT_DIR, "terrain_height_10m.bin")
    q.tofile(out_bin)
    print(f"[dem] saved {out_bin} ({os.path.getsize(out_bin)/1024:.1f} KB)")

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

    return lake_level, rel, cols, rows, step, sample_h


class SwissImageSampler:
    def __init__(self):
        self.tiles = {}
        img_dir = os.path.join(RAW_DIR, "swissimage")
        for path in glob.glob(os.path.join(img_dir, "swissimage_*_2m.tif")):
            parts = os.path.basename(path).split("_")
            te, tn = int(parts[1]), int(parts[2])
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
        if g > r * 1.04 and g > b * 1.06 and lum > 50:
            return 4  # green eco-roof
        return 3  # modern flat concrete/gravel
    redness = r - max(g, b)
    warmth = r - b
    if redness > 10 or (warmth > 18 and r > 85):
        return 0 if lum > 110 else 1
    if b > r * 1.04 and lum > 65:
        return 5  # copper / zinc metal
    if is_historic_core and warmth > 8:
        return 1
    if lum < 96:
        return 2  # dark charcoal/slate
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
    vx = ny * uz - nz * uy
    vy = nz * ux - nx * uz
    vz = nx * uy - ny * ux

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


def process_vector_tiles_and_ground(rel_heights, sample_h):
    """
    1. Extract ALL SBB railway tracks, Zugerbergbahn funicular tracks, and Lorze river polylines.
    2. Collect real trees across Baar & Zugerberg (landcover_pt + scattered forest conifers).
    3. Bake crisp 512x512 ground surface maps (chunks/t_{cx}_{cz}.png) for EVERY 1km chunk!
    """
    vt_files = sorted(glob.glob(os.path.join(RAW_DIR, "vt_z14", "*.pbf")))
    print(f"[vt] decoding {len(vt_files)} swisstopo Base Vector Tiles (roads, rails, forests, rivers)...")

    rail_tracks = []
    rivers = []
    # Store vector features for rasterizing per-chunk 512x512 ground maps
    roads_by_chunk = {(cx, cz): [] for cx in CX_RANGE for cz in CZ_RANGE}
    pave_polys_by_chunk = {(cx, cz): [] for cx in CX_RANGE for cz in CZ_RANGE}
    forest_polys_by_chunk = {(cx, cz): [] for cx in CX_RANGE for cz in CZ_RANGE}
    grass_polys_by_chunk = {(cx, cz): [] for cx in CX_RANGE for cz in CZ_RANGE}
    trees_by_chunk = {(cx, cz): [] for cx in CX_RANGE for cz in CZ_RANGE}

    def add_to_touching_chunks(pts, target_dict, item):
        xs = [p[0] for p in pts]
        zs = [p[1] for p in pts]
        c0 = max(-3, int(math.floor(min(xs) / CHUNK_SIZE)))
        c1 = min(2, int(math.floor(max(xs) / CHUNK_SIZE)))
        r0 = max(-4, int(math.floor(min(zs) / CHUNK_SIZE)))
        r1 = min(3, int(math.floor(max(zs) / CHUNK_SIZE)))
        for cx in range(c0, c1 + 1):
            for cz in range(r0, r1 + 1):
                target_dict[(cx, cz)].append(item)

    rng = np.random.default_rng(2026)

    for pbf_path in vt_files:
        parts = os.path.basename(pbf_path).replace(".pbf", "").split("_")
        z_t, x_t, y_t = int(parts[1]), int(parts[2]), int(parts[3])
        with open(pbf_path, "rb") as f:
            tile = mapbox_vector_tile.decode(f.read())

        def conv(px, py, ext):
            lat, lon = tile_xy_to_wgs84(z_t, x_t, y_t, px, py, ext)
            e, n = wgs84_to_lv95(lat, lon)
            return lv95_to_local(e, n)

        # 1. Transportation: roads, footpaths, SBB railways, Zugerbergbahn funicular!
        if "transportation" in tile:
            ext = tile["transportation"].get("extent", 4096)
            for feat in tile["transportation"]["features"]:
                geom = feat["geometry"]
                pr = feat["properties"]
                cls = pr.get("class", "")
                sub = pr.get("subclass", "")
                brunnel = pr.get("brunnel", "")
                if brunnel == "tunnel":
                    continue  # skip underground tunnels!

                lines = [geom["coordinates"]] if geom["type"] == "LineString" else (geom["coordinates"] if geom["type"] == "MultiLineString" else [])
                for coords in lines:
                    pts = [conv(p[0], p[1], ext) for p in coords]
                    if len(pts) < 2:
                        continue
                    # Quick bounds filter
                    if max(p[0] for p in pts) < MIN_X or min(p[0] for p in pts) > MAX_X:
                        continue
                    if max(p[1] for p in pts) < MIN_Z or min(p[1] for p in pts) > MAX_Z:
                        continue

                    if cls == "rail":
                        # Subdivide every 12m & attach terrain heights for smooth 3D railway tracks!
                        dense = []
                        for i in range(len(pts) - 1):
                            x0, z0 = pts[i]; x1, z1 = pts[i + 1]
                            seg = math.hypot(x1 - x0, z1 - z0)
                            steps = max(1, int(math.ceil(seg / 12.0)))
                            for s in range(steps):
                                t = s / steps
                                px_c = x0 + (x1 - x0) * t
                                pz_c = z0 + (z1 - z0) * t
                                if MIN_X <= px_c <= MAX_X and MIN_Z <= pz_c <= MAX_Z:
                                    py_c = max(0.4, sample_h(px_c, pz_c))
                                    dense.append([round(px_c, 1), round(py_c, 2), round(pz_c, 1)])
                        x1, z1 = pts[-1]
                        if MIN_X <= x1 <= MAX_X and MIN_Z <= z1 <= MAX_Z:
                            dense.append([round(x1, 1), round(max(0.4, sample_h(x1, z1)), 2), round(z1, 1)])
                        if len(dense) >= 2:
                            rail_tracks.append({
                                "kind": "funicular" if sub == "funicular" else "rail",
                                "bridge": (brunnel == "bridge"),
                                "pts": dense,
                            })
                        add_to_touching_chunks(pts, roads_by_chunk, ("rail", pts))
                    elif cls in ("motorway", "primary", "secondary", "tertiary", "minor", "service", "footway", "path", "track", "pedestrian"):
                        add_to_touching_chunks(pts, roads_by_chunk, (cls, pts))

        # 2. Landuse (urban paved zones) & Landcover (forests, parks, grass)
        if "landuse" in tile:
            ext = tile["landuse"].get("extent", 4096)
            for feat in tile["landuse"]["features"]:
                geom = feat["geometry"]
                cls = feat["properties"].get("class", "")
                if cls not in ("commercial", "industrial", "retail", "railway", "residential"):
                    continue
                polys = [geom["coordinates"][0]] if geom["type"] == "Polygon" else ([p[0] for p in geom["coordinates"]] if geom["type"] == "MultiPolygon" else [])
                for ring in polys:
                    pts = [conv(p[0], p[1], ext) for p in ring]
                    if len(pts) < 4:
                        continue
                    if max(p[0] for p in pts) < MIN_X or min(p[0] for p in pts) > MAX_X or max(p[1] for p in pts) < MIN_Z or min(p[1] for p in pts) > MAX_Z:
                        continue
                    if cls in ("commercial", "industrial", "retail", "railway"):
                        add_to_touching_chunks(pts, pave_polys_by_chunk, pts)

        if "landcover" in tile:
            ext = tile["landcover"].get("extent", 4096)
            for feat in tile["landcover"]["features"]:
                geom = feat["geometry"]
                cls = feat["properties"].get("class", "")
                polys = [geom["coordinates"][0]] if geom["type"] == "Polygon" else ([p[0] for p in geom["coordinates"]] if geom["type"] == "MultiPolygon" else [])
                for ring in polys:
                    pts = [conv(p[0], p[1], ext) for p in ring]
                    if len(pts) < 4:
                        continue
                    if max(p[0] for p in pts) < MIN_X or min(p[0] for p in pts) > MAX_X or max(p[1] for p in pts) < MIN_Z or min(p[1] for p in pts) > MAX_Z:
                        continue
                    if cls == "wood":
                        add_to_touching_chunks(pts, forest_polys_by_chunk, pts)
                        # Scatter cozy Swiss alpine conifers & broadleaf trees inside Zugerberg & Baar forests!
                        pg = Polygon(pts)
                        if pg.is_valid and pg.area > 300:
                            minx, minz, maxx, maxz = pg.bounds
                            # ~1 tree per 420 m² (lush & performant!)
                            n_trees = min(90, int(pg.area / 420.0))
                            for _ in range(n_trees):
                                tx = float(rng.uniform(minx, maxx))
                                tz = float(rng.uniform(minz, maxz))
                                ck = chunk_of(tx, tz)
                                if ck is None:
                                    continue
                                if pg.contains(Point(tx, tz)):
                                    ty = sample_h(tx, tz)
                                    if ty > 0.5:
                                        # Higher elevation (Zugerberg!) = more alpine conifers!
                                        is_conifer = 1.0 if (ty > 80.0 or rng.random() < 0.62) else 0.0
                                        crown = float(rng.uniform(5.5, 10.5))
                                        trees_by_chunk[ck].append((tx, ty, tz, crown, is_conifer))
                    elif cls in ("grass", "park"):
                        add_to_touching_chunks(pts, grass_polys_by_chunk, pts)

        # 3. Individual vector-tile trees across Baar & Zugerberg (non-Zug-city areas)
        if "landcover_pt" in tile:
            ext = tile["landcover_pt"].get("extent", 4096)
            for feat in tile["landcover_pt"]["features"]:
                if feat["geometry"]["type"] != "Point":
                    continue
                lx, lz = conv(feat["geometry"]["coordinates"][0], feat["geometry"]["coordinates"][1], ext)
                ck = chunk_of(lx, lz)
                if ck is None:
                    continue
                # Skip dense central Zug where we have exact Baumkataster Stadt Zug
                if -1200 <= lx <= 500 and -800 <= lz <= 1200:
                    continue
                ly = sample_h(lx, lz)
                if ly > 0.4:
                    trees_by_chunk[ck].append((lx, ly, lz, 6.8, 1.0 if ly > 120 else 0.0))

        # 4. Waterways: Lorze river & major streams!
        if "waterway" in tile:
            ext = tile["waterway"].get("extent", 4096)
            for feat in tile["waterway"]["features"]:
                cls = feat["properties"].get("class", "")
                if cls != "river":
                    continue
                geom = feat["geometry"]
                lines = [geom["coordinates"]] if geom["type"] == "LineString" else (geom["coordinates"] if geom["type"] == "MultiLineString" else [])
                for coords in lines:
                    pts = [conv(p[0], p[1], ext) for p in coords]
                    if len(pts) < 2:
                        continue
                    if max(p[0] for p in pts) < MIN_X or min(p[0] for p in pts) > MAX_X or max(p[1] for p in pts) < MIN_Z or min(p[1] for p in pts) > MAX_Z:
                        continue
                    dense = []
                    for p in pts:
                        if MIN_X <= p[0] <= MAX_X and MIN_Z <= p[1] <= MAX_Z:
                            dense.append([round(p[0], 1), round(max(0.25, sample_h(p[0], p[1])), 2), round(p[1], 1)])
                    if len(dense) >= 2:
                        rivers.append(dense)

    # Add ALL 8,523 real Baumkataster Stadt Zug trees!
    with open(os.path.join(RAW_DIR, "baumkataster_zug.geojson"), encoding="utf-8") as f:
        bj = json.load(f)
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
        if ly < 0.25:
            continue
        props = feat.get("properties", {})
        typ = str(props.get("typ") or "Laubbaum")
        sp = str(props.get("pflanzennamedeutsch") or "").lower()
        try:
            crown = float(props.get("kronendurchmesser") or 6.0)
        except (TypeError, ValueError):
            crown = 6.0
        crown = max(3.5, min(crown, 13.0))
        if "Nadel" in typ:
            flag = 1.0
        elif "kirsch" in sp or "prunus" in sp or "apfel" in sp or (baum_cnt % 18 == 0):
            flag = 2.0  # spring blossom!
        else:
            flag = 0.0
        trees_by_chunk[ck].append((lx, ly, lz, crown, flag))
        baum_cnt += 1

    print(f"[vt] rail_tracks={len(rail_tracks)}, rivers={len(rivers)}, baumkataster_trees={baum_cnt}")

    # Load Amtliche Vermessung polygons (central Zug) to overlay razor-sharp cadastral detail where available!
    av_polys = []
    av_dir = os.path.join(RAW_DIR, "av_lcsf")
    for gml_path in sorted(glob.glob(os.path.join(av_dir, "lcsf_q*.gml"))):
        tree = ET.parse(gml_path)
        for elem in tree.getroot().iter():
            if elem.tag.split("}")[-1] != "LCSF":
                continue
            art = ""
            for c in elem:
                if c.tag.split("}")[-1] == "Art" and c.text:
                    art = c.text.strip()
                    break
            for ext_el in elem.iter("{http://www.opengis.net/gml}exterior"):
                for pl in ext_el.iter("{http://www.opengis.net/gml}posList"):
                    if not pl.text:
                        continue
                    nums = [float(v) for v in pl.text.split()]
                    if len(nums) >= 6:
                        pts = [lv95_to_local(nums[k], nums[k + 1]) for k in range(0, len(nums) - 1, 2)]
                        av_polys.append((art, pts))

    # Bake 512x512 ground texture per 1km chunk!
    print("[ground] baking 512x512 ground surface maps for all 48 chunks...")
    SIZE = 512
    for cx in CX_RANGE:
        for cz in CZ_RANGE:
            x0, z0 = cx * CHUNK_SIZE, cz * CHUNK_SIZE
            # Slice height subgrid (101x101 from 10m rel_heights)
            col0 = int((x0 - MIN_X) / 10.0)
            row0 = int((z0 - MIN_Z) / 10.0)
            sub_h = rel_heights[row0:row0 + 101, col0:col0 + 101]
            # Skip pure lake chunks (all heights <= 0.15m)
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

            # 1. Urban paved zones (commercial/industrial/railway)
            for pts in pave_polys_by_chunk[(cx, cz)]:
                p2 = [to_px(p[0], p[1]) for p in pts]
                d_pave.polygon(p2, fill=215)
                d_grass.polygon(p2, fill=40)

            # 2. Forests (Zugerberg, Baar woods!)
            for pts in forest_polys_by_chunk[(cx, cz)]:
                p2 = [to_px(p[0], p[1]) for p in pts]
                d_forest.polygon(p2, fill=235)
                d_grass.polygon(p2, fill=20)

            # 3. Parks / Grass
            for pts in grass_polys_by_chunk[(cx, cz)]:
                p2 = [to_px(p[0], p[1]) for p in pts]
                d_grass.polygon(p2, fill=255)
                d_pave.polygon(p2, fill=0)

            # 4. Vector Tile Roads & Footpaths
            width_map = {
                "motorway": 9, "primary": 7, "secondary": 6, "tertiary": 5,
                "minor": 4, "service": 3, "pedestrian": 4, "footway": 2, "path": 2, "track": 2, "rail": 5
            }
            for cls, pts in roads_by_chunk[(cx, cz)]:
                p2 = [to_px(p[0], p[1]) for p in pts]
                w_px = width_map.get(cls, 3)
                if cls in ("footway", "path", "pedestrian", "track"):
                    d_pave.line(p2, fill=235, width=w_px)
                    d_grass.line(p2, fill=0, width=w_px)
                elif cls == "rail":
                    d_forest.line(p2, fill=200, width=w_px)
                    d_grass.line(p2, fill=0, width=w_px)
                else:
                    # Road + sidewalk apron!
                    d_pave.line(p2, fill=230, width=w_px + 3)
                    d_road.line(p2, fill=255, width=w_px)
                    d_grass.line(p2, fill=0, width=w_px + 3)

            # 5. Overlay centimeter-accurate Amtliche Vermessung polygons on central Zug!
            if cx in (-1, 0) and cz in (-1, 0, 1):
                for art, pts in av_polys:
                    # Quick chunk overlap check
                    if max(p[0] for p in pts) < x0 or min(p[0] for p in pts) > x0 + CHUNK_SIZE:
                        continue
                    if max(p[1] for p in pts) < z0 or min(p[1] for p in pts) > z0 + CHUNK_SIZE:
                        continue
                    p2 = [to_px(p[0], p[1]) for p in pts]
                    if len(p2) < 3:
                        continue
                    if art in ("Strasse_Weg", "Bahn"):
                        d_road.polygon(p2, fill=255)
                        d_grass.polygon(p2, fill=0)
                        d_pave.polygon(p2, fill=0)
                    elif art in ("Trottoir", "uebrige_befestigte", "Verkehrsinsel", "Gebaeude"):
                        d_pave.polygon(p2, fill=255)
                        d_grass.polygon(p2, fill=0)
                        d_road.polygon(p2, fill=0)
                    elif art in ("Gartenanlage", "uebrige_humusierte", "Acker_Wiese_Weide"):
                        d_grass.polygon(p2, fill=255)
                        d_pave.polygon(p2, fill=0)
                        d_road.polygon(p2, fill=0)
                    elif "Wald" in art:
                        d_forest.polygon(p2, fill=240)
                        d_grass.polygon(p2, fill=0)

            r_arr = gaussian_filter(np.array(img_road, dtype=np.float32) / 255.0, sigma=0.7)
            g_arr = gaussian_filter(np.array(img_grass, dtype=np.float32) / 255.0, sigma=0.7)
            b_arr = gaussian_filter(np.array(img_pave, dtype=np.float32) / 255.0, sigma=0.7)
            f_arr = gaussian_filter(np.array(img_forest, dtype=np.float32) / 255.0, sigma=0.9)

            steep = np.clip((slope - 0.36) / 0.32, 0.0, 1.0)
            f_arr = np.maximum(f_arr, steep * 0.85)

            w_f = np.clip(f_arr * (1.0 - r_arr) * (1.0 - b_arr * 0.7), 0.0, 0.95)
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

    return rail_tracks, rivers, trees_by_chunk


def parse_all_citygml_to_chunks(lake_level: float, img_sampler: SwissImageSampler, sample_h, trees_by_chunk):
    """Stream-parse all 7 2025 CityGML sheets into compact zero-copy binary chunks b_{cx}_{cz}.bin!"""
    gml_files = sorted(glob.glob(os.path.join(RAW_DIR, "citygml", "*.gml")))
    print(f"[citygml] stream-parsing {len(gml_files)} sheets across 48 km² (Zug + Baar + Zugerberg)...")

    # Zytturm exact LV95 coord
    zyt_local = lv95_to_local(2681620.0, 1224465.0)
    zytturm_info = None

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
                "bcount": 0,
            }

    seen_ids = set()
    total_exported = 0

    for gml_path in gml_files:
        sheet_cnt = 0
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

            for child in elem:
                ctag = child.tag.split("}")[-1]
                if ctag == "stringAttribute" and child.attrib.get("name") == "OBJEKTART":
                    val = child.find("{http://www.opengis.net/citygml/generics/2.0}value")
                    if val is not None and val.text:
                        obj_art = val.text.strip()
                elif ctag == "boundedBy":
                    for surf in child:
                        stag = surf.tag.split("}")[-1]
                        if stag not in ("RoofSurface", "WallSurface"):
                            continue
                        for ext in surf.iter("{http://www.opengis.net/gml}exterior"):
                            for pl in ext.iter("{http://www.opengis.net/gml}posList"):
                                if not pl.text:
                                    continue
                                nums = [float(v) for v in pl.text.split()]
                                if len(nums) < 9:
                                    continue
                                ring = [(nums[k], nums[k + 1], nums[k + 2]) for k in range(0, len(nums) - 2, 3)]
                                if stag == "RoofSurface":
                                    roof_rings.append(ring)
                                else:
                                    wall_rings.append(ring)
            elem.clear()

            if not roof_rings:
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
            if min_elev - lake_level < -1.0:
                continue

            # Keep bespoke Zytturm clock tower
            if math.hypot(lx - zyt_local[0], lz - zyt_local[1]) < 18.0 and total_h > 25.0:
                zytturm_info = {
                    "cx": round(lx, 2),
                    "cz": round(lz, 2),
                    "baseY": round(min_elev - lake_level, 2),
                    "h": round(total_h, 2),
                }
                chunks[ck]["colliders"].extend([lx, lz, span_x * 0.5 + 0.6, span_z * 0.5 + 0.6, 1.0, 0.0])
                continue

            ch = chunks[ck]
            ch["bcount"] += 1
            total_exported += 1
            sheet_cnt += 1

            # Sample real swissIMAGE aerial roof color
            roof_rgb = img_sampler.sample_rgb(cx_e, cx_n)
            is_flat = roof_rise < 1.05
            # Zug Altstadt historic core in new ORIGIN_E=2682000, ORIGIN_N=1225000:
            # Zytturm is at (-380, +535); Baar Zentrum is at (+240, -2740)
            in_altstadt = (-500 <= lx <= -220 and 380 <= lz <= 720)
            is_modern = is_flat or (span_x * span_z > 450 and not in_altstadt)

            roof_mat = classify_roof_material(roof_rgb, is_flat, in_altstadt)
            if "Kirche" in obj_art or "Kapelle" in obj_art or "Turm" in obj_art:
                wall_mat = 4
                win_style = 1
            elif is_modern:
                wall_mat = 6 if (total_exported % 2 == 0) else 7
                win_style = 2
            elif in_altstadt:
                wall_mat = total_exported % 4
                win_style = 0
            else:
                wall_mat = 4 if (total_exported % 3 == 0) else (5 if total_exported % 3 == 1 else 0)
                win_style = 1

            def to_l3(p):
                x, z = lv95_to_local(p[0], p[1])
                return (x, p[2] - lake_level, z)

            rb = ch["roofs"][roof_mat]
            for ring in roof_rings:
                lpts = [to_l3(p) for p in ring]
                for a, b, c in triangulate_3d_ring(lpts):
                    rb.extend([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]])

            wb = ch["walls"][wall_mat]
            plinth = ch["plinth"]
            placed_door = False
            win_budget = 18  # keep window instancing super crisp & fast even across 10,000+ buildings!
            win_used = 0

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

                if edge_len > 1.5:
                    sb = w_min_y - 2.6
                    st = w_min_y + 0.35
                    plinth.extend([
                        p_start[0], sb, p_start[2],
                        p_end[0], sb, p_end[2],
                        p_end[0], st, p_end[2],
                        p_start[0], sb, p_start[2],
                        p_end[0], st, p_end[2],
                        p_start[0], st, p_start[2],
                    ])

                if win_used < win_budget and edge_len >= 4.2 and w_h >= 3.2:
                    dx = (p_end[0] - p_start[0]) / edge_len
                    dz = (p_end[2] - p_start[2]) / edge_len
                    nx, nz = dz, -dx
                    mid_x = 0.5 * (p_start[0] + p_end[0])
                    mid_z = 0.5 * (p_start[2] + p_end[2])
                    if (mid_x - lx) * nx + (mid_z - lz) * nz < 0:
                        nx, nz = -nx, -nz
                    yaw = math.atan2(nx, nz)

                    spacing = 4.2 if win_style == 2 else 3.5
                    cols = min(4, max(1, int((edge_len - 1.5) / spacing)))
                    floor_h = 3.3 if win_style == 2 else 3.0
                    local_gnd = sample_h(mid_x + nx * 0.5, mid_z + nz * 0.5)
                    base_wy = max(w_min_y, local_gnd) + 1.9
                    floors = min(4, max(1, int((w_max_y - 1.1 - base_wy) / floor_h) + 1))

                    for ci in range(cols):
                        if win_used >= win_budget:
                            break
                        t = (ci + 1) / (cols + 1)
                        wx = p_start[0] + (p_end[0] - p_start[0]) * t + nx * 0.14
                        wz = p_start[2] + (p_end[2] - p_start[2]) * t + nz * 0.14
                        for fl in range(floors):
                            wy = base_wy + fl * floor_h
                            if wy > w_max_y - 0.95:
                                continue
                            if fl == 0 and not placed_door and ci == cols // 2 and win_style != 2:
                                placed_door = True
                                ch["doors"].extend([wx, max(w_min_y, local_gnd) + 1.15, wz, yaw])
                                continue
                            ch["windows"].extend([wx, wy, wz, yaw, float(win_style)])
                            win_used += 1

            # Fast axis-aligned collider box (super lightweight O(1) per-chunk collision!)
            ch["colliders"].extend([lx, lz, span_x * 0.46 + 0.5, span_z * 0.46 + 0.5, 1.0, 0.0])

        print(f"  parsed {os.path.basename(gml_path)} -> +{sheet_cnt} buildings (total {total_exported})")

    # Write compact zero-copy binary chunk files b_{cx}_{cz}.bin!
    active_chunks = []
    total_bin_kb = 0.0
    total_trees = 0

    for (cx, cz), ch in chunks.items():
        trees = trees_by_chunk[(cx, cz)]
        has_ground = os.path.exists(os.path.join(CHUNK_DIR, f"t_{cx}_{cz}.png"))
        if not has_ground and ch["bcount"] == 0 and len(trees) == 0:
            continue

        # Flatten trees to Float32 list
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
            0,
        ]
        body_parts = (
            ch["roofs"]
            + ch["walls"]
            + [ch["plinth"], ch["windows"], ch["doors"], tree_floats, ch["colliders"]]
        )
        body = np.concatenate([np.array(p, dtype=np.float32) for p in body_parts if len(p) > 0]) if any(len(p) > 0 for p in body_parts) else np.zeros(0, dtype=np.float32)

        bin_path = os.path.join(CHUNK_DIR, f"b_{cx}_{cz}.bin")
        with open(bin_path, "wb") as f:
            f.write(struct.pack(f"<{len(header)}I", *header))
            f.write(body.tobytes())

        sz_kb = os.path.getsize(bin_path) / 1024.0
        total_bin_kb += sz_kb
        active_chunks.append({
            "cx": cx,
            "cz": cz,
            "hasGround": has_ground,
            "buildings": ch["bcount"],
            "trees": len(trees),
            "kb": round(sz_kb, 1),
        })

    print(f"[citygml] SUCCESS: {total_exported} EXACT 3D buildings + {total_trees} trees packed into {len(active_chunks)} binary chunks ({total_bin_kb/1024:.2f} MB total)")
    return active_chunks, zytturm_info


def extract_transit_and_props(sample_h):
    # 1. Official BAV Public Transport Stops
    with open(os.path.join(RAW_DIR, "bav_transit_zug_baar.json"), encoding="utf-8") as f:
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
        ly = max(0.35, sample_h(lx, lz))
        m_de = a.get("verkehrsmittel_de", "")
        if m_de == "Zug":
            mode = "train"
        elif m_de == "Standseilbahn":
            mode = "funicular"
        elif m_de == "Schiff":
            mode = "ship"
        else:
            mode = "bus"
        transit_stops.append({
            "name": str(a.get("name") or a.get("label") or "Haltestelle"),
            "mode": mode,
            "op": str(a.get("tuabkuerzung") or ""),
            "x": round(lx, 1),
            "y": round(ly, 2),
            "z": round(lz, 1),
        })

    # 2. Real City of Zug Stadtmobiliar (fountains, benches, playgrounds, bins)
    with open(os.path.join(RAW_DIR, "stadtmobiliar_zug.geojson"), encoding="utf-8") as f:
        sm = json.load(f)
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
        if ly < 0.25:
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

    # 3. Real Zug POIs & Cafés
    with open(os.path.join(RAW_DIR, "pois_zug.geojson"), encoding="utf-8") as f:
        pj = json.load(f)
    cafes, pois = [], []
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
        if ly < 0.25:
            continue
        props = feat.get("properties", {})
        kat = str(props.get("kategorie") or "")
        title = str(props.get("name") or props.get("bildbeschreibungen_deutsch") or "").replace("Foto: ", "").replace("Foto:", "").strip()
        if title and "©" not in title and ":" not in title and len(title) <= 30:
            pois.append({"x": round(lx, 1), "y": round(ly, 2), "z": round(lz, 1), "name": title, "kat": kat})
        if kat in ("cafe", "restaurant", "bar"):
            cafes.append([round(lx, 1), round(ly, 2), round(lz, 1)])

    print(f"[props] transit_stops={len(transit_stops)}, fountains={len(fountains)}, benches={len(benches)}, playgrounds={len(playgrounds)}, cafes={len(cafes)}, pois={len(pois)}")
    return transit_stops, {
        "fountains": fountains,
        "benches": benches,
        "playgrounds": playgrounds,
        "bins": bins,
        "cafes": cafes,
        "pois": pois,
    }


def main():
    lake_level, rel_heights, cols, rows, step, sample_h = build_global_heightmap()
    rail_tracks, rivers, trees_by_chunk = process_vector_tiles_and_ground(rel_heights, sample_h)
    active_chunks, zytturm_info = parse_all_citygml_to_chunks(lake_level, SwissImageSampler(), sample_h, trees_by_chunk)
    transit_stops, props = extract_transit_and_props(sample_h)

    manifest = {
        "meta": {
            "name": "Zug · Baar · Zugerberg 3D Diorama",
            "originLV95": [ORIGIN_E, ORIGIN_N],
            "bounds": {"minX": MIN_X, "maxX": MAX_X, "minZ": MIN_Z, "maxZ": MAX_Z},
            "chunkSize": CHUNK_SIZE,
            "lakeLevel": round(lake_level, 2),
            "heightmap": {"cols": cols, "rows": rows, "step": step, "offset": -10.0, "scale": 50.0},
        },
        "chunks": active_chunks,
        "zytturm": zytturm_info,
        "transitStops": transit_stops,
        "railTracks": rail_tracks,
        "rivers": rivers,
        "props": props,
    }

    out_manifest = os.path.join(OUT_DIR, "world_manifest.json")
    with open(out_manifest, "w", encoding="utf-8") as f:
        json.dump(manifest, f, separators=(",", ":"))
    print(f"\n[DONE] Wrote {out_manifest} ({os.path.getsize(out_manifest)/1024:.1f} KB)")


if __name__ == "__main__":
    main()
