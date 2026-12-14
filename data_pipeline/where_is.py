"""What is at a world position? Resolves the x z of a feedback pin to the source records.

    python data_pipeline\\where_is.py [--region <id>] <x> <z>

Prints the swissBUILDINGS3D building(s) there (with the GWR register entry), the AV ground
cover class and the AV single objects (walls, stairs, piers, ...) within a few metres.
"""
import glob
import json
import os
import re
import sys
import xml.etree.ElementTree as ET

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

import region as R  # the map the pin is on: --region, see region.py

ORIGIN_E, ORIGIN_N, LAKE_LEVEL = R.ORIGIN_E, R.ORIGIN_N, R.lake_level()
NEAR = 3.0  # metres: roof eaves overhang the wall line by up to ~1.3 m, plus click slack


def local(tag):
    return tag.split("}")[-1]


def coords(pos_list, dim):
    nums = [float(v) for v in pos_list.split()]
    return [tuple(nums[i:i + dim]) for i in range(0, len(nums) - dim + 1, dim)]


def tile_files(e, n):
    """CityGML files whose envelope can contain (e, n)."""
    out = []
    for path in sorted(glob.glob(R.raw("citygml", "*.gml"))):
        with open(path, encoding="utf-8", errors="ignore") as f:
            head = f.read(4000)
        lo = re.search(r"lowerCorner[^>]*>([^<]+)<", head)
        hi = re.search(r"upperCorner[^>]*>([^<]+)<", head)
        if lo and hi:
            a, b = lo.group(1).split(), hi.group(1).split()
            if not (float(a[0]) - 50 <= e <= float(b[0]) + 50 and float(a[1]) - 50 <= n <= float(b[1]) + 50):
                continue
        out.append(path)
    return out


def buildings(e, n):
    pt = Point(e, n)
    seen = set()
    for path in tile_files(e, n):
        for _, elem in ET.iterparse(path, events=("end",)):
            if local(elem.tag) != "Building":
                continue
            gid = elem.attrib.get("{http://www.opengis.net/gml}id", "")
            attrs, roofs, zs, walls = {}, [], [], 0
            for child in elem.iter():
                tag = local(child.tag)
                if "Attribute" in tag:
                    name = child.attrib.get("name", "")
                    for v in child:
                        if v.text:
                            attrs.setdefault(name, v.text.strip())
                elif tag in ("RoofSurface", "WallSurface"):
                    for ext in child.iter("{http://www.opengis.net/gml}exterior"):
                        for pl in ext.iter("{http://www.opengis.net/gml}posList"):
                            ring = coords(pl.text or "", 3)
                            zs.extend(p[2] for p in ring)
                            if len(ring) >= 3:
                                if tag == "RoofSurface":
                                    roofs.append(ring)
                                else:
                                    walls += 1
            elem.clear()
            if not roofs or gid in seen:
                continue
            xs = [p[0] for r in roofs for p in r]
            ys = [p[1] for r in roofs for p in r]
            if not (min(xs) - NEAR <= e <= max(xs) + NEAR and min(ys) - NEAR <= n <= max(ys) + NEAR):
                continue
            polys = [Polygon([(p[0], p[1]) for p in r]).buffer(0) for r in roofs]
            outline = unary_union([p for p in polys if not p.is_empty])
            dist = outline.distance(pt)
            if dist > NEAR:
                continue
            seen.add(gid)
            centre = outline.centroid
            yield {
                "dist": dist,
                "file": os.path.basename(path),
                "gml_id": gid,
                "egid": attrs.get("EGID", ""),
                "art": attrs.get("OBJEKTART", ""),
                "x": centre.x - ORIGIN_E,
                "z": ORIGIN_N - centre.y,
                "area": outline.area,
                "base_y": min(zs) - LAKE_LEVEL,
                "top_y": max(zs) - LAKE_LEVEL,
                "roofs": len(roofs),
                "walls": walls,
            }


def av_features(prefix, e, n, reach):
    pt = Point(e, n)
    seen = set()
    for path in sorted(glob.glob(os.path.join(R.AV_DIR, prefix + "_*.gml"))):
        for elem in ET.parse(path).getroot().iter():
            if local(elem.tag) != prefix.upper():
                continue
            fields = {local(c.tag): (c.text or "").strip() for c in elem}
            tid = fields.get("TID") or elem.attrib.get("{http://www.opengis.net/gml}id", "")
            if tid in seen:
                continue
            seen.add(tid)
            shapes = []
            for poly in elem.iter("{http://www.opengis.net/gml}Polygon"):
                rings = [coords(pl.text or "", 2) for pl in poly.iter("{http://www.opengis.net/gml}posList")]
                if rings and len(rings[0]) >= 3:
                    shapes.append(Polygon(rings[0], [r for r in rings[1:] if len(r) >= 3]).buffer(0))
            if not shapes:
                for pl in elem.iter("{http://www.opengis.net/gml}posList"):
                    line = coords(pl.text or "", 2)
                    if len(line) >= 2:
                        shapes.append(LineString(line))
            dist = min((s.distance(pt) for s in shapes), default=None)
            if dist is not None and dist <= reach:
                yield dist, fields.get("Art", "?"), tid


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    x, z = float(sys.argv[1]), float(sys.argv[2])
    e, n = x + ORIGIN_E, ORIGIN_N - z
    print(f"x={x} z={z}  ->  LV95 E={e:.1f} N={n:.1f}")

    gwr = {}
    if os.path.exists(R.tagged("gwr")):
        with open(R.tagged("gwr"), encoding="utf-8") as f:
            gwr = json.load(f)

    print(f"\nBuildings (swissBUILDINGS3D, within {NEAR:g} m of the roof outline):")
    found = sorted(buildings(e, n), key=lambda b: (b["dist"], b["area"]))
    for b in found:
        print(f"  {b['dist']:.1f} m  EGID {b['egid'] or '-'}  {b['art'] or '-'}  centre x={b['x']:.1f} z={b['z']:.1f}")
        print(f"         {b['area']:.0f} m2, y {b['base_y']:.1f}..{b['top_y']:.1f}, {b['roofs']} roof / {b['walls']} wall faces")
        print(f"         {b['file']}  {b['gml_id']}")
        rec = gwr.get(b["egid"])
        if rec:
            print(f"         GWR: {rec.get('addr')}, built {rec.get('year')}, floors {rec.get('floors')}, kat {rec.get('kat')}, klas {rec.get('klas')}")
    if not found:
        print("  none")

    print("\nAV ground cover (lcsf) at the point:")
    ground = sorted(set((round(d, 1), art) for d, art, _ in av_features("lcsf", e, n, 0.5)))
    print("\n".join(f"  {art} ({d} m)" for d, art in ground) or "  none")

    print(f"\nAV single objects (sosf) within {NEAR:g} m:")
    objects = sorted(av_features("sosf", e, n, NEAR))
    print("\n".join(f"  {d:.1f} m  {art}  {tid}" for d, art, tid in objects[:12]) or "  none")


if __name__ == "__main__":
    main()
