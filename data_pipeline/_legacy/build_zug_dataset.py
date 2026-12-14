import os
import glob
import json
import math
import struct
import numpy as np
from scipy.ndimage import gaussian_filter
import pyogrio
import mapbox_vector_tile
from shapely.geometry import Polygon, LineString, Point, box
from shapely.ops import unary_union

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
OUT_PATH = os.path.join(os.path.dirname(__file__), "..", "app", "public", "data", "zug_altstadt.json")
os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)

# Slice center in Swiss LV95 (EPSG:2056): Expanded Zug (Vorstadt, Postplatz, Bundesplatz, Altstadt, Zytturm, Burg Zug, Seeliken, Zugerberg slope)
ORIGIN_E = 2681620.0
ORIGIN_N = 1224620.0
HALF_SIZE = 480.0  # 960m x 960m walkable diorama (4.5x area!)

BBOX_LV95 = (
    ORIGIN_E - HALF_SIZE,
    ORIGIN_N - HALF_SIZE,
    ORIGIN_E + HALF_SIZE,
    ORIGIN_N + HALF_SIZE,
)
CLIP_BOX = box(-HALF_SIZE, -HALF_SIZE, HALF_SIZE, HALF_SIZE)


def wgs84_to_lv95(lat: float, lon: float):
    """Official swisstopo approximate formula (accurate to < 1m across Switzerland)."""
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
    """Convert LV95 meters to Three.js (x, z) where +X is East, -Z is North."""
    return (e - ORIGIN_E, -(n - ORIGIN_N))


def tile_xy_to_wgs84(z: int, x: int, y: int, px: float, py: float, extent: int = 4096):
    """Convert MVT tile pixel coordinates (origin bottom-left in mapbox_vector_tile) to WGS84 (lat, lon)."""
    n_tiles = 2.0 ** z
    lon_deg = ((x + px / extent) / n_tiles) * 360.0 - 180.0
    # mapbox-vector-tile returns y=0 at bottom, y=extent at top
    ty = y + (1.0 - py / extent)
    lat_rad = math.atan(math.sinh(math.pi * (1.0 - 2.0 * ty / n_tiles)))
    lat_deg = math.degrees(lat_rad)
    return lat_deg, lon_deg


def load_terrain():
    xyz_files = sorted(glob.glob(os.path.join(RAW_DIR, "swissalti3d", "*.xyz")))
    print(f"[terrain] stitching {len(xyz_files)} swissALTI3D 2026 tiles...")
    pad = 12.0
    chunks = []
    for xyz_path in xyz_files:
        d = np.loadtxt(xyz_path, skiprows=1)
        m = (
            (d[:, 0] >= BBOX_LV95[0] - pad)
            & (d[:, 0] <= BBOX_LV95[2] + pad)
            & (d[:, 1] >= BBOX_LV95[1] - pad)
            & (d[:, 1] <= BBOX_LV95[3] + pad)
        )
        if np.any(m):
            chunks.append(d[m])
    data = np.vstack(chunks)
    e = data[:, 0]
    n = data[:, 1]
    z = data[:, 2]

    # Determine Lake Zug surface elevation from lowest percentile on the west side
    west_z = z[e < ORIGIN_E - 180]
    lake_level = float(np.percentile(west_z, 5)) if len(west_z) > 0 else 413.7
    print(f"[terrain] detected Lake Zug level: {lake_level:.2f} m (raw min={z.min():.2f}, max={z.max():.2f}, pts={len(z):,})")

    # Build regular 241x241 grid (step = 4.0m) covering [-HALF_SIZE, +HALF_SIZE] (960m x 960m)
    grid_n = 241
    xs = np.linspace(-HALF_SIZE, HALF_SIZE, grid_n)  # West to East
    zs = np.linspace(-HALF_SIZE, HALF_SIZE, grid_n)  # North (-HALF_SIZE) to South (+HALF_SIZE)

    # Convert swissALTI3D 2m points into a fast 2D array lookup
    e_min, n_min = e.min(), n.min()
    step_raw = 2.0
    cols = int(round((e.max() - e_min) / step_raw)) + 1
    rows = int(round((n.max() - n_min) / step_raw)) + 1
    raw_grid = np.full((rows, cols), lake_level, dtype=np.float32)
    ci = np.round((e - e_min) / step_raw).astype(int)
    ri = np.round((n - n_min) / step_raw).astype(int)
    raw_grid[ri, ci] = z

    # Gentle Gaussian smoothing for diorama softness (only slightly, preserving real shore & slope)
    smooth_raw = gaussian_filter(raw_grid, sigma=0.9)

    heights = np.zeros((grid_n, grid_n), dtype=np.float32)
    for iz, lz in enumerate(zs):
        lv_n = ORIGIN_N - lz
        r_f = np.clip((lv_n - n_min) / step_raw, 0, rows - 1.001)
        r0 = int(r_f)
        rf = r_f - r0
        for ix, lx in enumerate(xs):
            lv_e = ORIGIN_E + lx
            c_f = np.clip((lv_e - e_min) / step_raw, 0, cols - 1.001)
            c0 = int(c_f)
            cf = c_f - c0
            h00 = smooth_raw[r0, c0]
            h10 = smooth_raw[r0, c0 + 1]
            h01 = smooth_raw[r0 + 1, c0]
            h11 = smooth_raw[r0 + 1, c0 + 1]
            h = (h00 * (1 - cf) + h10 * cf) * (1 - rf) + (h01 * (1 - cf) + h11 * cf) * rf
            heights[iz, ix] = round(float(h - lake_level), 2)

    def sample_height(lx: float, lz: float) -> float:
        fx = np.clip((lx + HALF_SIZE) / (2 * HALF_SIZE) * (grid_n - 1), 0, grid_n - 1.001)
        fz = np.clip((lz + HALF_SIZE) / (2 * HALF_SIZE) * (grid_n - 1), 0, grid_n - 1.001)
        x0, z0 = int(fx), int(fz)
        dx, dz = fx - x0, fz - z0
        h = (
            heights[z0, x0] * (1 - dx) * (1 - dz)
            + heights[z0, x0 + 1] * dx * (1 - dz)
            + heights[z0 + 1, x0] * (1 - dx) * dz
            + heights[z0 + 1, x0 + 1] * dx * dz
        )
        return float(h)

    return lake_level, grid_n, heights, sample_height


def parse_wkb_to_2d_polygon(wkb: bytes):
    endian = "<" if wkb[0] == 1 else ">"
    pos = 1

    def read_uint32():
        nonlocal pos
        v = struct.unpack_from(endian + "I", wkb, pos)[0]
        pos += 4
        return v

    def read_doubles(n):
        nonlocal pos
        v = struct.unpack_from(endian + f"{n}d", wkb, pos)
        pos += 8 * n
        return v

    def read_geom():
        nonlocal pos
        gtype_raw = read_uint32()
        has_z = bool(gtype_raw & 0x80000000) or (1000 <= gtype_raw < 2000) or (3000 <= gtype_raw < 4000)
        has_m = bool(gtype_raw & 0x40000000) or (2000 <= gtype_raw < 4000)
        dims = 2 + (1 if has_z else 0) + (1 if has_m else 0)
        gtype = (gtype_raw & 0xFF) if gtype_raw >= 0x80000000 else (gtype_raw % 1000)

        if gtype in (3, 17):
            num_rings = read_uint32()
            rings = []
            for _ in range(num_rings):
                npts = read_uint32()
                coords = read_doubles(npts * dims)
                pts = [(coords[k * dims], coords[k * dims + 1]) for k in range(npts)]
                rings.append(pts)
            if rings and len(rings[0]) >= 3:
                return [Polygon(rings[0], rings[1:])]
            return []
        elif gtype in (6, 7, 15, 16):
            n = read_uint32()
            polys = []
            for _ in range(n):
                pos += 1
                polys.extend(read_geom())
            return polys
        return []

    polys = [p.buffer(0) for p in read_geom() if p.is_valid or p.area > 0]
    if not polys:
        return None
    return unary_union(polys)


def load_buildings(lake_level: float, sample_height):
    gdb = glob.glob(os.path.join(RAW_DIR, "swissbuildings3d", "*.gdb"))[0]
    print(f"[buildings] reading {os.path.basename(gdb)}...")
    meta, _, geoms, fields = pyogrio.raw.read(gdb, layer="Floor", bbox=BBOX_LV95)
    fnames = list(meta["fields"])

    buildings = []
    for i in range(len(geoms)):
        poly = parse_wkb_to_2d_polygon(geoms[i])
        if poly is None or poly.is_empty:
            continue
        # Convert polygon to local coords
        if poly.geom_type == "MultiPolygon":
            poly = max(poly.geoms, key=lambda g: g.area)
        if poly.geom_type != "Polygon":
            continue

        local_coords = [lv95_to_local(x, y) for x, y in poly.exterior.coords]
        lpoly = Polygon(local_coords).buffer(0)
        if not lpoly.intersects(CLIP_BOX):
            continue
        # Skip tiny sheds < 8 m^2
        if lpoly.area < 8.0:
            continue
        # Simplify slightly for crisp toy silhouette
        lpoly = lpoly.simplify(0.35, preserve_topology=True)
        if lpoly.geom_type != "Polygon" or len(lpoly.exterior.coords) < 4:
            continue

        row = {fnames[j]: fields[j][i] for j in range(len(fnames))}
        h_raw = row.get("GESAMTHOEHE")
        height = float(h_raw) if (h_raw is not None and not (isinstance(h_raw, float) and math.isnan(h_raw))) else 9.0
        height = max(3.5, min(height, 45.0))

        c = lpoly.centroid
        if abs(c.x) > HALF_SIZE - 5 or abs(c.y) > HALF_SIZE - 5:
            continue

        base_y = sample_height(c.x, c.y)
        if base_y < 0.1:
            continue  # skip docks/underwater artifacts

        # Minimum rotated rectangle for roof orientation
        mrr = lpoly.minimum_rotated_rectangle
        mrr_pts = list(mrr.exterior.coords)
        e0 = (mrr_pts[1][0] - mrr_pts[0][0], mrr_pts[1][1] - mrr_pts[0][1])
        e1 = (mrr_pts[2][0] - mrr_pts[1][0], mrr_pts[2][1] - mrr_pts[1][1])
        len0 = math.hypot(*e0)
        len1 = math.hypot(*e1)
        if len0 >= len1:
            ridge_angle = math.atan2(e0[1], e0[0])
            major, minor = len0, len1
        else:
            ridge_angle = math.atan2(e1[1], e1[0])
            major, minor = len1, len0

        obj_art = str(row.get("OBJEKTART") or "")
        name = str(row.get("NAME_KOMPLETT") or "")

        # Determine stylized roof type
        if "Turm" in obj_art or (height > 18 and major < 12):
            roof_type = "spire"
        elif "Kirche" in obj_art or "Kapelle" in obj_art:
            roof_type = "church"
        elif height < 5.0:
            roof_type = "flat"
        elif major / max(minor, 1.0) > 1.35:
            roof_type = "gable"
        else:
            roof_type = "hip"

        pts = [[round(x, 2), round(z, 2)] for x, z in list(lpoly.exterior.coords)[:-1]]
        buildings.append({
            "id": i,
            "pts": pts,
            "cx": round(c.x, 2),
            "cz": round(c.y, 2),
            "baseY": round(base_y, 2),
            "h": round(height, 2),
            "area": round(lpoly.area, 1),
            "major": round(major, 2),
            "minor": round(minor, 2),
            "angle": round(ridge_angle, 3),
            "roof": roof_type,
            "kind": obj_art,
            "name": name,
        })

    print(f"[buildings] exported {len(buildings)} stylized Zug Altstadt buildings")
    return buildings


def load_vector_tile(sample_height):
    pbf_path = os.path.join(RAW_DIR, "swisstopo_base_14_8579_5751.pbf")
    with open(pbf_path, "rb") as f:
        tile = mapbox_vector_tile.decode(f.read())

    z_tile, x_tile, y_tile = 14, 8579, 5751

    def conv_pt(px, py, ext):
        lat, lon = tile_xy_to_wgs84(z_tile, x_tile, y_tile, px, py, ext)
        e, n = wgs84_to_lv95(lat, lon)
        return lv95_to_local(e, n)

    # 1. Roads / footpaths / alleys
    roads = []
    if "transportation" in tile:
        ext = tile["transportation"].get("extent", 4096)
        for feat in tile["transportation"]["features"]:
            geom = feat["geometry"]
            props = feat["properties"]
            rclass = props.get("class", "minor")
            if rclass in ("rail", "aerialway", "ferry"):
                continue
            lines = []
            if geom["type"] == "LineString":
                lines = [geom["coordinates"]]
            elif geom["type"] == "MultiLineString":
                lines = geom["coordinates"]
            for coords in lines:
                pts = [conv_pt(p[0], p[1], ext) for p in coords]
                if len(pts) < 2:
                    continue
                ls = LineString(pts)
                if not ls.intersects(CLIP_BOX):
                    continue
                clipped = ls.intersection(CLIP_BOX)
                sublines = [clipped] if clipped.geom_type == "LineString" else (list(clipped.geoms) if clipped.geom_type == "MultiLineString" else [])
                for sl in sublines:
                    if sl.length < 2.0:
                        continue
                    roads.append({
                        "cls": rclass,
                        "pts": [[round(x, 2), round(z, 2)] for x, z in sl.coords],
                    })

    # 2. Landcover (parks, grass, woods)
    parks = []
    if "landcover" in tile:
        ext = tile["landcover"].get("extent", 4096)
        for feat in tile["landcover"]["features"]:
            geom = feat["geometry"]
            props = feat["properties"]
            cls = props.get("class", "")
            if cls not in ("grass", "wood", "park"):
                continue
            polys = []
            if geom["type"] == "Polygon":
                polys = [geom["coordinates"][0]]
            elif geom["type"] == "MultiPolygon":
                polys = [p[0] for p in geom["coordinates"]]
            for ring in polys:
                pts = [conv_pt(p[0], p[1], ext) for p in ring]
                if len(pts) < 4:
                    continue
                pg = Polygon(pts).buffer(0)
                if not pg.intersects(CLIP_BOX):
                    continue
                clipped = pg.intersection(CLIP_BOX)
                subpgs = [clipped] if clipped.geom_type == "Polygon" else (list(clipped.geoms) if clipped.geom_type == "MultiPolygon" else [])
                for sp in subpgs:
                    if sp.area < 40.0:
                        continue
                    sp = sp.simplify(1.0, preserve_topology=True)
                    if sp.geom_type == "Polygon":
                        parks.append({
                            "cls": cls,
                            "pts": [[round(x, 2), round(z, 2)] for x, z in list(sp.exterior.coords)[:-1]],
                        })

    # 3. POIs (Zytturm, Burg Zug, Kapuzinerturm, St. Oswald, etc.)
    pois = []
    if "poi" in tile:
        ext = tile["poi"].get("extent", 4096)
        for feat in tile["poi"]["features"]:
            geom = feat["geometry"]
            props = feat["properties"]
            if geom["type"] != "Point":
                continue
            lx, lz = conv_pt(geom["coordinates"][0], geom["coordinates"][1], ext)
            if abs(lx) > HALF_SIZE - 5 or abs(lz) > HALF_SIZE - 5:
                continue
            name = props.get("name") or props.get("name:de") or ""
            if not name:
                continue
            pois.append({
                "name": name,
                "cls": props.get("class", ""),
                "sub": props.get("subclass", ""),
                "x": round(lx, 2),
                "z": round(lz, 2),
                "y": round(sample_height(lx, lz), 2),
            })

    print(f"[vt] roads={len(roads)}, parks={len(parks)}, pois={len(pois)}")
    for p in pois[:20]:
        print("  POI:", p["name"], f"({p['cls']}/{p['sub']}) at ({p['x']}, {p['z']})")
    return roads, parks, pois


def load_trees(sample_height):
    path = os.path.join(RAW_DIR, "baumkataster_zug.geojson")
    with open(path, encoding="utf-8") as f:
        gj = json.load(f)

    trees = []
    for feat in gj.get("features", []):
        geom = feat.get("geometry")
        if not geom or geom.get("type") != "Point":
            continue
        lon, lat = geom["coordinates"][:2]
        e, n = wgs84_to_lv95(lat, lon)
        lx, lz = lv95_to_local(e, n)
        if abs(lx) > HALF_SIZE - 6 or abs(lz) > HALF_SIZE - 6:
            continue
        y = sample_height(lx, lz)
        if y < 0.25:
            continue
        props = feat.get("properties", {})
        typ = str(props.get("typ") or "Laubbaum")
        crown = props.get("kronendurchmesser")
        try:
            crown = float(crown) if crown is not None else 6.0
        except (ValueError, TypeError):
            crown = 6.0
        crown = max(3.0, min(crown, 14.0))
        trees.append({
            "x": round(lx, 2),
            "z": round(lz, 2),
            "y": round(y, 2),
            "crown": round(crown, 1),
            "conifer": ("Nadel" in typ),
            "species": str(props.get("pflanzennamedeutsch") or ""),
        })

    print(f"[trees] exported {len(trees)} real Baumkataster Stadt Zug trees")
    return trees


def main():
    lake_level, grid_n, heights, sample_height = load_terrain()
    buildings = load_buildings(lake_level, sample_height)
    roads, parks, pois = load_vector_tile(sample_height)
    trees = load_trees(sample_height)

    # Tag hero landmarks on closest building
    # Known landmarks from POIs or exact LV95 coordinates:
    # Zytturm: E=2681643, N=1224472; Burg Zug: E=2681736, N=1224359; St. Oswald: E=2681732, N=1224433
    hero_targets = {
        "zytturm": lv95_to_local(2681643.0, 1224472.0),
        "burg_zug": lv95_to_local(2681736.0, 1224359.0),
        "st_oswald": lv95_to_local(2681732.0, 1224433.0),
    }
    for p in pois:
        nm = p["name"].lower()
        if "zytturm" in nm:
            hero_targets["zytturm"] = (p["x"], p["z"])
        elif "burg zug" in nm or nm == "burg":
            hero_targets["burg_zug"] = (p["x"], p["z"])
        elif "oswald" in nm:
            hero_targets["st_oswald"] = (p["x"], p["z"])

    for tag, (tx, tz) in hero_targets.items():
        best = min(buildings, key=lambda b: math.hypot(b["cx"] - tx, b["cz"] - tz))
        if math.hypot(best["cx"] - tx, best["cz"] - tz) < 30.0:
            best["landmark"] = tag
            print(f"[landmark] tagged '{tag}' on building #{best['id']} at ({best['cx']}, {best['cz']}), h={best['h']}m")

    # Find a nice flat walkable spawn point on Landsgemeindeplatz / Seepromenade near Zytturm
    spawn_lv95 = lv95_to_local(2681605.0, 1224555.0)
    spawn_y = sample_height(spawn_lv95[0], spawn_lv95[1])

    out = {
        "meta": {
            "name": "Zug Altstadt Diorama",
            "attribution": "© swisstopo (swissALTI3D, swissBUILDINGS3D, Base VT), Stadt Zug (Baumkataster)",
            "originLV95": [ORIGIN_E, ORIGIN_N],
            "halfSize": HALF_SIZE,
            "lakeLevel": round(lake_level, 2),
            "spawn": [round(spawn_lv95[0], 2), round(spawn_y, 2), round(spawn_lv95[1], 2)],
        },
        "terrain": {
            "gridN": grid_n,
            "heights": [round(float(v), 2) for v in heights.flatten()],
        },
        "buildings": buildings,
        "roads": roads,
        "parks": parks,
        "trees": trees,
        "pois": pois,
    }

    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))

    size_kb = os.path.getsize(OUT_PATH) / 1024
    print(f"\n[SUCCESS] Wrote {OUT_PATH} ({size_kb:.1f} KB)")


if __name__ == "__main__":
    main()
