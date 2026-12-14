import os
import glob
import xml.etree.ElementTree as ET
import requests
import mapbox_vector_tile

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
ORIGIN_E, ORIGIN_N = 2682000.0, 1224000.0

# 1. Inspect exact CityGML OBJEKTART distribution & buildings at Zug Bahnhof (-380, -1310) and Schoenegg (101, 1176)
obj_counts = {}
bahnhof_bldgs = []
schoenegg_bldgs = []
for gml_path in sorted(glob.glob(os.path.join(RAW_DIR, "citygml", "*.gml"))):
    for event, elem in ET.iterparse(gml_path, events=("end",)):
        if elem.tag.split("}")[-1] != "Building":
            continue
        attrs = {}
        pts = []
        for child in elem:
            ctag = child.tag.split("}")[-1]
            if "Attribute" in ctag:
                k = child.attrib.get("name", "")
                for v in child:
                    if v.text:
                        attrs[k] = v.text.strip()
            elif ctag == "boundedBy":
                for pl in child.iter("{http://www.opengis.net/gml}posList"):
                    if pl.text:
                        ns = [float(x) for x in pl.text.split()]
                        for i in range(0, len(ns) - 2, 3):
                            pts.append((ns[i], ns[i+1], ns[i+2]))
        elem.clear()
        if not pts:
            continue
        ce = 0.5 * (min(p[0] for p in pts) + max(p[0] for p in pts))
        cn = 0.5 * (min(p[1] for p in pts) + max(p[1] for p in pts))
        lx, lz = ce - ORIGIN_E, -(cn - ORIGIN_N)
        if not (-1500 <= lx <= 1500 and -2000 <= lz <= 2500):
            continue
        oa = attrs.get("OBJEKTART", "NONE")
        obj_counts[oa] = obj_counts.get(oa, 0) + 1
        span_x = max(p[0] for p in pts) - min(p[0] for p in pts)
        span_z = max(p[1] for p in pts) - min(p[1] for p in pts)
        h = max(p[2] for p in pts) - min(p[2] for p in pts)
        if abs(lx - (-395)) < 140 and abs(lz - (-1310)) < 220:
            bahnhof_bldgs.append((oa, round(lx,1), round(lz,1), round(span_x,1), round(span_z,1), round(h,1), attrs))
        if abs(lx - 101) < 90 and abs(lz - 1176) < 90:
            schoenegg_bldgs.append((oa, round(lx,1), round(lz,1), round(span_x,1), round(span_z,1), round(h,1), attrs))

print("=== CityGML OBJEKTART counts in Zug v4 ===")
for k, v in sorted(obj_counts.items(), key=lambda x: -x[1]):
    print(f"  {k}: {v}")
print("\n=== Zug Bahnhof buildings (within 140m x 220m) ===")
for b in sorted(bahnhof_bldgs, key=lambda x: -(x[3]*x[4]))[:15]:
    print(" ", b[:6], b[6].get("NAME", ""))
print("\n=== Schoenegg buildings ===")
for b in schoenegg_bldgs:
    print(" ", b[:6], b[6])

# 2. Inspect VT transportation bridges & tunnels in Zug v4
brunnel_counts = {}
for pbf in sorted(glob.glob(os.path.join(RAW_DIR, "vt_z14", "*.pbf"))):
    with open(pbf, "rb") as f:
        t = mapbox_vector_tile.decode(f.read())
    if "transportation" in t:
        for feat in t["transportation"]["features"]:
            pr = feat["properties"]
            b = pr.get("brunnel", "none")
            c = pr.get("class", "")
            if b != "none":
                brunnel_counts[(c, b)] = brunnel_counts.get((c, b), 0) + 1
print("\n=== VT Bridges & Tunnels ===")
for k, v in sorted(brunnel_counts.items(), key=lambda x: -x[1]):
    print(f"  {k}: {v}")

# 3. Probe geodienste.ch AV WFS GetCapabilities for Einzelobjekte layer names!
try:
    r = requests.get("https://geodienste.ch/db/av/deu?SERVICE=WFS&VERSION=1.1.0&REQUEST=GetCapabilities", timeout=20)
    root = ET.fromstring(r.content)
    names = [el.text for el in root.iter() if el.tag.endswith("Name") and el.text and el.text.startswith("ms:")]
    print("\n=== geodienste.ch AV WFS Layers ===")
    print(" ", names)
except Exception as e:
    print("AV capabilities err:", e)

# 4. Probe geo.admin.ch GWR & Wanderwege endpoints on a tiny Zug Altstadt bbox!
try:
    r_gwr = requests.get(
        "https://api3.geo.admin.ch/rest/services/ech/MapServer/identify",
        params={
            "geometryType": "esriGeometryEnvelope",
            "geometry": "2681550,1224400,2681700,1224550",
            "imageDisplay": "500,500,96",
            "mapExtent": "2681550,1224400,2681700,1224550",
            "tolerance": "5",
            "layers": "all:ch.bfs.gebaeude_wohnungs_register",
            "sr": "2056",
            "returnGeometry": "true",
        },
        timeout=20,
    )
    js = r_gwr.json()
    res = js.get("results", [])
    print(f"\n=== GWR sample in Altstadt: {len(res)} buildings ===")
    if res:
        print("  sample keys:", list(res[0].get("attributes", {}).keys())[:22])
        a = res[0]["attributes"]
        print("  sample vals:", {k: a.get(k) for k in ("egid", "gbauj", "gbaup", "gastw", "gkat", "gklas", "strname_deinr", "dname")})
except Exception as e:
    print("GWR err:", e)

try:
    r_ww = requests.get(
        "https://api3.geo.admin.ch/rest/services/ech/MapServer/identify",
        params={
            "geometryType": "esriGeometryEnvelope",
            "geometry": "2682500,1221800,2683400,1222600",
            "imageDisplay": "500,500,96",
            "mapExtent": "2682500,1221800,2683400,1222600",
            "tolerance": "10",
            "layers": "all:ch.swisstopo.swisstlm3d-wanderwege",
            "sr": "2056",
            "returnGeometry": "true",
        },
        timeout=20,
    )
    jsw = r_ww.json()
    resw = jsw.get("results", [])
    print(f"\n=== swisstopo Wanderwege sample on Zugerberg: {len(resw)} trails ===")
    if resw:
        print("  trail attrs:", resw[0].get("attributes"))
        print("  geom keys:", list(resw[0].get("geometry", {}).keys()))
except Exception as e:
    print("Wanderwege err:", e)
