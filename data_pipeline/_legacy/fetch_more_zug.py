import os
import math
import zipfile
import requests

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
ALTI_DIR = os.path.join(RAW_DIR, "swissalti3d")
os.makedirs(ALTI_DIR, exist_ok=True)


def fetch_alti_tile(tile_e: int, tile_n: int):
    tile_id = f"{tile_e}-{tile_n}"
    # Check if xyz already exists
    for fn in os.listdir(ALTI_DIR):
        if f"{tile_e}_{tile_n}" in fn and fn.endswith(".xyz"):
            print(f"[skip] already have DEM tile {tile_id}: {fn}")
            return

    # Query STAC for newest swissALTI3D item matching this 1km tile
    # Try 2026, 2024, 2022, 2020 directly via STAC search or known URL pattern
    for year in [2026, 2025, 2024, 2023, 2022, 2020, 2019]:
        url = (
            f"https://data.geo.admin.ch/ch.swisstopo.swissalti3d/"
            f"swissalti3d_{year}_{tile_id}/swissalti3d_{year}_{tile_id}_2_2056_5728.xyz.zip"
        )
        r = requests.head(url, timeout=15)
        if r.status_code == 200:
            zip_path = os.path.join(RAW_DIR, f"swissalti3d_{tile_id}_2m.xyz.zip")
            print(f"[download] {tile_id} ({year})...")
            with requests.get(url, stream=True, timeout=60) as g:
                g.raise_for_status()
                with open(zip_path, "wb") as f:
                    for ch in g.iter_content(1024 * 256):
                        if ch:
                            f.write(ch)
            with zipfile.ZipFile(zip_path, "r") as z:
                z.extractall(ALTI_DIR)
            print(f"[done] extracted {tile_id}")
            return
    raise RuntimeError(f"Could not find swissALTI3D tile {tile_id}")


def deg2num(lat_deg, lon_deg, zoom):
    lat_rad = math.radians(lat_deg)
    n = 2.0 ** zoom
    xtile = int((lon_deg + 180.0) / 360.0 * n)
    ytile = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return (xtile, ytile)


def main():
    for te, tn in [(2681, 1224), (2682, 1224), (2681, 1225), (2682, 1225)]:
        fetch_alti_tile(te, tn)

    # Check which z14 vector tiles cover lat 47.161..47.174, lon 8.508..8.524
    tiles = set()
    for lat in [47.161, 47.174]:
        for lon in [8.508, 8.524]:
            tiles.add(deg2num(lat, lon, 14))
    print("Needed z14 vector tiles:", sorted(tiles))
    for tx, ty in sorted(tiles):
        pbf = os.path.join(RAW_DIR, f"swisstopo_base_14_{tx}_{ty}.pbf")
        if not os.path.exists(pbf):
            url = f"https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/14/{tx}/{ty}.pbf"
            print(f"[download] VT {tx}/{ty}...")
            r = requests.get(url, timeout=20)
            r.raise_for_status()
            with open(pbf, "wb") as f:
                f.write(r.content)
            print(f"[done] VT {tx}/{ty} ({len(r.content):,} bytes)")
        else:
            print(f"[skip] already have VT {tx}/{ty}")


if __name__ == "__main__":
    main()
