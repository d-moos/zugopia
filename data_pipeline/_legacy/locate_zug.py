import requests

queries = [
    "Kolinplatz Zug",
    "Burg Zug",
    "Landsgemeindeplatz Zug",
    "Unter Altstadt Zug",
    "Ober Altstadt Zug",
    "St. Oswalds-Gasse Zug",
]

for q in queries:
    r = requests.get(
        "https://api3.geo.admin.ch/rest/services/api/SearchServer",
        params={"searchText": q, "type": "locations", "sr": "2056"},
        timeout=15,
    ).json()
    if r.get("results"):
        a = r["results"][0]["attrs"]
        print(
            f"{q:24s} -> E={a.get('y', 0):.1f}, N={a.get('x', 0):.1f} "
            f"(lat={a.get('lat', 0):.5f}, lon={a.get('lon', 0):.5f})  {a.get('label')}"
        )
