import os
import requests
import mapbox_vector_tile

raw = os.path.join(os.path.dirname(__file__), "raw")
pbf_path = os.path.join(raw, "swisstopo_base_14_8579_5751.pbf")
if not os.path.exists(pbf_path):
    r = requests.get("https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/14/8579/5751.pbf", timeout=15)
    r.raise_for_status()
    with open(pbf_path, "wb") as f:
        f.write(r.content)

with open(pbf_path, "rb") as f:
    tile = mapbox_vector_tile.decode(f.read())

for lname, layer in tile.items():
    feats = layer.get("features", [])
    sample_props = feats[0]["properties"] if feats else {}
    print(f"{lname:22s}: {len(feats):4d} features | extent={layer.get('extent')} | sample={dict(list(sample_props.items())[:5])}")
