"""
Habitat Map of Switzerland (BAFU / WSL, v1.2, open use) -> two small caches per map:

  habitat_areas.json   [[TypoCH code, [ring, ...]], ...]        open-land parcels (2 wetland, 4 grassland, 8 crops)
  habitat_plants.json  {"shrubs": [[top height, [x, z, ...]], ...],     hedges and bushes outside the woods
                        "trees":  [[x, z, crown m2, top height, evergreen 1/0/-1], ...]}  single trees

in raw/<map>/ (region.tagged), local metres. Read by bake_hedges.py and bake_fields.py.

    python data_pipeline\\tlm_layers\\fetch_habitat.py --region zug

The map is published per canton (59 MB for Zug, 1.3 GB for Bern). Cantons whose box touches the map are
read smallest first until the whole map is covered; the .gdb archives are kept in raw/habitat/ for the
next map and may be deleted. Reading them needs `pyogrio` (pip install pyogrio); nothing else does.
"""
import glob
import json
import os
import shutil
import sys
import zipfile

import numpy as np
import requests
import shapely

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import region as R  # noqa: E402  (the map being built: --region, see region.py)

ITEMS = "https://data.geo.admin.ch/api/stac/v1/collections/ch.bafu.lebensraumkarte-schweiz/items"
UA = {"User-Agent": "python-requests"}
STORE = os.path.join(R.RAW_ROOT, "habitat")
AREAS, PLANTS = R.tagged("habitat_areas"), R.tagged("habitat_plants")
BOX = (R.E_MIN, R.N_MIN, R.E_MAX, R.N_MAX)
OPEN_LAND = ("2", "4", "8")
SHRUB, TREE = "5.3", "STR6000"


def cantons():
    """[(size, url, file name)] of the canton archives whose box touches the map, smallest first."""
    r = requests.get(ITEMS, params={"bbox": ",".join(f"{v:.5f}" for v in R.wgs84_bbox()), "limit": 100}, headers=UA, timeout=60)
    r.raise_for_status()
    out = []
    for f in r.json()["features"]:
        for name, a in f["assets"].items():
            if name.endswith(".gdb.zip"):
                size = int(requests.head(a["href"], headers=UA, timeout=60, allow_redirects=True).headers["Content-Length"])
                out.append((size, a["href"], name))
    return sorted(out)


def open_gdb(size, url, name):
    folder = os.path.join(STORE, name.replace(".gdb.zip", ""))
    found = glob.glob(os.path.join(folder, "*.gdb"))
    if not found:
        os.makedirs(STORE, exist_ok=True)
        zp = os.path.join(STORE, name)
        if not (os.path.exists(zp) and os.path.getsize(zp) == size):
            print(f"[habitat] downloading {name} ({size / 1e6:.0f} MB)", flush=True)
            with requests.get(url, headers=UA, stream=True, timeout=300) as r, open(zp + ".part", "wb") as f:
                r.raise_for_status()
                shutil.copyfileobj(r.raw, f, 1 << 20)
            os.replace(zp + ".part", zp)
        with zipfile.ZipFile(zp) as z:
            z.extractall(folder)
        os.remove(zp)
        found = glob.glob(os.path.join(folder, "*.gdb"))
    return found[0]


def read(gdb, prefix, columns):
    import pyogrio
    layer = next(n for n in pyogrio.list_layers(gdb)[:, 0] if n.lower().startswith(prefix))
    meta, _, geom, cols = pyogrio.raw.read(gdb, layer=layer, bbox=BOX, columns=columns)
    return shapely.from_wkb(geom), {k: v for k, v in zip(meta["fields"], cols)}


def rings(poly):
    """Rings of a polygon in local metres (0.1 m), outer ring first."""
    return [[[round(e - R.ORIGIN_E, 1), round(-(n - R.ORIGIN_N), 1)] for e, n in ring.coords]
            for ring in [poly.exterior, *poly.interiors]]


def main():
    if os.path.exists(AREAS) and os.path.exists(PLANTS) and "--force" not in sys.argv:
        print("[habitat] cached")
        return
    ex, nx = np.meshgrid(np.arange(BOX[0] + 125, BOX[2], 250), np.arange(BOX[1] + 125, BOX[3], 250))
    probe = shapely.points(ex.ravel(), nx.ravel())
    covered = np.zeros(len(probe), dtype=bool)
    areas, shrubs, trees = [], [], []
    for size, url, name in cantons():
        gdb = open_gdb(size, url, name)
        geom, col = read(gdb, "habitatmap", ["TypoCH"])
        if len(geom) == 0:
            continue
        hit = shapely.STRtree(geom).query(probe, predicate="intersects")[0]
        new = np.setdiff1d(hit, np.flatnonzero(covered))
        covered[hit] = True
        code = col["TypoCH"].astype(str)
        for g, c in zip(geom, code):
            if c[0] in OPEN_LAND:
                areas += [[c, rings(p)] for p in shapely.get_parts(shapely.simplify(g, 0.4)) if p.geom_type == "Polygon" and p.area > 1]
        geom, col = read(gdb, "einzelbaum", ["TypoCH", "MAX_HGHT", "CROWN_AREA", "CENTER_X", "CENTER_Y", "EVERGREEN"])
        code = col["TypoCH"].astype(str)
        for i in np.flatnonzero(code == SHRUB):
            for p in shapely.get_parts(shapely.simplify(geom[i], 0.3)):
                if p.geom_type == "Polygon" and p.area > 1:
                    shrubs.append([round(float(col["MAX_HGHT"][i]), 1), [v for q in rings(p)[0] for v in q]])
        for i in np.flatnonzero(code == TREE):
            trees.append([round(float(col["CENTER_X"][i]) - R.ORIGIN_E, 1), round(R.ORIGIN_N - float(col["CENTER_Y"][i]), 1),
                          round(float(col["CROWN_AREA"][i])), round(float(col["MAX_HGHT"][i]), 1), int(col["EVERGREEN"][i])])
        print(f"[habitat] {name}: covers {len(hit) / len(probe):.0%} of the map ({len(new)} new probe points)", flush=True)
        if covered.mean() > 0.998:
            break
    for path, data in ((AREAS, areas), (PLANTS, {"shrubs": shrubs, "trees": trees})):
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, separators=(",", ":"))
    print(f"[habitat] {R.ID}: {len(areas)} open-land parcels, {len(shrubs)} shrubs, {len(trees)} single trees, {covered.mean():.1%} covered")


if __name__ == "__main__":
    main()
