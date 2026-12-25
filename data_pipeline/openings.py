"""
Where windows, doors, shop fronts and station signs go.

This runs once, after all buildings are read (build_v4_zug.parse_citygml_chunks), and looks at what the game really
draws: every wall and roof triangle of the chunk buffers and the 8 m terrain mesh.

  1. The loose wall triangles of a building are joined into flat facades (Wall).
  2. clear_walls() works out which part of each facade is free: not below the ground, not behind another wall, not
     crossed by a roof, canopy or eave board, not inside a neighbour or another wing.
  3. Openings are laid out in that free part, with their real outline (frame, shutters, sill, flower box, hood):
     first the door, then station signs and hero parts, then shop fronts and rows of windows. What does not fit is
     moved a little, then made narrower, and only then left out.

No coordinates and no names: everything follows from the shapes.
"""
import glob
import math
import os
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely
from shapely import affinity
from shapely.geometry import box

import hero_extras as HX
import tall_windows as TW

MODERN, SHOP, ENTRANCE, DOOR = 2, 3, 4, "door"      # window record styles; a door has no style
OUT = 0.14          # records stand this far in front of the wall
# Outline round a record's centre as the game draws it (app/src/v3/buildingDetails.ts): half width, down, up.
# Style 0 always has shutters and may get a flower box, style 1 has shutters on some buildings.
OUTLINE = {0: (0.99, 1.00, 0.74), 1: (0.99, 0.75, 0.74), 2: (1.31, 0.87, 0.86), SHOP: (1.40, 1.46, 1.14),
           ENTRANCE: (1.35, 1.26, 1.47), DOOR: (0.93, 1.15, 1.47)}
ROW_DOWN, ROW_UP = 0.89, 0.87       # the same for the bays of a glazed row, which are as wide as asked
NEAR, FAR = 0.34, 0.96              # how far windows / hoods, canopies and awnings reach out
BLIND = 1.3                         # behind another wall this close (m) nobody can see an opening
MARGIN = 0.12                       # bare wall kept round every opening
# Eave boards and parapets the game adds to roof edges (buildRoofTrim): room below and above the roof itself
BOARD_DOWN, BOARD_UP = 0.22, 0.08
PARAPET_DOWN, PARAPET_UP = 0.16, 0.30

MIN_WALL, MIN_HEIGHT = 4.2, 2.4     # narrower or lower walls stay bare, unless they go on round a gentle bend (chains)
MIN_WALL_TALL = 2.4                 # ... but on a tall or long building a recess of this width gets its column of windows
MIN_PANE = 1.6                      # narrowest pane (m) of a modern building
MIN_STOREY = 2.0                    # ... but a set-back storey on a roof may be this low
PITCH, PITCH_MODERN, PITCH_SHOP = 4.9, 5.4, 3.4     # distance between columns (m)
MAX_SINGLE = 120                    # single windows per ordinary building
WORKERS = max(1, min(6, (os.cpu_count() or 1) // 2))
SUNK = -1.7         # the lake bed as the game draws it
STEP = 0.4                          # highest door step (m)
SLAB = 0.15                         # height of the stone slab at the foot of a plain door
SIGHT = 2.5                         # free ground a door looks at (m), if there is any such place


def _polys(geoms):
    """Plain polygons of an array of geometries -> (polygons, index of the geometry each belongs to)."""
    parts, idx = shapely.get_parts(geoms, return_index=True)
    if (shapely.get_type_id(parts) > 3).any():
        parts, j = shapely.get_parts(parts, return_index=True)
        idx = idx[j]
    ok = (shapely.get_type_id(parts) == 3) & ~shapely.is_empty(parts)
    parts, idx = parts[ok], idx[ok]
    bad = ~shapely.is_valid(parts)
    if bad.any():
        parts[bad] = shapely.buffer(parts[bad], 0)
    return parts, idx


def _robust(op, *arrays):
    """op on whole arrays; where the geometry library trips over nearly identical edges, that part again, repaired and
    on a millimetre grid (much slower)."""
    try:
        return op(*arrays)
    except shapely.errors.GEOSException:
        n = len(arrays[0])
        if n < 9:
            return op(*(shapely.buffer(shapely.make_valid(a), 0) for a in arrays), grid_size=0.001)
        return np.concatenate([_robust(op, *(a[:n // 2] for a in arrays)), _robust(op, *(a[n // 2:] for a in arrays))])


def _merge(geoms, idx, n):
    """Union of the geometries of each index 0..n-1 (None where there is none)."""
    out = np.full(n, None, dtype=object)
    if len(geoms):
        o = np.argsort(idx, kind="stable")
        ids, k = np.unique(idx[o], return_inverse=True)
        out[ids] = _robust(lambda g, **kw: shapely.union_all(g[:, None], axis=1, **kw), shapely.geometrycollections(geoms[o], indices=k))
    return out


def _minus(geoms, cut, idx):
    """geoms, each without all the pieces of `cut` that carry its index."""
    geoms = geoms.copy()
    hit = shapely.intersects(geoms[idx], cut)
    cut, idx = cut[hit], idx[hit]
    o = np.argsort(idx, kind="stable")
    cut, idx = cut[o], idx[o]
    nth = np.arange(len(idx)) - np.searchsorted(idx, idx)
    for n in range(nth.max() + 1 if len(nth) else 0):       # one piece of every geometry at a time
        k = idx[nth == n]
        # (buffer 0 drops stray lines and points)
        geoms[k] = shapely.buffer(_robust(shapely.difference, geoms[k], cut[nth == n]), 0)
    return geoms


class Ground:
    """Height of the terrain mesh the game draws (build_v4_zug.make_mesh_sampler) for whole arrays.
    corner_h(i, j): its lattice, `quad` metres wide (make_mesh_sampler(...).corner)."""

    def __init__(self, corner_h, quad, known=None):
        self.corner_h, self.q, self.known = corner_h, quad, {} if known is None else known

    def corners(self, i, j):
        ids, first, inv = np.unique(np.asarray(i) * 1000003 + j, return_index=True, return_inverse=True)
        h = np.empty(len(ids))
        for n, (k, a) in enumerate(zip(ids.tolist(), first.tolist())):
            v = self.known.get(k)
            if v is None:
                v = self.known[k] = self.corner_h(int(i[a]), int(j[a]))
            h[n] = v
        return h[inv]

    def around(self, x0, z0, x1, z1):
        """A copy that knows this box only (for another process)."""
        a, b = np.meshgrid(np.arange(math.floor(x0 / self.q), math.floor(x1 / self.q) + 2), np.arange(math.floor(z0 / self.q), math.floor(z1 / self.q) + 2))
        a, b = a.ravel(), b.ravel()
        return Ground(None, self.q, dict(zip((a * 1000003 + b).tolist(), self.corners(a, b).tolist())))

    def __call__(self, x, z):
        x, z = np.asarray(x, float).ravel(), np.asarray(z, float).ravel()
        i, j = np.floor(x / self.q).astype(np.int64), np.floor(z / self.q).astype(np.int64)
        u, v = x / self.q - i, z / self.q - j
        a, b, d, c = self.corners(i, j), self.corners(i, j + 1), self.corners(i + 1, j), self.corners(i + 1, j + 1)
        return np.where(u + v <= 1, a + (d - a) * u + (b - a) * v, c + (b - c) * (1 - u) + (d - c) * (1 - v))


class Streets:
    """Is there a street within about 12 m in front of a wall (its middle, outward normal)?"""

    def __init__(self, lines):
        self.tree = shapely.STRtree(lines)

    def faced_by(self, x, z, nx, nz):
        p = shapely.Point(x + nx * 5.0, z + nz * 5.0)
        k = self.tree.query_nearest(p, max_distance=7.0, all_matches=False)
        if not len(k):
            return False
        q = shapely.shortest_line(self.tree.geometries[k[0]], p).coords[0]
        return (q[0] - x) * nx + (q[1] - z) * nz > 1.0


class Drawn:
    """All wall and roof triangles the game draws, with plan indexes. bodies: the building footprints, if known already."""

    def __init__(self, walls, roofs, bodies=None):
        self.bodies = bodies
        n = np.cross(walls[:, 1] - walls[:, 0], walls[:, 2] - walls[:, 0])
        l = np.linalg.norm(n, axis=1)
        ok = l > 2e-3
        self.walls, n, l = walls[ok], n[ok], l[ok]
        h = np.hypot(n[:, 0], n[:, 2])
        self.upright = h > 0.95 * l
        self.wall_n = n[:, [0, 2]] / np.maximum(h, 1e-9)[:, None]
        n = np.cross(roofs[:, 1] - roofs[:, 0], roofs[:, 2] - roofs[:, 0])
        l = np.linalg.norm(n, axis=1)
        ok = l > 2e-3
        self.roofs, n = roofs[ok], n[ok] / l[ok, None]
        n[n[:, 1] < 0] *= -1
        self.roof_n = n
        self.wall_tree = shapely.STRtree(shapely.convex_hull(shapely.linestrings(self.walls[:, :, [0, 2]])))
        self.roof_tree = shapely.STRtree(shapely.convex_hull(shapely.linestrings(self.roofs[:, :, [0, 2]])))

    def around(self, x0, z0, x1, z1):
        """The triangles in reach of this box (for another process): (walls, roofs)."""
        area = box(x0, z0, x1, z1)
        return self.walls[self.wall_tree.query(area)], self.roofs[self.roof_tree.query(area)]

    @classmethod
    def from_files(cls, folder):
        """The same from the chunk files of a finished build."""
        walls, roofs, bodies = [], [], []
        for path in glob.glob(os.path.join(folder, "b_*.bin")):
            with open(path, "rb") as f:
                head = np.frombuffer(f.read(84), np.uint32).astype(int)
                body = np.fromfile(f, np.float32).astype(float)
            n_roof, n_wall = head[:6].sum(), head[6:14].sum()
            roofs.append(body[:n_roof].reshape(-1, 3, 3))
            walls.append(body[n_roof:n_roof + n_wall].reshape(-1, 3, 3))
            edges = body[len(body) - head[20]:].reshape(-1, 2, 2)
            for at, n in body[len(body) - head[20] - 6 * head[18]:len(body) - head[20]].reshape(-1, 6)[:, 4:].astype(int).tolist():
                if n > 0:       # (negative: a garden wall)
                    bodies.append(shapely.build_area(shapely.multilinestrings(shapely.linestrings(edges[at:at + n]))))
        none = np.zeros((0, 3, 3))
        return cls(np.concatenate(walls or [none]), np.concatenate(roofs or [none]), np.array(bodies, dtype=object))

    @classmethod
    def from_chunks(cls, chunks):
        def tris(key):
            parts = [np.array(b, dtype=float).reshape(-1, 3, 3) for ch in chunks.values() for b in ch[key] if len(b)]
            return np.concatenate(parts) if parts else np.zeros((0, 3, 3))
        return cls(tris("walls"), tris("roofs"))

    def span(self, k, x, z):
        """Heights between which the upright walls `k` stand at plan points on them."""
        T = self.walls[k]
        d = np.column_stack([-self.wall_n[k, 1], self.wall_n[k, 0]])
        U = T[:, :, 0] * d[:, :1] + T[:, :, 2] * d[:, 1:]
        u = x * d[:, 0] + z * d[:, 1]
        lo, hi = np.full(len(k), np.inf), np.full(len(k), -np.inf)
        for a in range(3):
            b = (a + 1) % 3
            den = U[:, b] - U[:, a]
            t = np.where(np.abs(den) > 1e-6, (u - U[:, a]) / np.where(np.abs(den) > 1e-6, den, 1.0), -1.0)
            y = T[:, a, 1] + (T[:, b, 1] - T[:, a, 1]) * t
            on = (t >= -1e-3) & (t <= 1.001)
            lo, hi = np.where(on & (y < lo), y, lo), np.where(on & (y > hi), y, hi)
        return lo, hi

    def look(self, P, n, reach):
        """What a level ray from P (x, y, z) along n (x, z) meets first within `reach`: (distance or inf,
        True where it leaves a volume there, i.e. started inside it)."""
        dist, leaves = np.full(len(P), np.inf), np.zeros(len(P), bool)
        for s in range(0, len(P), 20000):
            p, d = P[s:s + 20000], n[s:s + 20000]
            o = p[:, [0, 2]]
            lines = shapely.linestrings(np.stack([o, o + d * reach], 1))
            q, k = self.wall_tree.query(lines, predicate="intersects")
            cs = (self.wall_n[k] * d[q]).sum(1)
            ok = (np.abs(cs) > 1e-3) & self.upright[k]
            q, k, cs = q[ok], k[ok], cs[ok]
            t = ((self.walls[k, 0][:, [0, 2]] - o[q]) * self.wall_n[k]).sum(1) / cs
            lo, hi = self.span(k, o[q, 0] + d[q, 0] * t, o[q, 1] + d[q, 1] * t)
            ok = (p[q, 1] > lo) & (p[q, 1] < hi) & (t > 0)
            Q, D, X = [q[ok]], [t[ok]], [cs[ok] > 0]
            # sloping roofs end a volume too, but one left within the eaves is only the overhang above the wall itself
            q, k = self.roof_tree.query(lines, predicate="intersects")
            nr, p0 = self.roof_n[k], self.roofs[k, 0]
            den = nr[:, 0] * d[q, 0] + nr[:, 2] * d[q, 1]
            ok = np.abs(den) > 1e-3
            q, k, nr, p0, den = q[ok], k[ok], nr[ok], p0[ok], den[ok]
            t = ((p0 - p[q]) * nr).sum(1) / den
            ok = (t > 0) & (t < reach) & ~((den > 0) & (t < HX.EAVES))
            q, k, t, den = q[ok], k[ok], t[ok], den[ok]
            x = o[q] + d[q] * t[:, None]
            ok = shapely.dwithin(self.roof_tree.geometries[k], shapely.points(x), 1e-3)
            Q.append(q[ok]); D.append(t[ok]); X.append(den[ok] > 0)
            q, t, x = np.concatenate(Q), np.concatenate(D), np.concatenate(X)
            o_ = np.argsort(-t, kind="stable")      # the last write is the nearest
            dist[s + q[o_]] = t[o_]
            # (where two buildings touch, the way out of one lies in the same place as the way into the next)
            leaves[s + q[x & (t < dist[s + q] + 0.04)]] = True
        return dist, leaves

    def roofed(self, P):
        """Is there any roof above these points?"""
        q, k = self.roof_tree.query(shapely.points(P[:, [0, 2]]), predicate="intersects")
        ok = self.roof_n[k, 1] > 0.02
        q, k = q[ok], k[ok]
        nr, p0 = self.roof_n[k], self.roofs[k, 0]
        y = p0[:, 1] - (nr[:, 0] * (P[q, 0] - p0[:, 0]) + nr[:, 2] * (P[q, 2] - p0[:, 2])) / nr[:, 1]
        out = np.zeros(len(P), bool)
        out[q[y > P[q, 1]]] = True
        return out


class Wall(HX.Facade):
    """A facade with the part of it where openings may go. u runs to the right seen from outside, as in the game."""

    def __init__(self, x0, z0, nx, nz, poly, pieces=None):
        super().__init__(x0, z0, nz, -nx, nx, nz, poly)
        self.pieces = pieces        # wall triangles that do not all lie in one plane: (outline, distance at u: a + b u)
        self.margin = MARGIN
        self.eave = None            # height that a level eave hides from the camera (under_eaves)
        self._room = None

    @property
    def room(self):
        """Free part without the margin that every opening keeps."""
        if self._room is None:
            self._room = self.seen.buffer(-self.margin, join_style="mitre")
            shapely.prepare(self._room)
        return self._room

    def set_margin(self, margin):
        self.margin, self._room = margin, None

    def high_enough(self):
        """Is there room for a row of windows?"""
        _, lo, _, hi = self.seen.bounds
        return hi - lo >= (MIN_HEIGHT if lo < self.soil[1].max() + 2.0 else MIN_STOREY)

    def take(self, u0, u1, y0, y1):
        """Something hangs or stands here: no opening in this place any more."""
        self.seen = self.seen.difference(box(u0, y0, u1, y1))
        self._room = None

    def fits(self, u0, u1, y0, y1):
        r = self.room
        return not r.is_empty and r.contains(box(u0, y0, u1, y1))

    def plane(self, u0, u1, y0, y1):
        """How far the outermost piece of wall under an outline lies behind the facade's plane (<= 0)."""
        if self.pieces is None:
            return 0.0
        geoms, a, b = self.pieces
        hit = shapely.intersects(geoms, box(u0, y0, u1, y1))
        if not hit.any():
            return 0.0
        g = shapely.bounds(geoms[hit])
        lo, hi = np.maximum(g[:, 0], u0), np.minimum(g[:, 2], u1)
        return float(min(0.0, np.maximum(a[hit] + b[hit] * lo, a[hit] + b[hit] * hi).max()))

    def record(self, u, y, style, half, down, up):
        """[x, y, z, yaw(, style)] of an opening, OUT in front of the wall that is really behind it."""
        x, z = self.at(u, OUT + self.plane(u - half, u + half, y - down, y + up))
        return [x, y, z, self.yaw] + ([] if style == DOOR else [float(style)])

    def gaps(self, y0, y1):
        """Stretches of u that are free from y0 to y1."""
        r = self.room
        if r.is_empty:
            return []
        a, lo, b, hi = r.bounds
        if y0 < lo or y1 > hi:
            return []
        rest = shapely.get_parts(box(a, y0, b, y1).difference(r))
        cuts = sorted((g[0], g[2]) for g in shapely.bounds(rest).tolist()) if len(rest) else []
        out, at = [], a
        for c, d in cuts:
            if c - at > 0.05:
                out.append((at, c))
            at = max(at, d)
        if b - at > 0.05:
            out.append((at, b))
        return out


class Round(Wall):
    """Neighbouring walls that go on round a gentle bend, rolled out flat: one set of storey lines runs over all of them."""

    def __init__(self, walls):
        self.parts, polys, seen, rooms, us, g, at = [], [], [], [], [], [], 0.0
        for f in walls:
            a, _, b, _ = f.poly.bounds
            self.parts.append((at - 0.5, at - a, f))
            for out, p in ((polys, f.poly), (seen, f.seen), (rooms, f.room)):
                out.append(affinity.translate(p, at - a))
            us.append(f.soil[0] + at - a)
            g.append(f.soil[1])
            at += b - a + 1.0
        polys, seen, rooms = (shapely.multipolygons(shapely.get_parts(_polys(np.array(g, dtype=object))[0])) for g in (polys, seen, rooms))
        super().__init__(0.0, 0.0, 0.0, 1.0, polys)
        self.seen, self._room, self.soil = seen, rooms, (np.concatenate(us), np.concatenate(g))
        eaves = [f.eave for f in walls if f.eave is not None]
        self.eave = min(eaves) if len(eaves) == len(walls) and max(eaves) - min(eaves) < 0.5 else None
        shapely.prepare(self._room)

    def record(self, u, y, style, half, down, up):
        start, shift, f = [p for p in self.parts if p[0] <= u][-1]
        return f.record(u - shift, y, style, half, down, up)


def chains(walls):
    """The walls in groups, each from left to right: neighbours of about one height whose ends meet in one line or at a
    slight bend. The survey models a rounded wall as such a row of narrow flat pieces."""
    left = {}
    for k, f in enumerate(walls):
        x, z = f.at(f.poly.bounds[0])
        left.setdefault((round(x), round(z)), []).append((k, x, z))
    after, before = {}, set()
    for k, f in enumerate(walls):
        x, z = f.at(f.poly.bounds[2])
        best = None
        for m, gx, gz in (e for i in (-1, 0, 1) for j in (-1, 0, 1) for e in left.get((round(x) + i, round(z) + j), ())):
            g, d = walls[m], math.hypot(x - gx, z - gz)
            if m != k and m not in before and d < 0.4 and f.nx * g.nx + f.nz * g.nz > 0.75:
                (_, a0, _, a1), (_, b0, _, b1) = f.poly.bounds, g.poly.bounds
                if min(a1, b1) - max(a0, b0) > 0.6 * max(a1 - a0, b1 - b0):
                    best = min(best or (d, m), (d, m))
        if best:
            after[k] = best[1]
            before.add(best[1])
    out, done = [], set()
    for k in [k for k in range(len(walls)) if k not in before] + list(range(len(walls))):       # (a full circle has no first piece)
        row = []
        while k is not None and k not in done:
            done.add(k)
            row.append(walls[k])
            k = after.get(k)
        if row:
            out.append(row)
    return out


def join_walls(jobs):
    """Joins the wall triangles of every building into facades (job.facades)."""
    geoms, plane_of, frames, pieces = [], [], [], []
    for jn, job in enumerate(jobs):
        job.facades = []
        T = job.walls
        n = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
        h = np.hypot(n[:, 0], n[:, 2])
        ok = (h > 5e-3) & (np.abs(n[:, 1]) < 0.3 * h)
        T, n = T[ok], n[ok][:, [0, 2]] / h[ok, None]
        X = T[:, :, [0, 2]]
        run = X[:, :, 0] * n[:, None, 1] - X[:, :, 1] * n[:, None, 0]
        size = run.max(1) - run.min(1)
        left = np.flatnonzero(size > 0.1)
        while len(left):
            i = left[np.argmax(size[left])]
            off = ((X[left] - X[i, 0]) * n[i]).sum(2)       # distance of every corner from the widest piece's plane
            cs = n[left] @ n[i]
            hit = (np.abs(off).max(1) < 0.14) & ((cs > 0.998) | ((cs > 0.9) & (size[left] < 1.0)))
            hit[left == i] = True
            k, off = left[hit], off[hit]
            left = left[~hit]
            # onto the outermost of the nearly flush pieces, so that nothing on it sinks into the wall
            o = X[i, 0] + n[i] * off.max()
            u = (X[k] - o) @ np.array([n[i, 1], -n[i, 0]])
            if np.ptp(u) < (0.65 if job.tall and job.style == MODERN else 2.1) or np.ptp(T[k][:, :, 1]) < 1.8:
                continue
            geoms.append(np.stack([u, T[k][:, :, 1]], 2))
            plane_of.append(np.full(len(k), len(frames)))
            frames.append((jn, o[0], o[1], n[i, 0], n[i, 1]))
            pieces.append((u, off - off.max()) if np.ptp(off) > 0.03 else None)
    if not frames:
        return
    tri = shapely.polygons(np.concatenate(geoms))
    idx = np.concatenate(plane_of)
    # (a hair of overlap closes the seams between the triangles)
    whole = shapely.buffer(_merge(shapely.buffer(tri, 0.03, join_style="mitre", mitre_limit=2.0), idx, len(frames)), -0.03, join_style="mitre")
    start = np.append(np.searchsorted(idx, np.arange(len(frames))), len(idx))
    for g, i in zip(*_polys(whole)):
        if g.area < 1.0:
            continue
        jn, x, z, nx, nz = frames[i]
        flat = None
        if pieces[i] is not None:
            u, off = pieces[i]
            a, b = u.argmin(1), u.argmax(1)
            r = np.arange(len(u))
            slope = (off[r, b] - off[r, a]) / np.maximum(u[r, b] - u[r, a], 1e-3)
            flat = (tri[start[i]:start[i + 1]], off[r, a] - slope * u[r, a], slope)
        jobs[jn].facades.append(Wall(x, z, nx, nz, g, flat))


def _in_front(walls, drawn, depth):
    """Outlines (u, y) of everything that crosses the layer up to `depth` in front of each wall: (outlines, wall number)."""
    F = np.array([(f.x0, f.z0, f.nx, f.nz, *f.poly.bounds) for f in walls])
    o, n, d = F[:, :2], F[:, 2:4], np.column_stack([F[:, 3], -F[:, 2]])
    lines = shapely.linestrings(np.stack([o + d * F[:, 4:5], o + d * F[:, 6:7]], 1))
    out, owner = [], []
    for tree, tris, is_roof in ((drawn.wall_tree, drawn.walls, False), (drawn.roof_tree, drawn.roofs, True)):
        f, k = tree.query(lines, predicate="dwithin", distance=depth if is_roof else max(depth, BLIND))
        # A parapet stands on the edge of its roof even where the roof ends at the wall from inside
        start = -0.08 if is_roof else 0.02
        T = tris[k]
        ok = (T[:, :, 1].max(1) > F[f, 5] - 0.4) & (T[:, :, 1].min(1) < F[f, 7] + 0.4)
        f, k, T = f[ok], k[ok], T[ok]
        X = T[:, :, [0, 2]] - o[f][:, None]
        w = np.einsum("nvk,nk->nv", X, n[f])
        u = np.einsum("nvk,nk->nv", X, d[f])
        # A wall that faces this one hides it from further away
        reach = np.full(len(f), depth) if is_roof else np.where((drawn.wall_n[k] * n[f]).sum(1) < -0.7, max(depth, BLIND), depth)
        ok = (w.max(1) > start) & (w.min(1) < reach) & (u.max(1) > F[f, 4]) & (u.min(1) < F[f, 6])
        if not is_roof:     # the side of a small step in the wall is no obstacle
            ok &= ~((np.abs((drawn.wall_n[k] * n[f]).sum(1)) < 0.3) & (w.max(1) < 0.145))
        f, k, u, w, y, reach = f[ok], k[ok], u[ok], w[ok], T[ok][:, :, 1], reach[ok]
        # Cut the triangle to the layer: its corners inside, and where its edges enter or leave
        pts, good = [np.stack([u, y], 2)], [(w >= start) & (w <= reach[:, None])]
        for a, b in ((0, 1), (1, 2), (2, 0)):
            for lim in (start, reach):
                den = w[:, b] - w[:, a]
                t = np.where(np.abs(den) > 1e-9, (lim - w[:, a]) / np.where(np.abs(den) > 1e-9, den, 1.0), -1.0)
                pts.append(np.stack([u[:, a] + (u[:, b] - u[:, a]) * t, y[:, a] + (y[:, b] - y[:, a]) * t], 1)[:, None])
                good.append(((t >= 0) & (t <= 1))[:, None])
        P, G = np.concatenate(pts, 1), np.concatenate(good, 1)
        ok = G.any(1)
        f, k, P, G, w = f[ok], k[ok], P[ok], G[ok], w[ok]
        P = np.where(G[:, :, None], P, P[np.arange(len(P)), G.argmax(1)][:, None])
        if is_roof:
            flat = drawn.roof_n[k, 1] >= 0.975
            down = np.where(flat, PARAPET_DOWN, np.where(w.max(1) < 0.6, BOARD_DOWN, 0.05))
            up = np.where(flat, PARAPET_UP, BOARD_UP)
            P = np.concatenate([P - np.stack([0 * down, down], 1)[:, None], P + np.stack([0 * up, up], 1)[:, None]], 1)
        out.append(shapely.buffer(shapely.convex_hull(shapely.linestrings(P)), 0.02, quad_segs=1))
        owner.append(f)
    return np.concatenate(out), np.concatenate(owner)


def clear_walls(walls, drawn, ground, bodies, depth=NEAR):
    """Sets wall.seen to the part of each wall that is free up to `depth` in front of it and can be seen from outside.
    bodies: plan index of all building footprints."""
    if not walls:
        return
    hulls, owner = _in_front(walls, drawn, depth)
    # The drawn ground, 25 cm in front of the wall
    xz, at, us = [], [], []
    for i, f in enumerate(walls):
        a, _, b, _ = f.poly.bounds
        u = np.linspace(a - 0.05, b + 0.05, max(2, int((b - a) / 0.5) + 2))
        xz.append(np.column_stack([f.x0 + f.dx * u + f.nx * 0.25, f.z0 + f.dz * u + f.nz * 0.25]))
        us.append(u)
        at.append(len(u))
    xz = np.concatenate(xz)
    g = np.split(ground(xz[:, 0], xz[:, 1]), np.cumsum(at)[:-1])
    soil, soil_of = [], []
    for i, f in enumerate(walls):
        f.soil = (us[i], g[i])
        if g[i].max() > f.poly.bounds[1] - 0.05:
            soil.append(np.concatenate([[(us[i][0], -1e3)], np.column_stack([us[i], g[i] + 0.02]), [(us[i][-1], -1e3)]]))
            soil_of.append(i)
    soil = [shapely.Polygon(s) for s in soil]
    poly = np.array([f.poly for f in walls], dtype=object)
    free = _minus(poly, np.concatenate([np.array(soil, dtype=object), hulls]), np.concatenate([np.array(soil_of, int), owner]))
    # What crosses the layer cuts the wall into pieces that lie wholly inside or wholly outside of a neighbour or
    # another wing: a look from three points of each piece tells which
    part, of = _polys(shapely.buffer(free, -0.1, join_style="mitre"))
    ok = shapely.area(part) > 0.2
    part, of = part[ok], of[ok]
    b = shapely.bounds(part)
    m = 0.5 * (b[:, 0] + b[:, 2])
    c = np.concatenate([shapely.get_coordinates(shapely.point_on_surface(g)) for g in
                        (part, shapely.intersection(part, shapely.box(b[:, 0], b[:, 1], m, b[:, 3])), shapely.intersection(part, shapely.box(m, b[:, 1], b[:, 2], b[:, 3])))])
    F = np.tile(np.array([(f.x0, f.z0, f.nx, f.nz) for f in walls])[of], (3, 1))
    P = np.column_stack([F[:, 0] + F[:, 3] * c[:, 0] + F[:, 2] * 0.2, c[:, 1], F[:, 1] - F[:, 2] * c[:, 0] + F[:, 3] * 0.2])
    s = np.unique(bodies.query(shapely.points(P[:, [0, 2]]), predicate="intersects")[0])
    s = s[drawn.roofed(P[s])]
    inside = np.zeros(len(P), bool)
    inside[s] = drawn.look(P[s], F[s, 2:], 60.0)[1]
    lost = inside.reshape(3, -1).sum(0) >= 2
    free = _minus(free, shapely.buffer(part[lost], 0.11, join_style="mitre"), of[lost])
    for f, g in zip(walls, free):
        f.seen, f._room = g, None


def free_part(facades, drawn, ground, bodies):
    """Sets facade.free of hero_extras facades, whose u may run the other way."""
    side = [1 if f.dx * f.nz - f.dz * f.nx > 0 else -1 for f in facades]
    walls = [Wall(f.x0, f.z0, f.nx, f.nz, affinity.scale(f.poly, s, 1, origin=(0, 0))) for f, s in zip(facades, side)]
    clear_walls(walls, drawn, ground, bodies)
    for f, w, s in zip(facades, walls, side):
        f.free = affinity.scale(w.seen, s, 1, origin=(0, 0))


# ---- layout ----

def under_eaves(walls, drawn):
    """Sets wall.eave: the height below which a wall under a level eave is in view for the camera, which looks down at
    about 32 degrees. Walls without such an eave (gables) get None."""
    F = np.array([(f.x0, f.z0, f.nx, f.nz, *f.poly.bounds) for f in walls]).reshape(-1, 8)
    o, n, d = F[:, :2], F[:, 2:4], np.column_stack([F[:, 3], -F[:, 2]])
    low = F[:, 7].copy()
    w, k = drawn.roof_tree.query(shapely.linestrings(np.stack([o + d * F[:, 4:5], o + d * F[:, 6:7]], 1)), predicate="dwithin", distance=0.1)
    T = drawn.roofs[k]
    X = T[:, :, [0, 2]] - o[w][:, None]
    out = np.einsum("nvk,nk->nv", X, n[w])
    y = T[:, :, 1]
    # height of the roof plane over the wall, and how far down it takes the line of sight at its outer edge
    nr = drawn.roof_n[k]
    slope = (nr[:, 0] * n[w, 0] + nr[:, 2] * n[w, 1]) / np.maximum(nr[:, 1], 0.05)     # fall per metre outwards
    at_wall = y[:, 0] + slope * out[:, 0]
    along = np.abs(nr[:, 0] * d[w, 0] + nr[:, 2] * d[w, 1]) < 0.1 * nr[:, 1]           # level along the wall
    reach = np.clip(out.max(1), 0.0, 2.2)
    ok = along & (np.abs(at_wall - F[w, 7]) < 0.5) & (nr[:, 1] > 0.3)
    np.minimum.at(low, w[ok], (at_wall - reach * (np.maximum(slope, 0.0) + 0.62))[ok])
    level = np.zeros(len(F), bool)
    level[w[ok]] = True
    for f, y, on in zip(walls, low.tolist(), level.tolist()):
        f.eave = y if on else None


def storeys(job, walls):
    """(storey height, rows of windows) of an ordinary house: the storeys share the height of the wall under the eaves."""
    usual = 3.25 if job.style == MODERN else 2.95
    high = sorted((f.eave - job.datum, f.seen.area, f.poly.bounds[3] - job.datum) for f in walls if f.eave is not None and f.seen.bounds[1] < job.datum + 1.5)
    if high:
        half = 0.5 * sum(h[1] for h in high)
        for eave, area, top in high:
            half -= area
            if half <= 0:
                break
        n = max(1, round(top / usual))
        if job.floors:
            n = min(n, job.floors)
        # the middle of the uppermost row a little below what the eave hides
        fit = [(eave - 0.45) / (k - 1 + 0.58) for k in (n, n - 1) if k > 1]
        fit = [h for h in fit if h >= 2.55]
        if fit:
            return min(3.65, fit[0]), max(n, min(6, job.floors or 5))
    if job.floors:
        return max(2.55, min(3.65, (max(3.0, job.top - max(job.base, job.datum)) - 0.8) / job.floors)), min(6, job.floors)
    return usual, 5


def spread(a, b, pitch):
    """Middles of evenly spread columns on a free stretch of wall from a to b."""
    a, b = a - MARGIN, b + MARGIN
    n = max(1, round((b - a) / pitch))
    return [a + (b - a) * (i + 0.5) / n for i in range(n)]


def settle(wall, ys, half, down, up):
    """Storey lines moved a little where the eave hides the row or a canopy, a ledge or the ground takes most of it, but not
    onto the next row."""
    def width(y):
        return sum(b - a for a, b in wall.gaps(y - down, y + up) if b - a >= 2 * half)

    out = []
    for i, y in enumerate(ys):
        w = width(y)
        if wall.eave is not None:
            # At least two thirds of a window below what the eave hides; a row that stays hidden is left out if there is another
            best = wall.eave + down - 0.67 * (down + up)
            if best < y:
                if (not out or best >= out[-1] + down + up + 0.2) and width(best) >= 0.8 * w:
                    y, w = best, width(best)
                elif out and wall.eave - y + down < 0.35 * (down + up):
                    continue
        whole = wall.poly.intersection(box(-1e4, y - down - MARGIN, 1e4, y + up + MARGIN)).bounds
        if whole and w < 0.6 * (whole[2] - whole[0] - 2 * MARGIN):
            lo = out[-1] + down + up + 0.3 if out else -1e9
            hi = ys[i + 1] - down - up - 0.3 if i + 1 < len(ys) else 1e9
            r = wall.room.bounds        # (the last two: right under the eave, right above the roof it stands on)
            for d in (0.3, -0.3, 0.6, -0.6, 0.9, -0.9, r[3] - up - 0.01 - y, r[1] + down + 0.01 - y) if len(r) and not wall.room.is_empty else ():
                if abs(d) < 1.0 and lo <= y + d <= hi and width(y + d) > max(1.5 * w, w + 1.5):
                    y += d
                    break
        out.append(y)
    return out


def own_lines(wall, ys, floor_h, rows, half, down, up):
    """Storey lines `ys`, and more for the parts of a wall that stand on a roof and that these lines miss (a set-back storey, the
    strip above an annex): counted from the foot of the part."""
    ys = [y for y in ys if any(b - a >= 2 * half for a, b in wall.gaps(y - down, y + up))]
    for _, lo, _, hi in shapely.bounds(shapely.get_parts(wall.room)).tolist() if not wall.room.is_empty else ():
        spare = hi - lo - down - up - 0.02
        if spare < 0 or lo < wall.soil[1].max() + 1.0 or any(lo <= y - down and y + up <= hi for y in ys):
            continue
        n = min(rows, int(spare / floor_h) + 1)
        for y in (lo + down + 0.01 + min(0.4, (spare - (n - 1) * floor_h) / 2) + k * floor_h for k in range(n)):
            if all(abs(y - q) > down + up + 0.2 for q in ys) and any(b - a >= 2 * half for a, b in wall.gaps(y - down, y + up)):
                ys.append(y)
    return sorted(ys)


def place_row(wall, us, y, style, out):
    """One storey: a window at each middle `us`, moved a little or made narrower where it does not fit."""
    half, down, up = OUTLINE[style]
    levels = [wall.gaps(y + d - down, y + d + up) for d in (0.0, 0.25, 0.5)]
    end = -1e9
    for i, u in enumerate(us):
        after = us[i + 1] - half if i + 1 < len(us) else 1e9
        spot = None
        for gaps, d in zip(levels, (0.0, 0.25, 0.5)):
            if d and np.interp([u - half, u + half], *wall.soil).max() < y - down - 0.4:
                break       # (raised only where the ground comes up)
            at = [min(max(u, a + half), b - half) for a, b in gaps if b - a >= 2 * half]
            v = min(at, key=lambda v: abs(v - u), default=1e9)
            if abs(v - u) <= 0.8 and v - half > end + 0.1:
                spot = v, y + d
                break
        if spot:
            out.append(wall.record(*spot, style, half, down, up))
            end = spot[0] + half
        elif style == MODERN and levels[0]:
            # a narrower pane of the same make, as in the glazed rows
            a, b = max(((max(a, u - half, end + 0.2), min(b, u + half, after - 0.2)) for a, b in levels[0]), key=lambda g: g[1] - g[0])
            if b - a >= 1.0 and wall.fits(a, b, y - ROW_DOWN, y + ROW_UP):
                w = math.floor((b - a) * 10) / 10
                out.append(wall.record(0.5 * (a + b), y, TW.ROW_OFFICE + w, w / 2, ROW_DOWN, ROW_UP))
                end = b


def rows_of(wall, base, floor_h, rows, style, pitch, out):
    """Rows of windows on one wall: middles of the first storey at `base`, the same columns in every storey."""
    half, down, up = OUTLINE[style]
    if style == MODERN and isinstance(wall, Round):
        half = MIN_PANE / 2         # (place_row makes the pane as wide as its piece of wall)
    r = wall.room
    if r.is_empty:
        return
    first = -max(0, int((base - down - r.bounds[1]) / floor_h))

    def lines(start, lo, hi):
        ys = [start + k * floor_h for k in range(lo, hi)]
        return [y for y in ys if any(b - a >= 2 * half for a, b in wall.gaps(y - down, y + up))]

    # A wall that stands on a roof has storeys of its own
    last = rows + max(0, math.ceil((r.bounds[1] + down - base) / floor_h))
    ys = lines(base, first, last)
    # ... and its floor may lie between those of the house below
    possible = int((r.bounds[3] - r.bounds[1] - down - up) / floor_h) + 1
    if len(ys) < min(possible, rows):
        for k in range(1, int(floor_h / 0.3) + 1):
            alt = lines(base + 0.3 * k, first - 1, last)
            if len(alt) > len(ys):
                ys = alt
                break
    ys = own_lines(wall, ys, floor_h, rows, half, down, up)
    if not ys:
        return
    ys = settle(wall, ys, half, down, up)
    # Columns are spread over the free stretches of all storeys together
    spans = []
    for a, b in sorted(g for y in ys for g in wall.gaps(y - down, y + up) if g[1] - g[0] >= 2 * half):
        if spans and a < spans[-1][1]:
            spans[-1][1] = max(spans[-1][1], b)
        else:
            spans.append([a, b])
    us = [u for a, b in spans for u in spread(a, b, pitch)]
    for y in ys:
        place_row(wall, us, y, style, out)


def door_places(room, half, step):
    """Possible middles of a door on a wall: where a window column would be, then every `step` metres, the middle first."""
    a, _, b, _ = room.bounds
    m, n = 0.5 * (a + b), int(max(0.0, (b - a) / 2 - half) / step)
    # (rounded: two places equally near to the middle must always come in the same order)
    return sorted(spread(a, b, PITCH), key=lambda u: (round(abs(u - m), 1), u)) + [m + step * ((i + 1) // 2) * (1 if i % 2 else -1) for i in range(2 * n + 1)]


def find_door(job, walls, drawn):
    """Best place for the door: (wall, u, floor height, kind), or None. The walls are tried in this order; a place
    needs level ground right in front of the wall, room for the whole door with its hood, and a free view.
    A house without such a place gets a plain door closer to the eave or the corner, and under a low eave the slab at its
    foot lies level with the ground."""
    kinds = [ENTRANCE, DOOR] if job.style == MODERN or job.shops else [DOOR]
    for kind, tight, sunk in [(k, False, 0.0) for k in kinds] + [(DOOR, True, 0.0), (DOOR, True, SLAB / 2), (DOOR, True, SLAB)]:
        half, down, up = OUTLINE[kind]
        cands = []
        for wall in walls:
            room = (wall.deep if sunk else wall).seen.buffer(-0.03, join_style="mitre") if tight else wall.deep.room
            us, g = wall.soil
            found = 0
            for u in [] if room.is_empty else door_places(room, half, 0.2 if tight else 0.6):
                gu = np.interp([u - half, u - half / 2, u, u + half / 2, u + half], us, g)
                y = float(gu.max())
                if y - gu.min() > STEP or y < SUNK:
                    continue
                foot = wall.seen.intersection(box(u - half, y - 1.0, u + half, y + 0.6))
                y = max(y, foot.bounds[1] - 0.02) if not foot.is_empty else 1e9
                if y - gu.min() <= STEP and room.contains(box(u - half, y + 0.16, u + half, y - sunk + down + up)):
                    cands.append((wall, u, y - sunk))
                    found += 1
                    if found == 3:
                        break
        if not cands:
            continue
        P = np.array([(*w.at(u, 0.3), y + 1.2) for w, u, y in cands])[:, [0, 2, 1]]
        dist, _ = drawn.look(P, np.array([(w.nx, w.nz) for w, _, _ in cands]), 12.0)
        best = np.argmax(dist >= SIGHT) if (dist >= SIGHT).any() else np.argmax(dist)
        if dist[best] >= 1.0:
            return (*cands[best], kind)
    return None


def outline(style):
    """(half width, down, up) of a window record."""
    if style < TW.ROW_OFFICE:
        return OUTLINE[int(style)]
    return (style - (TW.ROW_FLATS if style >= TW.ROW_FLATS else TW.ROW_OFFICE)) / 2, ROW_DOWN, ROW_UP


class Job:
    """One building waiting for its openings."""

    def __init__(self, **kw):
        self.__dict__.update(kw)


def station_front(walls, streets, min_len):
    """Longest wall of a station building that faces a street: the station sign with its clock goes there
    (app/src/v3/transit.ts draws a board of 0.45 x len, 5 to 12.5 m wide, and the clock to the right of it). A low
    building without such a wall gets it lower down, right under the eave."""
    best = None
    for high, foot, step, f in [(4.5, 3.2, 0.8, f) for f in walls] + [(3.9, 2.4, 0.2, f) for f in sorted(walls, key=lambda f: -f.width)]:
        if best and high < 4.5:
            break
        a, lo, b, hi = f.seen.bounds
        m = 0.5 * (a + b)
        gnd = float(np.interp(m, *f.soil))
        if b - a < max(min_len, best[0] if best else 0.0) or hi - lo < high or lo > gnd + 1.0 or not f.street:
            continue
        top = min(hi - 1.3, gnd + 6.5)
        spots = []
        for k in range(4):
            y = top - step * k
            for u0, u1 in f.gaps(y - 1.3, y + 1.3) if y > gnd + foot else []:
                board = min(12.5, (b - a) * 0.45, u1 - u0 - 3.2)
                if board >= 5.0:
                    # the board in the middle of the wall, or as near to it as board and clock have room
                    u = min(max(m, u0 + board / 2), u1 - board / 2 - 3.2)
                    spots.append((-board, k, b - a, f, u, y, board))
        if spots:
            best = min(spots, key=lambda s: s[:2])[2:]
    if best is None:
        return None
    _, f, u, y, board = best
    f.take(u - board / 2 - 0.1, u + board / 2 + 3.2, y - 1.3, y + 1.3)
    x, z = f.at(u, 0.2)
    return {"x": round(x, 2), "y": round(y, 2), "z": round(z, 2), "yaw": round(f.yaw, 4), "len": round(max(11.2, board / 0.45), 1)}


@np.errstate(divide="ignore", invalid="ignore")      # (raised inside the geometry library)
def place_group(jobs, drawn, ground, bodies, streets, station_min_len, make_hero=None):
    """Openings of some buildings: [(window records, door records, station front or None, hero windows)] and counts.
    make_hero(job, clear, door) works out the extras of a hero and returns the places they take and its own windows."""
    out, stats = [], {"doors": 0, "no_door": 0, "tall": 0, "tall_recs": 0, "no_sign": 0}
    join_walls(jobs)
    clear_walls([f for job in jobs for f in job.facades], drawn, ground, bodies)
    low = []
    for job in jobs:
        job.free = [f for f in job.facades if not f.seen.is_empty]
        gnd = np.sort(np.concatenate([f.soil[1] for f in job.facades])) if job.facades else np.zeros(1)
        job.datum = float(gnd[len(gnd) // 3])       # ground level the storeys are counted from
        job.low = []
        for f in job.free if job.glaze else ():
            a, lo, b, _ = f.seen.bounds
            f.street = streets.faced_by(*f.at(0.5 * (a + b)), f.nx, f.nz)
            if b - a >= 2.1 and lo < f.soil[1].max() + 0.3:
                # hoods, canopies and awnings reach out further than windows
                f.deep = Wall(f.x0, f.z0, f.nx, f.nz, f.poly)
                job.low.append(f)
        job.low.sort(key=lambda f: (not f.street, -round(f.seen.area), round(f.yaw, 1)))
        low += [f.deep for f in job.low]
    clear_walls(low, drawn, ground, bodies, FAR)
    under_eaves([f for job in jobs for f in job.free], drawn)
    for job in jobs:
        wins, doors, held = [], [], []
        door = find_door(job, job.low, drawn) if job.glaze else None
        if job.glaze:
            stats["no_door" if door is None else "doors"] += 1
        if door is not None:
            wall, u, y, kind = door
            half, down, up = OUTLINE[kind]
            (doors if kind == DOOR else wins).append(wall.record(u, y + down, kind, half, down, up))
            wall.take(u - half, u + half, y - 1.0, y + down + up)
        front = station_front([f for f in job.free if job.glaze], streets, station_min_len) if job.station else None
        # (a mere shelter by the tracks needs none)
        stats["no_sign"] += job.station and front is None and any(f.width >= station_min_len for f in job.facades)
        if job.hero and make_hero:
            taken, panes = make_hero(job, lambda fs: free_part(fs, drawn, ground, bodies), (doors or wins or [None])[0])
            # (with the stone frame, without the 6 cm that windows keep from each other: they already make room for the door)
            held = [(x + OUT * math.sin(yaw), y, z + OUT * math.cos(yaw), yaw, hw - 0.06, hh - 0.06, hh - 0.06) for x, z, y, yaw, hw, hh in panes]
            for x, z, y, hw, hh in taken:
                for f in job.free:
                    if abs((x - f.x0) * f.nx + (z - f.z0) * f.nz) < 1.0:
                        u = (x - f.x0) * f.dx + (z - f.z0) * f.dz
                        f.take(u - hw, u + hw, y - hh, y + hh)
        if job.glaze and not held:      # (a hero with windows of its own needs no guessed ones)
            glaze(job, wins, stats)
        out.append((wins, doors, front, held))
    return out, stats


def glaze(job, wins, stats):
    """All windows and shop fronts of one building."""
    before = len(wins)
    walls = [f for f in job.free if not f.seen.is_empty]
    if job.shops:
        for f in job.low:
            if f.street:
                shop_row(f, wins)
    if job.tall and job.style == MODERN:
        TW.place_rows(job, walls, wins)
    else:
        floor_h, rows = job.tall if job.tall else storeys(job, walls)
        least = MIN_WALL_TALL if job.tall else MIN_WALL
        rows_on = []
        for row in chains([f for f in walls if f.high_enough()]):
            if len(row) > 1 and sum(f.width for f in row) >= MIN_WALL and any(f.width < least for f in row):
                rows_on.append(Round(row))
            else:
                rows_on += [f for f in row if f.width >= least]
        rows = 60 if rows is None else rows
        metres = sum(min(f.seen.area / floor_h, (f.seen.bounds[2] - f.seen.bounds[0]) * rows) for f in rows_on)     # of storeys to be glazed
        pitch = max(PITCH_MODERN if job.style == MODERN else PITCH, metres / (TW.MAX_SINGLE if job.tall else MAX_SINGLE))
        for f in rows_on:
            some = []
            for alone in [[f]] + ([[g for *_, g in f.parts if g.width >= least]] if isinstance(f, Round) else []):
                one = []
                for g in alone:
                    rows_of(g, job.datum + min(1.85, floor_h * 0.58), floor_h, rows, job.style, pitch, one)
                some = one if len(one) > len(some) else some        # (rolled out only where that gives more windows)
            wins += some
    if job.tall:
        stats["tall"] += 1
        stats["tall_recs"] += len(wins) - before


def shop_row(wall, wins):
    """Shop fronts along the pavement: level ground and head room for the awning."""
    half, down, up = OUTLINE[SHOP]
    us, g = wall.soil
    a, _, b, _ = wall.seen.bounds
    for u in spread(a + MARGIN, b - MARGIN, PITCH_SHOP):
        gu = np.interp([u - half, u, u + half], us, g)
        y = float(gu.max())
        if y - gu.min() < 0.45 and y > SUNK and wall.fits(u - half, u + half, y + 0.16, y + down + up) and wall.deep.fits(u - half, u + half, y + 0.16, y + down + up):
            wins.append(wall.record(u, y + down, SHOP, half, down, up))
            wall.take(u - half, u + half, y - 1.0, y + down + up)


def _group(args):
    jobs, walls, roofs, ground, bodies, lines, min_len = args
    return place_group(jobs, Drawn(walls, roofs), ground, shapely.STRtree(bodies), Streets(lines), min_len)


def _final_check(recs, drawn):
    """Which openings [x, y, z, yaw, half width, down, up] may stay: a wall must be drawn behind it, and it may not lie
    on one that comes before it in the list (walls surveyed twice, once per building)."""
    R = np.array(recs, float).reshape(-1, 7)
    o, n = R[:, [0, 2]], np.column_stack([np.sin(R[:, 3]), np.cos(R[:, 3])])
    keep = np.zeros(len(R), bool)
    q, k = drawn.wall_tree.query(shapely.points(o), predicate="dwithin", distance=0.32)
    ok = (drawn.wall_n[k] * n[q]).sum(1) > 0.97
    q, k = q[ok], k[ok]
    t = ((o[q] - drawn.walls[k, 0][:, [0, 2]]) * drawn.wall_n[k]).sum(1)
    lo, hi = drawn.span(k, o[q, 0] - drawn.wall_n[k, 0] * t, o[q, 1] - drawn.wall_n[k, 1] * t)
    y = R[q, 1] + 0.1       # (a hair off the seams between storeys)
    keep[q[(t > 0.05) & (y >= lo - 0.02) & (y <= hi + 0.02)]] = True
    r = np.column_stack([n[:, 1], -n[:, 0]])
    lines = shapely.linestrings(np.stack([o - r * R[:, 4:5], o + r * R[:, 4:5]], 1))
    a, b = shapely.STRtree(lines).query(lines, predicate="dwithin", distance=0.3)
    ok = (a < b) & ((n[a] * n[b]).sum(1) > 0.97)
    a, b = a[ok], b[ok]
    du = ((o[b] - o[a]) * r[a]).sum(1)
    dy = R[b, 1] - R[a, 1]
    ok = (np.abs(((o[b] - o[a]) * n[a]).sum(1)) < 0.3) & (np.abs(du) < R[a, 4] + R[b, 4] - 0.03) & (dy - R[b, 5] < R[a, 6] - 0.03) & (dy + R[b, 6] > 0.03 - R[a, 5])
    for i, j in sorted(zip(a[ok].tolist(), b[ok].tolist())):
        if keep[i]:
            keep[j] = False
    return keep


def place_all(chunks, jobs, drawn, ground, street_lines, station_min_len, make_hero, stats):
    """Places the openings of all buildings into the chunk buffers; returns the station fronts."""
    bodies = np.array([p for job in jobs for p in job.body], dtype=object) if drawn.bodies is None else drawn.bodies
    lines = shapely.linestrings([], indices=[]) if not len(street_lines) else np.array([shapely.LineString([(p[0], p[-1]) for p in l]) for l in street_lines if len(l) > 1], dtype=object)
    tree, line_tree = shapely.STRtree(bodies), shapely.STRtree(lines)
    heroes = [job for job in jobs if job.hero]
    groups = {}
    for job in jobs:
        if not job.hero and job.glaze and len(job.walls):
            groups.setdefault((job.ck[0] // 2, job.ck[1]), []).append(job)
    tasks = []
    for g in groups.values():
        P = np.concatenate([job.walls.reshape(-1, 3) for job in g])
        x0, z0, x1, z1 = P[:, 0].min() - 62, P[:, 2].min() - 62, P[:, 0].max() + 62, P[:, 2].max() + 62
        area = box(x0, z0, x1, z1)
        tasks.append((g, *drawn.around(x0, z0, x1, z1), ground.around(x0 + 50, z0 + 50, x1 - 50, z1 - 50), bodies[tree.query(area)], lines[line_tree.query(area)], station_min_len))
    tasks.sort(key=lambda t: -len(t[0]))
    done = {}
    if len(tasks) > 3 and WORKERS > 1:
        with ProcessPoolExecutor(min(WORKERS, len(tasks))) as pool:
            results = list(pool.map(_group, tasks))
    else:
        results = [_group(t) for t in tasks]
    # (heroes: in single precision as stored in the chunk files, where bake_heroes.py reads them, or it decides close calls differently)
    stored = Drawn(*(v.astype(np.float32).astype(float) for v in (drawn.walls, drawn.roofs)))
    results.append(place_group(heroes, stored, ground, tree, Streets(lines), station_min_len, make_hero))
    for g, (res, counts) in zip([t[0] for t in tasks] + [heroes], results):
        done.update((id(job), r) for job, r in zip(g, res))
        for k, v in counts.items():
            stats[k] = stats.get(k, 0) + v
    # Hero windows and doors come first: they win over a window of another building in the same place
    recs, home = [], []
    placed = [(job, *done[id(job)]) for job in jobs if id(job) in done]
    for *_, held in placed:
        recs += held
        home += [(None, None)] * len(held)
    for job, wins, doors, *_ in placed:
        for kind, rows in (("doors", doors), ("windows", [r for r in wins if r[4] == ENTRANCE])):
            recs += [(*r[:4], *OUTLINE[DOOR if kind == "doors" else ENTRANCE]) for r in rows]
            home += [(chunks[job.ck][kind], r) for r in rows]
    for job, wins, *_ in placed:
        rows = [r for r in wins if r[4] != ENTRANCE]
        recs += [(*r[:4], *outline(r[4])) for r in rows]
        home += [(chunks[job.ck]["windows"], r) for r in rows]
    keep = _final_check(recs, drawn)
    stats["dropped"] = 0
    for (out, r), k in zip(home, keep.tolist()):
        if out is not None and k:
            out.extend(r)
        elif out is not None:
            stats["dropped"] += 1
    print(f"[windows] {stats['dropped']} openings left out, because another one lies in the same place or no wall is drawn behind them; "
          f"{stats['no_sign']} station buildings without a wall for their sign")
    return [front for *_, front, _ in placed if front]
