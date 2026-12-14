"""
swissTLM3D small water surfaces -> app/public/data/<map>/tlm/water.json

Reads the map's tlm3d_staubaute cache (`Wasserbecken`: mostly 5 x 9 m garden pools on the slopes)
and tlm3d_stehendes_gewaesser (`See` outlines as LINES; the map's lake, region.LAKE_NAME, is excluded:
the core build draws it; the small ponds are stitched from their pieces into rings).

basins: {"ring": [[x, z], ...], "area"}   -> raised basin with a stone rim (level from the terrain at runtime)
ponds:  {"ring": [[x, z], ...], "y"}      -> natural water surface at the surveyed level

Skipped basins: a fountain from manifest.props already drawn there (point within the outline + 3 m),
more than 30 % under building footprints (indoor or covered pools), on the lake, or on a road.

Run:  python data_pipeline\\tlm_layers\\tlm_water.py [--region <id>]
"""
from _common import *
from _common import R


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
        grow = poly.buffer(3.0)
        if any(grow.contains(Point(fx, fz)) for fx, fz in w.fountains):
            skip("fountain already drawn (manifest.props.fountains)")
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

    lines, lake_parts = [], 0
    for f in load_raw("stehendes_gewaesser")["features"]:
        if R.LAKE_NAME and R.LAKE_NAME.lower() in (f["attrs"].get("NAME") or "").lower():
            lake_parts += 1
            continue
        for path in f["paths"]:
            lines.append(ring_local(path))
    rings, loose = stitch(lines)
    ponds = []
    # An outline inside another one is an island of that pond, not a pond of its own
    outlines = [(r, Polygon([(p[0], p[1]) for p in r]).buffer(0)) for r in rings]
    outlines = [(r, pg) for r, pg in outlines if not pg.is_empty]
    islands = {i: [j for j, (_, q) in enumerate(outlines) if j != i and q.area < pg.area and pg.contains(q.representative_point())]
               for i, (_, pg) in enumerate(outlines)}
    is_island = {j for js in islands.values() for j in js}
    at_lake = 0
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
        if islands[i]:
            print(f"  pond at ({poly.centroid.x:7.1f}, {poly.centroid.y:7.1f}) has {len(islands[i])} island(s): tlmWater.layer.ts draws water over them")
        y = float(np.median([p[2] for p in r]))
        ring = list(poly.exterior.coords)[:-1]
        if not Polygon(ring).exterior.is_ccw:
            ring = ring[::-1]
        ponds.append({"ring": [[r2(a), r2(b)] for a, b in ring], "y": r2(y), "area": r2(poly.area, 1)})
        print(f"  pond {poly.area:6.0f} m2 at ({poly.centroid.x:7.1f}, {poly.centroid.y:7.1f}) level {y:6.2f}"
              f" (terrain {float(w.height(poly.centroid.x, poly.centroid.y)):6.2f})")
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
