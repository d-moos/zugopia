"""
Ground detail for the terrain shader (app/src/v3/groundMaterial.ts) and the road markings layer.
Read-only against the core world; needs the chunk splat maps (t_*.png) to exist.
The map comes from region.py (--region <id>): AV tiles from region.AV_DIR, the building register from
region.tagged("gwr"), roads from region.tlm_file("strasse"); a missing cache counts as no features.

  chunks/d_{cx}_{cz}.png   512 x 512 RGBA, texel i centred at chunk origin + (i + 0.5) * 500/512 m
      R  signed distance to the carriageway edge: (R - 128) / 32 m, positive on the carriageway
      G  unpaved road / path (gravel)
      B  rail bed (ballast)
      A  setting: 128 open country, 178 built-up, 228 old town (from GWR building density)
  tlm/roadmarks.json       dashes: centre lines as [x1, z1, x2, z2] segments
                           crossings: zebra strips as [x, z, yaw, w] (centre, yaw of the traffic
                           direction = atan2(dx, dz), w = length across the road, kerb to kerb)

"Carriageway" = an AV `Strasse_Weg` polygon that a paved swissTLM3D vehicle road runs along; only
those get kerbs. Footpaths, tracks and yards in the same AV class stay without.

Zebra crossings are not surveyed anywhere in the cached data, so they are derived: one through
each AV `Verkehrsinsel` refuge and one beside each built-up bus stop, always cut to the real
carriageway (see `crossings`).
"""
import glob
import json
import math
import os
import xml.etree.ElementTree as ET

import numpy as np
import shapely
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt, gaussian_filter
from scipy.spatial import cKDTree
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union
from shapely.prepared import prep
from shapely.strtree import STRtree

from _common import CHUNK, CHUNK_DIR, ORIGIN_E, ORIGIN_N, OUT_DIR, R, load_raw, min_rect, rect_axes, ring_local
from map_box import clip_line

SIZE = 512
SUPER = 2  # rasterise at 2x for sub-texel distances
RES = CHUNK / (SIZE * SUPER)
PAD = 32  # super-pixels of neighbouring ground, so distances run on across chunk borders
FULL = SIZE * SUPER + 2 * PAD

VEHICLE_WIDTH = {"3m Strasse": 3.0, "4m Strasse": 4.0, "6m Strasse": 6.0, "8m Strasse": 8.0,
                 "10m Strasse": 10.0}
MARKED = ("6m Strasse", "8m Strasse", "10m Strasse")
DASH, GAP = 2.5, 3.5

# Zebra crossings
CROSS_REACH = 16.0             # how far to look for the kerbs either side of the candidate (m)
CROSS_MIN, CROSS_MAX = 2.0, 12.5  # plausible kerb-to-kerb (or kerb-to-island) length (m)
CROSS_AXIS_REACH = 9.0         # a strip lies this close to a road axis (outer lane of a wide arm)
CROSS_SLIVER = 1.5             # shorter bits of asphalt on the line are ignored
CROSS_SKEW = math.radians(35)  # the road under a strip must run within this of the crossing's road
ISLAND_MAX_LEN = 30.0          # longer islands are medians: nothing says where people cross
STOP_SHIFT = 10.0              # a stop's crossing lies this far along the road, clear of the bus
STOP_SPACING = 30.0            # no stop crossing this close to another crossing
STOP_BUILT_UP = 6              # GWR buildings within 55 m for a stop to get a crossing
JUNCTION_CLEAR = 8.0


def gml_ring(el):
    nums = [float(v) for v in el.find(".//{http://www.opengis.net/gml}posList").text.split()]
    return [(nums[k] - ORIGIN_E, -(nums[k + 1] - ORIGIN_N)) for k in range(0, len(nums) - 1, 2)]


def load_av():
    """AV polygons of the classes used here, holes kept: {'road': [...], 'rail': [...], 'island': [...]}."""
    out = {"road": [], "rail": [], "island": []}
    seen = set()
    for path in sorted(glob.glob(os.path.join(R.AV_DIR, "lcsf_*.gml"))):
        for elem in ET.parse(path).getroot().iter():
            if elem.tag.split("}")[-1] != "LCSF":
                continue
            art, tid = "", elem.attrib.get("{http://www.opengis.net/gml}id", "")
            for c in elem:
                tag = c.tag.split("}")[-1]
                if tag == "Art" and c.text:
                    art = c.text.strip()
                elif tag == "TID" and c.text:
                    tid = c.text.strip()
            kind = {"Strasse_Weg": "road", "Bahn": "rail", "Verkehrsinsel": "island"}.get(art)
            if not kind or tid in seen:
                continue
            seen.add(tid)
            for poly in elem.iter("{http://www.opengis.net/gml}Polygon"):
                ext = poly.find("{http://www.opengis.net/gml}exterior")
                ring = gml_ring(ext) if ext is not None else []
                if len(ring) < 4:
                    continue
                holes = [gml_ring(h) for h in poly.findall("{http://www.opengis.net/gml}interior")]
                shape = Polygon(ring, [h for h in holes if len(h) >= 4])
                out[kind].append(shape if shape.is_valid else shape.buffer(0))
    return out


def road_axes():
    out = []
    for feat in load_raw("strasse")["features"]:
        a = feat["attrs"]
        if a.get("KUNSTBAUTE") == "Treppe":
            continue
        for path in feat["paths"]:
            pts = ring_local(path)
            if len(pts) >= 2:
                out.append((a, [(p[0], p[1]) for p in pts], LineString([(p[0], p[1]) for p in pts])))
    return out


def classify_roads(polys, axes):
    """Split the AV road polygons into (carriageway, gravel, other paved)."""
    lines = [ln for _, _, ln in axes]
    tree = STRtree(lines)
    car, gravel, paved = [], [], []
    for poly in polys:
        if poly.is_empty:
            continue
        near = [axes[i] for i in tree.query(poly.buffer(1.0), predicate="intersects")]
        veh = [(a, ln) for a, _, ln in near if a.get("OBJEKTART") in VEHICLE_WIDTH and a.get("BELAGSART") != "Natur"]
        if veh:
            length = sum(ln.intersection(poly).length for _, ln in veh)
            if length >= 5.0:
                reach = unary_union([ln.buffer(VEHICLE_WIDTH[a["OBJEKTART"]] / 2 + 3.0) for a, ln in veh])
                if reach.intersection(poly).area > 0.4 * poly.area:
                    car.append(poly)
                    continue
        natural = sum(ln.intersection(poly).length for a, _, ln in near if a.get("BELAGSART") == "Natur")
        hard = sum(ln.intersection(poly).length for a, _, ln in near if a.get("BELAGSART") == "Hart")
        (gravel if natural > hard else paved).append(poly)
    return car, gravel, paved


def rasterise(polys, x0, z0):
    img = Image.new("L", (FULL, FULL), 0)
    draw = ImageDraw.Draw(img)

    def px(ring):
        return [((x - x0) / RES + PAD - 0.5, (z - z0) / RES + PAD - 0.5) for x, z in ring]

    # Big first: a polygon lying in another one's hole is drawn again after the hole is cleared.
    for poly in sorted(polys, key=lambda p: -p.area):
        for part in getattr(poly, "geoms", [poly]):
            draw.polygon(px(part.exterior.coords), fill=255)
            for hole in part.interiors:
                draw.polygon(px(hole.coords), fill=0)
    return np.array(img) > 127


def downsample(a):
    inner = a[PAD:-PAD, PAD:-PAD]
    return inner.reshape(SIZE, SUPER, SIZE, SUPER).mean(axis=(1, 3))


def signed_distance(mask, polys, x0, z0, view):
    """
    Distance (m, positive inside, clipped to +-4) from each texel centre to the carriageway edge.
    Sign comes from the raster; near the edge the distance is exact, so bilinear filtering in the
    shader draws straight kerbs instead of pixel stairs.
    """
    inside = downsample(mask.astype(np.float32)) >= 0.5
    sd = np.where(inside, 4.0, -4.0)
    if not polys:
        return sd
    # Close hairline gaps between neighbouring AV polygons, then keep only real outline.
    area = unary_union([p.buffer(0.08) for p in polys]).buffer(-0.08)
    edge = area.boundary.intersection(view.buffer(2.0))
    segs = []
    for line in getattr(edge, "geoms", [edge]):
        xy = list(line.coords)
        segs.extend(LineString(xy[i:i + 2]) for i in range(len(xy) - 1))
    if not segs:
        return sd
    g = (np.arange(SIZE) + 0.5) * CHUNK / SIZE
    near = np.where(inside, distance_transform_edt(inside), distance_transform_edt(~inside)) < 6
    rows, cols = np.nonzero(near)
    pts = shapely.points(x0 + g[cols], z0 + g[rows])
    (idx, _), dist = STRtree(segs).query_nearest(pts, return_distance=True, all_matches=False)
    exact = shapely.contains_xy(area, x0 + g[cols[idx]], z0 + g[rows[idx]])
    sd[rows[idx], cols[idx]] = np.clip(np.where(exact, dist, -dist), -4.0, 4.0)
    return sd


def buildings():
    recs = []
    if os.path.exists(R.tagged("gwr")):
        with open(R.tagged("gwr"), encoding="utf-8") as f:
            recs = [r for r in json.load(f).values() if r.get("e") and r.get("n")]
    xz = np.array([(float(r["e"]) - ORIGIN_E, -(float(r["n"]) - ORIGIN_N)) for r in recs]).reshape(-1, 2)
    old = np.array([str(r.get("era")) == "8011" for r in recs], dtype=bool)  # GWR period "built before 1919"
    return cKDTree(xz), cKDTree(xz[old]), cKDTree(xz)


def setting_map(x0, z0, all_tree, old_tree):
    """0 open country, 0.5 built-up, 1 old town, on a 4 m grid resized to the chunk."""
    n = 128
    g = (np.arange(n) + 0.5) * CHUNK / n
    pts = np.stack(np.meshgrid(x0 + g, z0 + g), axis=-1).reshape(-1, 2)
    around = all_tree.query_ball_point(pts, 55.0, return_length=True)
    old = old_tree.query_ball_point(pts, 40.0, return_length=True)
    near = all_tree.query_ball_point(pts, 40.0, return_length=True)
    urban = np.clip((around - 2) / 4.0, 0, 1)
    # Old town: a dense cluster that is mostly old (a lone farm with barns is not).
    historic = np.clip((old - 7) / 4.0, 0, 1) * np.clip((old / np.maximum(near, 1) - 0.45) / 0.15, 0, 1)
    v = gaussian_filter((urban * 0.5 + historic * 0.5).reshape(n, n).astype(np.float32), 1.5)
    return np.array(Image.fromarray(v, mode="F").resize((SIZE, SIZE), Image.BILINEAR)), historic.sum()


def junction_tree(axes):
    """Points where three or more vehicle road axes meet."""
    ends = {}
    for a, pts, _ in axes:
        if a.get("OBJEKTART") in VEHICLE_WIDTH:
            for p in (pts[0], pts[-1]):
                key = (round(p[0]), round(p[1]))
                ends[key] = ends.get(key, 0) + 1
    junctions = np.array([k for k, n in ends.items() if n >= 3], dtype=float).reshape(-1, 2)
    return junctions, cKDTree(junctions if len(junctions) else np.zeros((1, 2)) + 1e9)


def is_surface_road(a):
    return (a.get("OBJEKTART") in VEHICLE_WIDTH and a.get("BELAGSART") != "Natur"
            and a.get("KUNSTBAUTE") in ("Keine", "k_W") and not str(a.get("STUFE", "0")).startswith("-"))


def tangent(line, p):
    s = line.project(p)
    a, b = line.interpolate(max(0.0, s - 1.0)), line.interpolate(min(line.length, s + 1.0))
    d = math.hypot(b.x - a.x, b.y - a.y) or 1.0
    return (b.x - a.x) / d, (b.y - a.y) / d


def bus_stops():
    stops = R.load_manifest().get("transitStops", [])
    return [(s["x"], s["z"]) for s in stops if s.get("mode") == "bus"]


def crossings(axes, carriageway, islands, stops, building_tree, jtree):
    """
    Zebra strips [x, z, yaw, w]. A candidate is a point on a road plus the road's direction there;
    the strip is whatever carriageway the perpendicular through it really crosses, so it always
    runs kerb to kerb (or kerb to island) and is as long as the road is wide.

      island  through the centroid of an AV Verkehrsinsel (pedestrian refuge / splitter island),
              along the island's own long side when it has one. One strip each side of it.
      stop    STOP_SHIFT along the road from a bus stop in a built-up area, when no other crossing
              is near. These are plausible, not surveyed.
    """
    roads = [(a, ln) for a, _, ln in axes if is_surface_road(a)]
    if not roads:
        return [], {"island": 0, "stop": 0}
    tree = STRtree([ln for _, ln in roads])
    island_area = unary_union([p.buffer(0.1) for p in islands])
    ground = unary_union(list(carriageway) + [island_area])

    def strips(p, t):
        nx, nz = -t[1], t[0]
        ray = LineString([(p.x - nx * CROSS_REACH, p.y - nz * CROSS_REACH),
                          (p.x + nx * CROSS_REACH, p.y + nz * CROSS_REACH)])
        hit = ray.intersection(ground)
        chord = [g for g in getattr(hit, "geoms", [hit]) if g.geom_type == "LineString" and g.distance(p) < 0.5]
        if not chord:
            return []
        rest = chord[0].difference(island_area)
        out = []
        for g in getattr(rest, "geoms", [rest]):
            if g.geom_type != "LineString" or g.length < CROSS_SLIVER:
                continue
            if not CROSS_MIN <= g.length <= CROSS_MAX:
                return []  # runs off into a side road or a forecourt: no crossing here
            mid = g.interpolate(0.5, normalized=True)
            a, ln = roads[tree.nearest(mid)]
            rt = tangent(ln, mid)
            if (a.get("KREISEL") == "Wahr" or ln.distance(mid) > CROSS_AXIS_REACH
                    or abs(rt[0] * t[0] + rt[1] * t[1]) < math.cos(CROSS_SKEW)):
                return []
            out.append([round(mid.x, 2), round(mid.y, 2), round(math.atan2(t[0], t[1]), 3), round(g.length - 0.3, 2)])
        return out

    done, kinds = [], {"island": 0, "stop": 0}

    def clear_of_others(pts, r):
        return all(math.hypot(x - c[0], z - c[1]) >= r for x, z in pts for c in done)

    for poly in sorted(islands, key=lambda q: q.area):
        _, _, length, width, yaw = min_rect(poly)
        if length > ISLAND_MAX_LEN:
            continue
        p = poly.centroid if poly.contains(poly.centroid) else poly.representative_point()
        a, ln = roads[tree.nearest(p)]
        if a.get("KREISEL") == "Wahr" or ln.distance(p) > width / 2 + 8.0:
            continue  # roundabout centre, or an island in a yard
        t = tangent(ln, p)
        if length >= 2 * width:
            (ux, uz), _ = rect_axes(yaw)
            if abs(ux * t[0] + uz * t[1]) > math.cos(math.radians(40)):
                t = (ux, uz)
        new = strips(p, t)
        if new and clear_of_others([(c[0], c[1]) for c in new], 6.0):
            done.extend(new)
            kinds["island"] += 1

    for x, z in stops:
        p = Point(x, z)
        if building_tree.query_ball_point((x, z), 55.0, return_length=True) < STOP_BUILT_UP:
            continue
        a, ln = roads[tree.nearest(p)]
        if a.get("KREISEL") == "Wahr" or ln.distance(p) > 8.0 or not clear_of_others([(x, z)], STOP_SPACING):
            continue
        s = ln.project(p)
        for shift in (STOP_SHIFT, -STOP_SHIFT):
            if not 2.0 < s + shift < ln.length - 2.0:
                continue
            q = ln.interpolate(s + shift)
            if jtree.query([q.x, q.y])[0] < JUNCTION_CLEAR:
                continue
            new = strips(q, tangent(ln, q))
            if new and clear_of_others([(c[0], c[1]) for c in new], STOP_SPACING / 2):
                done.extend(new)
                kinds["stop"] += 1
                break
    return done, kinds


def marking_dashes(axes, carriageway, junctions, jtree):
    # Keep a dash only where asphalt extends a lane to both sides of it.
    inner = unary_union(carriageway).buffer(-1.6)
    inside = prep(inner)
    dashes = []
    for a, _, line in axes:
        if (a.get("OBJEKTART") not in MARKED or a.get("BELAGSART") == "Natur" or a.get("KREISEL") == "Wahr"
                or a.get("RICHTUNGSG") == "Wahr" or a.get("KUNSTBAUTE") not in ("Keine", "k_W")
                or str(a.get("STUFE", "0")).startswith("-")):
            continue
        s = GAP
        while s + DASH < line.length - 1.0:
            p, q = line.interpolate(s), line.interpolate(s + DASH)
            s += DASH + GAP
            if len(junctions) and jtree.query([(p.x + q.x) / 2, (p.y + q.y) / 2])[0] < 11.0:
                continue
            if inside.contains(p) and inside.contains(q):
                # (the cached roads run on past the map, where no ground is drawn)
                for a1, b1 in clip_line([(round(p.x, 2), round(p.y, 2)), (round(q.x, 2), round(q.y, 2))]):
                    dashes.append([*a1, *b1])
    return dashes


def main():
    av = load_av()
    axes = road_axes()
    car, gravel, paved = classify_roads(av["road"], axes)
    print(f"[ground] AV road polygons: {len(car)} carriageway, {len(gravel)} gravel, {len(paved)} paved path")
    all_tree, old_tree, _ = buildings()

    layers = {"car": car, "gravel": gravel, "rail": av["rail"]}
    trees = {k: STRtree(v) for k, v in layers.items()}
    pad_m = PAD * RES
    written, old_cells = 0, 0
    for t_path in sorted(glob.glob(os.path.join(CHUNK_DIR, "t_*.png"))):
        _, cx, cz = os.path.splitext(os.path.basename(t_path))[0].split("_")
        cx, cz = int(cx), int(cz)
        x0, z0 = cx * CHUNK, cz * CHUNK
        view = box(x0 - pad_m, z0 - pad_m, x0 + CHUNK + pad_m, z0 + CHUNK + pad_m)
        mask = {k: rasterise([layers[k][i] for i in trees[k].query(view)], x0, z0) for k in layers}
        sd = signed_distance(mask["car"], [car[i] for i in trees["car"].query(view)], x0, z0, view)
        setting, old_n = setting_map(x0, z0, all_tree, old_tree)
        old_cells += old_n
        rgba = np.stack([
            np.clip(np.round(128 + sd * 32), 0, 255),
            downsample(mask["gravel"].astype(np.float32)) * 255,
            downsample(mask["rail"].astype(np.float32)) * 255,
            128 + setting * 100,
        ], axis=-1).astype(np.uint8)
        Image.fromarray(rgba, mode="RGBA").save(os.path.join(CHUNK_DIR, f"d_{cx}_{cz}.png"), optimize=True)
        written += 1

    junctions, jtree = junction_tree(axes)
    dashes = marking_dashes(axes, car, junctions, jtree)
    zebra, kinds = crossings(axes, car, av["island"], bus_stops(), all_tree, jtree)
    zebra = [c for c in zebra if R.in_world(c[0], c[1], -max(2.0, 0.5 * c[3]))]
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(os.path.join(OUT_DIR, "roadmarks.json"), "w", encoding="utf-8") as f:
        json.dump({"dashes": dashes, "crossings": zebra}, f, separators=(",", ":"))
    print(f"[ground] wrote {written} detail maps, {len(dashes)} centre-line dashes, {int(old_cells)} old-town cells")
    print(f"[ground] zebra crossings: {kinds['island']} at {len(av['island'])} traffic islands, "
          f"{kinds['stop']} at bus stops, {len(zebra)} strips")


if __name__ == "__main__":
    main()
