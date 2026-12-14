"""
Generic swissTLM3D layer fetcher: caches the features of a layer that touch a map's world as
raw/tlm3d_<name>_zug_v4.json (Zug) or raw/<map>/tlm3d_<name>.json. Works for point, line and polygon
layers of any size (the .shp and .dbf are streamed, never held in memory), reading only that layer
out of the 3.6 GB nationwide archive over HTTP range requests. Several maps are served by one pass.

Usage:
    python data_pipeline\\fetch_v4_tlm_layer.py TLM_BAUTEN/swissTLM3D_TLM_VERKEHRSBAUTE_PLY
    python data_pipeline\\fetch_v4_tlm_layer.py TLM_STRASSEN/swissTLM3D_TLM_STRASSE --region seengen
    python data_pipeline\\fetch_v4_tlm_layer.py --all --regions seengen,lenzburg    (every layer the build uses)
    python data_pipeline\\fetch_v4_tlm_layer.py --list

Output: {"source", "layer", "geometry": "point"|"line"|"polygon", "fields": [...],
         "features": [{"attrs": {...}, "paths": [[[E, N, Z], ...], ...]}]}
Coordinates are LV95 metres + height a.s.l.; a point is one path with one vertex; polygon paths are
rings (outer rings clockwise, holes counter-clockwise, as in the shapefile).
"""
import argparse
import io
import json
import os
import struct
import zipfile

import requests

import region
from fetch_v4_tlm_rail import STAC_ITEMS, UA, HttpFile

# Every layer the build and the bakes read: cache name -> archive member(s)
ALL_LAYERS = {
    "eisenbahn": ["TLM_OEV/swissTLM3D_TLM_EISENBAHN"],
    "haltestelle": ["TLM_OEV/swissTLM3D_TLM_HALTESTELLE"],
    "strasse": ["TLM_STRASSEN/swissTLM3D_TLM_STRASSE"],
    "fliessgewaesser": ["TLM_GEWAESSER/swissTLM3D_TLM_FLIESSGEWAESSER"],
    "stehendes_gewaesser": ["TLM_GEWAESSER/swissTLM3D_TLM_STEHENDES_GEWAESSER"],
    "verbauung": ["TLM_BAUTEN/swissTLM3D_TLM_VERBAUUNG"],
    "verkehrsbaute_ply": ["TLM_BAUTEN/swissTLM3D_TLM_VERKEHRSBAUTE_PLY"],
    "verkehrsbaute_lin": ["TLM_BAUTEN/swissTLM3D_TLM_VERKEHRSBAUTE_LIN"],
    "sportbaute_ply": ["TLM_BAUTEN/swissTLM3D_TLM_SPORTBAUTE_PLY"],
    "sportbaute_lin": ["TLM_BAUTEN/swissTLM3D_TLM_SPORTBAUTE_LIN"],
    "staubaute": ["TLM_BAUTEN/swissTLM3D_TLM_STAUBAUTE"],
    "versorgungsbaute_pkt": ["TLM_BAUTEN/swissTLM3D_TLM_VERSORGUNGSBAUTE_PKT"],
    "leitung": ["TLM_BAUTEN/swissTLM3D_TLM_LEITUNG"],
    "nutzungsareal": ["TLM_AREALE/swissTLM3D_TLM_NUTZUNGSAREAL"],
    "freizeitareal": ["TLM_AREALE/swissTLM3D_TLM_FREIZEITAREAL"],
    "verkehrsareal": ["TLM_AREALE/swissTLM3D_TLM_VERKEHRSAREAL"],
    "einzelobjekt": ["TLM_EO/swissTLM3D_TLM_EINZELOBJEKT"],
    "siedlungsname_zentrum": ["TLM_NAMEN/swissTLM3D_TLM_SIEDLUNGSNAME_ZENTRUM"],
    "flurname": ["TLM_NAMEN/swissTLM3D_TLM_FLURNAME"],
    "name_pkt": ["TLM_NAMEN/swissTLM3D_TLM_NAME_PKT"],
    "gebietsname": ["TLM_NAMEN/swissTLM3D_TLM_GEBIETSNAME"],
    # the nationwide tree layer is split in two files; a map takes whichever covers it
    "einzelbaum": ["TLM_BB/swissTLM3D_TLM_EINZELBAUM_OST", "TLM_BB/swissTLM3D_TLM_EINZELBAUM_WEST"],
}

GEOM = {1: "point", 11: "point", 21: "point", 3: "line", 13: "line", 23: "line", 5: "polygon", 15: "polygon", 25: "polygon"}


def open_archive():
    feats = requests.get(STAC_ITEMS, params={"limit": 100}, headers=UA, timeout=30).json()["features"]
    latest = sorted(feats, key=lambda f: f["id"])[-1]
    href = next(a["href"] for k, a in latest["assets"].items() if k.endswith(".shp.zip"))
    return latest["id"], zipfile.ZipFile(io.BufferedReader(HttpFile(href), buffer_size=8 << 20))


def read_exact(f, n):
    chunks = []
    while n > 0:
        c = f.read(n)
        if not c:
            break
        chunks.append(c)
        n -= len(c)
    return b"".join(chunks)


def scan_shp(f, boxes):
    """Streams the .shp; returns ([{record index: paths} per box], geometry kind). A box is (e0, e1, n0, n1)."""
    read_exact(f, 100)
    hits, kind, idx = [{} for _ in boxes], None, 0
    while True:
        head = read_exact(f, 8)
        if len(head) < 8:
            break
        body = read_exact(f, struct.unpack(">ii", head)[1] * 2)
        t = struct.unpack("<i", body[:4])[0]
        if t in GEOM:
            kind = GEOM[t]
            if kind == "point":
                x, y = struct.unpack("<2d", body[4:20])
                for b, (e0, e1, n0, n1) in enumerate(boxes):
                    if e0 <= x <= e1 and n0 <= y <= n1:
                        z = struct.unpack("<d", body[20:28])[0] if t == 11 else 0.0
                        hits[b][idx] = [[[round(x, 2), round(y, 2), round(z, 2)]]]
            else:
                bx0, by0, bx1, by1 = struct.unpack("<4d", body[4:36])
                near = [b for b, (e0, e1, n0, n1) in enumerate(boxes) if bx1 >= e0 and bx0 <= e1 and by1 >= n0 and by0 <= n1]
                if near:
                    n_parts, n_pts = struct.unpack("<ii", body[36:44])
                    parts = list(struct.unpack(f"<{n_parts}i", body[44:44 + 4 * n_parts])) + [n_pts]
                    p0 = 44 + 4 * n_parts
                    xy = struct.unpack(f"<{2 * n_pts}d", body[p0:p0 + 16 * n_pts])
                    if t in (13, 15):
                        z0 = p0 + 16 * n_pts + 16
                        zs = struct.unpack(f"<{n_pts}d", body[z0:z0 + 8 * n_pts])
                    else:
                        zs = [0.0] * n_pts
                    pts = [[round(xy[2 * k], 2), round(xy[2 * k + 1], 2), round(zs[k], 2)] for k in range(n_pts)]
                    paths = [pts[parts[k]:parts[k + 1]] for k in range(n_parts)]
                    for b in near:
                        e0, e1, n0, n1 = boxes[b]
                        # the record bbox can touch the world while every vertex lies outside it
                        if any(e0 <= p[0] <= e1 and n0 <= p[1] <= n1 for p in pts) or kind == "polygon":
                            hits[b][idx] = paths
        idx += 1
    return hits, kind


def scan_dbf(f, wanted):
    """Streams the .dbf; returns (field names, {record index: attrs}) for the wanted records."""
    head = read_exact(f, 32)
    n_rec, header_len, rec_len = struct.unpack("<IHH", head[4:12])
    desc = read_exact(f, header_len - 32)
    fields, off = [], 0
    while off + 32 <= len(desc) and desc[off] != 0x0D:
        fields.append((desc[off:off + 11].split(b"\x00")[0].decode("ascii"), desc[off + 16]))
        off += 32
    rows = {}
    last = max(wanted) if wanted else -1
    for i in range(n_rec):
        if i > last:
            break
        rec = read_exact(f, rec_len)
        if i in wanted:
            pos, row = 1, {}
            for name, flen in fields:
                row[name] = rec[pos:pos + flen].decode("utf-8", "replace").strip()
                pos += flen
            rows[i] = row
    return [n for n, _ in fields], rows


def fetch_member(zf, names, source, member, infos, margin):
    """One pass over a member -> [(kind, fields, features) per map], or None when the archive lacks it."""
    shp_name = next((n for n in names if n.lower() == (member + ".shp").lower()), None)
    dbf_name = next((n for n in names if n.lower() == (member + ".dbf").lower()), None)
    if not shp_name or not dbf_name:
        return None
    print(f"[tlm] {source}: {member} (shp {names[shp_name].compress_size / 1e6:.1f} MB, dbf {names[dbf_name].compress_size / 1e6:.1f} MB compressed)", flush=True)
    with zf.open(shp_name) as f:
        hits, kind = scan_shp(f, [i.box(margin) for i in infos])
    with zf.open(dbf_name) as f:
        fields, rows = scan_dbf(f, set().union(*hits))
    return [(kind, fields, [{"attrs": rows.get(i, {}), "paths": h[i]} for i in sorted(h)]) for h in hits]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("member", nargs="?", help="layer path without extension, e.g. TLM_OEV/swissTLM3D_TLM_HALTESTELLE")
    ap.add_argument("--out", help="cache name (default: the layer name in lower case, e.g. haltestelle)")
    ap.add_argument("--all", action="store_true", help="every layer the build uses (skips what is cached)")
    ap.add_argument("--regions", help="comma-separated map ids (default: the map picked with --region)")
    ap.add_argument("--margin", type=float, default=300.0, help="metres around the world bounds (default 300)")
    ap.add_argument("--list", action="store_true", help="list the layers in the archive and exit")
    args = ap.parse_args()

    infos = [region.Info(r) for r in (args.regions.split(",") if args.regions else [region.ID])]
    source, zf = open_archive()
    names = {i.filename: i for i in zf.infolist()}
    if args.list or not (args.member or args.all):
        for n in sorted(names):
            if n.lower().endswith(".shp"):
                print(f"{n[:-4]:60s} shp {names[n].compress_size / 1e6:7.1f} MB")
        return

    if args.all:
        todo = dict(ALL_LAYERS)
    else:
        todo = {(args.out or args.member.split("swissTLM3D_TLM_")[-1].lower()): [args.member]}
    for short, members in todo.items():
        want = [i for i in infos if not (args.all and os.path.exists(i.tagged(f"tlm3d_{short}")))]
        if not want:
            continue
        merged = [None] * len(want)
        for member in members:
            res = fetch_member(zf, names, source, member, want, args.margin)
            if res is None:
                if not args.all:
                    raise SystemExit(f"layer not found in {source}: {member} (try --list)")
                print(f"[tlm] not in {source}: {member}")
                continue
            for k, (kind, fields, feats) in enumerate(res):
                if merged[k] is None:
                    merged[k] = {"source": source, "layer": member, "geometry": kind, "fields": fields, "features": feats}
                else:
                    merged[k]["features"] += feats
        for info, data in zip(want, merged):
            if data is None:
                continue
            out_path = info.tagged(f"tlm3d_{short}")
            os.makedirs(os.path.dirname(out_path), exist_ok=True)
            with open(out_path, "w", encoding="utf-8") as f:
                json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
            print(f"[tlm] cached {len(data['features'])} {data['geometry']} features -> {out_path} ({os.path.getsize(out_path) / 1024:.0f} KB)", flush=True)


if __name__ == "__main__":
    main()
