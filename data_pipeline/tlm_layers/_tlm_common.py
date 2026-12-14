"""Small shared helpers for the swissTLM3D transit plug-in layers (perrons, hafenstege, haltestellen).

Reads only cached raw files and the runtime manifest / heightmap (never writes them).
The map (world box, raw folder, output folder) comes from region.py (--region <id>).
"""
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
PIPE = os.path.dirname(HERE)
ROOT = os.path.dirname(PIPE)
sys.path.insert(0, PIPE)
import region as R  # noqa: E402  (the map being built: --region, see region.py)

RAW_DIR = R.RAW_DIR
V4_DIR = R.OUT_DIR      # the map's output folder (app/public/data/<out>, or ZUGOPIA_OUT)
OUT_DIR = R.TLM_OUT_DIR

ORIGIN_E = R.ORIGIN_E
ORIGIN_N = R.ORIGIN_N
LAKE_LEVEL = R.lake_level()
MIN_X, MAX_X = R.MIN_X, R.MAX_X
MIN_Z, MAX_Z = R.MIN_Z, R.MAX_Z


def load_tlm(name):
    """A cached swissTLM3D layer of this map; a layer that was never fetched has no features."""
    path = R.tlm_file(name)
    if not os.path.exists(path):
        print(f"[tlm] no cache {os.path.basename(path)}: no features")
        return {"features": []}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def to_local(p):
    """[E, N, Z] -> (x, z, y) local metres."""
    return (p[0] - ORIGIN_E, -(p[1] - ORIGIN_N), (p[2] if len(p) > 2 else LAKE_LEVEL) - LAKE_LEVEL)


def in_world(x, z, margin=0.0):
    return MIN_X + margin <= x <= MAX_X - margin and MIN_Z + margin <= z <= MAX_Z - margin


def load_manifest():
    with open(os.path.join(V4_DIR, "world_manifest.json"), encoding="utf-8") as f:
        return json.load(f)


class Terrain:
    """Bilinear sampler over terrain_height_4m.bin (same maths as GlobalTerrainSampler)."""

    def __init__(self, manifest):
        hm = manifest["meta"]["heightmap"]
        b = manifest["meta"]["bounds"]
        self.cols, self.rows, self.step = hm["cols"], hm["rows"], hm["step"]
        self.min_x, self.min_z = b["minX"], b["minZ"]
        raw = np.fromfile(os.path.join(V4_DIR, "terrain_height_4m.bin"), dtype=np.uint16)
        self.h = raw.reshape(self.rows, self.cols).astype(np.float64) / hm["scale"] + hm["offset"]

    def sample(self, x, z):
        fx = min(max((x - self.min_x) / self.step, 0.0), self.cols - 1.001)
        fz = min(max((z - self.min_z) / self.step, 0.0), self.rows - 1.001)
        c0, r0 = int(fx), int(fz)
        dx, dz = fx - c0, fz - r0
        h = self.h
        a = h[r0, c0] * (1 - dx) + h[r0, c0 + 1] * dx
        b = h[r0 + 1, c0] * (1 - dx) + h[r0 + 1, c0 + 1] * dx
        return a * (1 - dz) + b * dz


def write_json(name, obj):
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, name)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    return path
