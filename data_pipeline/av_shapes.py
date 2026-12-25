"""
Shapes for the surveyed single objects (AV ms:SOSF) that build_av_structures.py bakes: outlines with their
holes, and walls with a visible thickness and a top that is level across it.

`ground(x, z)` is always the ground as the game DRAWS it (8 m triangles), so nothing sinks into it.
"""
import math

import numpy as np
import shapely
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient

import region as R

GML = "{http://www.opengis.net/gml}"

MIN_WALL = 0.12     # a surveyed wall thinner than this is widened to it (m)
LEVEL_ACROSS = 1.5  # a wall top is level across its thickness up to this width (m)
PROFILE_STEP = 1.0  # spacing of the ground samples along a wall (m)
PROFILE_TOL = 0.05  # the top of a wall on a slope follows the ground this closely (m)


def rings(elem, to_local):
    """[(outer ring, [hole rings])] of a feature, in local metres."""
    def ring(el):
        nums = [float(v) for pl in el.iter(GML + "posList") if pl.text for v in pl.text.split()]
        return [to_local(nums[k], nums[k + 1]) for k in range(0, len(nums) - 1, 2)]

    out = []
    for el in elem.iter():
        ext = el.find(GML + "exterior")
        pts = ring(ext) if ext is not None else []
        if len(pts) >= 3:
            out.append((pts, [h for h in map(ring, el.findall(GML + "interior")) if len(h) >= 4]))
    return out


def polygon_parts(geom):
    return [g for g in getattr(geom, "geoms", [geom]) if g.geom_type == "Polygon" and not g.is_empty]


def largest(geom):
    return max(polygon_parts(geom), key=lambda g: g.area, default=None)


def grid_in(pg, step):
    """Points about `step` apart inside a polygon (none if it is too thin for the grid)."""
    x0, z0, x1, z1 = pg.bounds
    xs = np.linspace(x0, x1, max(2, int((x1 - x0) / step) + 2))[1:-1]
    zs = np.linspace(z0, z1, max(2, int((z1 - z0) / step) + 2))[1:-1]
    gx, gz = (a.ravel() for a in np.meshgrid(xs, zs))
    k = shapely.contains_xy(pg, gx, gz)
    return np.column_stack([gx[k], gz[k]])


def along(coords, step):
    """Points on a closed ring, every corner included."""
    c = np.asarray(coords)
    return np.concatenate([a + (b - a) * np.arange(n)[:, None] / n for a, b in zip(c[:-1], c[1:])
                           for n in [max(1, math.ceil(math.hypot(*(b - a)) / step))]])


def ground_range(pg, ground, step=1.0):
    """Lowest and highest drawn ground under an outline."""
    pts = np.vstack([along(r.coords, step) for r in [pg.exterior, *pg.interiors]] + [grid_in(pg, step)])
    hs = [ground(x, z) for x, z in pts]
    return min(hs), max(hs)


# ---------------------------------------------------------------------------------------------- walls

def _thinner_than(pg, t):
    """The parts of an outline where its two sides are closer than t."""
    return pg.difference(pg.buffer(-t / 2, join_style=2).buffer(t / 2 + 0.002, join_style=2))


def wall_outline(pg):
    """
    A wall outline with few points and never thinner than about MIN_WALL. The tolerance goes with the
    wall's own width: a fixed one as wide as the wall folds its two sides into one sheet.
    """
    grown = [pg]
    for part in polygon_parts(_thinner_than(pg, MIN_WALL)):
        if part.length > 0.3:
            grown.append(part.buffer(max(0.0, MIN_WALL / 2 - part.area / part.length), join_style=2))
    if len(grown) > 1:
        pg = largest(shapely.union_all(grown))
    tol = min(0.38, max(0.04, 0.5 * pg.area / pg.length))
    for _ in range(4):
        simp = pg.simplify(tol)
        if simp.geom_type == "Polygon" and simp.is_valid and _thinner_than(simp, 0.75 * MIN_WALL).area < 0.004:
            return simp
        tol /= 2
    return pg


def _across(p, n, a, b):
    """Distance from each point p along its direction n to the first of the edges a-b."""
    d = b - a
    w = a[None] - p[:, None]
    with np.errstate(divide="ignore", invalid="ignore"):
        den = n[:, None, 0] * d[None, :, 1] - n[:, None, 1] * d[None, :, 0]
        t = (w[..., 0] * d[None, :, 1] - w[..., 1] * d[None, :, 0]) / den
        s = (w[..., 0] * n[:, None, 1] - w[..., 1] * n[:, None, 0]) / den
        t[~((np.abs(den) > 1e-9) & (t > 1e-3) & (s > -1e-6) & (s < 1 + 1e-6))] = np.inf
    return t.min(axis=1)


def _keep(h, tol):
    """Indices of a height profile to keep so that straight pieces stay within tol of it."""
    keep, todo = {0, len(h) - 1}, [(0, len(h) - 1)]
    while todo:
        i, j = todo.pop()
        if j - i < 2:
            continue
        off = np.abs(h[i:j + 1] - np.linspace(h[i], h[j], j - i + 1))
        k = i + int(off.argmax())
        if off[k - i] > tol:
            keep.add(k)
            todo += [(i, k), (k, j)]
    return sorted(keep)


def _sloping_rings(pg, ground):
    """
    Rings [(x, z, highest ground across the wall, own ground)] with a point wherever the ground bends.
    Both sides of a wall get the higher ground of the two, so its top is level across: a top that takes
    each side's own height has steep triangles lying in the plane of a side.
    """
    rs = [np.asarray(r.coords) for r in [pg.exterior, *pg.interiors]]
    a, b = np.vstack([r[:-1] for r in rs]), np.vstack([r[1:] for r in rs])
    out = []
    for r in rs:
        d = np.diff(r, axis=0)
        d /= np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)[:, None]
        inward = np.column_stack([d[:, 1], -d[:, 0]])  # the solid lies to the right (orient sign -1)
        corner = inward + np.roll(inward, 1, axis=0)
        corner /= np.maximum(np.hypot(corner[:, 0], corner[:, 1]), 1e-6)[:, None]
        pts, dirs, first = [], [], [0]
        for i in range(len(d)):
            n = max(1, math.ceil(math.hypot(*(r[i + 1] - r[i])) / PROFILE_STEP))
            pts.append(r[i] + (r[i + 1] - r[i]) * np.arange(n)[:, None] / n)
            dirs.append(np.vstack([corner[i:i + 1], np.repeat(inward[i:i + 1], n - 1, axis=0)]))
            first.append(first[-1] + n)
        p, n = np.vstack(pts), np.vstack(dirs)
        t = np.minimum(_across(p, n, a, b), LEVEL_ACROSS)
        own = np.array([ground(x, z) for x, z in p])
        far, mid = p + n * t[:, None], p + n * t[:, None] / 2
        top = np.max([own, [ground(x, z) for x, z in far], [ground(x, z) for x, z in mid]], axis=0)
        ring = []
        for i in range(len(d)):
            k = np.arange(first[i], first[i + 1] + 1) % len(p)
            ring += [(p[j][0], p[j][1], top[j], own[j]) for j in k[_keep(top[k], PROFILE_TOL)[:-1]]]
        out.append(ring)
    return out


def _mesh(sides, caps, ring_list):
    """Side faces and top of a wall from its rings of (x, z, top, bottom)."""
    top_at = {}
    for ring in ring_list:
        for (x0, z0, t0, b0), (x1, z1, t1, b1) in zip(ring, ring[1:] + ring[:1]):
            sides.extend([x0, b0, z0, x1, b1, z1, x1, t1, z1, x0, b0, z0, x1, t1, z1, x0, t0, z0])
            top_at[x0, z0] = t0
    plan = Polygon([p[:2] for p in ring_list[0]], [[p[:2] for p in r] for r in ring_list[1:]])
    if not plan.is_valid:
        return False
    # Delaunay triangles join the two sides of a wall instead of three points of one side
    for tri in shapely.constrained_delaunay_triangles(plan).geoms:
        for x, z in orient(tri, -1.0).exterior.coords[:3]:  # clockwise in (x, z) = facing up
            caps.extend([x, top_at[x, z], z])
    return True


def _slope_top(h):
    """Top of a wall over ground h, kept above the lake surface unless the land is lower than the lake."""
    return h + 0.65 if h <= R.LAKE_FLOOR else max(0.45, h + 0.65)


def add_wall(sides, caps, pg, ground):
    """
    Adds a surveyed wall (Polygon, holes stay open). On even ground the top is one level; on a slope it
    follows the drawn ground, level across the wall.
    """
    pg = orient(pg, -1.0)
    lo, hi = ground_range(pg, ground)
    if hi - lo <= 0.85:
        top, bottom = hi + (0.52 if hi - lo >= 0.38 else 0.88), lo - 0.65
        ring_list = [[(x, z, top, bottom) for x, z in r.coords[:-1]] for r in [pg.exterior, *pg.interiors]]
    else:
        ring_list = [[(x, z, _slope_top(h), own - 0.75) for x, z, h, own in r] for r in _sloping_rings(pg, ground)]
    n_s, n_c = len(sides), len(caps)
    if not _mesh(sides, caps, ring_list):
        del sides[n_s:], caps[n_c:]
        return False
    # A broad wall top can cut through a bump in its middle: lift it over that
    lift = 0.0
    if hi - lo > 0.85 and not pg.buffer(-0.75).is_empty:
        tris = np.array(caps[n_c:]).reshape(-1, 3, 3)
        for x, z in grid_in(pg, 1.0):
            lift = max(lift, ground(x, z) + 0.1 - _height_on(tris, x, z))
        for buf, start in ((sides, n_s), (caps, n_c)):
            for i in range(start, len(buf), 18 if buf is sides else 3):
                for k in ((7, 13, 16) if buf is sides else (1,)):
                    buf[i + k] += lift
    return True


def _height_on(tris, x, z):
    a, b, c = tris[:, 0], tris[:, 1], tris[:, 2]
    d = (b[:, 2] - c[:, 2]) * (a[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (a[:, 2] - c[:, 2])
    u = ((b[:, 2] - c[:, 2]) * (x - c[:, 0]) + (c[:, 0] - b[:, 0]) * (z - c[:, 2])) / d
    v = ((c[:, 2] - a[:, 2]) * (x - c[:, 0]) + (a[:, 0] - c[:, 0]) * (z - c[:, 2])) / d
    k = int(np.argmin(np.maximum(np.maximum(-u, -v), u + v - 1)))
    return float(u[k] * a[k, 1] + v[k] * b[k, 1] + (1 - u[k] - v[k]) * c[k, 1])
