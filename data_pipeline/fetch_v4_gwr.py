import os
import json
import requests
from concurrent.futures import ThreadPoolExecutor, as_completed

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
OUT_JSON = os.path.join(RAW_DIR, "gwr_zug_v4.json")

E_MIN, E_MAX = 2680500, 2683500
N_MIN, N_MAX = 1221500, 1226000
STEP = 250  # 250m x 250m cells ensure we never hit geo.admin.ch's 200-result cap per identify call!


def fetch_gwr_cell(e0: int, n0: int):
    bbox = f"{e0},{n0},{e0+STEP},{n0+STEP}"
    params = {
        "geometryType": "esriGeometryEnvelope",
        "geometry": bbox,
        "imageDisplay": "400,400,96",
        "mapExtent": bbox,
        "tolerance": "2",
        "layers": "all:ch.bfs.gebaeude_wohnungs_register",
        "sr": "2056",
        "returnGeometry": "false",
    }
    try:
        r = requests.get("https://api3.geo.admin.ch/rest/services/ech/MapServer/identify", params=params, timeout=25)
        r.raise_for_status()
        res = r.json().get("results", [])
        items = []
        for it in res:
            a = it.get("attributes", {})
            egid = str(a.get("egid") or it.get("featureId") or "").strip()
            if not egid:
                continue
            items.append({
                "egid": egid,
                "e": a.get("gkode"),
                "n": a.get("gkodn"),
                "year": a.get("gbauj"),
                "era": a.get("gbaup"),
                "floors": a.get("gastw"),
                "kat": a.get("gkat"),
                "klas": a.get("gklas"),
                "addr": a.get("strname_deinr"),
            })
        return items, None
    except Exception as exc:
        return [], f"{bbox}: {exc}"


def main():
    if os.path.exists(OUT_JSON) and os.path.getsize(OUT_JSON) > 50000:
        print(f"[gwr] already cached at {OUT_JSON}")
        return

    tasks = []
    for e0 in range(E_MIN, E_MAX, STEP):
        for n0 in range(N_MIN, N_MAX, STEP):
            # Skip deep Lake Zug cells
            if e0 < 2681000 and n0 < 1223750:
                continue
            tasks.append((e0, n0))

    print(f"[gwr] querying BFS Federal Building Register across {len(tasks)} 250m cells...")
    by_egid = {}
    errs = 0
    done = 0
    with ThreadPoolExecutor(max_workers=10) as ex:
        futs = [ex.submit(fetch_gwr_cell, e0, n0) for e0, n0 in tasks]
        for fu in as_completed(futs):
            items, err = fu.result()
            done += 1
            if err:
                errs += 1
            for it in items:
                by_egid[it["egid"]] = it
            if done % 40 == 0 or done == len(tasks):
                print(f"  progress: {done}/{len(tasks)} cells -> {len(by_egid):,} unique GWR buildings (errs={errs})")

    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(by_egid, f, separators=(",", ":"))
    print(f"[gwr] saved {len(by_egid):,} official BFS GWR building records -> {OUT_JSON} ({os.path.getsize(OUT_JSON)//1024} KB)")


if __name__ == "__main__":
    main()
