import os
import json
import requests
from concurrent.futures import ThreadPoolExecutor, as_completed

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
OUT_JSON = os.path.join(RAW_DIR, "wanderwege_zug_v4.json")

E_MIN, E_MAX = 2680500, 2683500
N_MIN, N_MAX = 1221500, 1226000
STEP = 750


def fetch_ww_cell(e0: int, n0: int):
    bbox = f"{e0},{n0},{e0+STEP},{n0+STEP}"
    params = {
        "geometryType": "esriGeometryEnvelope",
        "geometry": bbox,
        "imageDisplay": "500,500,96",
        "mapExtent": bbox,
        "tolerance": "4",
        "layers": "all:ch.swisstopo.swisstlm3d-wanderwege",
        "sr": "2056",
        "returnGeometry": "true",
    }
    try:
        r = requests.get("https://api3.geo.admin.ch/rest/services/ech/MapServer/identify", params=params, timeout=25)
        r.raise_for_status()
        res = r.json().get("results", [])
        items = []
        for it in res:
            fid = str(it.get("featureId") or it.get("id") or "")
            geom = it.get("geometry", {})
            paths = geom.get("paths", [])
            if not paths:
                continue
            a = it.get("attributes", {})
            items.append({
                "id": fid,
                "hikingtype": a.get("hikingtype"),
                "paths": paths,
            })
        return items, None
    except Exception as exc:
        return [], str(exc)


def main():
    tasks = []
    for e0 in range(E_MIN, E_MAX, STEP):
        for n0 in range(N_MIN, N_MAX, STEP):
            tasks.append((e0, n0))

    by_id = {}
    with ThreadPoolExecutor(max_workers=6) as ex:
        futs = [ex.submit(fetch_ww_cell, e0, n0) for e0, n0 in tasks]
        for fu in as_completed(futs):
            items, _ = fu.result()
            for it in items:
                by_id[it["id"] or str(len(by_id))] = it

    out_list = list(by_id.values())
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(out_list, f, separators=(",", ":"))
    total_pts = sum(len(p) for it in out_list for p in it["paths"])
    print(f"[wanderwege] fetched {len(out_list)} official swisstopo hiking trail segments ({total_pts:,} LV95 vertices) -> {OUT_JSON}")


if __name__ == "__main__":
    main()
