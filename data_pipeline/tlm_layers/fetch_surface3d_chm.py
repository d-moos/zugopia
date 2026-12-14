"""
Canopy height model (CHM) for a map's world (--region, default zug) from swissSURFACE3D Raster minus swissALTI3D.

Downloads the latest-year swissSURFACE3D Raster GeoTIFF (0.5 m, LZW Float32) for every 1 km tile of
the world (20 tiles, ~226 MB), reduces each to 2 m by taking the MAX of every 4 x 4 block (the
top of the canopy, not its mean), subtracts the cached swissALTI3D 2 m ground
(raw/swissalti3d/*.xyz, same 2 m cell edges) and writes only the result:

    raw/swisssurface3d_chm_2m.npz
        chm      uint8 [rows=2250, cols=1500], height above ground in 0.25 m steps (0 .. 63.75 m)
        meta     json string: E0/N0 of the north-west corner, cell size, scale, source tile ids

Row r, col c covers E in [E0 + 2c, E0 + 2c + 2), N in (N0 - 2r - 2, N0 - 2r]. The CHM includes
buildings and bridges as well as vegetation: mask those out before using it as a tree height.

The GeoTIFFs go to a temporary folder (default: <scratch arg> or %TEMP%) and are deleted afterwards
unless --keep is given. Rerun:  python data_pipeline\\tlm_layers\\fetch_surface3d_chm.py
"""
import argparse
import glob
import json
import os
import shutil
import tempfile

import numpy as np
import requests
from PIL import Image

import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import region  # noqa: E402

RAW_DIR = region.RAW_DIR
OUT = os.path.join(RAW_DIR, "swisssurface3d_chm_2m.npz")
STAC = "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swisssurface3d-raster/items"
UA = {"User-Agent": "zugopia-pipeline/1.0"}

E0, E1 = int(region.E_MIN), int(region.E_MAX)
N0, N1 = int(region.N_MIN), int(region.N_MAX)  # N0 here = south edge; grid row 0 is the north edge N1
CELL = 2.0
SCALE = 0.25


def latest_tiles():
    feats, url = [], STAC
    params = {"bbox": ",".join(f"{v:.5f}" for v in region.wgs84_bbox()), "limit": 100}
    while url:
        r = requests.get(url, params=params, headers=UA, timeout=60)
        r.raise_for_status()
        d = r.json()
        feats += d["features"]
        url, params = next((l["href"] for l in d.get("links", []) if l["rel"] == "next"), None), None
    best = {}
    for f in feats:
        _, yr, t = f["id"].split("_")
        e, n = map(int, t.split("-"))
        if E0 // 1000 <= e <= (E1 - 1) // 1000 and N0 // 1000 <= n <= (N1 - 1) // 1000:
            if t not in best or yr > best[t][0]:
                href = next(a["href"] for k, a in f["assets"].items() if k.endswith(".tif"))
                best[t] = (yr, f["id"], href)
    return best


def load_alti_ground():
    """swissALTI3D 2 m points (cell centres at odd metres) -> dict over the world grid."""
    cols, rows = int((E1 - E0) / CELL), int((N1 - N0) / CELL)
    g = np.full((rows, cols), np.nan, dtype=np.float32)
    for path in glob.glob(os.path.join(RAW_DIR, "swissalti3d", "*.xyz")):
        a = np.loadtxt(path, skiprows=1, dtype=np.float64)
        c = np.floor((a[:, 0] - E0) / CELL).astype(np.int64)
        r = np.floor((N1 - a[:, 1]) / CELL).astype(np.int64)
        ok = (c >= 0) & (c < cols) & (r >= 0) & (r < rows)
        g[r[ok], c[ok]] = a[ok, 2]
    return g


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tmp", help="folder for the downloaded GeoTIFFs (default: a new temp folder)")
    ap.add_argument("--keep", action="store_true", help="keep the GeoTIFFs")
    args = ap.parse_args()

    tiles = latest_tiles()
    tmp = args.tmp or tempfile.mkdtemp(prefix="s3d_")
    os.makedirs(tmp, exist_ok=True)
    cols, rows = int((E1 - E0) / CELL), int((N1 - N0) / CELL)
    dsm = np.full((rows, cols), np.nan, dtype=np.float32)
    total = 0
    for t, (yr, fid, href) in sorted(tiles.items()):
        path = os.path.join(tmp, os.path.basename(href))
        if not os.path.exists(path):
            with requests.get(href, headers=UA, stream=True, timeout=120) as r:
                r.raise_for_status()
                with open(path + ".part", "wb") as f:
                    for chunk in r.iter_content(1 << 20):
                        f.write(chunk)
            os.replace(path + ".part", path)
        total += os.path.getsize(path)
        a = np.array(Image.open(path), dtype=np.float32)  # 2000 x 2000, row 0 = north
        a[a < -1000] = np.nan  # nodata
        blk = np.nanmax(a.reshape(500, 4, 500, 4), axis=(1, 3))  # 2 m max
        e, n = map(int, t.split("-"))
        te, tn = e * 1000, (n + 1) * 1000  # tile NW corner
        # place the 500x500 block into the world grid (clip to world)
        c0 = int((te - E0) / CELL)
        r0 = int((N1 - tn) / CELL)
        sc0, sr0 = max(0, -c0), max(0, -r0)
        dc0, dr0 = max(0, c0), max(0, r0)
        w = min(500 - sc0, cols - dc0)
        h = min(500 - sr0, rows - dr0)
        if w > 0 and h > 0:
            dsm[dr0:dr0 + h, dc0:dc0 + w] = blk[sr0:sr0 + h, sc0:sc0 + w]
        print(f"[s3d] {fid}  {os.path.getsize(path) / 1e6:5.1f} MB")
    print(f"[s3d] downloaded/used {total / 1e6:.0f} MB of GeoTIFF")

    ground = load_alti_ground()
    chm = dsm - ground
    chm = np.nan_to_num(chm, nan=0.0)
    q = np.clip(np.round(chm / SCALE), 0, 255).astype(np.uint8)
    meta = {"E0": E0, "N_top": N1, "cell": CELL, "scale": SCALE, "rows": rows, "cols": cols,
            "tiles": sorted(v[1] for v in tiles.values()),
            "ground": "swissALTI3D 2 m (raw/swissalti3d)",
            "note": "max of 0.5 m DSM per 2 m cell minus ALTI ground; includes buildings/bridges"}
    np.savez_compressed(OUT, chm=q, meta=json.dumps(meta))
    print(f"[s3d] wrote {OUT} ({os.path.getsize(OUT) / 1e6:.2f} MB), "
          f"cells>2m: {(q > 8).mean() * 100:.1f}%  missing ground: {np.isnan(ground).sum()}")
    if not args.keep and not args.tmp:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
