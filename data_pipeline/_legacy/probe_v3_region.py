import math
import requests

# Approximate WGS84 bbox for LV95 E=[2679000, 2685000], N=[1221000, 1229000]:
# lat ~ 47.135 .. 47.208, lon ~ 8.481 .. 8.562
bbox_wgs = "8.481,47.135,8.562,47.208"

# 1. Which swissBUILDINGS3D 3.0 CityGML tiles cover Zug + Baar + Zugerberg?
r = requests.get(
    "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissbuildings3d_3_0/items",
    params={"bbox": bbox_wgs, "limit": 50},
    timeout=20,
).json()
cgml_tiles = {}
for f in r.get("features", []):
    fid = f["id"]
    # Keep newest per sheet code (e.g. 1131-23)
    parts = fid.split("_")
    sheet = parts[-1]
    if "-" not in sheet:
        continue
    for ak, av in f.get("assets", {}).items():
        if ak.endswith(".citygml.zip"):
            if sheet not in cgml_tiles or fid > cgml_tiles[sheet][0]:
                cgml_tiles[sheet] = (fid, av["href"])

print("=== SWISSBUILDINGS3D CITYGML SHEETS ===")
for sh, (fid, href) in sorted(cgml_tiles.items()):
    print(f"  {sh}: {fid}")

# 2. Check official Swiss Public Transport stops API (ch.bav.haltestellen-oev via swisstopo MapServer identify)
print("\n=== CHECKING PUBLIC TRANSPORT STOPS (ch.bav.haltestellen-oev) ===")
r_oev = requests.get(
    "https://api3.geo.admin.ch/rest/services/api/MapServer/identify",
    params={
        "geometry": "2679000,1221000,2685000,1229000",
        "geometryType": "esriGeometryEnvelope",
        "layers": "all:ch.bav.haltestellen-oev",
        "sr": 2056,
        "returnGeometry": "true",
        "tolerance": 0,
        "imageDisplay": "1000,1000,96",
        "mapExtent": "2679000,1221000,2685000,1229000",
    },
    timeout=20,
).json()
res = r_oev.get("results", [])
print("  BAV OEV identify count:", len(res))
if res:
    print("  Sample stop:", res[0].get("attributes"), res[0].get("geometry"))
    modes = {}
    for x in res:
        m = x.get("attributes", {}).get("verkehrsmittel_bezeichnung") or x.get("attributes", {}).get("bav_verkehrsmittel") or x.get("attributes", {}).get("means_of_transport")
        modes[m] = modes.get(m, 0) + 1
    print("  Modes:", modes)

# 3. Check z14 swisstopo Base Vector Tiles needed
def deg2num(lat_deg, lon_deg, zoom):
    lat_rad = math.radians(lat_deg)
    n = 2.0 ** zoom
    xtile = int((lon_deg + 180.0) / 360.0 * n)
    ytile = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return (xtile, ytile)

x0, y1 = deg2num(47.135, 8.481, 14)
x1, y0 = deg2num(47.208, 8.562, 14)
vts = [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
print(f"\n=== VECTOR TILES NEEDED (z14): {len(vts)} -> {vts} ===")
