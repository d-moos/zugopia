import os
import xml.etree.ElementTree as ET
from PIL import Image

RAW = os.path.join(os.path.dirname(__file__), "raw")

# 1. Inspect AV LCSF GML attributes
q0 = os.path.join(RAW, "av_lcsf", "lcsf_q0.gml")
tree = ET.parse(q0)
root = tree.getroot()
types = set()
count = 0
for elem in root.iter():
    tag = elem.tag.split("}")[-1]
    if tag == "LCSF":
        count += 1
        if count <= 3:
            print("LCSF sample children:", [(c.tag.split("}")[-1], (c.text or "").strip()[:40]) for c in elem])
        for c in elem:
            if c.tag.split("}")[-1].lower() in ("art", "type", "art_txt", "lcsf_type", "bfs_nr"):
                types.add((c.tag.split("}")[-1], (c.text or "").strip()))
print("LCSF q0 count:", count)
print("LCSF distinct types:", sorted(types)[:30])

# 2. Inspect first 3000 chars of CityGML
cgml = os.path.join(RAW, "citygml", "swissBUILDINGS3D_3-0_1131-23.gml")
with open(cgml, "r", encoding="utf-8") as f:
    head = f.read(3500)
print("\nCityGML head:\n", head[:2200])

# 3. Check swissIMAGE tif readable by PIL
im = Image.open(os.path.join(RAW, "swissimage", "swissimage_2681_1224_2m.tif"))
print("\nswissIMAGE size/mode:", im.size, im.mode)
