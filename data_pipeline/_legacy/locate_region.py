import requests

places = [
    "Zug Bahnhof",
    "Baar Bahnhof",
    "Blickensdorf Baar",
    "Inwil bei Baar",
    "Lättich Baar",
    "Herti Zug",
    "Choller Zug",
    "Oberwil bei Zug",
    "Schönegg Zug",
    "Zugerberg Bergstation",
    "Hochwacht Zugerberg",
    "Vordergeissboden",
    "Zug Zytturm",
    "Allenwinden",
]

for q in places:
    r = requests.get(
        "https://api3.geo.admin.ch/rest/services/api/SearchServer",
        params={"searchText": q, "type": "locations", "sr": "2056"},
        timeout=15,
    ).json()
    res = r.get("results", [])
    if res:
        a = res[0]["attrs"]
        print(f"{q:24s} -> E={a.get('y', 0):9.1f}  N={a.get('x', 0):9.1f}  | {a.get('label', '')}")
    else:
        print(f"{q:24s} -> NOT FOUND")
