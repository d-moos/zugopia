"""
Counts for the single-tree merge (swissTLM3D + habitat map), without running the build.

Existing trees are read from the CURRENT chunk files chunks/b_*.bin of the map's output folder (a snapshot:
another session may be rewriting them), less the trees the last build's merge put there; ground height from its terrain_height_4m.bin. The map comes from
region.py (--region <id>).

    python data_pipeline\\tlm_layers\\report_extra_trees.py [--region <id>] [--force-prepare]
"""
import argparse
import glob
import json
import math
import os
import struct
import sys
from collections import Counter, defaultdict

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extra_trees as et  # noqa: E402

APP_DATA = et.R.OUT_DIR


def load_chunk_trees():
    out = {}
    for path in glob.glob(os.path.join(APP_DATA, "chunks", "b_*.bin")):
        cx, cz = map(int, os.path.basename(path)[2:-4].split("_"))
        with open(path, "rb") as f:
            raw = f.read()
        hd = struct.unpack("<21I", raw[:84])
        off = 84 + 4 * (sum(hd[0:15]) + 5 * hd[15] + 4 * hd[16])
        n = hd[17]
        t = np.frombuffer(raw, dtype="<f4", count=n * 5, offset=off).reshape(-1, 5)
        assert set(np.unique(t[:, 4]).tolist()) <= set(map(float, et.RENDER_H_PER_S)), path
        out[(cx, cz)] = [tuple(map(float, r)) for r in t]
    return out


def without_merged(chunks):
    """The chunk trees without those of the last merge: they stand last, exactly on a prepared point."""
    p = et.prepare(verbose=False)
    pts = {(float(np.float32(round(float(a), 2))), float(np.float32(round(float(b), 2))))
           for xs, zs in (("x", "z"), ("hab_x", "hab_z")) for a, b in zip(p[xs], p[zs])}
    out = {}
    for ck, lst in chunks.items():
        n = len(lst)
        while n and (lst[n - 1][0], lst[n - 1][2]) in pts:
            n -= 1
        out[ck] = lst[:n]
    return out


def make_sample_h():
    hm = et.R.load_manifest()["meta"]["heightmap"]
    a = np.fromfile(os.path.join(APP_DATA, "terrain_height_4m.bin"), dtype="<u2").astype(np.float32) / hm["scale"] + hm["offset"]
    rows, cols, step = hm["rows"], hm["cols"], hm["step"]
    rel = a.reshape(rows, cols)

    def sample_h(lx, lz):
        fx = min(max((lx - et.MIN_X) / step, 0), cols - 1.001)
        fz = min(max((lz - et.MIN_Z) / step, 0), rows - 1.001)
        x0, z0 = int(fx), int(fz)
        dx, dz = fx - x0, fz - z0
        return float(rel[z0, x0] * (1 - dx) * (1 - dz) + rel[z0, x0 + 1] * dx * (1 - dz)
                     + rel[z0 + 1, x0] * (1 - dx) * dz + rel[z0 + 1, x0 + 1] * dx * dz)
    return sample_h


def wgs84_to_lv95(lat, lon):  # same formula as build_v4_zug.py
    la = (lat * 3600.0 - 169028.66) / 10000.0
    lo = (lon * 3600.0 - 26782.5) / 10000.0
    e = 2600072.37 + 211455.93 * lo - 10938.51 * lo * la - 0.36 * lo * la ** 2 - 44.54 * lo ** 3
    n = (1200147.07 + 308807.95 * la + 3745.25 * lo ** 2 + 76.63 * la ** 2 - 194.56 * lo ** 2 * la + 119.79 * la ** 3)
    return e, n


def baumkataster_report(sampler, sample_h):
    hits = sorted(glob.glob(et.R.raw("baumkataster_*.geojson")))  # a town's own tree register, where there is one
    if not hits:
        print("\n== no Baumkataster (baumkataster_*.geojson) for this map: nothing to compare ==")
        return
    with open(hits[0], encoding="utf-8") as f:
        bj = json.load(f)
    rows = []
    for i, feat in enumerate(bj["features"]):
        g = feat.get("geometry")
        if not g or g.get("type") != "Point":
            continue
        e, n = wgs84_to_lv95(g["coordinates"][1], g["coordinates"][0])
        x, z = e - et.ORIGIN_E, -(n - et.ORIGIN_N)
        if et.chunk_of(x, z) is None or sample_h(x, z) < 0.45:
            continue
        pr = feat.get("properties", {})
        try:
            crown = float(pr.get("kronendurchmesser") or 6.0)
        except (TypeError, ValueError):
            crown = 6.0
        crown = max(3.5, min(crown, 12.5))
        flag = et.species_code(pr.get("typ"), pr.get("pflanzennamebotanisch"))
        rows.append((et.rendered_height(crown, flag), sampler.height_at(x, z, 3.0), flag, crown))
    if not rows:
        print("\n== Baumkataster: no tree inside the world ==")
        return
    a = np.array(rows)
    rh, mh = a[:, 0], a[:, 1]
    seen = mh >= et.MIN_CANOPY_M
    ratio = rh[seen] / mh[seen]
    print(f"\n== Baumkataster vs measured canopy height ({len(a)} trees) ==")
    print(f"  measured height < {et.MIN_CANOPY_M} m (felled / young / not visible): {int((~seen).sum())}")
    print(f"  measured  height m: median {np.median(mh[seen]):.1f}, p10 {np.percentile(mh[seen], 10):.1f}, p90 {np.percentile(mh[seen], 90):.1f}")
    print(f"  rendered  height m: median {np.median(rh[seen]):.1f}, p10 {np.percentile(rh[seen], 10):.1f}, p90 {np.percentile(rh[seen], 90):.1f}")
    print(f"  rendered / measured: median {np.median(ratio):.2f}, p10 {np.percentile(ratio, 10):.2f}, p90 {np.percentile(ratio, 90):.2f}")
    print(f"  mean abs error {np.mean(np.abs(rh[seen] - mh[seen])):.1f} m; drawn smaller than measured: {(rh[seen] < mh[seen]).mean() * 100:.0f} %")
    cap_b = et.BROAD_H_PER_S * et.S_MAX
    conifer = np.isin(a[:, 2], list(et.CONIFER_CODES))
    print(f"  measured taller than the renderer's max ({cap_b:.1f} m broadleaf / {et.CONIFER_H_PER_S * et.S_MAX:.1f} m conifer): "
          f"{int(((mh > cap_b) & ~conifer).sum() + ((mh > et.CONIFER_H_PER_S * et.S_MAX) & conifer).sum())}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force-prepare", action="store_true")
    args = ap.parse_args()
    et.prepare(force=args.force_prepare)

    chunks = load_chunk_trees()
    existing = without_merged(chunks)
    sample_h = make_sample_h()
    n_exist = sum(len(v) for v in existing.values())
    print(f"existing trees in chunk files: {n_exist} in {len(existing)} chunks (+ {sum(map(len, chunks.values())) - n_exist} merged by the last build, left out)")
    print("areas (extra_trees.area_of): " + " ".join((et.area_of.__doc__ or "").split()))

    for label, kw in (("uncapped", {"cap_ratio": None}), ("capped (default)", {})):
        st = {}
        extra = et.load_extra_trees(existing, sample_h, stats=st, **kw)
        p = et.prepare(verbose=False)
        print(f"\n== single trees, {label} ==")
        print(f"  TLM points in world: {len(p['x'])}; kept {st['kept'] - st['habitat_kept']}; drops {st['drops']}")
        print(f"  habitat points in world: {len(p['hab_x'])}; kept {st['habitat_kept']}; drops {st['habitat_drops']}")
        by = defaultdict(Counter)
        for x, y, z, h, reason in st["records"]:
            yy = y if not math.isnan(y) else sample_h(x, z)
            by[et.area_of(x, yy, z)][reason] += 1
        print(f"  {'area':10s} " + " ".join(f"{r:>10s}" for r in ("new", "duplicate", "forest", "felled", "wall", "building", "road/rail", "water/lake", "spawn", "small", "cap")))
        for area in sorted(by):  # whatever extra_trees.area_of() names (Zug: City, Oberwil, Schoenegg, Zugerberg)
            print(f"  {area:10s} " + " ".join(f"{by[area][r]:10d}" for r in ("new", "duplicate", "forest", "felled", "wall", "building", "road/rail", "water/lake", "spawn", "small", "cap")))
        flags = Counter(t[4] for v in extra.values() for t in v)
        hs = np.concatenate([np.array(v) for v in st["heights"].values()]) if st["heights"] else np.zeros(0)
        print("  tree codes: " + ", ".join(f"{int(c)}: {n}" for c, n in sorted(flags.items())))
        if len(hs):
            print(f"  measured height m: median {np.median(hs):.1f}, p10 {np.percentile(hs, 10):.1f}, p90 {np.percentile(hs, 90):.1f}; "
                  f"capped by the renderer's s<=1.8: {int(sum(1 for v in extra.values() for t in v if t[3] >= 5.5 * et.S_MAX - 0.01))}")
        print("  per chunk (gain / existing):")
        rows = sorted(((len(extra.get(k, [])), len(existing.get(k, [])), k) for k in set(existing) | set(extra)), reverse=True)
        line = []
        for g, e, k in rows:
            if g:
                line.append(f"{k[0]:+d},{k[1]:+d}: +{g}/{e}" + (" (x%.1f)" % ((e + g) / e) if e else " (new)"))
        for i in range(0, len(line), 5):
            print("    " + " | ".join(line[i:i + 5]))
        worst = max(rows, key=lambda r: r[0])
        doubled = [r for r in rows if r[0] > r[1]]
        print(f"  worst chunk {worst[2]}: +{worst[0]} on {worst[1]} existing; chunks that would more than double: {len(doubled)}")

    sampler = et.CanopySampler()
    baumkataster_report(sampler, sample_h)


if __name__ == "__main__":
    main()
