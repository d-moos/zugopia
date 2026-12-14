import os
import glob
import json
import pyogrio
import requests

raw = os.path.join(os.path.dirname(__file__), "raw")
gdbs = glob.glob(os.path.join(raw, "swissbuildings3d", "*.gdb"))
gdb = gdbs[0]

# Try reading standard swissBUILDINGS3D 3.0 layers directly
for layer in ["Floor", "Roof", "Wall", "Building_solid", "Roof_solid"]:
    try:
        meta, tbl = pyogrio.raw.read(gdb, layer=layer, max_features=2)
        print(f"Layer {layer}: OK, fields={meta.get('fields')}, geom_type={meta.get('geometry_type')}, rows={len(tbl[0]) if tbl else 0}")
    except Exception as e:
        print(f"Layer {layer}: ERR {e}")

with open(os.path.join(raw, "baumkataster_zug.geojson"), encoding="utf-8") as f:
    bj = json.load(f)
print("Baumkataster features:", len(bj.get("features", [])))
if bj.get("features"):
    print("Sample tree geom:", bj["features"][0]["geometry"])
    print("Sample tree props:", list(bj["features"][0]["properties"].items())[:10])

# Fetch OSM streets, piers, landmarks, benches, fountains
q = """
[out:json][timeout:30];
(
  way["highway"](47.1635,8.5118,47.1688,8.5192);
  way["man_made"="pier"](47.1635,8.5118,47.1688,8.5192);
  way["waterway"](47.1635,8.5118,47.1688,8.5192);
  way["building"]["name"](47.1635,8.5118,47.1688,8.5192);
  node["amenity"~"fountain|bench"](47.1635,8.5118,47.1688,8.5192);
  node["historic"](47.1635,8.5118,47.1688,8.5192);
);
out body;
>;
out skel qt;
"""
for endpoint in [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
]:
    try:
        r = requests.post(endpoint, data={"data": q}, timeout=45)
        print("OSM", endpoint, "status:", r.status_code, "len:", len(r.text))
        if r.status_code == 200 and r.text.strip().startswith("{"):
            data = r.json()
            els = data.get("elements", [])
            print("  elements:", len(els))
            if len(els) > 0:
                with open(os.path.join(raw, "osm_zug_altstadt.json"), "w", encoding="utf-8") as f:
                    f.write(r.text)
                break
    except Exception as e:
        print("OSM err", endpoint, e)
