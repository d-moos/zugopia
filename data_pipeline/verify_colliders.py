"""Check building colliders against the DRAWN WALL triangles in the chunk files.

Reads the chunks/b_*.bin of the map's output folder (region.py: --region <id>; app/public/data/v4 for Zug)
and reports
  (1) collider outline -> nearest drawn wall line   (large = invisible wall away from any facade)
  (2) drawn wall line  -> is it blocked?            (not blocked = facade you can walk through)

Uses the same even-odd edge test as ChunkManager.testBuilding and only the colliders stored in
each chunk itself, exactly like the runtime lookup. Roofs are deliberately NOT the reference:
swissBUILDINGS3D 3.0 roofs overhang the walls by 0.3-1.3 m (eaves).

Usage:  python data_pipeline/verify_colliders.py [--region <id>] [chunk_dir]
Expected for wall-line footprints: (1) median < 0.1 m, (2) 0.0 %.
"""
import glob
import os
import struct
import sys

import numpy as np
from scipy.ndimage import binary_dilation
from scipy.spatial import cKDTree

import region as R  # the map being checked: --region, see region.py

CHUNK = R.CHUNK_SIZE
RES = 0.25
X0, Z0 = R.MIN_X, R.MIN_Z
W, H = int((R.MAX_X - R.MIN_X) / RES), int((R.MAX_Z - R.MIN_Z) / RES)
HEADER_N = 21


def read_chunk(path):
    with open(path, "rb") as f:
        raw = f.read()
    hd = struct.unpack(f"<{HEADER_N}I", raw[: HEADER_N * 4])
    body = np.frombuffer(raw, dtype=np.float32, offset=HEADER_N * 4)
    ptr = sum(hd[:6])
    walls = []
    for i in range(6, 14):
        walls.append(body[ptr : ptr + hd[i]])
        ptr += hd[i]
    ptr += hd[14] + hd[15] * 5 + hd[16] * 4 + hd[17] * 5
    cols = body[ptr : ptr + hd[18] * 6].reshape(-1, 6)
    ptr += hd[18] * 6
    edges = body[ptr : ptr + hd[20]].reshape(-1, 4) if hd[20] else None  # None = legacy box colliders
    return walls, cols, edges


def densify(a, b, step):
    n = max(1, int(np.ceil(np.hypot(*(b - a)) / step)))
    return a + (b - a) * np.linspace(0, 1, n + 1)[:, None]


def stamp_polygon(tile, c, edges, ox, oz):
    """Even-odd edge test (same as the runtime) evaluated at cell centres inside the collider AABB."""
    n = tile.shape[0]
    i0 = max(0, int(np.floor((c[0] - c[2] - ox) / RES)))
    i1 = min(n, int(np.ceil((c[0] + c[2] - ox) / RES)) + 1)
    j0 = max(0, int(np.floor((c[1] - c[3] - oz) / RES)))
    j1 = min(n, int(np.ceil((c[1] + c[3] - oz) / RES)) + 1)
    if i1 <= i0 or j1 <= j0:
        return
    X, Z = np.meshgrid(ox + (np.arange(i0, i1) + 0.5) * RES, oz + (np.arange(j0, j1) + 0.5) * RES)
    inside = np.zeros(X.shape, dtype=bool)
    off, cnt = int(c[4]), int(c[5])
    for x1, z1, x2, z2 in edges[off : off + cnt]:
        if z1 == z2:
            continue
        inside ^= ((z1 > Z) != (z2 > Z)) & (X < (x2 - x1) * (Z - z1) / (z2 - z1) + x1)
    tile[j0:j1, i0:i1] |= inside


def main():
    chunk_dir = sys.argv[1] if len(sys.argv) > 1 else R.CHUNK_DIR
    wall_pts, col_pts = [], []
    blocked = np.zeros((H, W), dtype=bool)
    n = int(CHUNK / RES)
    n_cols = n_low = 0
    mode = "legacy boxes"
    for path in sorted(glob.glob(os.path.join(chunk_dir, "b_*.bin"))):
        cx, cz = (int(v) for v in os.path.basename(path)[2:-4].split("_"))
        walls, cols, edges = read_chunk(path)
        for buf in walls:
            for t in buf.reshape(-1, 3, 3).astype(np.float64):
                for i in range(3):
                    a, b = t[i][[0, 2]], t[(i + 1) % 3][[0, 2]]
                    if np.hypot(*(b - a)) >= 0.05:  # vertical triangle edges project to a point
                        wall_pts.append(densify(a, b, 0.2))
        ox, oz = cx * CHUNK, cz * CHUNK
        tile = np.zeros((n, n), dtype=bool)
        for c in cols:
            if c[5] < 0:
                n_low += 1  # surveyed low wall (hoppable): not a building, has no drawn facade to compare
                continue
            n_cols += 1
            if edges is None:
                x0, x1, z0, z1 = c[0] - c[2], c[0] + c[2], c[1] - c[3], c[1] + c[3]
                i0, i1 = max(0, int((x0 - ox) / RES)), min(n, int((x1 - ox) / RES) + 1)
                j0, j1 = max(0, int((z0 - oz) / RES)), min(n, int((z1 - oz) / RES) + 1)
                if i1 > i0 and j1 > j0:
                    tile[j0:j1, i0:i1] = True
                for a, b in (((x0, z0), (x1, z0)), ((x1, z0), (x1, z1)), ((x1, z1), (x0, z1)), ((x0, z1), (x0, z0))):
                    col_pts.append(densify(np.array(a, float), np.array(b, float), 0.5))
            else:
                mode = "footprint polygons"
                stamp_polygon(tile, c, edges, ox, oz)
                for e in edges[int(c[4]) : int(c[4]) + int(c[5])]:
                    col_pts.append(densify(e[:2].astype(np.float64), e[2:].astype(np.float64), 0.5))
        px, pz = int((ox - X0) / RES), int((oz - Z0) / RES)
        if not (0 <= px <= W - n and 0 <= pz <= H - n):
            print(f"WARNING: {os.path.basename(path)} lies outside the world box of '{R.ID}': skipped")
            continue
        blocked[pz : pz + n, px : px + n] = tile

    if not wall_pts or not col_pts:
        print(f"no drawn walls or no building colliders in {chunk_dir}: nothing to compare")
        return
    wp = np.vstack(wall_pts)
    cp = np.vstack(col_pts)
    d, _ = cKDTree(wp).query(cp)
    print(f"collider mode: {mode}, {n_cols} building records (+{n_low} low-wall records), building-blocked area {blocked.sum() * RES * RES:,.0f} m2")
    print(f"(1) collider outline -> nearest drawn wall: median={np.median(d):.2f} m  p90={np.percentile(d, 90):.2f} m  p99={np.percentile(d, 99):.2f} m")
    print(f"    outline further than 0.5 m from any wall: {(d > 0.5).mean() * 100:.1f}%   further than 1.5 m: {(d > 1.5).mean() * 100:.1f}%")
    near = binary_dilation(blocked, iterations=2)  # 0.5 m tolerance ~ player body radius
    ix = np.clip(((wp[:, 0] - X0) / RES).astype(int), 0, W - 1)
    iz = np.clip(((wp[:, 1] - Z0) / RES).astype(int), 0, H - 1)
    print(f"(2) drawn wall line NOT blocked (walk-through facade): {(~near[iz, ix]).mean() * 100:.1f}%")


if __name__ == "__main__":
    main()
