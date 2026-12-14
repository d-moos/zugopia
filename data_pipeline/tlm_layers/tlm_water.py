"""
swissTLM3D small water surfaces -> app/public/data/v4/tlm/water.json

Reads raw/tlm3d_staubaute_zug_v4.json (`Wasserbecken`: mostly 5 x 9 m garden pools on the slopes)
and raw/tlm3d_stehendes_gewaesser_zug_v4.json (`See` outlines as LINES; Lake Zug is excluded, it
belongs to the lake session, and the small ponds are stitched from their pieces into rings).

basins: {"ring": [[x, z], ...], "area"}   -> raised basin with a stone rim (level from the terrain at runtime)
ponds:  {"ring": [[x, z], ...], "y"}      -> natural water surface at the surveyed level

Skipped basins: a fountain from manifest.props already drawn there (point within the outline + 3 m),
more than 30 % under building footprints (indoor or covered pools), on the lake, or on a road.

Run:  python data_pipeline\\tlm_layers\\tlm_water.py
"""
from _common import *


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
        if "zugersee" in (f["attrs"].get("NAME") or "").lower():
            lake_parts += 1
            continue
        for path in f["paths"]:
            lines.append(ring_local(path))
    rings, loose = stitch(lines)
    ponds = []
    for r in rings:
        poly = Polygon([(p[0], p[1]) for p in r]).buffer(0)
        if poly.is_empty or not WORLD.contains(poly.centroid):
            continue
        y = float(np.median([p[2] for p in r]))
        ring = list(poly.exterior.coords)[:-1]
        if not Polygon(ring).exterior.is_ccw:
            ring = ring[::-1]
        ponds.append({"ring": [[r2(a), r2(b)] for a, b in ring], "y": r2(y), "area": r2(poly.area, 1)})
        print(f"  pond {poly.area:6.0f} m2 at ({poly.centroid.x:7.1f}, {poly.centroid.y:7.1f}) level {y:6.2f}"
              f" (terrain {float(w.height(poly.centroid.x, poly.centroid.y)):6.2f})")
    print(f"  basins drawn {len(basins)}, skipped {skipped}")
    print(f"  ponds {len(ponds)} (Lake Zug pieces left out: {lake_parts}, unclosed pieces: {len(loose)})")
    write_json("water.json", {
        "basins": basins,
        "ponds": ponds,
        "stats": {"basins": len(basins), "basinSkipped": skipped, "ponds": len(ponds),
                  "lakeZugPiecesExcluded": lake_parts, "unclosedPieces": len(loose)},
    })


if __name__ == "__main__":
    main()
