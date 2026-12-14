import requests, re

# 1. Inspect stadtmobiliar-stadt-zug & points-of-interest-in-der-stadt-zug
for pkg in ["stadtmobiliar-stadt-zug", "points-of-interest-in-der-stadt-zug"]:
    r = requests.get("https://opendata.swiss/api/3/action/package_show", params={"id": pkg}, timeout=15).json()
    res_list = r["result"]["resources"]
    gj = [x for x in res_list if (x.get("format") or "").lower() == "geojson"]
    print(f"PKG {pkg}: {len(gj)} geojson resources")
    if gj:
        data = requests.get(gj[0]["url"], timeout=20).json()
        feats = data.get("features", [])
        print("  count:", len(feats))
        if feats:
            print("  sample props:", feats[0]["properties"])
            # count distinct types
            for key in ["typ", "art", "kategorie", "objektart", "bezeichnung", "category", "type"]:
                vals = {f["properties"].get(key) for f in feats if key in f["properties"]}
                if vals:
                    print(f"  distinct '{key}' ({len(vals)}):", sorted([str(v) for v in vals])[:15])

# 2. Check geodienste.ch AV WFS feature types
wfs = requests.get("https://geodienste.ch/db/av/deu?SERVICE=WFS&REQUEST=GetCapabilities", timeout=15).text
names = re.findall(r"<Name>([^<]+)</Name>", wfs)
print("\nAV WFS layers:", [n for n in names if "ms:" in n or "bb" in n.lower() or "eo" in n.lower() or "boden" in n.lower() or "einzel" in n.lower()][:25])
