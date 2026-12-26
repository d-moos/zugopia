"""
Shared helpers for the swissTLM3D plug-in layer scripts in this folder.

Everything here is read-only against the core world: raw TLM caches (region.tlm_file(<layer>)),
the heightmap, the chunk files (b_*.bin colliders, roofs and trees; t_*.png ground splat) and
world_manifest.json. Placement is decided OFFLINE here (the runtime `isGrassAt` / `hitsBuilding`
only know the chunks that happen to be loaded); the frontend only samples the terrain height.

The map (world box, raw folder, output folder) comes from region.py (--region <id>).
Local metres: x = E - ORIGIN_E, z = -(N - ORIGIN_N), y = Z - lake level.
"""
import glob
import json
import math
import os
import struct
import sys

import numpy as np
from PIL import Image
from scipy.spatial import cKDTree
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import region as R  # noqa: E402  (the map being built: --region, see region.py)

RAW_DIR = R.RAW_DIR
V4_DIR = R.OUT_DIR      # the map's output folder (app/public/data/<out>, or ZUGOPIA_OUT)
CHUNK_DIR = R.CHUNK_DIR
OUT_DIR = R.TLM_OUT_DIR

ORIGIN_E, ORIGIN_N, LAKE_LEVEL = R.ORIGIN_E, R.ORIGIN_N, R.lake_level()
X0, X1, Z0, Z1 = R.MIN_X, R.MAX_X, R.MIN_Z, R.MAX_Z
CHUNK = R.CHUNK_SIZE
WORLD = box(X0, Z0, X1, Z1)
HEADER_N = 21
BRES = 0.5  # building mask resolution (m)


def load_raw(name):
    """A cached swissTLM3D layer of this map; a layer that was never fetched has no features."""
    path = R.tlm_file(name)
    if not os.path.exists(path):
        print(f"[tlm] no cache {os.path.basename(path)}: no features")
        return {"features": []}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def to_local(p):
    return (p[0] - ORIGIN_E, -(p[1] - ORIGIN_N), p[2] - LAKE_LEVEL)


def ring_local(path):
    return [to_local(p) for p in path]


def polygon_of(feature):
    """Shapely polygon in local (x, z) from a TLM polygon feature (first ring outer, rest holes)."""
    rings = [[(p[0], p[1]) for p in ring_local(r)] for r in feature["paths"]]
    poly = Polygon(rings[0], rings[1:]).buffer(0)
    return poly


def mean_y(feature):
    ys = [to_local(p)[2] for r in feature["paths"] for p in r]
    return float(np.mean(ys)) if ys else 0.0


def fix_name(s):
    """The fetcher decodes the latin-1 .dbf as utf-8; the umlauts come back as U+FFFD. Best effort."""
    return (s or "").strip()


def write_json(name, data):
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, name)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
    try:
        shown = os.path.relpath(path, os.path.join(HERE, '..', '..'))
    except ValueError:  # ZUGOPIA_OUT on another drive
        shown = path
    print(f"[tlm] wrote {shown} ({os.path.getsize(path) / 1024:.0f} KB)")


def r2(v, d=2):
    return round(float(v), d)


def min_rect(poly):
    """Oriented minimum rectangle -> (cx, cz, length, width, yaw) with the length along local +X after yaw.

    yaw follows THREE's rotation.y: a point (u, 0) in rectangle space maps to (u cos yaw, -u sin yaw).
    """
    rect = poly.minimum_rotated_rectangle
    pts = list(rect.exterior.coords)[:4]
    e0 = (pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])
    e1 = (pts[2][0] - pts[1][0], pts[2][1] - pts[1][1])
    l0, l1 = math.hypot(*e0), math.hypot(*e1)
    if l0 >= l1:
        d, L, W = e0, l0, l1
    else:
        d, L, W = e1, l1, l0
    c = rect.centroid
    yaw = math.atan2(-d[1], d[0])
    return c.x, c.y, L, W, yaw


def rect_axes(yaw):
    """Unit vectors (along length, along width) in (x, z) for a rect yaw from min_rect."""
    ux, uz = math.cos(yaw), -math.sin(yaw)
    return (ux, uz), (-uz, ux)


class World:
    """Offline placement oracle for the world of the map being built."""

    def __init__(self):
        with open(os.path.join(V4_DIR, "world_manifest.json"), encoding="utf-8") as f:
            self.manifest = json.load(f)
        hm = self.manifest["meta"]["heightmap"]
        raw = np.fromfile(os.path.join(V4_DIR, "terrain_height_4m.bin"), dtype=np.uint16)
        self.cols, self.rows, self.step = hm["cols"], hm["rows"], hm["step"]
        self.h = raw[: self.cols * self.rows].reshape(self.rows, self.cols).astype(np.float32) / hm["scale"] + hm["offset"]
        self._load_chunks()
        self._load_splat()
        rails = []
        for t in self.manifest.get("railTracks", []):
            pts = t["pts"]
            for a, b in zip(pts[:-1], pts[1:]):
                n = max(1, int(math.hypot(b[0] - a[0], b[2] - a[2]) / 1.0))
                for i in range(n + 1):
                    f = i / n
                    rails.append((a[0] + (b[0] - a[0]) * f, a[2] + (b[2] - a[2]) * f))
        self.rail_tree = cKDTree(np.array(rails)) if rails else None
        props = self.manifest["props"]
        # fountains as drawn (bake_fountains.py), not the raw register in manifest.props: (x, z, radius)
        fj = os.path.join(OUT_DIR, "fountains.json")
        fountains = json.load(open(fj, encoding="utf-8")) if os.path.exists(fj) else {"fountains": [], "removed": []}
        self.fountains = np.array([(*f["at"][:2], f["r"]) for f in fountains["fountains"]]).reshape(-1, 3)
        self.no_fountains = np.array(fountains["removed"]).reshape(-1, 2)  # looked at, and there is none
        self.benches = np.array([(p[0], p[2]) for p in props.get("benches", [])]).reshape(-1, 2)
        # core props drawn by worldProps.ts, with the radius each one occupies
        pr = []
        for x, z, r in self.fountains:
            pr.append((x, z, r + 0.5))
        # playgrounds as drawn (bake_playgrounds.py): (x, z, radius) of every piece and of a grid over their ground
        self.playgrounds = []
        pj = os.path.join(OUT_DIR, "playgrounds.json")
        for p in json.load(open(pj, encoding="utf-8"))["playgrounds"] if os.path.exists(pj) else []:
            px, pz = p["at"]
            self.playgrounds += [(px + q[1], pz + q[2], max(q[3], q[4]) / 2 + 0.6) for q in p["pieces"]]
            for ring, surface in p["areas"]:
                if surface != "mown_grass":
                    g = grid_in(Polygon(ring).buffer(0), 2.0, 2.0, 0.0)
                    self.playgrounds += [(px + a, pz + b, 1.4) for a, b in g[:, :2]]
        pr += self.playgrounds
        for key, rad in (("cafes", 2.0), ("benches", 1.2),
                         ("bins", 0.5), ("streetlamps", 0.5)):
            for p in props.get(key, []):
                pr.append((p[0], p[2], rad))
        for p in props.get("trailSigns") or []:
            pr.append((p["x"], p["z"], 0.6))
        self.prop_pts = np.array(pr).reshape(-1, 3)
        self.prop_tree = cKDTree(self.prop_pts[:, :2]) if len(pr) else None
        self._pier_tree = None
        ship = self.manifest.get("shipRoute") or []
        self.ship_tree = cKDTree(np.array([(p[0], p[2]) for p in ship])) if ship else None

    # ---------- chunk files ----------
    def _load_chunks(self):
        W, H = int((X1 - X0) / BRES), int((Z1 - Z0) / BRES)
        self.bmask = np.zeros((H, W), dtype=bool)
        self.roof_tris = {}  # (cx, cz) -> (N, 9) array
        trees = []
        walls = []
        n_cols = 0
        for path in sorted(glob.glob(os.path.join(CHUNK_DIR, "b_*.bin"))):
            cx, cz = (int(v) for v in os.path.basename(path)[2:-4].split("_"))
            try:
                with open(path, "rb") as f:
                    raw = f.read()
                hd = struct.unpack(f"<{HEADER_N}I", raw[: HEADER_N * 4])
                body = np.frombuffer(raw, dtype=np.float32, offset=HEADER_N * 4)
                roofs = body[: sum(hd[:6])]
                self.roof_tris[(cx, cz)] = roofs[: len(roofs) // 9 * 9].reshape(-1, 9)
                ptr = sum(hd[:15])
                ptr += hd[15] * 5 + hd[16] * 4
                tr = body[ptr: ptr + hd[17] * 5].reshape(-1, 5)
                trees.append(tr[:, [0, 2, 3]])
                ptr += hd[17] * 5
                cols = body[ptr: ptr + hd[18] * 6].reshape(-1, 6)
                ptr += hd[18] * 6
                edges = body[ptr: ptr + hd[20]].reshape(-1, 4)
            except Exception as e:  # another session may be rewriting a chunk right now
                print(f"[tlm] WARNING: could not read {os.path.basename(path)}: {e}")
                continue
            for c in cols:
                if c[5] < 0:
                    walls.append((c, edges))
                else:
                    n_cols += 1
                    self._stamp(c, edges)
        self.houses = self.bmask.copy()     # without the garden and retaining walls
        for c, edges in walls:
            self._stamp(c, edges)
        self.bmask_raw = self.bmask
        tr = np.concatenate(trees) if trees else np.zeros((0, 3), np.float32)
        self.trees = tr
        self.tree_tree = cKDTree(tr[:, :2]) if len(tr) else None
        print(f"[tlm] colliders: {n_cols} buildings, {len(walls)} walls, {len(tr)} trees")

    def _stamp(self, c, edges):
        i0 = max(0, int(math.floor((c[0] - c[2] - X0) / BRES)))
        i1 = min(self.bmask.shape[1], int(math.ceil((c[0] + c[2] - X0) / BRES)) + 1)
        j0 = max(0, int(math.floor((c[1] - c[3] - Z0) / BRES)))
        j1 = min(self.bmask.shape[0], int(math.ceil((c[1] + c[3] - Z0) / BRES)) + 1)
        if i1 <= i0 or j1 <= j0:
            return
        X, Z = np.meshgrid(X0 + (np.arange(i0, i1) + 0.5) * BRES, Z0 + (np.arange(j0, j1) + 0.5) * BRES)
        inside = np.zeros(X.shape, dtype=bool)
        off, cnt = int(c[4]), abs(int(c[5]))
        for x1, z1, x2, z2 in edges[off: off + cnt]:
            if z1 == z2:
                continue
            inside ^= ((z1 > Z) != (z2 > Z)) & (X < (x2 - x1) * (Z - z1) / (z2 - z1) + x1)
        if c[5] < 0:
            # thin wall: also mark the cells its edges pass through
            for x1, z1, x2, z2 in edges[off: off + cnt]:
                n = max(1, int(math.hypot(x2 - x1, z2 - z1) / (BRES * 0.5)))
                t = np.linspace(0, 1, n + 1)
                ii = ((x1 + (x2 - x1) * t - X0) / BRES).astype(int)
                jj = ((z1 + (z2 - z1) * t - Z0) / BRES).astype(int)
                ok = (ii >= 0) & (ii < self.bmask.shape[1]) & (jj >= 0) & (jj < self.bmask.shape[0])
                self.bmask[jj[ok], ii[ok]] = True
        self.bmask[j0:j1, i0:i1] |= inside

    def _load_splat(self):
        S = 512
        nx, nz = int((X1 - X0) / CHUNK), int((Z1 - Z0) / CHUNK)
        self.splat = np.zeros((nz * S, nx * S, 3), dtype=np.uint8)
        for path in glob.glob(os.path.join(CHUNK_DIR, "t_*.png")):
            cx, cz = (int(v) for v in os.path.basename(path)[2:-4].split("_"))
            ix, iz = cx - int(X0 / CHUNK), cz - int(Z0 / CHUNK)
            if not (0 <= ix < nx and 0 <= iz < nz):
                continue
            try:
                im = np.array(Image.open(path).convert("RGB"))
            except Exception as e:
                print(f"[tlm] WARNING: could not read {os.path.basename(path)}: {e}")
                continue
            self.splat[iz * S:(iz + 1) * S, ix * S:(ix + 1) * S] = im
        self.splat_res = CHUNK / (S - 1)

    # ---------- queries (vectorised over numpy arrays) ----------
    def height(self, x, z):
        x, z = np.asarray(x, float), np.asarray(z, float)
        fx = np.clip((x - X0) / self.step, 0, self.cols - 1.001)
        fz = np.clip((z - Z0) / self.step, 0, self.rows - 1.001)
        c0, r0 = np.floor(fx).astype(int), np.floor(fz).astype(int)
        dx, dz = fx - c0, fz - r0
        h = self.h
        return (h[r0, c0] * (1 - dx) * (1 - dz) + h[r0, c0 + 1] * dx * (1 - dz)
                + h[r0 + 1, c0] * (1 - dx) * dz + h[r0 + 1, c0 + 1] * dx * dz)

    def _splat_at(self, x, z):
        x, z = np.asarray(x, float), np.asarray(z, float)
        cx = np.floor((x - X0) / CHUNK).astype(int)
        cz = np.floor((z - Z0) / CHUNK).astype(int)
        u = np.clip(np.round((x - X0 - cx * CHUNK) / CHUNK * 511), 0, 511).astype(int) + cx * 512
        v = np.clip(np.round((z - Z0 - cz * CHUNK) / CHUNK * 511), 0, 511).astype(int) + cz * 512
        u = np.clip(u, 0, self.splat.shape[1] - 1)
        v = np.clip(v, 0, self.splat.shape[0] - 1)
        return self.splat[v, u].astype(int)

    def road(self, x, z):
        return self._splat_at(x, z)[..., 0] > 110

    def grass(self, x, z):
        return self._splat_at(x, z)[..., 1] > 145

    def paved(self, x, z):
        return self._splat_at(x, z)[..., 2] > 128

    def lake(self, x, z):
        h = self.height(x, z)
        return (h <= 0.3) & (h > R.lake_floor())

    def building(self, x, z, r=0.0, walls=True):
        """True where (x, z) is within r metres of a building footprint or (unless walls=False) a surveyed wall."""
        mask = self.bmask if walls else self.houses
        x, z = np.atleast_1d(np.asarray(x, float)), np.atleast_1d(np.asarray(z, float))
        out = np.zeros(x.shape, dtype=bool)
        offs = [(0.0, 0.0)]
        if r > 0:
            offs += [(r * math.cos(a), r * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 8, endpoint=False)]
        for ox, oz in offs:
            i = ((x + ox - X0) / BRES).astype(int)
            j = ((z + oz - Z0) / BRES).astype(int)
            ok = (i >= 0) & (i < mask.shape[1]) & (j >= 0) & (j < mask.shape[0])
            hit = np.zeros(x.shape, dtype=bool)
            hit[ok] = mask[j[ok], i[ok]]
            out |= hit
        return out

    def houses_at(self, x, z):
        """True inside a building footprint (walls left out), also in the coarse mask the bakes share."""
        return self.building(x, z, walls=False)

    def rail_dist(self, x, z):
        if self.rail_tree is None:
            return np.full(np.shape(x), 1e9)
        d, _ = self.rail_tree.query(np.column_stack([np.atleast_1d(x), np.atleast_1d(z)]))
        return d

    def tree_dist(self, x, z):
        if self.tree_tree is None:
            return np.full(np.shape(x), 1e9)
        d, _ = self.tree_tree.query(np.column_stack([np.atleast_1d(x), np.atleast_1d(z)]))
        return d

    def trees_in(self, poly):
        if not len(self.trees):
            return 0
        minx, minz, maxx, maxz = poly.bounds
        t = self.trees
        sel = t[(t[:, 0] >= minx) & (t[:, 0] <= maxx) & (t[:, 1] >= minz) & (t[:, 1] <= maxz)]
        return sum(1 for p in sel if poly.contains(Point(p[0], p[1])))

    def props_clear(self, x, z, r):
        """True where a circle of radius r keeps clear of every core prop (fountains, playgrounds, benches, ...)."""
        x, z = np.atleast_1d(np.asarray(x, float)), np.atleast_1d(np.asarray(z, float))
        if self.prop_tree is None:
            return np.ones(x.shape, dtype=bool)
        ok = np.ones(x.shape, dtype=bool)
        for i, near in enumerate(self.prop_tree.query_ball_point(np.column_stack([x, z]), r + 4.0)):
            for j in near:
                px, pz, pr = self.prop_pts[j]
                if math.hypot(x[i] - px, z[i] - pz) < r + pr:
                    ok[i] = False
                    break
        return ok

    def free(self, x, z, r=0.8, allow_paved=True, need_grass=False, rail_clear=3.4, trunk_clear=0.0):
        """Placement test for a prop of radius r: no building/wall, road/rail, lake, core prop or (optionally)
        tree trunk within trunk_clear; optionally grass only."""
        x, z = np.atleast_1d(np.asarray(x, float)), np.atleast_1d(np.asarray(z, float))
        ok = ~self.building(x, z, r) & ~self.lake(x, z) & (self.rail_dist(x, z) > rail_clear)
        ok &= self.props_clear(x, z, r)
        if trunk_clear > 0:
            ok &= self.tree_dist(x, z) > trunk_clear
        for ox, oz in [(0, 0), (r, 0), (-r, 0), (0, r), (0, -r)]:
            ok &= ~self.road(x + ox, z + oz)
            if not allow_paved:
                ok &= ~self.paved(x + ox, z + oz)
            if need_grass:
                ok &= self.grass(x + ox, z + oz)
        inside = (x > X0 + 2) & (x < X1 - 2) & (z > Z0 + 2) & (z < Z1 - 2)
        return ok & inside

    def pier_dist(self, x, z):
        """Distance to the nearest pier / jetty: AV piers + posts (av_structures.bin) and swissTLM3D Hafensteg lines."""
        if self._pier_tree is None:
            pts = []
            try:
                raw = open(os.path.join(V4_DIR, "av_structures.bin"), "rb").read()
                hd = struct.unpack("<5I", raw[:20])
                body = np.frombuffer(raw, dtype=np.float32, offset=20)
                off = hd[0] + hd[1] + hd[2]
                wood = body[off: off + hd[3]].reshape(-1, 3)
                posts = body[off + hd[3]: off + hd[3] + hd[4]].reshape(-1, 3)
                pts += [(p[0], p[2]) for p in wood] + [(p[0], p[2]) for p in posts]
            except Exception as e:
                print(f"[tlm] WARNING: av_structures.bin not read: {e}")
            for f in load_raw("verkehrsbaute_lin")["features"]:
                for path in f["paths"]:
                    loc = [to_local(q) for q in path]
                    for a, b in zip(loc[:-1], loc[1:]):
                        n = max(1, int(math.hypot(b[0] - a[0], b[1] - a[1])))
                        pts += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(n + 1)]
            self._pier_tree = cKDTree(np.array(pts)) if pts else False
        if self._pier_tree is False:
            return np.full(np.shape(np.atleast_1d(x)), 1e9)
        d, _ = self._pier_tree.query(np.column_stack([np.atleast_1d(x), np.atleast_1d(z)]))
        return d

    def roof_height(self, x, z, around=False, key=None):
        """Highest drawn roof triangle covering (x, z), or None. A building is stored in the chunk of its centre:
        `around` also looks in the neighbouring chunks (for large roofs)."""
        cx, cz = key or (int(math.floor(x / CHUNK)), int(math.floor(z / CHUNK)))
        if around:
            ys = [self.roof_height(x, z, key=(cx + i, cz + j)) for i in (-1, 0, 1) for j in (-1, 0, 1)]
            return max((y for y in ys if y is not None), default=None)
        tris = self.roof_tris.get((cx, cz))
        if tris is None or not len(tris):
            return None
        ax, ay, az, bx, by, bz, qx, qy, qz = tris.T
        d = (bz - qz) * (ax - qx) + (qx - bx) * (az - qz)
        with np.errstate(divide="ignore", invalid="ignore"):
            l1 = ((bz - qz) * (x - qx) + (qx - bx) * (z - qz)) / d
            l2 = ((qz - az) * (x - qx) + (ax - qx) * (z - qz)) / d
        l3 = 1 - l1 - l2
        hit = (np.abs(d) > 1e-9) & (l1 >= -1e-4) & (l2 >= -1e-4) & (l3 >= -1e-4)
        if not hit.any():
            return None
        y = (l1 * ay + l2 * by + l3 * qy)[hit]
        return float(y.max())


def grid_in(poly, spacing_u, spacing_v, yaw, offset_u=0.0, offset_v=0.0):
    """Points of a grid aligned to `yaw` (rect axes) that fall inside poly. Returns (N, 4): x, z, iu, iv."""
    if poly.is_empty:  # e.g. a thin area that a negative buffer ate up
        return np.zeros((0, 4))
    (ux, uz), (vx, vz) = rect_axes(yaw)
    c = poly.centroid
    minx, minz, maxx, maxz = poly.bounds
    R = math.hypot(maxx - minx, maxz - minz) / 2 + max(spacing_u, spacing_v)
    nu, nv = int(R / spacing_u) + 1, int(R / spacing_v) + 1
    out = []
    from shapely.prepared import prep
    pp = prep(poly)
    for iu in range(-nu, nu + 1):
        for iv in range(-nv, nv + 1):
            u, v = iu * spacing_u + offset_u, iv * spacing_v + offset_v
            x, z = c.x + u * ux + v * vx, c.y + u * uz + v * vz
            if pp.contains(Point(x, z)):
                out.append((x, z, iu, iv))
    return np.array(out).reshape(-1, 4)


def sectorize(items, key=lambda it: (it[0], it[1])):
    """Group items by 500 m world cell: {"cx_cz": [...]}."""
    out = {}
    for it in items:
        x, z = key(it)
        k = f"{int(math.floor(x / CHUNK))}_{int(math.floor(z / CHUNK))}"
        out.setdefault(k, []).append(it)
    return out


__all__ = [
    "World", "load_raw", "to_local", "ring_local", "polygon_of", "mean_y", "fix_name", "write_json", "r2",
    "min_rect", "rect_axes", "grid_in", "sectorize", "WORLD", "X0", "X1", "Z0", "Z1", "CHUNK", "LAKE_LEVEL",
    "Point", "Polygon", "LineString", "unary_union", "box", "np", "math",
]
