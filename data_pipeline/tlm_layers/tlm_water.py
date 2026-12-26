"""
swissTLM3D small water surfaces -> app/public/data/<map>/tlm/water.json

Reads the map's tlm3d_staubaute cache (`Wasserbecken`: mostly 5 x 9 m garden pools on the slopes)
and tlm3d_stehendes_gewaesser (`See` outlines as LINES; the map's lake, region.LAKE_NAME, is excluded:
the core build draws it; the small ponds are stitched from their pieces into rings).

basins: {"ring": [[x, z], ...], "area"}   -> raised basin with a stone rim (level from the terrain at runtime)
ponds:  {"ring": [[x, z], ...], "y"}      -> natural water surface, plus "holes" (islands) if it has any.
        The outline is the cadastral one (AV ground cover, exact to the road edges, and what the ground map
        paints as pond bed) where the cadastre has the pond, else swissTLM3D's without the carriageways.
        tlmWater.layer.ts takes the level from the drawn ground; "y" (surveyed) is its fallback.

Skipped basins: a fountain already drawn there (fountains.json), a spot where the photo check found nothing,
more than 30 % under building footprints (indoor or covered pools), on the lake, or on a road.

Run:  python data_pipeline\\tlm_layers\\tlm_water.py [--region <id>]
"""
import glob
import os
import xml.etree.ElementTree as ET

from _common import *
from _common import R

GML = "{http://www.opengis.net/gml}"


def stitch(lines, tol=0.6):
    """Join open polylines into closed rings by matching end points."""
    lines = [list(l) for l in lines if len(l) >= 2]
    rings = []
    while lines:
        cur = lines.pop(0)
        changed = True
        while changed and math.dist(cur[0][:2], cur[-1][:2]) > tol:
            changed = False
            for i, l in enumerate(lines):
                if math.dist(cur[-1][:2], l[0][:2]) <= tol:
                    cur += l[1:]
                elif math.dist(cur[-1][:2], l[-1][:2]) <= tol:
                    cur += l[::-1][1:]
                elif math.dist(cur[0][:2], l[-1][:2]) <= tol:
                    cur = l[:-1] + cur
                elif math.dist(cur[0][:2], l[0][:2]) <= tol:
                    cur = l[::-1][:-1] + cur
                else:
                    continue
                lines.pop(i)
                changed = True
                break
        if math.dist(cur[0][:2], cur[-1][:2]) <= tol and len(cur) >= 4:
            rings.append(cur)
    return rings, lines


def parts_of(shape, min_area=0.0):
    return [g for g in getattr(shape, "geoms", [shape]) if g.geom_type == "Polygon" and g.area > min_area]


def ground_cover(*arts):
    """AV ground cover polygons of these classes, holes kept (none if the map has no cadastral cache)."""
    def ring(el):
        v = [float(t) for t in el.find(f".//{GML}posList").text.split()]
        return [(v[k] - R.ORIGIN_E, -(v[k + 1] - R.ORIGIN_N)) for k in range(0, len(v) - 1, 2)]

    out, seen = [], set()
    for path in sorted(glob.glob(os.path.join(R.AV_DIR, "lcsf_*.gml"))):
        for elem in ET.parse(path).getroot().iter():
            if elem.tag.split("}")[-1] != "LCSF":
                continue
            tags = {c.tag.split("}")[-1]: (c.text or "").strip() for c in elem}
            tid = tags.get("TID") or elem.attrib.get(GML + "id", "")
            if tags.get("Art") not in arts or tid in seen:  # (the tiles overlap at their edges)
                continue
            seen.add(tid)
            for pg in elem.iter(GML + "Polygon"):
                ext = pg.find(GML + "exterior")
                if ext is not None and len(ring(ext)) >= 4:
                    out += parts_of(Polygon(ring(ext), [h for h in map(ring, pg.findall(GML + "interior")) if len(h) >= 4]).buffer(0))
    return out


def main():
    w = World()
    basins, skipped = [], {}

    def skip(reason):
        skipped[reason] = skipped.get(reason, 0) + 1

    for f in load_raw("staubaute")["features"]:
        if f["attrs"].get("OBJEKTART") != "Wasserbecken":
            skip("not a Wasserbecken")
            continue
        poly = polygon_of(f)
        if poly.is_empty or not WORLD.buffer(-2).contains(poly):
            skip("outside the world")
            continue
        if any(poly.distance(Point(fx, fz)) < fr + 0.3 for fx, fz, fr in w.fountains):
            skip("fountain already drawn (fountains.json)")
            continue
        if any(poly.distance(Point(fx, fz)) < 1.0 for fx, fz in w.no_fountains):
            skip("checked on photos: nothing there")
            continue
        g = grid_in(poly, 0.7, 0.7, 0.0)
        if not len(g):
            c = poly.centroid
            g = np.array([[c.x, c.y, 0, 0]])
        x, z = g[:, 0], g[:, 1]
        if w.building(x, z).mean() > 0.3:
            skip("under a building footprint (indoor or covered)")
            continue
        if w.lake(x, z).mean() > 0.2:
            skip("on the lake")
            continue
        if (w.rail_dist(x, z) < 3.4).any():
            skip("within 3.4 m of a rail track")
            continue
        if w.road(x, z).mean() > 0.4:
            skip("on a road (ground splat)")
            continue
        ring = list(poly.exterior.coords)[:-1]
        if not Polygon(ring).exterior.is_ccw:
            ring = ring[::-1]
        basins.append({"ring": [[r2(a), r2(b)] for a, b in ring], "area": r2(poly.area, 1)})

    lines, isle_lines, lake_parts = [], [], 0
    for f in load_raw("stehendes_gewaesser")["features"]:
        if R.LAKE_NAME and R.LAKE_NAME.lower() in (f["attrs"].get("NAME") or "").lower():
            lake_parts += 1
            continue
        for path in f["paths"]:
            (isle_lines if f["attrs"].get("OBJEKTART") == "Seeinsel" else lines).append(ring_local(path))
    rings, loose = stitch(lines)
    isles, _ = stitch(isle_lines)  # shores of islands, also of those in the lake: land, never a pond
    ponds = []
    # An outline inside another one is an island of that pond, not a pond of its own
    outlines = [(r, Polygon([(p[0], p[1]) for p in r]).buffer(0)) for r in rings + isles]
    outlines = [(r, pg) for r, pg in outlines if not pg.is_empty]
    islands = {i: [j for j, (_, q) in enumerate(outlines) if j != i and q.area < pg.area and pg.contains(q.representative_point())]
               for i, (_, pg) in enumerate(outlines)}
    is_island = {j for js in islands.values() for j in js} | {j for j, (r, _) in enumerate(outlines) if r in isles}
    at_lake = 0
    cadastre, roads = ground_cover("Gewaesser_stehendes", "Wasserbecken"), unary_union(ground_cover("Strasse_Weg"))
    drawn = set()  # cadastral ponds already used (one may cover two of swissTLM3D)
    for i, (r, poly) in enumerate(outlines):
        if i in is_island or not WORLD.contains(poly.centroid):
            continue
        # Water standing at the lake's level (a moat, a harbour basin) is lake in the terrain: the core
        # build sinks its bed and the lake shader draws it, so a pond on top would only cover its islands
        wet = poly
        for j in islands[i]:
            wet = wet.difference(outlines[j][1])
        pts = grid_in(wet, 4.0, 4.0, 0.0)
        if len(pts) and float(np.mean(w.lake(pts[:, 0], pts[:, 1]))) > 0.5:
            at_lake += 1
            print(f"  pond {poly.area:6.0f} m2 at ({poly.centroid.x:7.1f}, {poly.centroid.y:7.1f}) stands at lake level: left to the lake")
            continue
        same = [k for k, q in enumerate(cadastre)
                if q.area < 3 * poly.area and q.intersection(poly).area > 0.3 * min(q.area, poly.area)]
        if sum(cadastre[k].intersection(poly).area for k in same) > 0.4 * poly.area:  # (else only a basin in the pond)
            source, shapes = "cadastre", parts_of(unary_union([cadastre[k] for k in same if k not in drawn]))
            drawn.update(same)
        else:
            source, shapes = "swissTLM3D", parts_of(wet.difference(roads), 20.0)
        y = float(np.median([p[2] for p in r]))
        for s in shapes:
            s = s.simplify(0.05)
            holes = [[[r2(a), r2(b)] for a, b in h.coords[:-1]] for h in s.interiors]
            ponds.append({"ring": [[r2(a), r2(b)] for a, b in s.exterior.coords[:-1]], **({"holes": holes} if holes else {}),
                          "y": r2(y), "area": r2(s.area, 1)})
            print(f"  pond {s.area:6.0f} m2 at ({s.centroid.x:7.1f}, {s.centroid.y:7.1f}) {source}, "
                  f"level {y:6.2f} (terrain {float(w.height(s.centroid.x, s.centroid.y)):6.2f}), {len(holes)} island(s)")
    print(f"  basins drawn {len(basins)}, skipped {skipped}")
    print(f"  ponds {len(ponds)} ({R.LAKE_NAME or 'lake'} pieces left out: {lake_parts}, unclosed pieces: {len(loose)})")
    write_json("water.json", {
        "basins": basins,
        "ponds": ponds,
        "stats": {"basins": len(basins), "basinSkipped": skipped, "ponds": len(ponds),
                  # key name kept from the first map: outline pieces of the map's own lake (region.LAKE_NAME)
                  "lakeZugPiecesExcluded": lake_parts, "unclosedPieces": len(loose), **({"pondsAtLakeLevel": at_lake} if at_lake else {})},
    })


if __name__ == "__main__":
    main()
