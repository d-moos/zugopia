import os
import glob
import requests
import xml.etree.ElementTree as ET

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
ORIGIN_E, ORIGIN_N = 2682000.0, 1224000.0

r = requests.get(
    "https://api3.geo.admin.ch/rest/services/ech/MapServer/identify",
    params={
        "geometryType": "esriGeometryEnvelope",
        "geometry": "2681200,1223800,2682500,1225000",
        "imageDisplay": "500,500,96",
        "mapExtent": "2681200,1223800,2682500,1225000",
        "tolerance": "5",
        "layers": "all:ch.babs.kulturgueter",
        "sr": "2056",
        "returnGeometry": "true",
    },
    timeout=20,
)
print("=== Official Federal KGS Monuments (ch.babs.kulturgueter) ===")
for it in r.json().get("results", []):
    a = it.get("attributes", {})
    g = it.get("geometry", {})
    x = g.get("x", 0) - ORIGIN_E
    z = -(g.get("y", 0) - ORIGIN_N)
    if -800 <= x <= 200 and -900 <= z <= 200:
        print(f"  [{a.get('kategorie')}] ({x:.1f}, {z:.1f}): {a.get('zkob')} | {a.get('adresse')}")

print("\n=== CityGML Special Landmarks (Turm / Sakral / Burg area) ===")
for gml_path in sorted(glob.glob(os.path.join(RAW_DIR, "citygml", "*2681-1224*.gml"))):
    for _, elem in ET.iterparse(gml_path, events=("end",)):
        if elem.tag.split("}")[-1] != "Building":
            continue
        oa = ""
        egid = ""
        pts = []
        for c in elem:
            ct = c.tag.split("}")[-1]
            if "Attribute" in ct:
                nm = c.attrib.get("name", "")
                for v in c:
                    if v.text:
                        if nm == "OBJEKTART":
                            oa = v.text.strip()
                        elif nm == "EGID":
                            egid = v.text.strip()
            elif ct == "boundedBy":
                for pl in c.iter("{http://www.opengis.net/gml}posList"):
                    if pl.text:
                        ns = [float(v) for v in pl.text.split()]
                        pts.extend((ns[i], ns[i + 1], ns[i + 2]) for i in range(0, len(ns) - 2, 3))
        elem.clear()
        if not pts:
            continue
        lx = 0.5 * (min(p[0] for p in pts) + max(p[0] for p in pts)) - ORIGIN_E
        lz = -(0.5 * (min(p[1] for p in pts) + max(p[1] for p in pts)) - ORIGIN_N)
        sx = max(p[0] for p in pts) - min(p[0] for p in pts)
        sz = max(p[1] for p in pts) - min(p[1] for p in pts)
        z0, z1 = min(p[2] for p in pts), max(p[2] for p in pts)
        if oa in ("Turm", "Sakraler Turm", "Sakrales Gebaeude", "Kapelle", "Mauer gross", "Mauer gross gedeckt") or (abs(lx - (-270)) < 45 and abs(lz - (-360)) < 45):
            print(f"  {oa:20s} EGID={egid:10s} ({lx:6.1f}, {lz:6.1f}) {sx:4.1f}x{sz:4.1f}m h={z1-z0:4.1f}m base={z0-413.72:4.1f}m")
