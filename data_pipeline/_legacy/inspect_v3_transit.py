import os, glob, json, mapbox_vector_tile

RAW = os.path.join(os.path.dirname(__file__), "raw")

# 1. Inspect railway & funicular classes across all 30 z14 vector tiles
classes = {}
rail_subs = {}
water_subs = {}
for p in glob.glob(os.path.join(RAW, "vt_z14", "*.pbf")):
    with open(p, "rb") as f:
        t = mapbox_vector_tile.decode(f.read())
    if "transportation" in t:
        for feat in t["transportation"]["features"]:
            pr = feat["properties"]
            c = pr.get("class")
            classes[c] = classes.get(c, 0) + 1
            if c in ("rail", "aerialway", "transit"):
                k = (c, pr.get("subclass"), pr.get("brunnel"))
                rail_subs[k] = rail_subs.get(k, 0) + 1
    if "waterway" in t:
        for feat in t["waterway"]["features"]:
            pr = feat["properties"]
            k = (pr.get("class"), pr.get("subclass"))
            water_subs[k] = water_subs.get(k, 0) + 1

print("Transportation classes:", classes)
print("Rail / Aerialway subclasses:", rail_subs)
print("Waterway subclasses:", water_subs)

# 2. Print all Train, Funicular, and Ship stops from BAV
with open(os.path.join(RAW, "bav_transit_zug_baar.json"), encoding="utf-8") as f:
    stops = json.load(f)
print("\n=== TRAIN / FUNICULAR / SHIP STOPS ===")
for s in stops:
    a = s.get("attributes", {})
    m = a.get("verkehrsmittel_de", "")
    if m in ("Zug", "Standseilbahn", "Schiff"):
        pts = s.get("geometry", {}).get("points", [[0, 0]])
        print(f"  [{m:14s}] {a.get('name'):32s} ({a.get('tuabkuerzung')}) -> E={pts[0][0]:.0f}, N={pts[0][1]:.0f}")
