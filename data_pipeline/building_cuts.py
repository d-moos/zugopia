"""
Surveyed buildings that run into each other.

swissBUILDINGS3D gives every object its full roof with overhang, also over the neighbour, and party walls to both
houses. build_v4_zug.py therefore hands every drawn piece to a `Cuts` object first; once all buildings are known,
each piece of roof and of outside wall is given to one building and cut out of the other.
"""
import glob
import math
import os
import xml.etree.ElementTree as ET

import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from shapely import STRtree
from shapely.affinity import affine_transform, translate
from shapely.geometry import MultiPolygon, Polygon

import region as R

GML = "{http://www.opengis.net/gml}"
NO_CUTS = bool(os.environ.get("ZUGOPIA_NO_CUTS"))       # draw every building as surveyed (to compare)

NEAR = 0.5      # a neighbour's roof less than this (m) above or below: the two are in each other's way
FLUSH = 0.03    # two faces this close fight for the same pixels
LAP = 0.01      # a cut piece reaches this far over the party line, so that no crack shows
SMOOTH = 0.03   # steps of the party line smaller than this are straightened
HIDDEN = 0.15   # a neighbour's eave this far below the own one cannot be seen
WIDE = 1.25     # an overlap with room for a circle of this radius is no overhang but a shared roof
STRIP = 0.3     # wall pieces narrower than this (m) follow the wall beside them
POST_GAP = 1.6      # posts stand at least this far (m) apart, and WALL_GAP away from any wall
WALL_GAP = 0.6
POST_TALL = 6.0     # a roof edge higher than this needs no posts (except over rails) where its building carries it:
CARRY = 7.0         # ... if the roof reaches out no further than this (m) on average from the walls it touches
LEVEL = 0.2     # steepest slope of a deck
SUNK = 0.35     # a deck at ground level that is mostly less than this (m) above the ground is garden, not roof ...
PROUD = 1.4     # ... unless more than a tenth of it stands higher than this: then it is a terrace
DIG = 0.6       # ground higher than this above a roof is a slope it is built into: it stays
GRID = 0.001    # geometry is snapped to millimetres: nearly identical edges would break the library


# ---- reading ----

_read = {}      # folder -> [sheet], each sheet a list of packed buildings


def _parse_sheet(path):
    out = []
    for _, elem in ET.iterparse(path, events=("end",)):
        if elem.tag.split("}")[-1] != "Building":
            continue
        roof_rings = []
        wall_rings = []
        obj_art = ""
        egid = ""
        # Walk ALL descendants: complex buildings keep their surfaces (and OBJEKTART) inside
        # consistsOfBuildingPart/BuildingPart instead of directly under the Building.
        has_parts = False
        for child in elem.iter():
            ctag = child.tag.split("}")[-1]
            if ctag == "BuildingPart":
                has_parts = True
            elif "Attribute" in ctag:
                aname = child.attrib.get("name", "")
                if aname in ("OBJEKTART", "EGID"):
                    for v in child:
                        if v.text:
                            # document order: the Building's own value wins over its parts'
                            if aname == "OBJEKTART":
                                obj_art = obj_art or v.text.strip()
                            else:
                                egid = egid or v.text.strip()
            elif ctag in ("RoofSurface", "WallSurface"):
                for ext in child.iter(GML + "exterior"):
                    for pl in ext.iter(GML + "posList"):
                        if not pl.text:
                            continue
                        nums = [float(v) for v in pl.text.split()]
                        if len(nums) >= 9:
                            (roof_rings if ctag == "RoofSurface" else wall_rings).append(np.array(nums[: len(nums) // 3 * 3]))
        gid = elem.attrib.get(GML + "id", "")
        elem.clear()
        out.append((gid, obj_art, egid, has_parts, roof_rings, wall_rings))
    return out


def read_buildings(folder):
    """The swissBUILDINGS3D objects of every sheet in a folder, sheet by sheet in file order:
    (gml:id, OBJEKTART, EGID, has parts, roof rings, wall rings), rings as lists of (E, N, height).
    The sheets are big, so they are read once and kept as arrays (forget_buildings() frees them)."""
    if folder not in _read:
        _read[folder] = [_parse_sheet(p) for p in sorted(glob.glob(os.path.join(folder, "*.gml")))]
    for sheet in _read[folder]:
        yield (rec[:4] + tuple([list(zip(*(r[k::3].tolist() for k in range(3)))) for r in rings] for rings in rec[4:]) for rec in sheet)


def forget_buildings():
    _read.clear()


def settle_ground(rel, step, sample_h, mesh_h, lake_level, folder, footprints):
    """Lowers the heightmap `rel` where the ground would show through a low roof (before anything is placed on it).
    footprints(roof rings, wall rings) -> (collider outlines of a building, ...)."""
    if NO_CUTS:
        return
    c = Cuts(sample_h, mesh_h)
    rings = []
    for sheet in read_buildings(folder):
        for _, art, _, _, roofs, walls in sheet:
            if not roofs or not walls or art in ("Gebaeude unsichtbar", "Unterirdisches Gebaeude"):
                continue
            q = np.array([p for r in roofs for p in r]) - (R.ORIGIN_E, R.ORIGIN_N, lake_level)
            (x0, z0, _), (x1, z1, _) = q.min(0), q.max(0)
            if not R.in_world(0.5 * (x0 + x1), -0.5 * (z0 + z1)):
                continue
            if q[:, 2].min() - max(sample_h(x, -z) for x in np.linspace(x0, x1, 4) for z in np.linspace(z0, z1, 4)) > 1.0:
                continue        # no part of the roof is near the ground
            c.building()
            for add, some in ((c.roof, roofs), (c.wall, walls)):
                for ring in some:
                    p = [(e - R.ORIGIN_E, h - lake_level, R.ORIGIN_N - n) for e, n, h in ring[:-1]]
                    for i in range(1, len(p) - 1):
                        add(None, [*p[0], *p[i], *p[i + 1]])
            rings.append((roofs, walls))
    c._prepare()
    low = c._low_objects()
    for k in low:
        c.footprints[k] = footprints(*rings[k])[0]
    n = c.dig(rel, R.MIN_X, R.MIN_Z, step)
    print(f"[ground] {n} heightmap cells lowered that stuck out of roofs at ground level ({len(low)} buildings looked at)")


# ---- small geometry helpers ----

def _quad(out, a, b, c, d):
    out.extend((*a, *b, *c, *a, *c, *d))


def _parts(g, min_area=0.0):
    return [q for q in shapely.get_parts(g) if q.geom_type == "Polygon" and q.area > min_area] if g is not None else []


def _areal(g):
    """Overlays leave points and lines behind: only the areas count."""
    return g if g.geom_type in ("Polygon", "MultiPolygon") else MultiPolygon(_parts(g))


def _overlay(op, *gs):
    try:
        return _areal(op(*gs, grid_size=GRID))
    except shapely.errors.GEOSException:        # an outline that touches or crosses itself
        return _areal(op(*(shapely.buffer(g, 0) for g in gs), grid_size=GRID))


def _union(gs):
    gs = [g for g in gs if g is not None and not g.is_empty]
    return _overlay(shapely.union_all, gs) if gs else Polygon()


def _minus(a, b):
    return _overlay(shapely.difference, a, b)


def _and(a, b):
    return _overlay(shapely.intersection, a, b)


def _opened(g, r):
    """g without the parts narrower than 2 r."""
    return g.buffer(-r, join_style="mitre").buffer(r, join_style="mitre")


def _below(g, slope, limit):
    """The part of polygon g where a x + b z + c < limit."""
    if g.is_empty:
        return g
    a, b, c = slope
    x0, z0, x1, z1 = g.bounds
    d = [a * x + b * z + c for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
    if max(d) < limit:
        return g
    if min(d) >= limit:
        return Polygon()
    length = math.hypot(a, b)
    ux, uz = a / length, b / length
    mx, mz = 0.5 * (x0 + x1), 0.5 * (z0 + z1)
    far = (limit - (a * mx + b * mz + c)) / length      # from the middle to the line, along the slope
    size = 2.0 * (x1 - x0 + z1 - z0) + abs(far) + 1.0
    px, pz = mx + ux * far, mz + uz * far
    return _and(g, Polygon([(px - uz * size, pz + ux * size), (px + uz * size, pz - ux * size),
                            (px + uz * size - ux * size, pz - ux * size - uz * size), (px - uz * size - ux * size, pz + ux * size - uz * size)]))


def _nearer(area, a, b):
    """The part of `area` that lies nearer to body a than to body b."""
    near = area.buffer(3.0)
    pts, own = [], []
    for k, g in enumerate((a, b)):
        line = shapely.segmentize(shapely.intersection(g.boundary, near), 0.1)
        q = np.unique(np.round(shapely.get_coordinates(line), 2), axis=0)
        pts.append(q)
        own.append(np.full(len(q), k))
    if not len(pts[0]) or not len(pts[1]):
        return area if a.distance(area) < b.distance(area) else Polygon()
    # corners that both share are no help
    q = np.concatenate(pts)
    own = np.concatenate(own)
    _, inv, n = np.unique(q, axis=0, return_inverse=True, return_counts=True)
    q, own = q[n[inv.ravel()] == 1], own[n[inv.ravel()] == 1]
    if not (own == 0).any() or not (own == 1).any():
        return area if (own == 0).any() else Polygon()
    mid = q.mean(0)
    q -= mid
    cells = shapely.get_parts(shapely.voronoi_polygons(shapely.multipoints(q), extend_to=translate(near, -mid[0], -mid[1])))
    i, k = STRtree(cells).query(shapely.points(q), predicate="intersects")
    mine = np.zeros(len(cells), bool)
    mine[k[own[i] == 0]] = True
    return _and(translate(shapely.simplify(_union(list(cells[mine])), 0.05), mid[0], mid[1]), area)


def _triangles(poly):
    """A polygon as triangles (3 x 2 arrays). Long thin ones along an edge are avoided where a middle point can be used:
    the game looks up the house of a triangle at its centre, and beside an eave it finds none."""
    out = [shapely.get_coordinates(t)[:3] for t in shapely.get_parts(shapely.constrained_delaunay_triangles(poly)) if t.area > 1e-5]

    def thin(t):
        longest = max(math.dist(t[i], t[i - 1]) for i in range(3))
        return longest > 3.0 and abs((t[1, 0] - t[0, 0]) * (t[2, 1] - t[0, 1]) - (t[1, 1] - t[0, 1]) * (t[2, 0] - t[0, 0])) / longest < 0.8

    if poly.interiors or not any(thin(t) for t in out):
        return out
    q = shapely.get_coordinates(shapely.set_precision(poly.exterior, GRID))[:-1]
    m = np.array(poly.centroid.coords[0])
    fan = [np.array([a, b, m]) for a, b in zip(q, np.roll(q, -1, axis=0))]
    turn = [(b[0] - a[0]) * (m[1] - a[1]) - (b[1] - a[1]) * (m[0] - a[0]) for a, b, m in fan]
    # (only where every corner can be seen from the middle)
    return fan if min(turn) > 1e-3 or max(turn) < -1e-3 else out


def _grid(poly, step):
    """Points on a grid inside a polygon: (x, z)."""
    x0, z0, x1, z1 = poly.bounds
    x, z = np.meshgrid(np.arange(math.ceil(x0 / step) * step, x1, step), np.arange(math.ceil(z0 / step) * step, z1, step))
    m = shapely.contains_xy(poly, x.ravel(), z.ravel())
    return x.ravel()[m], z.ravel()[m]


class Surface:
    """Roof triangles of one object that lie in one plane and hang together. y = a x + b z + c."""

    def __init__(self, ids, tris, plane):
        self.ids, self.plane = ids, plane
        self.poly = _union(list(shapely.polygons(tris[:, :, [0, 2]])))
        self.box = self.poly.bounds
        self.left = self.poly       # without what went to the garden
        self.cut = []

    def height(self, x, z):
        return self.plane[0] * x + self.plane[1] * z + self.plane[2]

    def above(self, other):
        return tuple(p - q for p, q in zip(self.plane, other.plane))


class Wall:
    """Wall triangles of one object in one upright plane: point (u, y) = (x0 + dx u, y, z0 + dz u)."""

    def __init__(self, ids, tris, o, d):
        self.ids, self.o, self.d = ids, o, d
        self.uy = np.stack([(tris[:, :, 0] - o[0]) * d[0] + (tris[:, :, 2] - o[1]) * d[1], tris[:, :, 1]], axis=2)
        self.u = (self.uy[:, :, 0].min(), self.uy[:, :, 0].max())
        self.poly = None
        self.cut = []

    def outline(self):
        if self.poly is None:
            self.poly = _union(list(shapely.polygons(self.uy)))
        return self.poly


class Cuts:
    """Collects everything drawn of the buildings, in order; write() cuts it and fills the chunk buffers."""

    def __init__(self, sample_h, mesh_h, no_post=None):
        self.sample_h, self.mesh_h = sample_h, mesh_h       # ground: heightmap, and as the game draws it
        self.no_post = no_post      # area without posts (rail corridors)
        self.jobs = []              # what to write, in the order of the calls: (kind, buffer, ...)
        self.roofs, self.roof_of = [], []       # triangles (9 floats) and the number of their object
        self.walls, self.wall_of = [], []
        self.n = 0                  # objects so far
        self.lids = set()           # roof triangles of lids
        self.footprints = {}        # object -> collider footprints (none: a roof on posts)
        self.skirts = {}            # object -> [(x0, z0, x1, z1, bottom)]
        self.stats = {}

    def building(self):
        """The calls that follow belong to a new object."""
        self.n += 1

    def footprint(self, polygons):
        self.footprints[self.n - 1] = polygons

    def roof(self, out, tris, lid=False):
        """Roof triangles (flat list of floats) that go into the buffer `out`. lid: a deck with its own retaining skirt,
        about which is_garden() was asked before."""
        k = len(self.roofs)
        self.roofs.extend(tris[i:i + 9] for i in range(0, len(tris), 9))
        self.roof_of.extend([self.n - 1] * (len(self.roofs) - k))
        self.jobs.append(("roof", out, k, len(self.roofs)))
        if lid:
            self.lids.update(range(k, len(self.roofs)))

    def wall(self, out, tri):
        self.walls.append(tri)
        self.wall_of.append(self.n - 1)
        self.jobs.append(("wall", out, len(self.walls) - 1, len(self.walls)))

    def open_roof(self, out, plinth, tris, flat_y):
        """A roof without walls on posts. flat_y: height of a level one, which gets the thickness of a slab."""
        k = len(self.roofs)
        self.roof(out, tris)
        self.jobs.append(("open", out, plinth, self.n - 1, k, len(self.roofs), flat_y))

    def posts(self, plinth, parts):
        """Posts under these parts (outlines) of the building's roof, and under what else of it hangs in the air."""
        self.jobs.append(("posts", plinth, self.n - 1, parts))

    def skirt(self, plinth, a, b, bottom, centre):
        """Foundation under the wall triangle from a to b whose lowest point is `bottom`."""
        if self.n - 1 not in self.skirts:
            self.skirts[self.n - 1] = []
            self.jobs.append(("skirts", plinth, self.n - 1, centre))
        self.skirts[self.n - 1].append((a[0], a[2], b[0], b[2], bottom))

    # ---- what the buildings are ----

    def _prepare(self):
        self.R = np.array(self.roofs, dtype=float).reshape(-1, 3, 3)
        self.Ro = np.array(self.roof_of, dtype=int)
        self.W = np.array(self.walls, dtype=float).reshape(-1, 3, 3)
        self.Wo = np.array(self.wall_of, dtype=int)
        n = np.cross(self.R[:, 1] - self.R[:, 0], self.R[:, 2] - self.R[:, 0])
        self.R_up = n[:, 1] > 0
        self.R_area = np.abs(n[:, 1]) / 2
        with np.errstate(all="ignore"):
            a, b = -n[:, 0] / n[:, 1], -n[:, 2] / n[:, 1]
            self.R_plane = np.column_stack([a, b, self.R[:, 0, 1] - a * self.R[:, 0, 0] - b * self.R[:, 0, 2]])
        self.R_ok = self.R_area > 0.005     # (upright slivers have no height at a point)
        self.R_poly = shapely.polygons(self.R[:, :, [0, 2]])
        self.R_first = np.searchsorted(self.Ro, np.arange(self.n + 1))      # triangles are stored object by object
        self.W_first = np.searchsorted(self.Wo, np.arange(self.n + 1))
        self.R_buffer = np.zeros(len(self.R), dtype=np.int64)
        for job in self.jobs:
            if job[0] == "roof":
                self.R_buffer[job[2]:job[3]] = id(job[1])
        self.new_roof, self.new_wall = {}, {}       # triangle -> the triangles drawn instead of it
        self._body, self._surfaces, self._planes = {}, {}, {}

    def body(self, k):
        """Plan of object k: what its walls enclose and its own roof covers (an empty polygon for a roof on posts)."""
        if k not in self._body:
            g = Polygon()
            t = self.W[self.W_first[k]:self.W_first[k + 1]][:, :, [0, 2]]
            r = slice(self.R_first[k], self.R_first[k + 1])
            if len(t):
                e = np.round(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), 2)
                e = e[np.hypot(*(e[:, 1] - e[:, 0]).T) > 0.01]
                flip = (e[:, 0, 0] > e[:, 1, 0]) | ((e[:, 0, 0] == e[:, 1, 0]) & (e[:, 0, 1] > e[:, 1, 1]))
                e[flip] = e[flip][:, ::-1]
                e = np.unique(e.reshape(-1, 4), axis=0).reshape(-1, 2, 2)
                faces = _parts(shapely.polygonize([shapely.unary_union(shapely.linestrings(e))]), 0.02)
                roof = _union(list(self.R_poly[r][self.R_ok[r]])).buffer(0.02, join_style="mitre")
                g = _and(_union(faces), roof) if faces else g
                if g.area < 1.0:
                    g = _union(self.footprints.get(k, []))
            self._body[k] = _union(_parts(g, 0.02))
        return self._body[k]

    def surfaces(self, k):
        """The roof of object k as flat pieces."""
        if k not in self._surfaces:
            ids = np.arange(self.R_first[k], self.R_first[k + 1])
            ids = ids[self.R_ok[ids] & ~np.isin(ids, list(self.new_roof))]
            edges = {}
            for i in ids:
                q = [tuple(v) for v in np.round(self.R[i], 2)]
                for m in range(3):
                    edges.setdefault((min(q[m], q[m - 1]), max(q[m], q[m - 1])), []).append(i)
            links = {}
            for same in edges.values():
                for i in same:
                    links.setdefault(i, set()).update(same)
            seen, out = set(), []
            for i in sorted(ids, key=lambda i: -self.R_area[i]):    # the largest triangle gives the plane
                if i in seen:
                    continue
                a, b, c = self.R_plane[i]
                seen.add(i)
                group, todo = [i], [i]
                while todo:
                    for j in links.get(todo.pop(), ()):
                        if j in seen or self.R_buffer[j] != self.R_buffer[i] or self.R_up[j] != self.R_up[i]:
                            continue
                        if np.abs(a * self.R[j, :, 0] + b * self.R[j, :, 2] + c - self.R[j, :, 1]).max() < 0.005:
                            seen.add(j)
                            group.append(j)
                            todo.append(j)
                group.sort()
                out.append(Surface(group, self.R[group], (a, b, c)))
            self._surfaces[k] = out
        return self._surfaces[k]

    # ---- roofs at ground level ----

    def is_garden(self, outline, plane):
        """Does the ground win over this deck outside any walls? The lid of an underground garage is as high as the garden
        on top of it, but survey and terrain differ by some 20 cm, so that lawn and paving would show in patches."""
        up = self._above_ground(outline, plane)
        return len(up) >= 5 and bool((up < 0.05).mean() > 0.1 and np.median(up) < SUNK and np.percentile(up, 90) < PROUD)

    def _above_ground(self, outline, plane):
        """Heights of a roof above the drawn ground, every metre."""
        a, b, c = plane
        return np.array([a * x + b * z + c - self.mesh_h(x, z) for x, z in zip(*_grid(outline, 1.0))])

    def _low_objects(self):
        """Objects with walls and a level roof less than a metre above the ground."""
        level = np.nonzero(self.R_ok & (np.hypot(self.R_plane[:, 0], self.R_plane[:, 1]) < LEVEL))[0]
        mid = self.R[level].mean(1)
        low = [k for k, (x, _, z), y in zip(self.Ro[level].tolist(), mid.tolist(), self.R[level][:, :, 1].min(1).tolist()) if y - self.sample_h(x, z) < 1.0]
        return sorted(set(low))

    def _low_parts(self, k):
        """The level roof pieces of object k: (surface, part over its walls, [parts that reach out of them])."""
        walled = _union([self.body(k)] + list(self.footprints[k])).buffer(0.02, join_style="mitre")
        for s in self.surfaces(k):
            if math.hypot(*s.plane[:2]) < LEVEL:
                yield s, _and(s.poly, walled), [p for p in _parts(_minus(s.poly, walled), 4.0) if not p.buffer(-0.6).is_empty]    # (no eaves)

    def _gardens(self, s, inside, outside):
        """The parts outside the walls that are garden. Not where the roof over the walls lies as low: cut off there, it
        would leave its edge standing in the lawn."""
        if inside.area > 2.0:
            up = self._above_ground(inside, s.plane)
            if len(up) and np.median(up) < SUNK:
                return []
        return [p for p in outside if self.is_garden(p, s.plane)]

    def drop_gardens(self):
        n = 0
        for k in self._low_objects():
            for s, inside, outside in self._low_parts(k) if self.footprints.get(k) else ():
                gone = self._gardens(s, inside, outside) if s.ids[0] not in self.lids else []
                if gone:
                    s.cut += gone
                    s.left = _minus(s.poly, _union(gone))
                    n += len(gone)
        self.stats["decks left to the garden"] = n

    def dig(self, rel, x0, z0, step):
        """Lowers the ground cells that stick out of a roof; a slope the building is dug into stays. Returns their number."""
        n = 0
        for k in self._low_objects():
            for s, inside, outside in self._low_parts(k):
                a, b, c = s.plane
                garden = self._gardens(s, inside, outside)
                # (outside the walls the player walks there: only as deep as needed)
                for part, gap in [(inside, 0.3)] + [(p, 0.07) for p in outside if p not in garden]:
                    if part.is_empty:
                        continue
                    for x, z in zip(*_grid(translate(part, -x0, -z0), step)):
                        i, j = int(round(x / step)), int(round(z / step))
                        x, z = x + x0, z + z0
                        y = a * x + b * z + c
                        top = max([y] + [q.height(x, z) for q in self.surfaces(k) if q.poly.intersects(shapely.Point(x, z))])
                        if 0 <= j < rel.shape[0] and 0 <= i < rel.shape[1] and top < y + 0.3 and y - gap < rel[j, i] < y + DIG:
                            # (at lake level a cell would turn into water)
                            rel[j, i] = min(rel[j, i], max(y - gap, 0.3)) if rel[j, i] > 0.14 else y - gap
                            n += 1
        return n

    # ---- roofs ----

    def close_roofs(self):
        """{(object a, object b): [places where their roofs are close to each other]}. Doubled faces of one object go."""
        ok = np.nonzero(self.R_ok)[0]
        P = self.R_poly[ok]
        i, j = STRtree(P).query(P, predicate="intersects")
        m = i < j
        i, j = ok[i[m]], ok[j[m]]
        # height of the first above the second, over the middle of either
        c = self.R.mean(1)
        d = self.R_plane[i] - self.R_plane[j]
        gap = [np.abs(d[:, 0] * c[q, 0] + d[:, 1] * c[q, 2] + d[:, 2]) for q in (i, j)]
        same = self.Ro[i] == self.Ro[j]
        flush = same & (np.maximum(*gap) < FLUSH) & (np.hypot(d[:, 0], d[:, 1]) < 0.02)
        m = flush | ~same
        i, j, d, flush = i[m], j[m], d[m], flush[m]
        ov = shapely.intersection(self.R_poly[i], self.R_poly[j])
        m = shapely.area(ov) > 1e-3
        self._drop_doubles(i[m & flush], j[m & flush])
        m &= ~flush
        i, j, d, ov = i[m], j[m], d[m], ov[m]
        q, k = shapely.get_coordinates(ov, return_index=True)
        h = d[k, 0] * q[:, 0] + d[k, 1] * q[:, 1] + d[k, 2]
        lo, hi = np.full(len(i), np.inf), np.full(len(i), -np.inf)
        np.minimum.at(lo, k, h)
        np.maximum.at(hi, k, h)
        near = (lo < NEAR) & (hi > -NEAR)
        pairs = {}
        for a, b, g in zip(self.Ro[i[near]].tolist(), self.Ro[j[near]].tolist(), ov[near]):
            pairs.setdefault((a, b), []).append(g)      # (a < b: triangles are stored object by object)
        return pairs

    def _drop_doubles(self, i, j):
        """An object that brings the same roof face twice keeps the first one."""
        area = {}
        for a, b in sorted(zip(i.tolist(), j.tolist()), key=lambda p: (p[1], p[0])):
            if a not in self.new_roof:
                area.setdefault(b, []).append(a)
                g = _and(self.R_poly[b], _union(list(self.R_poly[area[b]])))
                if g.area > 0.98 * self.R_area[b]:
                    self.new_roof[b] = []

    def cut_roofs(self, pairs):
        """Each place of overlapping roofs goes to one object: the one whose body is there; outside both bodies the one
        whose body is nearer (the party line goes on straight through the eaves). The other roof is cut there, unless
        it lies clearly above."""
        n = 0
        for (a, b), gs in sorted(pairs.items()):
            n += self._cut_pair(a, b, _union(gs))
        self.stats["roof pairs cut"] = n

    def _cut_pair(self, a, b, over):
        """Objects a and b, `over` = where their roofs are close: cuts for the surfaces of both."""
        A, B = self.body(a), self.body(b)
        out = _minus(over, _union([A, B]))
        zones = {a: [_minus(A, B)], b: [_minus(B, A)]}
        eaves = {a: [], b: []}
        size = {k: max((s.poly.area for s in self.surfaces(k) if s.poly.intersects(over)), default=0.0) for k in (a, b)}
        big = a if size[a] >= size[b] else b
        for g in _parts(_opened(out, 0.005), 0.01):
            room = _minus(g.buffer(0.3, join_style="mitre"), _union([A, B]))
            if A.is_empty and B.is_empty:
                eaves[big].append(room)
            elif A.is_empty or B.is_empty:
                eaves[b if A.is_empty else a].append(room)
            elif not g.buffer(-WIDE).is_empty:
                eaves[big].append(room)
            else:
                near_a = _nearer(room, A, B)
                eaves[a].append(near_a)
                eaves[b].append(_minus(room, near_a))
        both = _and(A, B)
        if both.area > 0.01:        # bodies that overlap a little: only what is flush needs an owner
            zones[big].append(both)
        # One line between the two, straightened once, so that both sides are cut along the same edge
        ground = {k: _union(zones[k] + eaves[k]) for k in (a, b)}
        whole = _union([ground[a].buffer(0.01, join_style="mitre"), ground[b].buffer(0.01, join_style="mitre")])
        ground[a] = _opened(ground[a], 0.01).simplify(SMOOTH)
        ground[b] = _minus(whole, ground[a])
        n = 0
        for win, lose in ((a, b), (b, a)):
            body = _union(zones[win])
            zone = ground[win].buffer(-LAP, join_style="mitre")
            if zone.is_empty:
                continue
            for s in self.surfaces(lose):
                if s.poly.intersects(zone):
                    n += self._cut_surface(s, _and(s.poly, zone), body, both if big == win else None, self.surfaces(win))
        return n > 0

    def _cut_surface(self, s, room, body, both, others):
        """Surface s loses what it has in `room` (the neighbour's ground) near or under the neighbour's roofs."""
        if room.area < 0.005:
            return False
        body = body.buffer(SMOOTH, join_style="mitre")
        cut, clash = [], 0.0
        for w in others:
            g = _and(room, w.left)
            if g.area < 0.001:
                continue
            up = s.above(w)
            low = _below(g, up, NEAR)
            eave = _minus(low, body)
            under = _below(eave, up, -HIDDEN)       # an eave below the neighbour's eave: out of sight, may stay
            low = _minus(low, under)
            if both is not None:
                deep = _and(low, both)
                low = _minus(low, _minus(deep, _minus(_below(deep, up, FLUSH), _below(deep, up, -FLUSH))))
            clash += _minus(low, _below(low, up, -NEAR)).area
            # Where the roof rises out of the neighbour's roof into the open it stays down to the line where they meet
            for q in _parts(_minus(g, _below(g, up, -0.02)), 0.15):
                if _opened(_minus(q, _below(q, up, NEAR)), 0.15).area > 0.15:
                    low = _minus(low, q)
            cut.append(low)
        cut = _union(cut)
        if clash < 0.02 or cut.is_empty:
            return False
        # Crumbs left between the cut and the neighbour's edge go too
        crumbs = [q for q in _parts(_minus(room, cut)) if q.area < 0.5 or _opened(q, 0.1).is_empty]
        s.cut += [cut] + crumbs
        return True

    def _redraw(self, s):
        """New triangles where a surface has lost something. The others stay as they are."""
        cut = _union(s.cut)
        ids = np.array(s.ids)
        polys = self.R_poly[ids]
        # Crumbs along the cut go too, unless they cover the own house
        rest = _parts(_opened(_minus(s.poly, cut), 0.004), 0.01)
        if len(rest) > 1:
            home = self.body(self.Ro[ids[0]])
            crumbs = [p for p in rest if p.area < 0.4 and p.distance(cut) < 0.02 and p.intersection(home).area < 0.5 * p.area]
            cut = _union([cut] + [p.buffer(0.005, join_style="mitre") for p in crumbs])
        hit = shapely.area(shapely.intersection(polys, cut)) > 0.002
        if not hit.any():
            return
        ids = ids[hit]
        rest = _union(_parts(_opened(_minus(_union(list(polys[hit])), cut), 0.004), 0.01))
        a, b, c = s.plane
        corner = {(round(p[0], 3), round(p[2], 3)): p for t in self.R[ids] for p in t}
        tris = []
        for q in [t for p in _parts(rest) for t in _triangles(p)]:
            up = (q[1, 0] - q[0, 0]) * (q[2, 1] - q[0, 1]) - (q[1, 1] - q[0, 1]) * (q[2, 0] - q[0, 0]) < 0
            if up != self.R_up[ids[0]]:
                q = q[::-1]
            tris.append([float(v) for x, z in q for v in corner.get((round(x, 3), round(z, 3)), (x, a * x + b * z + c, z))])
        for i in ids:
            self.new_roof[i] = []
        self.new_roof[ids[0]] = tris

    # ---- walls ----

    def wall_planes(self, k):
        if k not in self._planes:
            ids = np.arange(self.W_first[k], self.W_first[k + 1])
            t = self.W[ids]
            e = np.roll(t, -1, axis=1)[:, :, [0, 2]] - t[:, :, [0, 2]]
            length = np.hypot(e[:, :, 0], e[:, :, 1])
            m = length.argmax(1)
            row = np.arange(len(t))
            length, d, o = length[row, m], e[row, m], t[row, m][:, [0, 2]]
            out = []
            left = length > 0.02
            while left.any():
                i = int(np.argmax(np.where(left, length, 0.0)))
                dx, dz = d[i] / length[i]
                off = np.abs((t[:, :, 0] - o[i, 0]) * dz - (t[:, :, 2] - o[i, 1]) * dx).max(1)
                same = left & (off < 0.003)
                same[i] = True
                left &= ~same
                if off[i] < 0.02:       # (a leaning wall has no neighbour in its plane)
                    out.append(Wall(ids[same], t[same], (o[i, 0], o[i, 1]), (dx, dz)))
            self._planes[k] = out
        return self._planes[k]

    def _behind(self, k, w, reach):
        """Where the body of object k, under its own roof, stands `reach` metres to one side of its wall w: area in (u, y)."""
        (x0, z0), (dx, dz) = w.o, w.d
        ox, oz = x0 + dz * reach, z0 - dx * reach
        line = shapely.LineString([(ox + dx * (w.u[0] - 0.5), oz + dz * (w.u[0] - 0.5)), (ox + dx * (w.u[1] + 0.5), oz + dz * (w.u[1] + 0.5))])
        inside = line.intersection(self.body(k))
        if inside.length < 0.02:
            return Polygon()
        bx0, bz0, bx1, bz1 = inside.bounds
        low = float(w.uy[:, :, 1].min()) - 1.0
        out = []
        for s in self.surfaces(k):
            if s.box[0] > bx1 or s.box[2] < bx0 or s.box[1] > bz1 or s.box[3] < bz0:
                continue
            for g in shapely.get_parts(inside.intersection(s.poly)):
                if g.geom_type != "LineString" or g.length < 0.005:
                    continue
                q = [((x - ox) * dx + (z - oz) * dz) for x, z in (g.coords[0], g.coords[-1])]
                top = [max(low, s.height(x0 + dx * u, z0 + dz * u)) for u in q]     # (at the wall itself)
                if max(top) > low:
                    out.append(Polygon([(q[0], low), (q[1], low), (q[1], top[1]), (q[0], top[0])]))
        return _union([g.buffer(0.002, join_style="mitre") for g in out])

    def _solid(self, k, w):
        """[(on this side of wall w: the body of object k, the same without skins thinner than 20 cm)] for both sides. (The
        survey gives some houses a skin of the neighbour's taller wall.)"""
        out = []
        for side in (1, -1):
            near = self._behind(k, w, side * 0.05)
            out.append((near, _and(near, self._behind(k, w, side * 0.2)) if not near.is_empty else near))
        return out

    def cut_walls(self):
        """The survey gives a party wall to both houses, also where it stands free. Each free piece stays with the house
        whose body is right behind it. Between two bodies both copies stay: one house can turn see-through in the game."""
        n = 0
        ks = sorted(k for k, fps in self.footprints.items() if fps)
        fp = np.array([shapely.multipolygons(self.footprints[k]) for k in ks], dtype=object)
        i, j = STRtree(fp).query(fp, predicate="dwithin", distance=0.5) if len(fp) else ((), ())
        for a, b in sorted((ks[p], ks[q]) for p, q in zip(i, j) if p < q):
            n += self._cut_shared(a, b)
        for k in list(self._planes):
            for w in self._planes[k]:
                if w.cut:
                    self._rebuild(w)
        self.stats["wall pairs cut"] = n

    def _cut_shared(self, a, b):
        n = 0
        for v in self.wall_planes(a):
            for w in self.wall_planes(b):
                (x0, z0), (dx, dz) = v.o, v.d
                turn = w.d[0] * dz - w.d[1] * dx
                if abs(turn) > 0.01:
                    continue
                ends = [(w.o[0] + w.d[0] * u, w.o[1] + w.d[1] * u) for u in w.u]
                off = [(x - x0) * dz - (z - z0) * dx for x, z in ends]
                us = [(x - x0) * dx + (z - z0) * dz for x, z in ends]
                if min(max(us), v.u[1]) - max(min(us), v.u[0]) < 0.05 or max(abs(off[0] + (off[1] - off[0]) * t) for t in (0, 0.5, 1)) > 0.2:
                    continue
                way = 1.0 if us[1] > us[0] else -1.0
                shift = us[0] - way * w.u[0]
                to_v, to_w = (way, 0, 0, 1, shift, 0), (way, 0, 0, 1, -way * shift, 0)
                both = _and(v.outline(), affine_transform(w.outline(), to_v))
                if both.area < 0.05:
                    continue
                # the planes may cross at a tiny angle: only where they are flush
                u0, y0, u1, y1 = both.bounds
                gap = [abs(off[0] + (off[1] - off[0]) * (u - us[0]) / (us[1] - us[0])) for u in (u0, u1)]
                if min(gap) > FLUSH + 0.01 or max(gap) > 2 * FLUSH:
                    continue
                va, vb = self._solid(a, v)
                wa, wb = [[affine_transform(g, to_v) for g in q] for q in self._solid(b, w)[::int(way)]]
                mine, theirs = _union([va[1], vb[1]]), _union([wa[1], wb[1]])
                free = _minus(both, _union([_and(va[1], wb[1]), _and(vb[1], wa[1])]))
                if free.area < 0.05:
                    continue
                party = _union([_and(va[0], wb[0]), _and(vb[0], wa[0])])
                doubt = _minus(free, _minus(_union([mine, theirs]), _and(mine, theirs)))
                v_loses, w_loses = _and(free, _minus(theirs, mine.buffer(LAP))), _and(free, _minus(mine, theirs.buffer(LAP)))
                if v.outline().area < w.outline().area:
                    v_loses = _union([v_loses, doubt])
                else:
                    w_loses = _union([w_loses, doubt])
                v_loses, w_loses = ([g for g in _parts(_opened(g, 0.02), 0.03) if g.bounds[2] - g.bounds[0] > STRIP or g.intersection(party).area < 0.5 * g.area]
                                    for g in (v_loses, w_loses))
                # A strip at a corner looks better in the colour of the long wall it ends
                v_strips, w_strips = ([g for g in q if g.bounds[2] - g.bounds[0] < STRIP] for q in (v_loses, w_loses))
                if v.outline().area > w.outline().area:
                    v_loses, w_loses = [g for g in v_loses if g not in v_strips], w_loses + v_strips
                else:
                    v_loses, w_loses = v_loses + w_strips, [g for g in w_loses if g not in w_strips]
                v_loses, w_loses = _union(v_loses), _union(w_loses)
                if not v_loses.is_empty:
                    v.cut.append(v_loses)
                if not w_loses.is_empty:
                    w.cut.append(affine_transform(w_loses, to_w))
                n += not (v_loses.is_empty and w_loses.is_empty)
        return n > 0

    def _rebuild(self, w):
        """New triangles where a wall has lost something."""
        cut = _union(w.cut)
        polys = shapely.polygons(w.uy)
        hit = np.nonzero(shapely.area(shapely.intersection(polys, cut)) > 0.002)[0]
        if not len(hit):
            return
        rest = _union(_parts(_opened(_minus(_union(list(polys[hit])), cut), 0.004), 0.005))
        tris = self.W[w.ids[hit]]
        corner = {(round(u, 3), round(y, 3)): p for t, q in zip(tris, w.uy[hit]) for p, (u, y) in zip(t, q)}
        big = np.argmax(shapely.area(polys[hit]))
        n = np.cross(tris[big, 1] - tris[big, 0], tris[big, 2] - tris[big, 0])
        front = n[0] * w.d[1] - n[2] * w.d[0]
        out = []
        for t in shapely.get_parts(shapely.constrained_delaunay_triangles(rest)):
            q = shapely.get_coordinates(t)[:3]
            if t.area < 1e-5:
                continue
            p = [corner.get((round(u, 3), round(y, 3)), (w.o[0] + w.d[0] * u, y, w.o[1] + w.d[1] * u)) for u, y in q]
            m = np.cross(np.subtract(p[1], p[0]), np.subtract(p[2], p[0]))
            if (m[0] * w.d[1] - m[2] * w.d[0]) * front < 0:
                p = p[::-1]
            out.append([float(c) for r in p for c in r])
        for i in w.ids[hit]:
            self.new_wall[i] = []
        self.new_wall[w.ids[hit[0]]] = out

    # ---- posts ----

    def _open_outline(self, job):
        """What is left of an open roof, in plan."""
        polys = []
        for k in range(job[4], job[5]):
            new = self.new_roof.get(k)
            polys += [self.R_poly[k]] if new is None else [Polygon(zip(t[0::3], t[2::3])) for t in new]
        return _union(polys).buffer(0.05, join_style="mitre").buffer(-0.05, join_style="mitre")

    @staticmethod
    def _spots(outline):
        """Places for slender posts along the edge of a roof."""
        out = []
        for ring in [p.exterior for p in _parts(outline.buffer(-0.45, join_style="mitre"), 1.0)] or [p.exterior for p in _parts(outline)]:
            ring = ring.simplify(0.8)
            if ring.length < 4.0:
                continue
            q = list(ring.coords)
            for a, b in zip(q[:-1], q[1:]):
                n = max(1, int(math.ceil(math.dist(a, b) / 6.5)))
                out += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(n)]
        return out

    @staticmethod
    def _sheets(own, T):
        """Number of the roof sheet each triangle belongs to: triangles of one object, joined at their corners."""
        _, corner = np.unique(np.column_stack([np.repeat(own, 3), np.round(T.reshape(-1, 3) * 100)]).astype(np.int64), axis=0, return_inverse=True)
        a, b, c = corner.reshape(-1, 3).T
        links = coo_matrix((np.ones(2 * len(a), bool), (np.concatenate([a, a]), np.concatenate([b, c]))), shape=(corner.max() + 1,) * 2)
        return connected_components(links, directed=False)[1][a]

    def _hanging(self, own, sheet, plan, lid, houses):
        """Object with walls -> outlines of its roof sheets that touch no building: often a carport or a roofed way that
        the cadastral survey does not know as a shelter."""
        held = np.zeros(sheet.max() + 1, bool)
        held[sheet[lid]] = True         # (a lid stands on its own skirt)
        held[sheet[houses.query(plan, predicate="dwithin", distance=0.4)[0]]] = True
        size = np.bincount(sheet, shapely.area(plan))
        polys, found = {}, {}
        for i in np.flatnonzero(~held[sheet] & (size[sheet] > 6.0)).tolist():
            polys.setdefault((int(own[i]), int(sheet[i])), []).append(plan[i])
        for (k, _), g in polys.items():
            if self.footprints.get(k):
                found.setdefault(k, []).append(_union(g))
        return found

    @staticmethod
    def _tall_posts(part, sheet, plan, houses):
        """How far (m) from the walls posts higher than POST_TALL start under this part of a roof. sheet, plan: the roof
        triangles of its object. What counts is all of the roof between the walls, not only the part that was asked for."""
        roof = _union(list(plan[np.isin(sheet, sheet[shapely.intersects(plan, part.buffer(-0.1))])]))
        near = houses.geometries[houses.query(part.buffer(20.0), predicate="intersects")]
        roof = _union([g for g in _parts(_minus(roof, _union(list(near)))) if g.intersects(part)] + [part])
        side = roof.boundary.intersection(_union([g.buffer(2.0) for g in near])).length     # (a shelter starts 1 m outside the walls)
        return math.inf if side * CARRY >= roof.area else 3.0 if side > 1.0 else 0.0

    def place_posts(self):
        """Job number -> [(x, z, foot, top)]: posts reach up to the lowest roof of their own building above them."""
        # every roof as it is drawn now
        tris = [(self.Ro[k], k in self.lids, t) for k in range(len(self.roofs)) for t in self.new_roof.get(k, (self.roofs[k],))]
        own = np.array([k for k, _, _ in tris], dtype=int)
        lid = np.array([on for _, on, _ in tris], dtype=bool)
        T = np.array([t for _, _, t in tris], dtype=float).reshape(-1, 3, 3)
        n = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
        flat = np.abs(n[:, 1]) > 0.004
        own, lid, T, n = own[flat], lid[flat], T[flat], n[flat]
        plan = shapely.polygons(T[:, :, [0, 2]])
        ks = [k for k, fps in self.footprints.items() if fps]
        houses = STRtree(np.array([shapely.multipolygons(self.footprints[k]) for k in ks], dtype=object))
        sheet = self._sheets(own, T) if len(T) else own
        hanging = self._hanging(own, sheet, plan, lid, houses) if ks and len(T) else {}
        want = []       # (job, object, x, z, over rails, height of a slab or None, part of a walled building's roof or None)
        for m, job in enumerate(self.jobs):
            if job[0] == "open":
                parts, slab = _parts(self._open_outline(job), 2.0), job[6]
            elif job[0] == "posts":
                # one roof is often split into several levels: one outline, one row of posts
                parts = [p.buffer(0.15, join_style="mitre") for p in job[3] + hanging.get(job[2], [])]
                parts, slab = _parts(_union(parts).buffer(-0.15, join_style="mitre"), 6.0), None
            else:
                continue
            for part in parts:
                rail = self.no_post is not None and part.intersects(self.no_post)
                spots = self._spots(part)
                if rail and all(self.no_post.intersects(shapely.Point(q)) for q in spots):
                    # a platform roof that ends over the tracks on both sides: posts in the middle of the platform
                    spots = [q for p in _parts(_minus(part, self.no_post), 2.0) for q in self._spots(p)]
                k = job[3] if job[0] == "open" else job[2]
                want += [(m, k, x, z, rail, slab, part if job[0] == "posts" else None) for x, z in spots]
        out = {}
        if not want:
            return out
        pts = shapely.points([w[2:4] for w in want])
        banned = shapely.intersects(self.no_post, pts) if self.no_post is not None else np.zeros(len(pts), bool)
        a, b = -n[:, 0] / n[:, 1], -n[:, 2] / n[:, 1]
        c = T[:, 0, 1] - a * T[:, 0, 0] - b * T[:, 0, 2]
        i, j = STRtree(plan).query(pts, predicate="intersects")
        over = {}
        for p, t in zip(i.tolist(), j.tolist()):
            x, z = want[p][2:4]
            lean = 0.12 * (abs(a[t]) + abs(b[t]))
            over.setdefault(p, []).append((a[t] * x + b[t] * z + c[t] - lean, own[t]))
        i, j = houses.query(pts, predicate="dwithin", distance=WALL_GAP + 0.3) if ks else ((), ())
        walls = {}
        for p, q in zip(i, j):
            walls.setdefault(int(p), []).append(ks[q])
        first = {}      # part -> _tall_posts()
        for p, (job, k, x, z, rail, slab, part) in enumerate(want):
            if banned[p] or any(self.body(q).distance(pts[p]) < (0.12 if rail else WALL_GAP) for q in {k, *walls.get(p, ())}):
                continue
            ground, mesh = self.sample_h(x, z), self.mesh_h(x, z)
            # (a roof without walls may come down low on one side)
            high = [y for y, o in over.get(p, ()) if o == k and y - ground > (0.9 if part is None else 1.8)]
            if not high:
                continue
            top = min(high) - 0.03 if slab is None else slab - 0.26
            if top - ground > POST_TALL and part is not None and not rail:
                if id(part) not in first:
                    mine = slice(*np.searchsorted(own, (k, k + 1)))
                    first[id(part)] = self._tall_posts(part, sheet[mine], plan[mine], houses)
                if self.body(k).distance(pts[p]) < first[id(part)]:
                    continue
            if any((min(ground, mesh) + 0.3 if o != k else top - 1.0) < y < top - 0.1 for y, o in over[p]):
                continue        # it would go through another roof
            deck = max([y for y, o in over[p] if o == k and y > min(ground, mesh) and y < top - 1.0], default=None)
            row = out.setdefault(job, [])
            if any(math.hypot(x - q[0], z - q[1]) < POST_GAP for q in row):
                continue
            row.append((x, z, min(ground, mesh) - 0.4 if deck is None else deck - 0.05, top))
        return out

    # ---- foundations ----

    def _skirts(self, k, centre):
        """Foundation skirts of object k: one per stretch of wall foot, 5 cm behind the wall. The survey's wall triangles
        each bring their own, so the same stretch comes up to four times."""
        rows = {}
        for x0, z0, x1, z1, bottom in self.skirts[k]:
            x0, z0, x1, z1 = x0 - centre[0], z0 - centre[1], x1 - centre[0], z1 - centre[1]
            length = math.hypot(x1 - x0, z1 - z0)
            dx, dz = (x1 - x0) / length, (z1 - z0) / length
            off = x0 * dz - z0 * dx
            row = rows.setdefault((round(math.atan2(dz, dx), 3), round(off, 2), round(bottom, 2)), (dx, dz, off, bottom, []))
            u = x0 * row[0] + z0 * row[1]
            row[4].append((u, u + length))
        out = []
        for dx, dz, off, bottom, spans in rows.values():
            spans.sort()
            u0, u1 = spans[0]
            for v0, v1 in spans[1:] + [(math.inf, 0.0)]:
                if v0 <= u1 + 0.02:
                    u1 = max(u1, v1)
                else:
                    out.append((dx, dz, off, bottom, u0, u1))
                    u0, u1 = v0, v1
        # behind = the side with the building; between two rooms, the side of its middle
        dx, dz, off, bottom, u0, u1 = np.array(out).T
        um = 0.5 * (u0 + u1)
        mx, mz = dx * um + dz * off, dz * um - dx * off
        house = shapely.multipolygons(self.footprints[k]) if self.footprints.get(k) else Polygon()
        left, right = (shapely.contains_xy(house, mx + centre[0] + s * dz * 0.25, mz + centre[1] - s * dx * 0.25) for s in (1, -1))
        s = np.where(left != right, np.where(left, 1, -1), np.where(mx * dz - mz * dx >= 0, -1, 1))
        o = off + s * 0.05
        (ax, az), (bx, bz) = ((centre[0] + dx * u + dz * o, centre[1] + dz * u - dx * o) for u in (u0, u1))
        lo, hi = bottom - 2.6, bottom + 0.04
        return np.stack([ax, lo, az, bx, lo, bz, bx, hi, bz, ax, lo, az, bx, hi, bz, ax, hi, az], axis=1).ravel().tolist()

    # ---- writing ----

    def drawn_walls(self, k):
        """The wall triangles of object k as they are drawn (after write())."""
        t = [t for i in range(self.W_first[k], self.W_first[k + 1]) for t in self.new_wall.get(i, (self.walls[i],))]
        return np.array(t, dtype=float).reshape(-1, 3, 3)

    def write(self):
        self._prepare()
        if not NO_CUTS:
            pairs = self.close_roofs()
            self.drop_gardens()
            self.cut_roofs(pairs)
            for s in [s for k in self._surfaces for s in self._surfaces[k] if s.cut]:
                self._redraw(s)
            self.cut_walls()
        posts = self.place_posts()
        for n, job in enumerate(self.jobs):
            kind, out = job[:2]
            if kind == "roof":
                for k in range(job[2], job[3]):
                    for t in self.new_roof.get(k, (self.roofs[k],)):
                        out.extend(t)
            elif kind == "wall":
                for t in self.new_wall.get(job[2], (self.walls[job[2]],)):
                    out.extend(t)
            elif kind == "skirts":
                out.extend(self._skirts(job[2], job[3]))
            if kind == "open":
                if job[6] is not None:
                    self._slab(out, self._open_outline(job), job[6])
                out = job[2]
            for x, z, foot, top in posts.get(n, ()):
                h = 0.12
                c = [(x - h, z - h), (x + h, z - h), (x + h, z + h), (x - h, z + h)]
                for (x0, z0), (x1, z1) in zip(c, c[1:] + c[:1]):
                    _quad(out, (x0, foot, z0), (x1, foot, z1), (x1, top, z1), (x0, top, z0))
        print(f"[cuts] {self.n} buildings: roofs cut between {self.stats.get('roof pairs cut', 0)} pairs, walls between {self.stats.get('wall pairs cut', 0)}, "
              f"{self.stats.get('decks left to the garden', 0)} decks at ground level left to the terrain; {sum(map(len, posts.values()))} posts")

    @staticmethod
    def _slab(out, outline, y):
        """Rim and underside, so that a level open roof reads as a slab, not as a sheet of paper."""
        for p in _parts(outline, 2.0):
            for ring in [p.exterior] + list(p.interiors):
                q = list(ring.coords)
                for a, b in zip(q[:-1], q[1:]):
                    _quad(out, (a[0], y - 0.28, a[1]), (b[0], y - 0.28, b[1]), (b[0], y, b[1]), (a[0], y, a[1]))
            for t in shapely.get_parts(shapely.constrained_delaunay_triangles(p)):
                for x, z in t.exterior.coords[:3]:
                    out.extend((x, y - 0.28, z))
