import os
import glob
import math
import struct
import xml.etree.ElementTree as ET
import numpy as np
from shapely.geometry import Polygon, MultiPolygon, LineString
from shapely.ops import unary_union

import region as R
from av_bridges import BEAM_REACH, SLAB, PlateRule
from av_shapes import add_wall, ground_range, largest, polygon_parts, rings, wall_outline
from map_box import clip_polygon

# the map being built (--region, see region.py)
RAW_DIR = R.RAW_DIR
AV_DIR = R.AV_DIR
OUT_DIR = R.OUT_DIR

ORIGIN_E = R.ORIGIN_E
ORIGIN_N = R.ORIGIN_N
MAX_WALL_COLLIDER_WIDTH = 2.5  # mean width (2*area/perimeter) above which a 'Mauer' is a walkable terrace
MIN_X, MAX_X = R.MIN_X, R.MAX_X
MIN_Z, MAX_Z = R.MIN_Z, R.MAX_Z


def lv95_to_local(e: float, n: float):
    return (e - ORIGIN_E, -(n - ORIGIN_N))


def triangulate_2d_ring(pts2d, top_y):
    """
    Ear-clipping triangulation in XZ plane (CCW winding -> +Y upward normal in Three.js).
    top_y can be a single float or a per-vertex sequence of floats matching pts2d.
    """
    pts = list(pts2d)
    per_v = not isinstance(top_y, (int, float))
    ys = list(top_y) if per_v else None
    if len(pts) >= 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 1e-4:
        pts = pts[:-1]
        if ys is not None and len(ys) > len(pts):
            ys = ys[:-1]
    n = len(pts)
    if n < 3:
        return []

    # Signed area in (X, Z): in Three.js right-handed (X right, Y up, Z toward viewer),
    # (b-a) x (c-a) has Y = -((bx-ax)*(cz-az) - (bz-az)*(cx-ax)).
    # So negative 2D shoelace cross product gives +Y upward normal!
    area2 = sum(pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1] for i in range(n))
    if area2 > 0:
        pts.reverse()
        if ys is not None:
            ys.reverse()

    def y_at(idx):
        return ys[idx] if ys is not None else top_y

    def cross_xz(a, b, c):
        # Negative shoelace cross -> positive when triangle has +Y normal
        return -((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))

    def in_tri(p, a, b, c):
        return cross_xz(a, b, p) >= -1e-6 and cross_xz(b, c, p) >= -1e-6 and cross_xz(c, a, p) >= -1e-6

    idxs = list(range(n))
    tris = []
    guard = 0
    while len(idxs) > 3 and guard < n * n:
        guard += 1
        found = False
        m = len(idxs)
        for i in range(m):
            ia, ib, ic = idxs[(i - 1) % m], idxs[i], idxs[(i + 1) % m]
            a, b, c = pts[ia], pts[ib], pts[ic]
            if cross_xz(a, b, c) <= 1e-6:
                continue
            if not any(in_tri(pts[idxs[j]], a, b, c) for j in range(m) if idxs[j] not in (ia, ib, ic)):
                tris.append(((a[0], y_at(ia), a[1]), (b[0], y_at(ib), b[1]), (c[0], y_at(ic), c[1])))
                idxs.pop(i)
                found = True
                break
        if not found:
            break
    if len(idxs) == 3:
        ia, ib, ic = idxs[0], idxs[1], idxs[2]
        a, b, c = pts[ia], pts[ib], pts[ic]
        tris.append(((a[0], y_at(ia), a[1]), (b[0], y_at(ib), b[1]), (c[0], y_at(ic), c[1])))
    return tris


def push_quad(buf, p0, p1, p2, p3):
    """Push quad (p0 -> p1 -> p2 -> p3) as 2 triangles."""
    buf.extend([
        p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2],
        p0[0], p0[1], p0[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2],
    ])


def subdivide_ring(pts2d, max_seg_len: float = 5.0):
    """Insert intermediate vertices along long edges so sloped walls hug curved hillsides."""
    out = []
    n = len(pts2d)
    for i in range(n):
        x0, z0 = pts2d[i]
        x1, z1 = pts2d[(i + 1) % n]
        out.append((x0, z0))
        d = math.hypot(x1 - x0, z1 - z0)
        if d > max_seg_len:
            steps = min(12, int(math.ceil(d / max_seg_len)))
            for k in range(1, steps):
                t = k / steps
                out.append((x0 + (x1 - x0) * t, z0 + (z1 - z0) * t))
    return out


def extrude_prism(side_buf, top_buf, pts2d, bot_y, top_y):
    """
    Extrude a 2D polygon ring into side quads + triangulated top cap.
    bot_y and top_y can each be a single float or a per-vertex sequence matching pts2d.
    """
    pts = list(pts2d)
    per_bot = not isinstance(bot_y, (int, float))
    per_top = not isinstance(top_y, (int, float))
    bys = list(bot_y) if per_bot else None
    tys = list(top_y) if per_top else None

    if len(pts) >= 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 1e-4:
        pts = pts[:-1]
        if bys is not None and len(bys) > len(pts):
            bys = bys[:-1]
        if tys is not None and len(tys) > len(pts):
            tys = tys[:-1]
    n = len(pts)
    if n < 3:
        return
    # Orient pts so top normal is +Y (area2 < 0)
    area2 = sum(pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1] for i in range(n))
    if area2 > 0:
        pts.reverse()
        if bys is not None:
            bys.reverse()
        if tys is not None:
            tys.reverse()

    for a, b, c in triangulate_2d_ring(pts, tys if tys is not None else top_y):
        top_buf.extend([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]])

    for i in range(n):
        j = (i + 1) % n
        x0, z0 = pts[i]
        x1, z1 = pts[j]
        by0 = bys[i] if bys is not None else bot_y
        by1 = bys[j] if bys is not None else bot_y
        ty0 = tys[i] if tys is not None else top_y
        ty1 = tys[j] if tys is not None else top_y
        push_quad(
            side_buf,
            (x0, by0, z0),
            (x1, by1, z1),
            (x1, ty1, z1),
            (x0, ty0, z0),
        )


def fit_terrain_plane(pts2d, sample_h):
    """Fit least-squares plane h(x, z) = a*x + b*z + c over pts2d. Returns (a, b, c)."""
    xs = np.array([p[0] for p in pts2d], dtype=np.float64)
    zs = np.array([p[1] for p in pts2d], dtype=np.float64)
    hs = np.array([sample_h(p[0], p[1]) for p in pts2d], dtype=np.float64)
    mx, mz = float(xs.mean()), float(zs.mean())
    A = np.column_stack([xs - mx, zs - mz, np.ones_like(xs)])
    coef, _, _, _ = np.linalg.lstsq(A, hs, rcond=None)
    a, b, c0 = float(coef[0]), float(coef[1]), float(coef[2])
    c = c0 - a * mx - b * mz
    return a, b, c


def extract_polygons(geom):
    """Yield valid Polygon parts from any Shapely geometry / GeometryCollection."""
    if geom.is_empty:
        return
    if geom.geom_type == "Polygon":
        yield geom
    elif geom.geom_type in ("MultiPolygon", "GeometryCollection"):
        for g in geom.geoms:
            yield from extract_polygons(g)


def build_staircase_mesh(stair_buf, cheek_buf, pg: Polygon, sample_h, ground):
    """
    Build terrain-conforming, polygon-clipped 3D outdoor steps for a surveyed AV 'wichtige_Treppe':
    - Fits the local terrain slope plane to align steps with true elevation contours
      (snapping to MRR axis only for clean rectangular stairs aligned with the slope)
    - Clips every individual step tread strictly to the actual surveyed AV polygon so stairs
      never balloon out onto plazas/benches or slice diagonally into cross-sloped ground
    - Emits light stone treads (stair_buf) and darker textured stone risers/cheeks (cheek_buf)
    """
    pg_s = pg.simplify(0.22, preserve_topology=True)
    if pg_s.is_empty or pg_s.geom_type != "Polygon":
        pg_s = pg
    if not pg_s.is_valid:
        pg_s = pg_s.buffer(0)
        if pg_s.is_empty or pg_s.geom_type != "Polygon":
            return False

    ext_pts = list(pg_s.exterior.coords)[:-1]
    if len(ext_pts) < 3:
        return False

    # Sample boundary + centroid + interior grid for robust terrain plane fit
    sample_pts = list(ext_pts)
    c_pt = pg_s.representative_point()
    sample_pts.append((c_pt.x, c_pt.y))
    minx, minz, maxx, maxz = pg_s.bounds
    for gx in (0.25, 0.5, 0.75):
        for gz in (0.25, 0.5, 0.75):
            px = minx + (maxx - minx) * gx
            pz = minz + (maxz - minz) * gz
            sample_pts.append((px, pz))

    a, b, c_plane = fit_terrain_plane(sample_pts, sample_h)
    grad_mag = math.hypot(a, b)
    hs_ext = [sample_h(p[0], p[1]) for p in ext_pts]
    real_dh = max(hs_ext) - min(hs_ext)

    # Skip flat plaza patches where DEM shows virtually no climb
    if real_dh < 0.30 and grad_mag < 0.06:
        return False
    if grad_mag < 1e-4:
        return False

    ux, uz = a / grad_mag, b / grad_mag

    # For clean rectangular staircases, snap climb axis to MRR if within ~25 deg of terrain gradient,
    # or up to 45 deg off where the flight still climbs that way: steps cut slantwise look broken
    mrr = pg_s.minimum_rotated_rectangle
    if mrr.geom_type == "Polygon" and mrr.area > 1e-4:
        fill_ratio = pg_s.area / mrr.area
        if fill_ratio >= 0.78:
            mc = list(mrr.exterior.coords)[:4]
            if len(mc) == 4:
                best_dot = 0.0
                best_dir = None
                for (p0, p1) in ((mc[0], mc[1]), (mc[1], mc[2])):
                    elen = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
                    if elen < 0.5:
                        continue
                    dx, dz = (p1[0] - p0[0]) / elen, (p1[1] - p0[1]) / elen
                    dot = dx * ux + dz * uz
                    if abs(dot) > best_dot:
                        best_dot = abs(dot)
                        best_dir = (dx, dz) if dot >= 0 else (-dx, -dz)
                if best_dir is not None:
                    dx, dz = best_dir
                    run = [p[0] * dx + p[1] * dz for p in ext_pts]
                    wide = [p[1] * dx - p[0] * dz for p in ext_pts]
                    run, wide = max(run) - min(run), max(wide) - min(wide)
                    climbs = (a * dx + b * dz) * run >= 0.32 and min(run - 1.2, wide - 0.8) >= 0 and abs(b * dx - a * dz) * wide <= 1.2
                    if best_dot >= 0.90 or (best_dot >= 0.70 and climbs):
                        ux, uz = best_dir

    # Perpendicular horizontal axis v
    vx, vz = -uz, ux

    # Project polygon onto climb axis u and width axis v
    s_vals = [p[0] * ux + p[1] * uz for p in ext_pts]
    w_vals = [p[0] * vx + p[1] * vz for p in ext_pts]
    s_min, s_max = min(s_vals), max(s_vals)
    w_min, w_max = min(w_vals), max(w_vals)
    climb_len = s_max - s_min
    width_len = w_max - w_min

    if climb_len < 1.2 or width_len < 0.8 or climb_len > 48.0 or width_len > 38.0:
        return False

    # Effective climb along u from the fitted plane
    slope_u = max(0.0, a * ux + b * uz)
    dh_plane = slope_u * climb_len
    if dh_plane < 0.30:
        return False

    # The steps stand on the drawn ground, which is smoother than the heights the flight was found with
    drawn = fit_terrain_plane(sample_pts, ground)
    climb = max(0.4, (drawn[0] * ux + drawn[1] * uz) * climb_len)
    n_steps = max(2, min(12, int(round(climb / 0.2))))
    n_steps = min(n_steps, max(2, int(climb_len / 0.42)))
    if n_steps < 2:
        return False

    # Check if there is still extreme cross-slope across the width (rare after gradient alignment)
    cross_slope = abs(a * vx + b * vz)
    if cross_slope * width_len > 1.2 and pg_s.area > 30.0:
        return False

    def uv_to_xz(s_val, w_val):
        return (s_val * ux + w_val * vx, s_val * uz + w_val * vz)

    built_any = False
    pad_w = 2.0
    prev_yt = -1e9

    for s_idx in range(n_steps):
        s0 = s_min + (s_idx / n_steps) * climb_len
        s1 = s_min + ((s_idx + 1) / n_steps) * climb_len
        strip = Polygon([
            uv_to_xz(s0, w_min - pad_w),
            uv_to_xz(s1, w_min - pad_w),
            uv_to_xz(s1, w_max + pad_w),
            uv_to_xz(s0, w_max + pad_w),
        ])
        sliced = pg_s.intersection(strip)
        for part in extract_polygons(sliced):
            if part.area < 0.14:
                continue
            p_simp = part.simplify(0.15, preserve_topology=True)
            if p_simp.is_empty or p_simp.geom_type != "Polygon":
                p_simp = part
            p_pts = list(p_simp.exterior.coords)[:-1]
            if len(p_pts) < 3:
                continue
            p_c = p_simp.representative_point()
            h_min_p, h_max_p = ground_range(p_simp, ground, 0.5)

            # Tread sits cleanly above local ground on the entire slice (no sawtooth burial)
            # while staying closely anchored to the terrain (no floating blocks)
            plane_h = drawn[0] * p_c.x + drawn[1] * p_c.y + drawn[2] + 0.14
            yt = max(h_max_p + 0.05, min(plane_h, h_min_p + 0.45))
            if h_max_p > R.LAKE_FLOOR:  # above the water, except on dry land lower than the lake
                yt = max(0.42, yt)
            if prev_yt > -1e8 and yt < prev_yt + 0.06:
                yt = max(min(prev_yt + 0.12, h_max_p + 0.35), h_max_p + 0.05)
            prev_yt = yt

            bot_y = h_min_p - 0.45
            extrude_prism(cheek_buf, stair_buf, p_pts, bot_y, yt)
            built_any = True

    return built_any


BRIDGE_DECK_MARGIN = 0.6  # AV outline may reach this far past the drawn deck edge (kerbs, railings)
BRIDGE_DECK_COVER = 0.8   # share of an AV footbridge outline under a drawn deck -> the deck replaces it
# Road & foot decks alone: the survey outline is often wider than the drawn deck (sidewalks, wing slabs),
# and anything this far onto one is the same bridge (2026-12: real footways overlap 0 %, duplicates 44-70 %).
ROAD_DECK_COVER = 0.4
# Edge beams and railings are filed as their own thin outline just beside the deck: part of the same bridge.
EDGE_BEAM_WIDTH = 1.0  # mean width (2 * area / perimeter)
EDGE_BEAM_REACH = 1.5  # beyond the deck area (which already includes BRIDGE_DECK_MARGIN)


LEFT_TO_DECK = "left to a drawn deck"
RAIL_DECK_HALF_W = 2.35 + 1.6  # ballast half-width drawn by transit.ts + the surveyed deck's edge beams
RAIL_DECK_COVER = 0.6  # rail bridge edge beams are long thin strips that run on past the span onto the abutments


def bridge_deck_area(road_bridges, rail_bridges=None):
    """
    Plan area of the bridge decks the renderer draws from manifest.roadBridges and from the
    `bridge` pieces of manifest.railTracks (see transit.ts).
    """
    decks = []
    for pts in rail_bridges or []:
        line = [(p[0], p[2]) for p in pts]
        if len(line) >= 2:
            decks.append(LineString(line).buffer(RAIL_DECK_HALF_W, cap_style=2))
    for b in road_bridges or []:
        line = [(p[0], p[2]) for p in b["pts"]]
        if len(line) < 2:
            continue
        half_w = b["w"] * 0.5 + 0.4 if b.get("w") else (1.65 if b.get("kind") == "foot" else 3.4)
        decks.append(LineString(line).buffer(half_w + BRIDGE_DECK_MARGIN, cap_style=2))
    return unary_union(decks) if decks else None


def build_av_structures(sample_h, wall_colliders=None, road_bridges=None, rail_tracks=None, rivers=None,
                        river_widths=None, mesh_h=None):
    """
    If `wall_colliders` is a list, the plan outlines of all drawn thin 'Mauer' walls are appended
    to it as shapely Polygons (with staircases & footbridges cut out so they stay passable).

    `road_bridges` (manifest.roadBridges) are the decks drawn at their surveyed 3D level. An AV
    footbridge outline lying under one is the same bridge: its flat slab would sit below the arched
    deck, so it is not drawn (it still counts as a passage through wall colliders).
    The `bridge` pieces of `rail_tracks` (manifest.railTracks) do the same for rail bridges: AV files
    their decks and edge beams as 'Bruecke_Passerelle' too, and drawn as footbridge slabs they would lie
    on the road under the span. Of the rest only those are drawn where something passes below, such as an
    open stream (`rivers`, manifest.rivers): see av_bridges.py.

    `sample_h` is the 4 m heightmap (what is lake, what is worth drawing), `mesh_h` the coarser ground the
    game draws (make_mesh_sampler): walls, steps and plates stand on that one, or they would sink into it.

    Parse all 50 ms:SOSF Amtliche Vermessung tiles and bake compact 3D meshes into av_structures.bin:
    - Retaining walls & stone courtyard walls ('Mauer')
    - Stepped outdoor staircases & ramps ('wichtige_Treppe')
    - Surveyed Lake Zug wooden piers & jetties ('Landungssteg') + mooring posts
    - Surveyed pedestrian footbridges ('Bruecke_Passerelle')
    """
    wall_sides = []
    wall_caps = []
    stair_treads = []
    pier_wood = []
    pier_posts = []

    def ground(x, z):
        """Drawn ground, but no lower than the lake surface (the mesh dips to -1.8 under the lake)."""
        m, h = (mesh_h or sample_h)(x, z), sample_h(x, z)
        return m if h <= R.LAKE_FLOOR else max(m, min(h, 0.24))

    def is_lake(x, z):
        return R.LAKE_FLOOR < sample_h(x, z) <= 0.14

    seen = set()
    cnt_wall = cnt_stair = cnt_pier = cnt_bridge = cnt_bridge_dup = 0
    rail_bridges = [t["pts"] for t in rail_tracks or [] if t.get("bridge")]
    deck_area = bridge_deck_area(road_bridges, rail_bridges)
    rail_deck_area = bridge_deck_area(None, rail_bridges)
    road_deck_area = bridge_deck_area(road_bridges)
    wall_outlines = []     # plan outline of every drawn wall
    passage_outlines = []  # staircases & footbridges: must stay walkable through walls
    footbridges = []       # (outline, simplified ring, cx, cz), drawn after all tiles are read

    for gml_path in sorted(glob.glob(os.path.join(AV_DIR, "sosf_*.gml"))):
        tree = ET.parse(gml_path)
        for elem in tree.getroot().iter():
            if not elem.tag.endswith("SOSF"):
                continue
            fid = elem.attrib.get("{http://www.opengis.net/gml}id", "")
            tid = ""
            art = ""
            for c in elem:
                if c.tag.endswith("TID") and c.text:
                    tid = c.text.strip()
                elif c.tag.endswith("Art") and c.text:
                    art = c.text.strip()
            key = tid or fid
            if key and key in seen:
                continue
            if key:
                seen.add(key)

            if art not in ("Mauer", "wichtige_Treppe", "Landungssteg", "Bruecke_Passerelle"):
                continue

            for pts, holes in rings(elem, lv95_to_local):
                cx = sum(p[0] for p in pts) / len(pts)
                cz = sum(p[1] for p in pts) / len(pts)
                if not (MIN_X + 8 <= cx <= MAX_X - 8 and MIN_Z + 8 <= cz <= MAX_Z - 8):
                    continue

                pg = Polygon(pts)
                if not pg.is_valid:
                    pg = pg.buffer(0)
                if pg.is_empty or pg.geom_type != "Polygon":
                    continue
                pg = largest(clip_polygon(pg))
                if pg is None:
                    continue

                if art == "Mauer":
                    if pg.area < 2.2 or pg.area > 900.0:
                        continue
                    # (this coarse outline only decides what is worth drawing, see wall_outline)
                    simp = pg.simplify(0.38, preserve_topology=True)
                    if simp.is_empty or simp.geom_type != "Polygon":
                        continue
                    spts = list(simp.exterior.coords)[:-1]
                    if len(spts) < 3 or len(spts) > 36:
                        continue
                    hs = [sample_h(p[0], p[1]) for p in spts]
                    min_h, max_h = min(hs), max(hs)
                    if max_h < 0.3:
                        continue
                    slope_dh = max_h - min_h
                    if slope_dh < 0.38 and pg.area < 4.0:
                        continue  # skip tiny flat garden curbs to keep triangle count lean!
                    # A wall round a yard comes as an outline with the yard as its hole
                    whole = pg.difference(unary_union([Polygon(h).buffer(0) for h in holes])) if holes else pg
                    for part in polygon_parts(whole):
                        outline = wall_outline(part)
                        if part.area >= 0.1 and add_wall(wall_sides, wall_caps, outline, ground):
                            wall_outlines.append(outline)
                    cnt_wall += 1

                elif art == "wichtige_Treppe":
                    if pg.area < 2.4 or pg.area > 420.0:
                        continue
                    if R.LAKE_FLOOR < sample_h(cx, cz) < 0.35:
                        continue
                    passage_outlines.append(pg)
                    if build_staircase_mesh(stair_treads, wall_sides, pg, sample_h, ground):
                        cnt_stair += 1

                elif art == "Landungssteg":
                    if pg.area < 3.0 or pg.area > 1800.0:
                        continue
                    simp = pg.simplify(0.35, preserve_topology=True)
                    if simp.is_empty or simp.geom_type != "Polygon":
                        continue
                    spts = list(simp.exterior.coords)[:-1]
                    if len(spts) < 3:
                        continue
                    # Surveyed Lake Zug piers sit right over the water at +0.94m!
                    extrude_prism(pier_wood, pier_wood, spts, 0.22, 0.94)
                    # Place wooden mooring pilings every ~5.5m along pier perimeter
                    for i in range(len(spts)):
                        p0 = spts[i]
                        p1 = spts[(i + 1) % len(spts)]
                        elen = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
                        if elen >= 2.2:
                            n_p = max(1, int(elen / 5.5))
                            for k in range(n_p):
                                t = (k + 0.5) / n_p
                                px = p0[0] + (p1[0] - p0[0]) * t
                                pz = p0[1] + (p1[1] - p0[1]) * t
                                if sample_h(px, pz) < 0.65:
                                    pier_posts.extend([round(px, 2), 0.55, round(pz, 2)])
                    cnt_pier += 1

                elif art == "Bruecke_Passerelle":
                    if pg.area < 5.0 or pg.area > 1200.0:
                        continue
                    simp = pg.simplify(0.4, preserve_topology=True)
                    if simp.is_empty or simp.geom_type != "Polygon":
                        continue
                    footbridges.append((pg, list(simp.exterior.coords)[:-1], cx, cz))

    # Footbridges come last: an edge beam is judged together with the deck slab it belongs to.
    def is_thin(pg):
        return 2.0 * pg.area / pg.length <= EDGE_BEAM_WIDTH

    def drawn_elsewhere(pg):
        if road_deck_area is not None and is_thin(pg) and pg.distance(road_deck_area) <= EDGE_BEAM_REACH:
            return True
        return any(
            area is not None and pg.intersection(area).area >= cover * pg.area
            for area, cover in ((deck_area, BRIDGE_DECK_COVER), (rail_deck_area, RAIL_DECK_COVER),
                                (road_deck_area, ROAD_DECK_COVER))
        )

    rule = PlateRule(ground, is_lake, road_bridges or (), rail_tracks or (), rivers or (), river_widths or [3.0] * len(rivers or ()))
    verdicts = []
    for pg, spts, _, _ in footbridges:
        share = max((pg.intersection(a).area / pg.area for a in (road_deck_area, rail_deck_area) if a is not None), default=0.0)
        verdicts.append((LEFT_TO_DECK, None, None) if drawn_elsewhere(pg) else rule.judge(pg, share))

    # An edge beam or railing filed beside a slab goes the way of that slab: left out, or part of the plate.
    slabs = [k for k, f in enumerate(footbridges) if not is_thin(f[0])]
    beams = {}
    for i, (pg, _, _, _) in enumerate(footbridges):
        if not is_thin(pg) or verdicts[i][0] == LEFT_TO_DECK:
            continue
        near = min(slabs, key=lambda k: pg.distance(footbridges[k][0]), default=None)
        if near is not None and pg.distance(footbridges[near][0]) <= BEAM_REACH:
            verdicts[i] = ("edge beam of a slab", None, None)
            beams.setdefault(near, []).append(pg)

    why = {}
    for i, ((pg, spts, _, _), (dropped, kept, deck)) in enumerate(zip(footbridges, verdicts)):
        passage_outlines.append(Polygon(spts) if len(spts) >= 3 else pg)
        if not dropped and not 3 <= len(spts) <= 32:
            dropped = "outline too complex"
        reason = "not drawn: " + dropped if dropped else "plate over " + kept
        why[reason] = why.get(reason, 0) + 1
        if dropped:
            cnt_bridge_dup += 1
            continue
        if beams.get(i):
            # (closes the hairline between the two outlines)
            pg = largest(unary_union([pg, *beams[i]]).buffer(BEAM_REACH / 2, join_style=2).buffer(-BEAM_REACH / 2, join_style=2))
            spts = list(pg.simplify(0.4).exterior.coords)[:-1]
        low = 0.95 if any(is_lake(*p) for p in spts) or kept == "the lake" else -math.inf  # like the piers
        top_ys = [max(low, float(y)) for y in deck.top(spts, rule.waters(pg))]
        extrude_prism(wall_sides, wall_caps, spts, [y - SLAB for y in top_ys], top_ys)
        cnt_bridge += 1
    for reason, n in sorted(why.items(), key=lambda q: -q[1]):
        print(f"[av_sosf]   {n:4d} bridge outlines {reason}")

    if wall_colliders is not None:
        passages = unary_union([p.buffer(0.6) for p in passage_outlines if p.is_valid]) if passage_outlines else None
        n_thick = n_cut = 0
        for wp in wall_outlines:
            if not wp.is_valid:
                wp = wp.buffer(0)
            if wp.is_empty or wp.length <= 0:
                continue
            # Only real (thin) walls block. Broad 'Mauer' slabs are terraces/platforms people walk on.
            if 2.0 * wp.area / wp.length > MAX_WALL_COLLIDER_WIDTH:
                n_thick += 1
                continue
            g = wp
            if passages is not None and wp.intersects(passages):
                g = wp.difference(passages)
                n_cut += 1
            for part in getattr(g, "geoms", [g]):
                if part.geom_type == "Polygon" and not part.is_empty and part.area >= 0.5:
                    wall_colliders.append(part)
        print(f"[av_sosf] wall colliders: {len(wall_colliders)} outlines ({n_thick} broad terraces left walkable, {n_cut} cut open for stairs/footbridges)")

    header = [
        len(wall_sides),
        len(wall_caps),
        len(stair_treads),
        len(pier_wood),
        len(pier_posts),
    ]
    arrays = [
        np.array(a, dtype=np.float32) for a in (wall_sides, wall_caps, stair_treads, pier_wood, pier_posts) if len(a) > 0
    ]
    body = np.concatenate(arrays) if arrays else np.zeros(0, dtype=np.float32)

    out_bin = os.path.join(OUT_DIR, "av_structures.bin")
    with open(out_bin, "wb") as f:
        f.write(struct.pack("<5I", *header))
        f.write(body.tobytes())

    total_tris = (len(wall_sides) + len(wall_caps) + len(stair_treads) + len(pier_wood)) // 9
    print(
        f"[av_sosf] baked {cnt_wall} retaining walls, {cnt_stair} 3D staircases, {cnt_pier} lake piers "
        f"({len(pier_posts)//3} mooring posts), {cnt_bridge} footbridges "
        f"({cnt_bridge_dup} outlines not drawn) -> {total_tris:,} tris ({os.path.getsize(out_bin)/1024:.1f} KB)"
    )
    return out_bin


if __name__ == "__main__":
    # Load finalized 4m heightmap from OUT_DIR for standalone fast execution!
    import json
    with open(os.path.join(OUT_DIR, "world_manifest.json"), encoding="utf-8") as f:
        mf = json.load(f)
    hm = mf["meta"]["heightmap"]
    cols, rows, step = hm["cols"], hm["rows"], hm["step"]
    q = np.fromfile(os.path.join(OUT_DIR, "terrain_height_4m.bin"), dtype=np.uint16).reshape((rows, cols))
    rel = q.astype(np.float32) / hm["scale"] + hm["offset"]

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

    from build_v4_zug import make_mesh_sampler
    build_av_structures(sample_h, road_bridges=mf.get("roadBridges"), rail_tracks=mf.get("railTracks"),
                        rivers=mf.get("rivers"), river_widths=mf.get("riverWidths"),
                        mesh_h=make_mesh_sampler(sample_h, mf.get("tunnelPortals")))
