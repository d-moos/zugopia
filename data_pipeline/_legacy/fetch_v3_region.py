import os
import json
import math
import zipfile
import requests
from concurrent.futures import ThreadPoolExecutor, as_completed

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
ALTI_DIR = os.path.join(RAW_DIR, "swissalti3d")
IMG_DIR = os.path.join(RAW_DIR, "swissimage")
CGML_DIR = os.path.join(RAW_DIR, "citygml")
VT_DIR = os.path.join(RAW_DIR, "vt_z14")
for d in (ALTI_DIR, IMG_DIR, CGML_DIR, VT_DIR):
    os.makedirs(d, exist_ok=True)

# 6 km x 8 km region covering Full Zug + Full Baar + Top of Zugerberg + Lake Zug
E_TILES = list(range(2679, 2685))  # 2679..2684 (6 km)
N_TILES = list(range(1221, 1229))  # 1221..1228 (8 km)


def fetch_alti_tile(te: int, tn: int):
    for fn in os.listdir(ALTI_DIR):
        if f"{te}_{tn}" in fn and fn.endswith(".xyz"):
            return f"alti {te}-{tn}: skip"
    tile_id = f"{te}-{tn}"
    for year in [2026, 2025, 2024, 2023, 2022, 2020, 2019]:
        url = (
            f"https://data.geo.admin.ch/ch.swisstopo.swissalti3d/"
            f"swissalti3d_{year}_{tile_id}/swissalti3d_{year}_{tile_id}_2_2056_5728.xyz.zip"
        )
        try:
            if requests.head(url, timeout=15).status_code == 200:
                zp = os.path.join(RAW_DIR, f"swissalti3d_{tile_id}_2m.xyz.zip")
                with requests.get(url, stream=True, timeout=60) as r:
                    r.raise_for_status()
                    with open(zp, "wb") as f:
                        for ch in r.iter_content(1024 * 256):
                            if ch:
                                f.write(ch)
                with zipfile.ZipFile(zp, "r") as z:
                    z.extractall(ALTI_DIR)
                try:
                    os.remove(zp)
                except OSError:
                    pass
                return f"alti {tile_id}: ok ({year})"
        except Exception:
            continue
    return f"alti {tile_id}: MISSING"


def fetch_image_tile(te: int, tn: int):
    dest = os.path.join(IMG_DIR, f"swissimage_{te}_{tn}_2m.tif")
    if os.path.exists(dest) and os.path.getsize(dest) > 1000:
        return f"img {te}-{tn}: skip"
    tile_id = f"{te}-{tn}"
    for year in [2025, 2024, 2023, 2022, 2021, 2020, 2019]:
        url = (
            f"https://data.geo.admin.ch/ch.swisstopo.swissimage-dop10/"
            f"swissimage-dop10_{year}_{tile_id}/swissimage-dop10_{year}_{tile_id}_2_2056.tif"
        )
        try:
            if requests.head(url, timeout=15).status_code == 200:
                with requests.get(url, stream=True, timeout=60) as r:
                    r.raise_for_status()
                    with open(dest, "wb") as f:
                        for ch in r.iter_content(1024 * 256):
                            if ch:
                                f.write(ch)
                return f"img {tile_id}: ok ({year})"
        except Exception:
            continue
    return f"img {tile_id}: MISSING"


def fetch_vt_tile(tx: int, ty: int):
    dest = os.path.join(VT_DIR, f"vt_14_{tx}_{ty}.pbf")
    if os.path.exists(dest) and os.path.getsize(dest) > 500:
        return f"vt {tx}/{ty}: skip"
    url = f"https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/14/{tx}/{ty}.pbf"
    r = requests.get(url, timeout=30)
    r.raise_for_status()
    with open(dest, "wb") as f:
        f.write(r.content)
    return f"vt {tx}/{ty}: ok ({len(r.content)//1024} KB)"


def fetch_citygml_sheets():
    # Query STAC across 2x2 sub-bboxes so we don't miss any sheet due to pagination
    sub_bboxes = [
        "8.481,47.135,8.522,47.172",
        "8.522,47.135,8.562,47.172",
        "8.481,47.172,8.522,47.208",
        "8.522,47.172,8.562,47.208",
    ]
    sheets = {}
    for bb in sub_bboxes:
        r = requests.get(
            "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissbuildings3d_3_0/items",
            params={"bbox": bb, "limit": 50},
            timeout=25,
        ).json()
        for f in r.get("features", []):
            fid = f["id"]
            parts = fid.split("_")
            sheet = parts[-1]
            if "-" not in sheet:
                continue
            for ak, av in f.get("assets", {}).items():
                if ak.endswith(".citygml.zip"):
                    if sheet not in sheets or fid > sheets[sheet][0]:
                        sheets[sheet] = (fid, av["href"])

    print(f"[citygml] found {len(sheets)} sheets: {sorted(sheets.keys())}")

    def dl_sheet(sheet, fid, href):
        # Check if already extracted
        for fn in os.listdir(CGML_DIR):
            if sheet in fn and fn.endswith(".gml"):
                return f"citygml {sheet}: skip ({fn})"
        zp = os.path.join(RAW_DIR, f"citygml_{sheet}.zip")
        print(f"  [download] {fid}...")
        with requests.get(href, stream=True, timeout=180) as r:
            r.raise_for_status()
            with open(zp, "wb") as f:
                for ch in r.iter_content(1024 * 512):
                    if ch:
                        f.write(ch)
        with zipfile.ZipFile(zp, "r") as z:
            z.extractall(CGML_DIR)
        try:
            os.remove(zp)
        except OSError:
            pass
        return f"citygml {sheet}: extracted"

    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(dl_sheet, sh, fid, href) for sh, (fid, href) in sorted(sheets.items())]
        for fu in as_completed(futs):
            print(" ", fu.result())


def fetch_public_transport():
    out_path = os.path.join(RAW_DIR, "bav_transit_zug_baar.json")
    print("[transit] querying ch.bav.haltestellen-oev across 4 quadrants...")
    quads = [
        (2679000, 1221000, 2682000, 1225000),
        (2682000, 1221000, 2685000, 1225000),
        (2679000, 1225000, 2682000, 1229000),
        (2682000, 1225000, 2685000, 1229000),
    ]
    by_id = {}
    for x0, y0, x1, y1 in quads:
        r = requests.get(
            "https://api3.geo.admin.ch/rest/services/api/MapServer/identify",
            params={
                "geometry": f"{x0},{y0},{x1},{y1}",
                "geometryType": "esriGeometryEnvelope",
                "layers": "all:ch.bav.haltestellen-oev",
                "sr": 2056,
                "returnGeometry": "true",
                "tolerance": 0,
                "imageDisplay": "1000,1000,96",
                "mapExtent": f"{x0},{y0},{x1},{y1}",
            },
            timeout=25,
        ).json()
        for item in r.get("results", []):
            fid = item.get("id") or item.get("featureId")
            by_id[fid] = item

    stops = list(by_id.values())
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(stops, f, ensure_ascii=False)
    modes = {}
    for s in stops:
        m = s.get("attributes", {}).get("verkehrsmittel_de", "Other")
        modes[m] = modes.get(m, 0) + 1
    print(f"[transit] saved {len(stops)} official BAV stops -> modes: {modes}")


def main():
    print(f"=== Fetching 48 km² Zug + Baar + Zugerberg Open Data ({len(E_TILES)}x{len(N_TILES)} tiles) ===")

    # 1. Parallel swissALTI3D & swissIMAGE & z14 Vector Tiles
    with ThreadPoolExecutor(max_workers=8) as ex:
        futs = []
        for te in E_TILES:
            for tn in N_TILES:
                futs.append(ex.submit(fetch_alti_tile, te, tn))
                futs.append(ex.submit(fetch_image_tile, te, tn))
        for tx in range(8577, 8582):
            for ty in range(5748, 5754):
                futs.append(ex.submit(fetch_vt_tile, tx, ty))
        done_cnt = 0
        missing = []
        for fu in as_completed(futs):
            res = fu.result()
            done_cnt += 1
            if "MISSING" in res:
                missing.append(res)
            if done_cnt % 25 == 0 or done_cnt == len(futs):
                print(f"  tiles progress: {done_cnt}/{len(futs)}")
        if missing:
            print("  missing tiles (usually pure lake/edge):", missing)

    # 2. Public transport stops
    fetch_public_transport()

    # 3. CityGML 2025 3D building sheets
    fetch_citygml_sheets()

    print("\n=== ALL v3 48 km² OPEN DATA READY! ===")


if __name__ == "__main__":
    main()
