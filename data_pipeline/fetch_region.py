"""
Downloads every open dataset a map needs into its raw folder (data_pipeline/raw/<map>/), so the
build then runs offline. Everything is skipped when already cached.

    python data_pipeline\\fetch_region.py seengen lenzburg          # all sources
    python data_pipeline\\fetch_region.py seengen --only tiles,av   # some of them
    sources: tiles (swissALTI3D, swissIMAGE, vector tiles, swissBUILDINGS3D), bav, av, gwr, wanderwege,
             bathy, tlm (all swissTLM3D layers, one pass for all maps), names, chm,
             habitat (BAFU / WSL habitat map: fields, hedges, single trees; needs `pip install pyogrio`),
             osm (OpenStreetMap sports grounds, fountains, playgrounds from one Geofabrik extract; needs pyogrio)

The nationwide archives (swissTLM3D 3.6 GB, swissNAMES3D, swissBOUNDARIES3D) are read by HTTP range
request, one pass for all maps given, so list every new map in ONE call.
"""
import argparse
import json
import math
import os
import subprocess
import sys
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed

import requests

import region

HERE = os.path.dirname(os.path.abspath(__file__))
UA = {"User-Agent": "python-requests"}
STAC = "https://data.geo.admin.ch/api/stac/v0.9/collections/{}/items"
IDENTIFY = "https://api3.geo.admin.ch/rest/services/ech/MapServer/identify"
AV_WFS = "https://geodienste.ch/db/av/deu"


def lv95_to_wgs84(e, n):
    y = (e - 2600000.0) / 1e6
    x = (n - 1200000.0) / 1e6
    lon = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y ** 3
    lat = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.0140 * x ** 3
    return lon * 100 / 36, lat * 100 / 36


def stac_items(collection, info, margin=0.0):
    lon0, lat0 = lv95_to_wgs84(info.e0 - margin, info.n0 - margin)
    lon1, lat1 = lv95_to_wgs84(info.e1 + margin, info.n1 + margin)
    url, params, out = STAC.format(collection), {"bbox": f"{lon0:.5f},{lat0:.5f},{lon1:.5f},{lat1:.5f}", "limit": 100}, []
    while url:
        r = requests.get(url, params=params, headers=UA, timeout=60)
        r.raise_for_status()
        d = r.json()
        out += d["features"]
        url = next((l["href"] for l in d.get("links", []) if l["rel"] == "next"), None)
        params = None
    return out


def download(href, dest):
    with requests.get(href, headers=UA, stream=True, timeout=300) as r:
        r.raise_for_status()
        with open(dest + ".part", "wb") as f:
            for ch in r.iter_content(1 << 20):
                f.write(ch)
    os.replace(dest + ".part", dest)


def km_tiles(info):
    return [(te, tn) for te in range(int(info.e0 // 1000), int((info.e1 - 1) // 1000) + 1)
            for tn in range(int(info.n0 // 1000), int((info.n1 - 1) // 1000) + 1)]


def latest_per_tile(items, suffix, wanted):
    """{(te, tn): href} of the newest item per 1 km tile that has an asset ending in `suffix`."""
    best = {}
    for f in items:
        tile = f["id"].rsplit("_", 1)[-1]
        try:
            te, tn = (int(v) for v in tile.split("-"))
        except ValueError:
            continue
        href = next((a["href"] for k, a in f["assets"].items() if k.endswith(suffix)), None)
        if href and (te, tn) in wanted and ((te, tn) not in best or f["id"] > best[(te, tn)][0]):
            best[(te, tn)] = (f["id"], href)
    return {k: v[1] for k, v in best.items()}


def fetch_tiles(info):
    wanted = set(km_tiles(info))
    alti_dir, img_dir, vt_dir, gml_dir = (info.raw(d) for d in ("swissalti3d", "swissimage", "vt_z14", "citygml"))
    for d in (alti_dir, img_dir, vt_dir, gml_dir):
        os.makedirs(d, exist_ok=True)
    jobs = []

    have = set(os.listdir(alti_dir))
    for (te, tn), href in latest_per_tile(stac_items("ch.swisstopo.swissalti3d", info), "_2_2056_5728.xyz.zip", wanted).items():
        if any(f"_{te}_{tn}.xyz" in fn for fn in have):
            continue

        def alti(href=href, te=te, tn=tn):
            zp = os.path.join(alti_dir, f"{te}_{tn}.zip")
            download(href, zp)
            with zipfile.ZipFile(zp) as z:
                z.extractall(alti_dir)
            os.remove(zp)
            return f"alti {te}-{tn}"
        jobs.append(alti)

    for (te, tn), href in latest_per_tile(stac_items("ch.swisstopo.swissimage-dop10", info), "_2_2056.tif", wanted).items():
        dest = os.path.join(img_dir, f"swissimage_{te}_{tn}_2m.tif")
        if not os.path.exists(dest):
            jobs.append(lambda href=href, dest=dest: (download(href, dest), os.path.basename(dest))[1])

    # z14 vector tiles covering the world plus 300 m
    def tile_xy(e, n):
        lon, lat = lv95_to_wgs84(e, n)
        k = 2 ** 14
        return int((lon + 180) / 360 * k), int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * k)
    xs, ys = zip(*(tile_xy(e, n) for e in (info.e0 - 300, info.e1 + 300) for n in (info.n0 - 300, info.n1 + 300)))
    for tx in range(min(xs), max(xs) + 1):
        for ty in range(min(ys), max(ys) + 1):
            dest = os.path.join(vt_dir, f"vt_14_{tx}_{ty}.pbf")
            if not os.path.exists(dest):
                url = f"https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/14/{tx}/{ty}.pbf"
                jobs.append(lambda url=url, dest=dest: (download(url, dest), os.path.basename(dest))[1])

    # swissBUILDINGS3D 3.0 CityGML: newest edition per map sheet
    sheets = {}
    for f in stac_items("ch.swisstopo.swissbuildings3d_3_0", info):
        sheet = f["id"].rsplit("_", 1)[-1]
        href = next((a["href"] for k, a in f["assets"].items() if k.endswith(".citygml.zip")), None)
        if href and "-" in sheet and (sheet not in sheets or f["id"] > sheets[sheet][0]):
            sheets[sheet] = (f["id"], href)
    have = os.listdir(gml_dir)
    for sheet, (fid, href) in sorted(sheets.items()):
        if any(sheet in fn and fn.endswith(".gml") for fn in have):
            continue

        def gml(href=href, sheet=sheet):
            zp = os.path.join(gml_dir, f"{sheet}.zip")
            download(href, zp)
            with zipfile.ZipFile(zp) as z:
                z.extractall(gml_dir)
            os.remove(zp)
            return f"citygml {sheet}"
        jobs.append(gml)

    print(f"[{info.id}] tiles: {len(wanted)} km tiles, {len(sheets)} CityGML sheets, {len(jobs)} downloads")
    run(jobs, 6)


def run(jobs, workers):
    errs = 0
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for fu in as_completed([ex.submit(j) for j in jobs]):
            try:
                fu.result()
            except Exception as exc:  # noqa: BLE001
                errs += 1
                print("  ERR", exc)
    if errs:
        print(f"  {errs} downloads failed: rerun to retry")


def identify(layer, e0, n0, e1, n1, geometry=False, tolerance=0):
    bbox = f"{e0},{n0},{e1},{n1}"
    r = requests.get(IDENTIFY, params={
        "geometryType": "esriGeometryEnvelope", "geometry": bbox, "imageDisplay": "500,500,96", "mapExtent": bbox,
        "tolerance": str(tolerance), "layers": f"all:{layer}", "sr": "2056",
        "returnGeometry": "true" if geometry else "false", "limit": 200}, timeout=40)
    r.raise_for_status()
    return r.json().get("results", [])


def cells(info, step, margin=0):
    e0, e1, n0, n1 = (int(v) for v in info.box(margin))
    return [(e, n) for e in range(e0, e1, step) for n in range(n0, n1, step)]


def fetch_bav(info):
    if os.path.exists(info.bav_file):
        return
    by_id = {}

    def one(e, n):
        return identify("ch.bav.haltestellen-oev", e, n, e + 1000, n + 1000, geometry=True)
    with ThreadPoolExecutor(max_workers=6) as ex:
        for res in ex.map(lambda c: one(*c), cells(info, 1000, 500)):
            for it in res:
                by_id[it.get("id") or it.get("featureId")] = it
    with open(info.bav_file, "w", encoding="utf-8") as f:
        json.dump(list(by_id.values()), f, ensure_ascii=False)
    print(f"[{info.id}] bav: {len(by_id)} public transport stops")


def fetch_av(info):
    os.makedirs(info.av_dir, exist_ok=True)
    jobs = []
    for e, n in cells(info, 500):
        for kind, typename, min_size in (("lcsf", "ms:LCSF", 1000), ("sosf", "ms:SOSF", 400)):
            dest = os.path.join(info.av_dir, f"{kind}_{e}_{n}.gml")
            if os.path.exists(dest) and os.path.getsize(dest) > min_size:
                continue

            def one(dest=dest, typename=typename, e=e, n=n):
                r = requests.get(AV_WFS, params={"SERVICE": "WFS", "VERSION": "1.1.0", "REQUEST": "GetFeature", "TYPENAME": typename,
                                                 "SRSNAME": "EPSG:2056", "BBOX": f"{e},{n},{e + 500},{n + 500},EPSG:2056"}, timeout=90)
                r.raise_for_status()
                if b"FeatureCollection" not in r.content[:2000]:
                    raise RuntimeError(f"{os.path.basename(dest)}: no feature collection ({r.content[:120]!r})")
                with open(dest, "wb") as f:
                    f.write(r.content)
            jobs.append(one)
    print(f"[{info.id}] av: {len(jobs)} Amtliche Vermessung tile requests")
    run(jobs, 6)


def fetch_gwr(info):
    out = info.tagged("gwr")
    if os.path.exists(out):
        return
    by_egid = {}

    def one(c):
        return identify("ch.bfs.gebaeude_wohnungs_register", c[0], c[1], c[0] + 250, c[1] + 250, tolerance=2)
    with ThreadPoolExecutor(max_workers=10) as ex:
        for res in ex.map(one, cells(info, 250)):
            for it in res:
                a = it.get("attributes", {})
                egid = str(a.get("egid") or it.get("featureId") or "").strip()
                if egid:
                    by_egid[egid] = {"egid": egid, "e": a.get("gkode"), "n": a.get("gkodn"), "year": a.get("gbauj"), "era": a.get("gbaup"),
                                     "floors": a.get("gastw"), "kat": a.get("gkat"), "klas": a.get("gklas"), "addr": a.get("strname_deinr")}
    with open(out, "w", encoding="utf-8") as f:
        json.dump(by_egid, f, separators=(",", ":"))
    print(f"[{info.id}] gwr: {len(by_egid):,} building register records")


def fetch_wanderwege(info):
    out = info.tagged("wanderwege")
    if os.path.exists(out):
        return
    by_id = {}

    def one(c):
        return identify("ch.swisstopo.swisstlm3d-wanderwege", c[0], c[1], c[0] + 750, c[1] + 750, geometry=True, tolerance=4)
    with ThreadPoolExecutor(max_workers=6) as ex:
        for res in ex.map(one, cells(info, 750)):
            for it in res:
                paths = it.get("geometry", {}).get("paths", [])
                if paths:
                    fid = str(it.get("featureId") or it.get("id") or len(by_id))
                    by_id[fid] = {"id": fid, "hikingtype": it.get("attributes", {}).get("hikingtype"), "paths": paths}
    with open(out, "w", encoding="utf-8") as f:
        json.dump(list(by_id.values()), f, separators=(",", ":"))
    print(f"[{info.id}] wanderwege: {len(by_id)} trail segments")


def fetch_bathy(info):
    if not info.lake or not info.lake.get("bathy"):
        return
    name = f"swissbathy3d_{info.lake['bathy']}_2056_5728.esriasciigrid.zip"
    dest = info.raw("swissbathy3d", name)
    if os.path.exists(dest):
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    download(f"https://data.geo.admin.ch/ch.swisstopo.swissbathy3d/swissbathy3d_{info.lake['bathy']}/{name}", dest)
    print(f"[{info.id}] bathy: {os.path.getsize(dest) / 1e6:.1f} MB")


def script(rel, *args, rid=None):
    env = dict(os.environ)
    if rid:
        env["ZUGOPIA_REGION"] = rid
    print(f"> {rel} {' '.join(args)}")
    subprocess.run([sys.executable, os.path.join(HERE, *rel.split("/")), *args], check=False, env=env)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("regions", nargs="+")
    ap.add_argument("--only", default="tiles,bav,av,gwr,wanderwege,bathy,tlm,names,chm,habitat,osm")
    args = ap.parse_args()
    only = set(args.only.split(","))
    infos = [region.Info(r) for r in args.regions]
    for info in infos:
        os.makedirs(info.raw_dir, exist_ok=True)
        for key, fn in (("tiles", fetch_tiles), ("bav", fetch_bav), ("av", fetch_av), ("gwr", fetch_gwr),
                        ("wanderwege", fetch_wanderwege), ("bathy", fetch_bathy)):
            if key in only:
                fn(info)
    ids = ",".join(args.regions)
    if "tlm" in only:
        script("fetch_v4_tlm_layer.py", "--all", "--regions", ids)
    if "names" in only:
        script("tlm_layers/fetch_names_boundaries.py", "--regions", ids)
    if "chm" in only:
        for info in infos:
            script("tlm_layers/fetch_surface3d_chm.py", rid=info.id)
    if "habitat" in only:
        for info in infos:
            script("tlm_layers/fetch_habitat.py", rid=info.id)
    if "osm" in only:
        for info in infos:
            script("fetch_osm.py", rid=info.id)


if __name__ == "__main__":
    main()
