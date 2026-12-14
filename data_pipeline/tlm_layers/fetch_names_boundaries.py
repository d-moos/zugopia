"""
Caches the two non-TLM name sources used by build_names.py (run once, online):

  raw/swissnames3d_zug_v4.json        swissNAMES3D (PKT, LIN, PLY csv) rows inside the v4 world
  raw/swissboundaries3d_zug_v4.json   swissBOUNDARIES3D TLM_HOHEITSGRENZE lines + TLM_HOHEITSGEBIET
                                      municipality polygons touching the world (Zug, Baar, Unteraegeri)

Both read only the needed members out of the nationwide zips over HTTP range requests.

Usage:  python data_pipeline\\tlm_layers\\fetch_names_boundaries.py [--names] [--boundaries]
"""
import argparse
import csv
import io
import json
import os
import sys
import zipfile

import requests

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from fetch_v4_tlm_rail import UA, HttpFile  # noqa: E402
from fetch_v4_tlm_layer import E_MAX, E_MIN, N_MAX, N_MIN, scan_dbf, scan_shp  # noqa: E402

RAW_DIR = os.path.join(os.path.dirname(HERE), "raw")
STAC = "https://data.geo.admin.ch/api/stac/v0.9/collections/{}/items"
MARGIN = 300.0


def latest_asset(collection: str, suffix: str) -> tuple[str, str]:
    feats = requests.get(STAC.format(collection), params={"limit": 100}, headers=UA, timeout=30).json()["features"]
    latest = sorted(feats, key=lambda f: f["id"])[-1]
    href = next(a["href"] for k, a in latest["assets"].items() if k.endswith(suffix))
    return latest["id"], href


def open_zip(href: str) -> zipfile.ZipFile:
    return zipfile.ZipFile(io.BufferedReader(HttpFile(href), buffer_size=8 << 20))


def fetch_names() -> None:
    source, href = latest_asset("ch.swisstopo.swissnames3d", "_2056.csv.zip")
    zf = open_zip(href)
    rows, fields = [], None
    for info in zf.infolist():
        if not info.filename.lower().endswith(".csv"):
            continue
        part = info.filename.rsplit("_", 1)[-1][:-4].upper()  # PKT / LIN / PLY
        print(f"[names] {source}: {info.filename} ({info.compress_size / 1e6:.1f} MB compressed)")
        with zf.open(info) as raw:
            text = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
            reader = csv.DictReader(text, delimiter=";")
            fields = reader.fieldnames
            n_in = 0
            for r in reader:
                try:
                    e, n = float(r["E"]), float(r["N"])
                except (KeyError, ValueError):
                    continue
                if E_MIN - MARGIN <= e <= E_MAX + MARGIN and N_MIN - MARGIN <= n <= N_MAX + MARGIN:
                    r["_part"] = part
                    rows.append(r)
                    n_in += 1
            print(f"[names]   {n_in} rows in the world")
    out = os.path.join(RAW_DIR, "swissnames3d_zug_v4.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"source": source, "fields": fields, "rows": rows}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"[names] cached {len(rows)} rows -> {out}")


def fetch_boundaries() -> None:
    source, href = latest_asset("ch.swisstopo.swissboundaries3d", "_2056_5728.shp.zip")
    zf = open_zip(href)
    names = {i.filename: i for i in zf.infolist()}
    out = {"source": source, "layers": {}}
    for layer in ("TLM_HOHEITSGRENZE", "TLM_HOHEITSGEBIET"):
        shp = next(n for n in names if n.endswith(layer + ".shp"))
        dbf = next(n for n in names if n.endswith(layer + ".dbf"))
        print(f"[bound] {source}: {shp} ({names[shp].compress_size / 1e6:.1f} MB compressed)")
        with zf.open(shp) as f:
            hits, kind = scan_shp(f, MARGIN)
        with zf.open(dbf) as f:
            fields, attrs = scan_dbf(f, set(hits))
        feats = [{"attrs": attrs.get(i, {}), "paths": hits[i]} for i in sorted(hits)]
        out["layers"][layer] = {"geometry": kind, "fields": fields, "features": feats}
        print(f"[bound]   {len(feats)} {kind} features touch the world")
    path = os.path.join(RAW_DIR, "swissboundaries3d_zug_v4.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"[bound] cached -> {path}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--names", action="store_true")
    ap.add_argument("--boundaries", action="store_true")
    a = ap.parse_args()
    both = not (a.names or a.boundaries)
    if a.names or both:
        fetch_names()
    if a.boundaries or both:
        fetch_boundaries()


if __name__ == "__main__":
    main()
