import os
import glob
import requests

# 1. Check Stadt Zug / Kanton Zug open datasets on opendata.swiss (fountains, benches, AV, etc.)
r = requests.get("https://opendata.swiss/api/3/action/package_search", params={"q": "stadt zug", "rows": 30}, timeout=15).json()
print("=== STADT ZUG OPENDATA PACKAGES ===")
for p in r["result"]["results"]:
    fmts = list({res.get("format") for res in p.get("resources", []) if res.get("format")})
    print(f"  {p['name']:45s} | formats={fmts}")

# 2. Check Kanton Zug WFS / WMS for Amtliche Vermessung (Bodenbedeckung = exact roads, sidewalks, lawns, plazas, water!)
print("\n=== CHECKING AV WFS (geodienste.ch & zg.ch) ===")
for url in [
    "https://geodienste.ch/db/av/deu?SERVICE=WFS&REQUEST=GetCapabilities",
    "https://services.geo.zg.ch/ows/Grundbuchplan?SERVICE=WMS&REQUEST=GetCapabilities",
]:
    try:
        resp = requests.get(url, timeout=12)
        print(" ", url[:65], "-> status", resp.status_code, "len", len(resp.text))
    except Exception as e:
        print(" ", url[:65], "-> ERR", e)

# 3. Check swisstopo swissIMAGE 10cm STAC + GWR building registry API
print("\n=== CHECKING SWISSIMAGE 10cm & GWR (Building Year/Category) ===")
r_img = requests.get(
    "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissimage-dop10/items",
    params={"bbox": "8.513,47.164,8.518,47.168", "limit": 2},
    timeout=15,
).json()
for f in r_img.get("features", [])[:2]:
    print("  swissIMAGE:", f["id"], list(f.get("assets", {}).keys())[:4])

# Test GWR identify on a real building in Zug Altstadt (Kolinplatz)
r_gwr = requests.get(
    "https://api3.geo.admin.ch/rest/services/api/MapServer/identify",
    params={
        "geometry": "2681643,1224472",
        "geometryType": "esriGeometryPoint",
        "layers": "all:ch.bfs.gebaeude_wohnungs_register",
        "tolerance": 25,
        "sr": 2056,
        "returnGeometry": "false",
    },
    timeout=15,
).json()
print("  GWR sample results:", len(r_gwr.get("results", [])))
if r_gwr.get("results"):
    attrs = r_gwr["results"][0]["attributes"]
    print("  GWR fields:", {k: attrs.get(k) for k in ["egid", "gbauj", "gkat", "gklas", "gastw", "garea", "strname_deinr"] if k in attrs})

# 4. Check what formats swissBUILDINGS3D 3.0 & 2.0 offer (e.g., DXF / CityGML / DWG)
r_b3 = requests.get(
    "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissbuildings3d_3_0/items",
    params={"bbox": "8.513,47.164,8.518,47.168", "limit": 10},
    timeout=15,
).json()
print("\n=== SWISSBUILDINGS3D ASSETS ===")
for f in r_b3.get("features", []):
    if "1131-23" in f["id"]:
        print(" ", f["id"], list(f.get("assets", {}).keys()))
