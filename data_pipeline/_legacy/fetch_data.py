import os
import zipfile
import json
import requests

RAW_DIR = os.path.join(os.path.dirname(__file__), "raw")
os.makedirs(RAW_DIR, exist_ok=True)


def download_file(url: str, dest: str):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        print(f"[skip] already exists: {os.path.basename(dest)} ({os.path.getsize(dest):,} bytes)")
        return
    print(f"[download] {url} -> {os.path.basename(dest)}")
    with requests.get(url, stream=True, timeout=120) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_content(chunk_size=1024 * 256):
                if chunk:
                    f.write(chunk)
    print(f"[done] {os.path.basename(dest)} ({os.path.getsize(dest):,} bytes)")


def main():
    # 1. swisstopo swissALTI3D 2026 (2m XYZ) for tile 2681-1224
    alti_url = (
        "https://data.geo.admin.ch/ch.swisstopo.swissalti3d/"
        "swissalti3d_2026_2681-1224/swissalti3d_2026_2681-1224_2_2056_5728.xyz.zip"
    )
    alti_zip = os.path.join(RAW_DIR, "swissalti3d_2681-1224_2m.xyz.zip")
    download_file(alti_url, alti_zip)
    alti_dir = os.path.join(RAW_DIR, "swissalti3d")
    if not os.path.exists(alti_dir):
        with zipfile.ZipFile(alti_zip, "r") as z:
            z.extractall(alti_dir)
        print("[extracted] swissalti3d")

    # 2. swisstopo swissBUILDINGS3D 3.0 2025 for tile 1131-23
    bldg_url = (
        "https://data.geo.admin.ch/ch.swisstopo.swissbuildings3d_3_0/"
        "swissbuildings3d_3_0_2025_1131-23/swissbuildings3d_3_0_2025_1131-23_2056_5728.gdb.zip"
    )
    bldg_zip = os.path.join(RAW_DIR, "swissbuildings3d_1131-23.gdb.zip")
    download_file(bldg_url, bldg_zip)
    bldg_dir = os.path.join(RAW_DIR, "swissbuildings3d")
    if not os.path.exists(bldg_dir):
        with zipfile.ZipFile(bldg_zip, "r") as z:
            z.extractall(bldg_dir)
        print("[extracted] swissbuildings3d")

    # 3. City of Zug Baumkataster (Tree Cadastre) GeoJSON
    trees_url = "https://data.zg.ch/store/13/resource/55"
    trees_path = os.path.join(RAW_DIR, "baumkataster_zug.geojson")
    download_file(trees_url, trees_path)

    # 4. OpenStreetMap Overpass API for Zug Altstadt streets, water, piers, landmarks, benches, fountains
    osm_path = os.path.join(RAW_DIR, "osm_zug_altstadt.json")
    if not os.path.exists(osm_path):
        print("[download] OpenStreetMap Overpass API for Zug Altstadt...")
        overpass_query = """
        [out:json][timeout:30];
        (
          way["highway"](47.1635,8.5118,47.1688,8.5192);
          way["natural"="water"](47.1635,8.5118,47.1688,8.5192);
          way["waterway"](47.1635,8.5118,47.1688,8.5192);
          way["man_made"="pier"](47.1635,8.5118,47.1688,8.5192);
          way["leisure"~"park|garden|pitch"](47.1635,8.5118,47.1688,8.5192);
          way["landuse"~"grass|meadow|forest|recreation_ground|village_green"](47.1635,8.5118,47.1688,8.5192);
          way["building"]["name"](47.1635,8.5118,47.1688,8.5192);
          node["amenity"~"fountain|bench"](47.1635,8.5118,47.1688,8.5192);
          node["historic"](47.1635,8.5118,47.1688,8.5192);
          node["tourism"](47.1635,8.5118,47.1688,8.5192);
        );
        out body;
        >;
        out skel qt;
        """
        r = requests.post(
            "https://overpass-api.de/api/interpreter",
            data={"data": overpass_query},
            timeout=60,
        )
        r.raise_for_status()
        with open(osm_path, "w", encoding="utf-8") as f:
            f.write(r.text)
        data = json.loads(r.text)
        print(f"[done] osm_zug_altstadt.json ({len(data.get('elements', []))} elements)")
    else:
        print("[skip] already exists: osm_zug_altstadt.json")

    print("\nAll Zug open data downloaded successfully!")


if __name__ == "__main__":
    main()
