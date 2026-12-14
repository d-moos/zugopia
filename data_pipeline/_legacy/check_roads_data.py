import requests

# Check swisstopo MapServer identify for roads/streets in Zug Altstadt!
# Or check opendata.swiss for Zug amtliche vermessung / strassen
r = requests.get("https://opendata.swiss/api/3/action/package_search", params={"q": "amtliche vermessung zug", "rows": 5}, timeout=15).json()
for p in r["result"]["results"]:
    print("PKG:", p["name"], [(x.get("format"), x.get("url")[:90]) for x in p["resources"][:3]])

# Also test swisstopo Base Vector Tile (z=15) for Zug Altstadt (lat=47.166, lon=8.5155)
import math
def deg2num(lat_deg, lon_deg, zoom):
    lat_rad = math.radians(lat_deg)
    n = 2.0 ** zoom
    xtile = int((lon_deg + 180.0) / 360.0 * n)
    ytile = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return (xtile, ytile)

x, y = deg2num(47.166, 8.5155, 14)
vt_url = f"https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/14/{x}/{y}.pbf"
r2 = requests.get(vt_url, timeout=15)
print("Vector tile z14:", vt_url, r2.status_code, len(r2.content))
