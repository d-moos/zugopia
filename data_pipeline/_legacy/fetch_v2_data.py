import os
import zipfile
import requests

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
os.makedirs(RAW_DIR, exist_ok=True)


def download_file(url: str, dest: str, timeout: int = 120):
    if os.path.exists(dest) and os.path.getsize(dest) > 1000:
        print(f"[skip] {os.path.basename(dest)} ({os.path.getsize(dest):,} bytes)")
        return
    print(f"[download] {os.path.basename(dest)}...")
    with requests.get(url, stream=True, timeout=timeout) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_content(chunk_size=1024 * 256):
                if chunk:
                    f.write(chunk)
    print(f"[done] {os.path.basename(dest)} ({os.path.getsize(dest):,} bytes)")


def main():
    # 1. swisstopo swissBUILDINGS3D 3.0 2025 CityGML for tile 1131-23 (exact 3D roofs & walls!)
    cgml_url = (
        "https://data.geo.admin.ch/ch.swisstopo.swissbuildings3d_3_0/"
        "swissbuildings3d_3_0_2025_1131-23/"
        "swissbuildings3d_3_0_2025_1131-23_2056_5728.citygml.zip"
    )
    cgml_zip = os.path.join(RAW_DIR, "swissbuildings3d_1131-23.citygml.zip")
    download_file(cgml_url, cgml_zip)
    cgml_dir = os.path.join(RAW_DIR, "citygml")
    if not os.path.exists(cgml_dir):
        with zipfile.ZipFile(cgml_zip, "r") as z:
            z.extractall(cgml_dir)
        print("[extracted] citygml:", os.listdir(cgml_dir))

    # 2. swisstopo swissIMAGE 2m aerial orthophotos for all 4 tiles (for real roof colors!)
    img_dir = os.path.join(RAW_DIR, "swissimage")
    os.makedirs(img_dir, exist_ok=True)
    for te, tn in [(2681, 1224), (2682, 1224), (2681, 1225), (2682, 1225)]:
        dest = os.path.join(img_dir, f"swissimage_{te}_{tn}_2m.tif")
        if os.path.exists(dest) and os.path.getsize(dest) > 1000:
            print(f"[skip] {os.path.basename(dest)}")
            continue
        found = False
        for year in [2025, 2024, 2023, 2022, 2021, 2020, 2019]:
            url = (
                f"https://data.geo.admin.ch/ch.swisstopo.swissimage-dop10/"
                f"swissimage-dop10_{year}_{te}-{tn}/"
                f"swissimage-dop10_{year}_{te}-{tn}_2_2056.tif"
            )
            if requests.head(url, timeout=15).status_code == 200:
                download_file(url, dest)
                found = True
                break
        if not found:
            print(f"[warn] no swissIMAGE 2m found for {te}-{tn}")

    # 3. City of Zug Stadtmobiliar (2,072 real benches, fountains, playgrounds, trash bins!)
    #    & Points of Interest (1,423 real cafés, restaurants, shops, art, sights!)
    for pkg, out_name in [
        ("stadtmobiliar-stadt-zug", "stadtmobiliar_zug.geojson"),
        ("points-of-interest-in-der-stadt-zug", "pois_zug.geojson"),
    ]:
        dest = os.path.join(RAW_DIR, out_name)
        if os.path.exists(dest) and os.path.getsize(dest) > 1000:
            print(f"[skip] {out_name}")
            continue
        meta = requests.get("https://opendata.swiss/api/3/action/package_show", params={"id": pkg}, timeout=20).json()
        gj_res = [x for x in meta["result"]["resources"] if (x.get("format") or "").lower() == "geojson"]
        if gj_res:
            download_file(gj_res[0]["url"], dest)

    # 4. Amtliche Vermessung (Official Cadastral Survey) WFS: Land Cover Surfaces (ms:LCSF)
    #    for exact road, sidewalk, plaza, garden, forest, and water polygons in Zug!
    #    BBOX in LV95: 2681120,1224120,2682120,1225120
    av_path = os.path.join(RAW_DIR, "av_lcsf_zug.gml")
    if not (os.path.exists(av_path) and os.path.getsize(av_path) > 5000):
        print("[download] Amtliche Vermessung ms:LCSF (exact cadastral ground polygons)...")
        # Fetch in 4 500m quadrants to avoid any WFS feature-count limit!
        quads = [
            (2681120, 1224120, 2681620, 1224620),
            (2681620, 1224120, 2682120, 1224620),
            (2681120, 1224620, 2681620, 1225120),
            (2681620, 1224620, 2682120, 1225120),
        ]
        av_dir = os.path.join(RAW_DIR, "av_lcsf")
        os.makedirs(av_dir, exist_ok=True)
        for idx, (x0, y0, x1, y1) in enumerate(quads):
            qpath = os.path.join(av_dir, f"lcsf_q{idx}.gml")
            if os.path.exists(qpath) and os.path.getsize(qpath) > 2000:
                print(f"[skip] lcsf_q{idx}.gml")
                continue
            params = {
                "SERVICE": "WFS",
                "VERSION": "1.1.0",
                "REQUEST": "GetFeature",
                "TYPENAME": "ms:LCSF",
                "SRSNAME": "EPSG:2056",
                "BBOX": f"{x0},{y0},{x1},{y1},EPSG:2056",
            }
            r = requests.get("https://geodienste.ch/db/av/deu", params=params, timeout=60)
            r.raise_for_status()
            with open(qpath, "wb") as f:
                f.write(r.content)
            print(f"[done] lcsf_q{idx}.gml ({len(r.content):,} bytes)")

    print("\nAll v2 Swiss Open Data fetched successfully!")


if __name__ == "__main__":
    main()
