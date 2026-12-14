"""
Fetches the swisstopo swissTLM3D railway layer (TLM_EISENBAHN: true 3D track axes with
KUNSTBAUTE bridge/tunnel attributes) for the map picked with --region (default zug) and caches it as tlm3d_eisenbahn<tag>.json in its raw
folder (fetch_v4_tlm_layer.py --all fetches the same layer for new maps).

swissTLM3D is only published as one nationwide archive (~3.6 GB), so this reads the zip's
central directory over HTTP range requests and downloads only the three TLM_EISENBAHN members (~10 MB).
"""
import io
import json
import os
import struct
import zipfile

import requests

import region

OUT_JSON = region.tlm_file("eisenbahn")
STAC_ITEMS = "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swisstlm3d/items"
MEMBER = "TLM_OEV/swissTLM3D_TLM_EISENBAHN"

# world bounds in LV95 + 300 m margin so lines can be followed past the edge
E_MIN, E_MAX = region.E_MIN - 300, region.E_MAX + 300
N_MIN, N_MAX = region.N_MIN - 300, region.N_MAX + 300

UA = {"User-Agent": "python-requests"}


class HttpFile(io.RawIOBase):
    """Seekable read-only file over HTTP range requests."""

    def __init__(self, url):
        self.url = url
        h = requests.head(url, headers=UA, timeout=30, allow_redirects=True)
        h.raise_for_status()
        self.size = int(h.headers["Content-Length"])
        self.pos = 0

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else (self.pos + off if whence == 1 else self.size + off)
        return self.pos

    def readinto(self, b):
        n = min(len(b), self.size - self.pos)
        if n <= 0:
            return 0
        r = requests.get(self.url, headers={**UA, "Range": f"bytes={self.pos}-{self.pos + n - 1}"}, timeout=180)
        if r.status_code != 206:
            raise RuntimeError(f"server ignored the range request (HTTP {r.status_code})")
        b[:len(r.content)] = r.content
        self.pos += len(r.content)
        return len(r.content)


def read_dbf(data):
    n_rec, header_len, rec_len = struct.unpack("<IHH", data[4:12])
    fields = []
    off = 32
    while data[off] != 0x0D:
        name = data[off:off + 11].split(b"\x00")[0].decode("ascii")
        fields.append((name, chr(data[off + 11]), data[off + 16]))
        off += 32
    rows = []
    for i in range(n_rec):
        rec = data[header_len + i * rec_len: header_len + (i + 1) * rec_len]
        pos = 1
        row = {}
        for name, _ftype, flen in fields:
            row[name] = rec[pos:pos + flen].decode("utf-8", "replace").strip()
            pos += flen
        rows.append(row)
    return rows


def read_polyline_z(data):
    """Yields (record_index, [[(E, N, Z), ...] per part]) for every PolyLineZ record."""
    off = 100
    idx = 0
    while off + 8 <= len(data):
        _rec_no, content_words = struct.unpack(">ii", data[off:off + 8])
        body = data[off + 8: off + 8 + content_words * 2]
        off += 8 + content_words * 2
        shape_type = struct.unpack("<i", body[:4])[0]
        if shape_type in (13, 3, 23):
            n_parts, n_pts = struct.unpack("<ii", body[36:44])
            parts = list(struct.unpack(f"<{n_parts}i", body[44:44 + 4 * n_parts]))
            p0 = 44 + 4 * n_parts
            xy = struct.unpack(f"<{2 * n_pts}d", body[p0:p0 + 16 * n_pts])
            if shape_type == 13:
                z0 = p0 + 16 * n_pts + 16
                zs = struct.unpack(f"<{n_pts}d", body[z0:z0 + 8 * n_pts])
            else:
                zs = [None] * n_pts
            pts = [(xy[2 * k], xy[2 * k + 1], zs[k]) for k in range(n_pts)]
            parts.append(n_pts)
            yield idx, [pts[parts[k]:parts[k + 1]] for k in range(n_parts)]
        idx += 1


def main():
    feats = requests.get(STAC_ITEMS, params={"limit": 100}, headers=UA, timeout=30).json()["features"]
    latest = sorted(feats, key=lambda f: f["id"])[-1]
    href = next(a["href"] for k, a in latest["assets"].items() if k.endswith(".shp.zip"))
    print(f"[tlm] {latest['id']} -> {href}")

    zf = zipfile.ZipFile(io.BufferedReader(HttpFile(href), buffer_size=1 << 20))
    shp = zf.read(MEMBER + ".shp")
    dbf = zf.read(MEMBER + ".dbf")
    print(f"[tlm] downloaded TLM_EISENBAHN: shp {len(shp) / 1e6:.1f} MB, dbf {len(dbf) / 1e6:.1f} MB")

    rows = read_dbf(dbf)
    out = []
    for idx, parts in read_polyline_z(shp):
        keep = [p for p in parts if any(E_MIN <= e <= E_MAX and N_MIN <= n <= N_MAX for e, n, _ in p)]
        if not keep:
            continue
        out.append({
            "attrs": rows[idx],
            "paths": [[[round(e, 2), round(n, 2), round(z, 2)] for e, n, z in p] for p in keep],
        })

    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump({"source": latest["id"], "features": out}, f, separators=(",", ":"), ensure_ascii=False)
    n_pts = sum(len(p) for ft in out for p in ft["paths"])
    print(f"[tlm] cached {len(out)} 3D rail axes ({n_pts:,} LV95 vertices) -> {OUT_JSON}")


if __name__ == "__main__":
    main()
