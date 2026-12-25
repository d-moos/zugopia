"""Cuts lines and outlines at the map box: no ground is drawn outside it, so nothing may run on past its edge."""
from shapely.geometry import box

import region as R

BOX = box(R.MIN_X, R.MIN_Z, R.MAX_X, R.MAX_Z)


def clip_line(pts):
    """The pieces of a polyline [(x, z)] or [(x, y, z)] inside the map box, heights interpolated at the cut."""
    out, piece = [], []
    for a, b in zip(pts, pts[1:]):
        t0, t1 = 0.0, 1.0
        for k, lo, hi in ((0, R.MIN_X, R.MAX_X), (-1, R.MIN_Z, R.MAX_Z)):
            d = b[k] - a[k]
            if d:
                s0, s1 = sorted(((lo - a[k]) / d, (hi - a[k]) / d))
                t0, t1 = max(t0, s0), min(t1, s1)
            elif not lo <= a[k] <= hi:
                t1 = -1.0
        if t1 <= t0:
            piece = []
            continue
        ends = [list(p) if t in (0.0, 1.0) else [round(u + (v - u) * t, 2) for u, v in zip(a, b)]
                for p, t in ((a, t0), (b, t1))]
        if piece and t0 == 0.0:
            piece.append(ends[1])
        else:
            piece = ends
            out.append(piece)
        if t1 < 1.0:
            piece = []
    return out


def clip_items(items):
    """The same dicts with their "pts" cut at the map box (one per piece that is left)."""
    return [{**it, "pts": p} for it in items for p in clip_line(it["pts"])]


def clip_polygon(pg):
    return pg if BOX.contains(pg) else pg.intersection(BOX)
