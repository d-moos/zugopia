import os
import requests
from concurrent.futures import ThreadPoolExecutor, as_completed

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
AV_DIR = os.path.join(RAW_DIR, "av_zug_v4")
os.makedirs(AV_DIR, exist_ok=True)

# 3.0 km x 4.5 km City of Zug + Lake Zug + Oberwil + Zugerberg (500m tiles -> 6 x 9 = 54 tiles)
# Skip pure lake tiles in the far southwest (E=2680500, N < 1224500)
E_STARTS = [2680500, 2681000, 2681500, 2682000, 2682500, 2683000]
N_STARTS = [1221500, 1222000, 1222500, 1223000, 1223500, 1224000, 1224500, 1225000, 1225500]


def fetch_av_tile(e0: int, n0: int):
    fname = f"lcsf_{e0}_{n0}.gml"
    dest = os.path.join(AV_DIR, fname)
    if os.path.exists(dest) and os.path.getsize(dest) > 1000:
        return f"{fname}: skip"
    params = {
        "SERVICE": "WFS",
        "VERSION": "1.1.0",
        "REQUEST": "GetFeature",
        "TYPENAME": "ms:LCSF",
        "SRSNAME": "EPSG:2056",
        "BBOX": f"{e0},{n0},{e0+500},{n0+500},EPSG:2056",
    }
    try:
        r = requests.get("https://geodienste.ch/db/av/deu", params=params, timeout=45)
        r.raise_for_status()
        with open(dest, "wb") as f:
            f.write(r.content)
        return f"{fname}: ok ({len(r.content)//1024} KB)"
    except Exception as exc:
        return f"{fname}: ERR {exc}"


def main():
    tasks = []
    for e0 in E_STARTS:
        for n0 in N_STARTS:
            # Skip deep Lake Zug tiles where there is zero land
            if e0 == 2680500 and n0 < 1223500:
                continue
            tasks.append((e0, n0))

    print(f"[av] fetching {len(tasks)} Amtliche Vermessung 500m tiles for full City of Zug + Zugerberg...")
    done = 0
    errs = 0
    with ThreadPoolExecutor(max_workers=6) as ex:
        futs = [ex.submit(fetch_av_tile, e0, n0) for e0, n0 in tasks]
        for fu in as_completed(futs):
            res = fu.result()
            done += 1
            if "ERR" in res:
                errs += 1
                print(" ", res)
            if done % 10 == 0 or done == len(tasks):
                print(f"  progress: {done}/{len(tasks)} (errs={errs})")
    print("[av] done!")


if __name__ == "__main__":
    main()
