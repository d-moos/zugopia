import requests

for q in ["Bahnhof Zug", "Postplatz Zug", "Bundesplatz Zug", "Kunsthaus Zug", "St. Michael Zug", "Vorstadt Zug", "Strandbad Zug"]:
    r = requests.get(
        "https://api3.geo.admin.ch/rest/services/api/SearchServer",
        params={"searchText": q, "type": "locations", "sr": "2056"},
        timeout=15,
    ).json()
    if r.get("results"):
        a = r["results"][0]["attrs"]
        print(f"{q:18s} -> E={a.get('y', 0):.1f}, N={a.get('x', 0):.1f}  ({a.get('label')})")
