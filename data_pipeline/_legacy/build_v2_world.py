import os
import glob
import json
import math
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter
from shapely.geometry import Polygon, box

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "app", "public", "data")
os.makedirs(OUT_DIR, exist_ok=True)

# Same 960m x 960m Zug coordinate frame as zug_altstadt.json
ORIGIN_E = 2681620.0
ORIGIN_N = 1224620.0
HALF_SIZE = 480.0
BBOX_LV95 = (
    ORIGIN_E - HALF_SIZE,
    ORIGIN_N - HALF_SIZE,
    ORIGIN_E + HALF_SIZE,
    ORIGIN_N + HALF_SIZE,
)
CLIP_BOX = box(-HALF_SIZE, -HALF_SIZE, HALF_SIZE, HALF_SIZE)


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


class SwissImageSampler:
    """Samples exact real aerial RGB colors from swisstopo swissIMAGE 2m tiles."""

    def __init__(self):
        self.tiles = {}
        img_dir = os.path.join(RAW_DIR, "swissimage")
        for path in glob.glob(os.path.join(img_dir, "swissimage_*_2m.tif")):
            parts = os.path.basename(path).split("_")
            te, tn = int(parts[1]), int(parts[2])
            arr = np.array(Image.open(path).convert("RGB"), dtype=np.float32)
            self.tiles[(te, tn)] = arr
        print(f"[swissIMAGE] loaded {len(self.tiles)} orthophoto tiles")

    def sample_rgb(self, e: float, n: float):
        te = int(math.floor(e / 1000.0))
        tn = int(math.floor(n / 1000.0))
        arr = self.tiles.get((te, tn))
        if arr is None:
            return (170.0, 95.0, 75.0)
        h, w, _ = arr.shape  # 500x500 for 1000m tile -> 2m per pixel
        px = int(np.clip((e - te * 1000.0) / 1000.0 * w, 0, w - 1))
        # Image row 0 is North (tn*1000 + 1000), row h-1 is South (tn*1000)
        py = int(np.clip((1.0 - (n - tn * 1000.0) / 1000.0) * h, 0, h - 1))
        # Average 3x3 neighborhood for robust roof color
        x0, x1 = max(0, px - 1), min(w, px + 2)
        y0, y1 = max(0, py - 1), min(h, py + 2)
        patch = arr[y0:y1, x0:x1]
        return tuple(float(v) for v in patch.mean(axis=(0, 1)))


def classify_roof_material(rgb, is_flat: bool, is_historic_core: bool):
    """Map real swissIMAGE RGB + roof pitch to stylized material bucket:
    0 = Warm Terracotta Tiles
    1 = Deep Burnt Terracotta / Clay Tiles
    2 = Charcoal / Slate Tiles
    3 = Modern Flat Concrete / Gravel
    4 = Modern Green Eco-Roof
    5 = Copper / Blue-Gray Metal / Slate Spire
    """
    r, g, b = rgb
    lum = 0.299 * r + 0.587 * g + 0.114 * b

    if is_flat:
        if g > r * 1.04 and g > b * 1.06 and lum > 50:
            return 4  # green eco-roof
        return 3  # modern flat concrete/gravel roof

    redness = r - max(g, b)
    warmth = r - b
    # Authentic Zug roof palette: Altstadt & classic Swiss tiled roofs lean terracotta/clay
    if redness > 10 or (warmth > 18 and r > 85):
        return 0 if lum > 110 else 1
    if b > r * 1.04 and lum > 65:
        return 5  # cool blue-gray metal / copper
    if is_historic_core and warmth > 8:
        return 1
    if lum < 96:
        return 2  # dark charcoal / brown-slate Swiss tiles
    return 2 if warmth < 10 else 0


def triangulate_3d_ring(pts_3d):
    """Project a 3D planar polygon ring onto its best 2D plane and ear-clip triangulate it.
    Returns list of (p0, p1, p2) vertex triples with outward-consistent winding.
    """
    n = len(pts_3d)
    if n < 3:
        return []
    # Remove duplicate closing point
    if math.dist(pts_3d[0], pts_3d[-1]) < 1e-4:
        pts_3d = pts_3d[:-1]
        n = len(pts_3d)
    if n < 3:
        return []
    if n == 3:
        return [(pts_3d[0], pts_3d[1], pts_3d[2])]
    if n == 4:
        return [
            (pts_3d[0], pts_3d[1], pts_3d[2]),
            (pts_3d[0], pts_3d[2], pts_3d[3]),
        ]

    # Newell's method for robust polygon normal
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
    nx /= nlen
    ny /= nlen
    nz /= nlen

    # Build orthonormal 2D basis (u, v) on the polygon plane
    if abs(ny) < 0.9:
        ux, uy, uz = -nz, 0.0, nx
    else:
        ux, uy, uz = 1.0, 0.0, 0.0
    ulen = math.sqrt(ux * ux + uy * uy + uz * uz)
    ux /= ulen
    uy /= ulen
    uz /= ulen
    vx = ny * uz - nz * uy
    vy = nz * ux - nx * uz
    vz = nx * uy - ny * ux

    p0 = pts_3d[0]
    pts2 = []
    for p in pts_3d:
        dx, dy, dz = p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]
        pts2.append((dx * ux + dy * uy + dz * uz, dx * vx + dy * vy + dz * vz))

    # Signed area in 2D
    area2 = 0.0
    for i in range(n):
        x1, y1 = pts2[i]
        x2, y2 = pts2[(i + 1) % n]
        area2 += x1 * y2 - x2 * y1

    idxs = list(range(n))
    reversed_order = area2 < 0
    if reversed_order:
        idxs.reverse()

    def cross2(a, b, c):
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

    def pt_in_tri(p, a, b, c):
        c1 = cross2(a, b, p)
        c2 = cross2(b, c, p)
        c3 = cross2(c, a, p)
        return c1 >= -1e-7 and c2 >= -1e-7 and c3 >= -1e-7

    tris = []
    guard = 0
    while len(idxs) > 3 and guard < n * n:
        guard += 1
        ear_found = False
        m = len(idxs)
        for i in range(m):
            ia = idxs[(i - 1) % m]
            ib = idxs[i]
            ic = idxs[(i + 1) % m]
            a, b, c = pts2[ia], pts2[ib], pts2[ic]
            if cross2(a, b, c) <= 1e-7:
                continue
            inside = False
            for j in range(m):
                ij = idxs[j]
                if ij in (ia, ib, ic):
                    continue
                if pt_in_tri(pts2[ij], a, b, c):
                    inside = True
                    break
            if not inside:
                if reversed_order:
                    tris.append((pts_3d[ia], pts_3d[ic], pts_3d[ib]))
                else:
                    tris.append((pts_3d[ia], pts_3d[ib], pts_3d[ic]))
                idxs.pop(i)
                ear_found = True
                break
        if not ear_found:
            break

    if len(idxs) == 3:
        ia, ib, ic = idxs
        if reversed_order:
            tris.append((pts_3d[ia], pts_3d[ic], pts_3d[ib]))
        else:
            tris.append((pts_3d[ia], pts_3d[ib], pts_3d[ic]))
    elif len(idxs) > 3:
        # Fallback fan for degenerate rings
        ia = idxs[0]
        for i in range(1, len(idxs) - 1):
            ib, ic = idxs[i], idxs[i + 1]
            if reversed_order:
                tris.append((pts_3d[ia], pts_3d[ic], pts_3d[ib]))
            else:
                tris.append((pts_3d[ia], pts_3d[ib], pts_3d[ic]))

    return tris


def parse_citygml_buildings(lake_level: float, img_sampler: SwissImageSampler, terrain_sampler):
    cgml_path = os.path.join(RAW_DIR, "citygml", "swissBUILDINGS3D_3-0_1131-23.gml")
    print(f"[citygml] stream-parsing exact 3D roofs & walls from {os.path.basename(cgml_path)}...")

    # Known hero landmark LV95 positions to keep bespoke Zytturm / Burg Zug / St. Oswald!
    hero_targets = {
        "zytturm": lv95_to_local(2681620.0, 1224465.0),  # Zytturm at local ~(0, 155)
        "burg_zug": lv95_to_local(2681730.0, 1224360.0),
        "st_oswald": lv95_to_local(2681727.0, 1224427.0),
    }

    # Mesh buckets:
    # Roofs: 6 stylized material buckets (each stores flat [x0,y0,z0, x1,y1,z1, x2,y2,z2, ...])
    roof_buckets = [[] for _ in range(6)]
    # Walls: 8 distinct architectural wall material buckets:
    # 0..3 = Historic Altstadt (warm cream, apricot, terracotta-rose, Pokopia brick)
    # 4..5 = Swiss Villa / Classic (warm limestone, ochre/sage)
    # 6..7 = Modern Zug (clean light concrete/plaster, cool warm-white modern)
    wall_buckets = [[] for _ in range(8)]
    plinth_tris = []  # stone foundation skirts extending below terrain on slopes

    windows = []  # [x, y, z, yaw, styleId]  styleId: 0=altstadt(shutter+flower), 1=villa(shutter), 2=modern(wide glass)
    doors = []    # [x, y, z, yaw]
    colliders = []
    hero_candidates = {k: (9999.0, None) for k in hero_targets}

    bldg_count = 0
    kept_count = 0

    # Stream-parse only <Building> elements
    for event, elem in ET.iterparse(cgml_path, events=("end",)):
        tag = elem.tag.split("}")[-1]
        if tag != "Building":
            continue
        bldg_count += 1

        roof_rings = []
        wall_rings = []
        ground_rings = []
        obj_art = ""

        # Quick scan of child attributes and surfaces
        for child in elem:
            ctag = child.tag.split("}")[-1]
            if ctag == "stringAttribute" and child.attrib.get("name") == "OBJEKTART":
                val = child.find("{http://www.opengis.net/citygml/generics/2.0}value")
                if val is not None and val.text:
                    obj_art = val.text.strip()
            elif ctag == "boundedBy":
                for surf in child:
                    stag = surf.tag.split("}")[-1]
                    if stag not in ("RoofSurface", "WallSurface", "GroundSurface"):
                        continue
                    # Extract exterior LinearRing posLists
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
                            elif stag == "WallSurface":
                                wall_rings.append(ring)
                            else:
                                ground_rings.append(ring)

        elem.clear()

        if not roof_rings and not wall_rings:
            continue

        # Fast bbox rejection in LV95
        sample_pts = (ground_rings[0] if ground_rings else (roof_rings[0] if roof_rings else wall_rings[0]))
        cx_e = sum(p[0] for p in sample_pts) / len(sample_pts)
        cx_n = sum(p[1] for p in sample_pts) / len(sample_pts)
        lx, lz = lv95_to_local(cx_e, cx_n)

        if abs(lx) > HALF_SIZE - 8 or abs(lz) > HALF_SIZE - 8:
            continue

        # Compute full footprint & elevation stats in local coords
        all_roof_pts = [p for ring in roof_rings for p in ring]
        all_wall_pts = [p for ring in wall_rings for p in ring]
        all_gnd_pts = [p for ring in ground_rings for p in ring]
        if not all_roof_pts:
            continue

        e_vals = [p[0] for p in all_roof_pts]
        n_vals = [p[1] for p in all_roof_pts]
        z_roof = [p[2] for p in all_roof_pts]
        z_all = z_roof + [p[2] for p in all_wall_pts]

        cx_e = 0.5 * (min(e_vals) + max(e_vals))
        cx_n = 0.5 * (min(n_vals) + max(n_vals))
        lx, lz = lv95_to_local(cx_e, cx_n)
        if abs(lx) > HALF_SIZE - 6 or abs(lz) > HALF_SIZE - 6:
            continue

        span_x = max(e_vals) - min(e_vals)
        span_z = max(n_vals) - min(n_vals)
        if span_x * span_z < 10.0:
            continue

        min_elev = min(z_all)
        max_elev = max(z_roof)
        roof_rise = max(z_roof) - min(z_roof)
        total_h = max_elev - min_elev

        if min_elev - lake_level < -1.0:
            continue

        # Check if this is one of our 3 hero landmarks (Zytturm, Burg Zug, St. Oswald)
        # Note: With EXACT CityGML roofs/walls, even Burg Zug & St. Oswald look super authentic!
        # Let's keep ONLY Zytturm as bespoke (for the blue-and-white checkered tiles + 4 golden clocks!)
        # and let Burg Zug & St. Oswald use their REAL 3D CityGML geometry + accurate roof colors!
        dist_zyt = math.hypot(lx - hero_targets["zytturm"][0], lz - hero_targets["zytturm"][1])
        is_zytturm = (dist_zyt < 18.0 and total_h > 25.0)
        if is_zytturm:
            hero_candidates["zytturm"] = (dist_zyt, {
                "cx": round(lx, 2),
                "cz": round(lz, 2),
                "baseY": round(min_elev - lake_level, 2),
                "h": round(total_h, 2),
            })
            # Still add collider for Zytturm
            colliders.append({
                "cx": round(lx, 2),
                "cz": round(lz, 2),
                "r": round(max(span_x, span_z) * 0.55 + 0.8, 2),
                "pts": [
                    [round(lx - span_x * 0.45, 2), round(lz - span_z * 0.45, 2)],
                    [round(lx + span_x * 0.45, 2), round(lz - span_z * 0.45, 2)],
                    [round(lx + span_x * 0.45, 2), round(lz + span_z * 0.45, 2)],
                    [round(lx - span_x * 0.45, 2), round(lz + span_z * 0.45, 2)],
                ],
            })
            continue

        kept_count += 1

        # Sample REAL aerial roof color from swissIMAGE!
        roof_rgb = img_sampler.sample_rgb(cx_e, cx_n)
        is_flat = roof_rise < 1.05
        in_altstadt = (-95 <= lx <= 135 and 35 <= lz <= 315)
        is_modern = is_flat or (span_x * span_z > 420 and not in_altstadt) or (lz < -20 and total_h > 13.5 and roof_rise < 2.2)

        roof_mat_id = classify_roof_material(roof_rgb, is_flat, in_altstadt)

        # Assign distinct architectural wall material based on archetype (NOT uniform!)
        if "Kirche" in obj_art or "Kapelle" in obj_art or "Turm" in obj_art:
            wall_mat_id = 4  # historic sandstone
            win_style = 1
        elif is_modern:
            wall_mat_id = 6 if (kept_count % 2 == 0) else 7  # sleek modern Zug concrete / off-white
            win_style = 2  # wide modern glass windows!
        elif in_altstadt:
            wall_mat_id = kept_count % 4  # cream, apricot, terracotta-rose, warm brick
            win_style = 0  # medieval shutters + Swiss geranium flower boxes!
        else:
            wall_mat_id = 4 if (kept_count % 3 == 0) else (5 if kept_count % 3 == 1 else 0)
            win_style = 1  # classic Swiss villa framed windows

        # Helper to convert LV95 3D pt -> local Three.js (x, y, z)
        # Note: Slightly lift building if our smoothed 4m terrain sits slightly above its exact min_elev
        def to_local3(p):
            x, z = lv95_to_local(p[0], p[1])
            y = p[2] - lake_level
            return (x, y, z)

        # 1. Exact 3D CityGML Roof triangles!
        rb = roof_buckets[roof_mat_id]
        for ring in roof_rings:
            lpts = [to_local3(p) for p in ring]
            for a, b, c in triangulate_3d_ring(lpts):
                rb.extend([
                    round(a[0], 2), round(a[1], 2), round(a[2], 2),
                    round(b[0], 2), round(b[1], 2), round(b[2], 2),
                    round(c[0], 2), round(c[1], 2), round(c[2], 2),
                ])

        # 2. Exact 3D CityGML Wall triangles + exact facade window & door anchors!
        wb = wall_buckets[wall_mat_id]
        placed_door = False
        for ring in wall_rings:
            lpts = [to_local3(p) for p in ring]
            for a, b, c in triangulate_3d_ring(lpts):
                wb.extend([
                    round(a[0], 2), round(a[1], 2), round(a[2], 2),
                    round(b[0], 2), round(b[1], 2), round(b[2], 2),
                    round(c[0], 2), round(c[1], 2), round(c[2], 2),
                ])

            # Also build a downward foundation skirt below each wall's bottom edge so slopes never gap!
            ys = [p[1] for p in lpts]
            w_min_y, w_max_y = min(ys), max(ys)
            w_h = w_max_y - w_min_y
            # Find horizontal extent of this wall face
            xs = [p[0] for p in lpts]
            zs = [p[2] for p in lpts]
            # Pick the two farthest endpoints in XZ
            p_start = min(lpts, key=lambda p: (p[0], p[2]))
            p_end = max(lpts, key=lambda p: (p[0], p[2]))
            edge_len = math.hypot(p_end[0] - p_start[0], p_end[2] - p_start[2])

            if edge_len > 1.2:
                # Stone foundation skirt extending 2.5m below wall bottom
                sb = w_min_y - 2.6
                st = w_min_y + 0.35
                p0b = (p_start[0], sb, p_start[2])
                p1b = (p_end[0], sb, p_end[2])
                p1t = (p_end[0], st, p_end[2])
                p0t = (p_start[0], st, p_start[2])
                plinth_tris.extend([
                    round(p0b[0], 2), round(p0b[1], 2), round(p0b[2], 2),
                    round(p1b[0], 2), round(p1b[1], 2), round(p1b[2], 2),
                    round(p1t[0], 2), round(p1t[1], 2), round(p1t[2], 2),
                    round(p0b[0], 2), round(p0b[1], 2), round(p0b[2], 2),
                    round(p1t[0], 2), round(p1t[1], 2), round(p1t[2], 2),
                    round(p0t[0], 2), round(p0t[1], 2), round(p0t[2], 2),
                ])

            # Place archetype-specific windows & doors on clean exterior walls (deduplicated on 2m grid!)
            if edge_len >= 4.0 and w_h >= 3.2:
                dx = (p_end[0] - p_start[0]) / edge_len
                dz = (p_end[2] - p_start[2]) / edge_len
                nx, nz = dz, -dx
                mid_x = 0.5 * (p_start[0] + p_end[0])
                mid_z = 0.5 * (p_start[2] + p_end[2])
                if (mid_x - lx) * nx + (mid_z - lz) * nz < 0:
                    nx, nz = -nx, -nz
                yaw = math.atan2(nx, nz)

                spacing = 3.8 if win_style == 2 else 3.2
                cols = min(5, max(1, int((edge_len - 1.5) / spacing)))
                floor_h = 3.2 if win_style == 2 else 3.0
                local_gnd = terrain_sampler(mid_x + nx * 0.5, mid_z + nz * 0.5)
                base_win_y = max(w_min_y, local_gnd) + 1.9
                floors = min(5, max(1, int((w_max_y - 1.1 - base_win_y) / floor_h) + 1))

                for ci in range(cols):
                    t = (ci + 1) / (cols + 1)
                    wx = p_start[0] + (p_end[0] - p_start[0]) * t + nx * 0.14
                    wz = p_start[2] + (p_end[2] - p_start[2]) * t + nz * 0.14
                    for fl in range(floors):
                        wy = base_win_y + fl * floor_h
                        if wy > w_max_y - 0.95:
                            continue
                        if fl == 0 and not placed_door and ci == cols // 2 and win_style != 2:
                            placed_door = True
                            doors.append([round(wx, 2), round(max(w_min_y, local_gnd) + 1.15, 2), round(wz, 2), round(yaw, 3)])
                            continue
                        windows.append([round(wx, 2), round(wy, 2), round(wz, 2), round(yaw, 3), win_style])

        # 3. 2D collision footprint from GroundSurface (or roof bbox fallback)
        if ground_rings:
            gpts = [lv95_to_local(p[0], p[1]) for p in ground_rings[0]]
            if len(gpts) >= 4:
                poly = Polygon(gpts).buffer(0).simplify(0.4, preserve_topology=True)
                if poly.geom_type == "Polygon" and len(poly.exterior.coords) >= 4:
                    cpts = [[round(x, 2), round(z, 2)] for x, z in list(poly.exterior.coords)[:-1]]
                    max_r = max(math.hypot(p[0] - lx, p[1] - lz) for p in cpts)
                    colliders.append({"cx": round(lx, 2), "cz": round(lz, 2), "r": round(max_r + 0.7, 2), "pts": cpts})

    print(f"[citygml] scanned {bldg_count} total buildings -> exported {kept_count} EXACT 3D Zug buildings!")
    print(f"  roof tris per material: {[len(b)//9 for b in roof_buckets]}")
    print(f"  wall tris per material: {[len(b)//9 for b in wall_buckets]}")
    print(f"  windows: {len(windows)}, doors: {len(doors)}, colliders: {len(colliders)}")

    return {
        "roofBuckets": roof_buckets,
        "wallBuckets": wall_buckets,
        "plinthTris": plinth_tris,
        "windows": windows,
        "doors": doors,
        "colliders": colliders,
        "zytturm": hero_candidates["zytturm"][1],
    }


def bake_cadastral_ground_map(heights, grid_n):
    """Rasterizes Switzerland's official Amtliche Vermessung (ms:LCSF) cadastral polygons
    into a crisp 2048x2048 surface classification map!
    RGB encoding (clean discrete + softly antialiased weights):
      We encode 6 exact Swiss ground surface IDs in a palette-like RGB map:
      R channel: Road Asphalt (255) | Sidewalk/Plaza (128) | Cobblestone Altstadt (64)
      Wait — even cleaner and zero bleed across textures:
      Use 2 clean textures OR 4 linear blending channels in RGBA:
        R = Exact Asphalt Road (Strasse_Weg / Bahn)
        G = Lush Garden / Park / Meadow Grass (Gartenanlage / uebrige_humusierte)
        B = Sidewalk / Flagstone Plaza / Paved Courtyard (Trottoir / uebrige_befestigte / Gebaeude apron)
        A = Forest Floor / Cliff Earth / Steep Slope (Wald / steep terrain)
      (With Altstadt core shifting B from light flagstone -> warm cobblestone right in the shader!)
    """
    SIZE = 2048
    print(f"[cadastral] rasterizing Amtliche Vermessung ms:LCSF polygons at {SIZE}x{SIZE}...")

    def to_px(e: float, n: float):
        lx, lz = lv95_to_local(e, n)
        u = (lx + HALF_SIZE) / (2.0 * HALF_SIZE) * (SIZE - 1)
        v = (lz + HALF_SIZE) / (2.0 * HALF_SIZE) * (SIZE - 1)
        return (u, v)

    # Upsample heightmap for slope & shoreline
    h_img = Image.fromarray(heights, mode="F").resize((SIZE, SIZE), Image.BILINEAR)
    h_arr = np.array(h_img, dtype=np.float32)
    gy, gx = np.gradient(h_arr)
    slope = np.hypot(gx, gy) / ((2.0 * HALF_SIZE) / SIZE)

    # Start with clean masks for each cadastral class
    img_road = Image.new("L", (SIZE, SIZE), 0)
    img_grass = Image.new("L", (SIZE, SIZE), 255)  # fallback grass outside surveyed polygons
    img_pave = Image.new("L", (SIZE, SIZE), 0)
    img_forest = Image.new("L", (SIZE, SIZE), 0)

    d_road = ImageDraw.Draw(img_road)
    d_grass = ImageDraw.Draw(img_grass)
    d_pave = ImageDraw.Draw(img_pave)
    d_forest = ImageDraw.Draw(img_forest)

    art_counts = {}
    av_dir = os.path.join(RAW_DIR, "av_lcsf")
    for gml_path in sorted(glob.glob(os.path.join(av_dir, "lcsf_q*.gml"))):
        tree = ET.parse(gml_path)
        root = tree.getroot()
        for elem in root.iter():
            if elem.tag.split("}")[-1] != "LCSF":
                continue
            art = ""
            for c in elem:
                if c.tag.split("}")[-1] == "Art" and c.text:
                    art = c.text.strip()
                    break
            art_counts[art] = art_counts.get(art, 0) + 1

            # Extract exterior polygon ring(s)
            for ext in elem.iter("{http://www.opengis.net/gml}exterior"):
                for pl in ext.iter("{http://www.opengis.net/gml}posList"):
                    if not pl.text:
                        continue
                    nums = [float(v) for v in pl.text.split()]
                    if len(nums) < 6:
                        continue
                    pts = [to_px(nums[k], nums[k + 1]) for k in range(0, len(nums) - 1, 2)]
                    if len(pts) < 3:
                        continue

                    if art in ("Strasse_Weg", "Bahn"):
                        d_road.polygon(pts, fill=255)
                        d_grass.polygon(pts, fill=0)
                        d_pave.polygon(pts, fill=0)
                    elif art in ("Trottoir", "uebrige_befestigte", "Verkehrsinsel", "Gebaeude"):
                        d_pave.polygon(pts, fill=255)
                        d_grass.polygon(pts, fill=0)
                        d_road.polygon(pts, fill=0)
                    elif art in ("Gartenanlage", "uebrige_humusierte", "Acker_Wiese_Weide"):
                        d_grass.polygon(pts, fill=255)
                        d_pave.polygon(pts, fill=0)
                        d_road.polygon(pts, fill=0)
                    elif "Wald" in art or "Gehoelz" in art or art == "Bestockte":
                        d_forest.polygon(pts, fill=255)
                        d_grass.polygon(pts, fill=0)
                    elif art in ("Gewaesser_stehendes", "Gewaesser_fliessendes", "Wasserbecken"):
                        d_pave.polygon(pts, fill=180)
                        d_grass.polygon(pts, fill=0)

    print("  AV LCSF classes found:", art_counts)

    # Convert to numpy float weights & apply very light 0.8px AA smoothing (keeps edges razor crisp!)
    r_arr = gaussian_filter(np.array(img_road, dtype=np.float32) / 255.0, sigma=0.7)
    g_arr = gaussian_filter(np.array(img_grass, dtype=np.float32) / 255.0, sigma=0.7)
    b_arr = gaussian_filter(np.array(img_pave, dtype=np.float32) / 255.0, sigma=0.7)
    f_arr = gaussian_filter(np.array(img_forest, dtype=np.float32) / 255.0, sigma=0.9)

    # Steep cliffs (>0.38 slope) blend into cliff/forest channel
    steep = np.clip((slope - 0.36) / 0.32, 0.0, 1.0)
    f_arr = np.maximum(f_arr, steep * 0.85)

    # Normalize across R(road), G(grass), B(sidewalk/plaza/cobble), A(forest/cliff)
    # Note: store R, G, B in RGB PNG (since 1 - R - G - B = forest/cliff with zero alpha premultiplication bugs!)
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

    out_path = os.path.join(OUT_DIR, "terrain_cadastral.png")
    Image.fromarray(rgb, mode="RGB").save(out_path, optimize=True)
    print(f"[cadastral] saved {out_path} ({os.path.getsize(out_path)/1024:.1f} KB)")
    print(f"  Avg surface mix: Road={w_r.mean()*100:.1f}%, Grass={w_g.mean()*100:.1f}%, Paved/Sidewalk/Plaza={w_b.mean()*100:.1f}%, Forest/Cliff={w_f.mean()*100:.1f}%")


def build_real_zug_props(terrain_sampler):
    """Extract 100% REAL City of Zug fountains, benches, playgrounds, trash bins & cafés/POIs."""
    with open(os.path.join(RAW_DIR, "stadtmobiliar_zug.geojson"), encoding="utf-8") as f:
        sm = json.load(f)

    fountains = []
    benches = []
    playgrounds = []
    bins = []

    for feat in sm.get("features", []):
        geom = feat.get("geometry")
        if not geom or geom.get("type") != "Point":
            continue
        lon, lat = geom["coordinates"][:2]
        e, n = wgs84_to_lv95(lat, lon)
        lx, lz = lv95_to_local(e, n)
        if abs(lx) > HALF_SIZE - 8 or abs(lz) > HALF_SIZE - 8:
            continue
        ly = terrain_sampler(lx, lz)
        if ly < 0.25:
            continue
        kat = feat.get("properties", {}).get("kategorie", "")
        pt = [round(lx, 2), round(ly, 2), round(lz, 2)]
        if "Brunnen" in kat:
            fountains.append(pt)
        elif "Sitzbaenke" in kat:
            benches.append(pt)
        elif "Spielplaetze" in kat:
            playgrounds.append(pt)
        elif "Abfall" in kat:
            bins.append(pt)

    with open(os.path.join(RAW_DIR, "pois_zug.geojson"), encoding="utf-8") as f:
        pj = json.load(f)

    cafes = []
    named_pois = []
    for feat in pj.get("features", []):
        geom = feat.get("geometry")
        if not geom or geom.get("type") != "Point":
            continue
        c0, c1 = geom["coordinates"][:2]
        # Auto-detect LV95 vs WGS84 coordinates!
        if c0 > 1000000:
            e, n = float(c0), float(c1)
        else:
            e, n = wgs84_to_lv95(float(c1), float(c0))
        lx, lz = lv95_to_local(e, n)
        if abs(lx) > HALF_SIZE - 10 or abs(lz) > HALF_SIZE - 10:
            continue
        ly = terrain_sampler(lx, lz)
        if ly < 0.2:
            continue
        props = feat.get("properties", {})
        kat = str(props.get("kategorie") or "")
        title = str(props.get("name") or props.get("bildbeschreibungen_deutsch") or "")
        title = title.replace("Foto: ", "").replace("Foto:", "").strip()
        if not title:
            desc = str(props.get("beschreibung_deutsch") or "").strip()
            title = desc.split(".")[0][:42] if desc else kat.title()

        if kat in ("cafe", "restaurant", "bar"):
            cafes.append({"x": round(lx, 2), "y": round(ly, 2), "z": round(lz, 2), "name": title[:48], "kat": kat})
        if title and kat in ("sight", "art", "cafe", "restaurant", "nature", "shopping"):
            named_pois.append({"x": round(lx, 2), "y": round(ly, 2), "z": round(lz, 2), "name": title[:48], "kat": kat})

    print(
        f"[stadtmobiliar] REAL Zug items in slice: fountains={len(fountains)}, "
        f"benches={len(benches)}, playgrounds={len(playgrounds)}, bins={len(bins)}, "
        f"cafes/restaurants={len(cafes)}, named POIs={len(named_pois)}"
    )
    return {
        "fountains": fountains,
        "benches": benches,
        "playgrounds": playgrounds,
        "bins": bins,
        "cafes": cafes,
        "pois": named_pois,
    }


def main():
    # Load existing terrain grid from zug_altstadt.json
    with open(os.path.join(OUT_DIR, "zug_altstadt.json"), encoding="utf-8") as f:
        base_data = json.load(f)

    lake_level = float(base_data["meta"]["lakeLevel"])
    grid_n = int(base_data["terrain"]["gridN"])
    heights = np.array(base_data["terrain"]["heights"], dtype=np.float32).reshape((grid_n, grid_n))

    def terrain_sampler(lx: float, lz: float) -> float:
        fx = np.clip((lx + HALF_SIZE) / (2 * HALF_SIZE) * (grid_n - 1), 0, grid_n - 1.001)
        fz = np.clip((lz + HALF_SIZE) / (2 * HALF_SIZE) * (grid_n - 1), 0, grid_n - 1.001)
        x0, z0 = int(fx), int(fz)
        dx, dz = fx - x0, fz - z0
        return float(
            heights[z0, x0] * (1 - dx) * (1 - dz)
            + heights[z0, x0 + 1] * dx * (1 - dz)
            + heights[z0 + 1, x0] * (1 - dx) * dz
            + heights[z0 + 1, x0 + 1] * dx * dz
        )

    img_sampler = SwissImageSampler()

    # 1. Bake 2048x2048 Amtliche Vermessung cadastral ground texture!
    bake_cadastral_ground_map(heights, grid_n)

    # 2. Parse EXACT 3D CityGML roofs & walls + swissIMAGE colors!
    b3d = parse_citygml_buildings(lake_level, img_sampler, terrain_sampler)
    b3d_path = os.path.join(OUT_DIR, "zug_buildings_v2.json")
    with open(b3d_path, "w", encoding="utf-8") as f:
        json.dump(b3d, f, separators=(",", ":"))
    print(f"[SUCCESS] Wrote {b3d_path} ({os.path.getsize(b3d_path)/1024:.1f} KB)")

    # 3. Extract REAL City of Zug Stadtmobiliar & POIs!
    props_v2 = build_real_zug_props(terrain_sampler)
    props_path = os.path.join(OUT_DIR, "zug_props_v2.json")
    with open(props_path, "w", encoding="utf-8") as f:
        json.dump(props_v2, f, separators=(",", ":"))
    print(f"[SUCCESS] Wrote {props_path} ({os.path.getsize(props_path)/1024:.1f} KB)")


if __name__ == "__main__":
    main()
