"""
The small part of OpenStreetMap a map needs (sports grounds, fountains, taps, playgrounds, shrines,
artworks) -> raw/<map>/osm_leisure.json. Used as a hint for what a place is, and for the outline of
places that no Swiss survey has. (c) OpenStreetMap contributors, ODbL.

Reads one cached Geofabrik extract, raw/osm/switzerland-latest.osm.pbf (550 MB, downloaded once, may be
deleted afterwards). Never ask overpass-api.de: it has banned this project.

    python data_pipeline\\fetch_osm.py [--region <id>]        (~20 s, needs `pip install pyogrio`)
"""
import json
import math
import os
import re

import numpy as np
import requests

import region as R

PBF = os.path.join(R.RAW_ROOT, "osm", "switzerland-latest.osm.pbf")
URL = "https://download.geofabrik.de/europe/switzerland-latest.osm.pbf"
OUT = R.raw("osm_leisure.json")

LEISURE = {"pitch", "track", "playground", "miniature_golf", "horse_riding", "skate_park", "ice_rink", "sports_centre", "stadium"}
WATER = {"fountain", "drinking_water", "watering_place"}


def wgs84_to_lv95(lat, lon):
    """Rigorous (shift to CH1903+, then the oblique Mercator projection): ~0.1 m, the short formulas are off by up to 1 m."""
    la, lo = math.radians(lat), math.radians(lon)
    a, e2 = 6378137.0, 0.00669437999014
    n = a / math.sqrt(1 - e2 * math.sin(la) ** 2)
    x, y, z = n * math.cos(la) * math.cos(lo) - 674.374, n * math.cos(la) * math.sin(lo) - 15.056, n * (1 - e2) * math.sin(la) - 405.346
    a, e2 = 6377397.155, 0.006674372230614
    p, lo = math.hypot(x, y), math.atan2(y, x)
    la = math.atan2(z, p * (1 - e2))
    for _ in range(6):
        n = a / math.sqrt(1 - e2 * math.sin(la) ** 2)
        la = math.atan2(z + e2 * n * math.sin(la), p)
    e = math.sqrt(e2)
    la0, lo0 = math.radians(46 + 57 / 60 + 8.66 / 3600), math.radians(7 + 26 / 60 + 22.5 / 3600)
    r = a * math.sqrt(1 - e2) / (1 - e2 * math.sin(la0) ** 2)
    al = math.sqrt(1 + e2 / (1 - e2) * math.cos(la0) ** 4)
    b0 = math.asin(math.sin(la0) / al)

    def iso(b, k):
        return math.log(math.tan(math.pi / 4 + b / 2)) - (k * e / 2 * math.log((1 + e * math.sin(b)) / (1 - e * math.sin(b))) if k else 0)
    k = iso(b0, 0) - al * iso(la0, 1)
    b = 2 * (math.atan(math.exp(al * iso(la, 1) + k)) - math.pi / 4)
    l = al * (lo - lo0)
    lq = math.atan2(math.sin(l), math.sin(b0) * math.tan(b) + math.cos(b0) * math.cos(l))
    bq = math.asin(math.cos(b0) * math.sin(b) - math.sin(b0) * math.cos(b) * math.cos(l))
    return 2600000 + r * lq, 1200000 + r / 2 * math.log((1 + math.sin(bq)) / (1 - math.sin(bq)))


def wanted(t):
    return (t.get("leisure") in LEISURE or t.get("amenity") in WATER or t.get("man_made") in ("water_tap", "water_well")
            or (t.get("sport") and "building" not in t) or "playground" in t or t.get("tourism") == "artwork"
            or t.get("historic") in ("memorial", "monument", "wayside_shrine", "wayside_cross"))


def main():
    import pyogrio
    import shapely
    if not os.path.exists(PBF):
        os.makedirs(os.path.dirname(PBF), exist_ok=True)
        print(f"[osm] downloading {URL}")
        with requests.get(URL, stream=True, timeout=300, headers={"User-Agent": "python-requests"}) as r:
            r.raise_for_status()
            with open(PBF + ".part", "wb") as f:
                for ch in r.iter_content(1 << 20):
                    f.write(ch)
        os.replace(PBF + ".part", PBF)
    feats = []
    for layer in ("points", "lines", "multipolygons"):
        meta, _, geom, cols = pyogrio.raw.read(PBF, layer=layer, bbox=R.wgs84_bbox(50))
        names = list(meta["fields"])
        for i, g in enumerate(shapely.from_wkb(geom)):
            t = {n: str(c[i]) for n, c in zip(names, cols) if c[i] is not None and n not in ("other_tags", "z_order")}
            other = cols[names.index("other_tags")][i]
            if other:
                t.update(re.findall(r'"((?:[^"\\]|\\.)*)"=>"((?:[^"\\]|\\.)*)"', other))
            if not wanted(t):
                continue
            node, way, rel = t.pop("osm_id", None), t.pop("osm_way_id", None), None
            if layer == "multipolygons" and way is None:
                rel = node
            oid = f"node/{node}" if layer == "points" else f"way/{way or node}" if rel is None else f"relation/{rel}"
            g = shapely.transform(g, lambda a: np.array([wgs84_to_lv95(y, x) for x, y in a]).reshape(-1, 2))
            rings = ([list(g.coords)] if g.geom_type in ("Point", "LineString") else
                     [list(ring.coords) for p in g.geoms for ring in (p.exterior, *p.interiors)])
            feats.append({"id": oid, "type": g.geom_type, "tags": t,
                          "paths": [[[round(x, 2), round(y, 2)] for x, y in r] for r in rings]})
    feats.sort(key=lambda f: f["id"])
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({"source": "OpenStreetMap contributors, ODbL (Geofabrik extract)", "features": feats}, f, ensure_ascii=False, indent=0)
    print(f"[osm] {R.ID}: {len(feats)} features -> {OUT} ({os.path.getsize(OUT) / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
