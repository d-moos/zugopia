"""
Which surveyed bridge outlines (AV 'Bruecke_Passerelle') build_av_structures.py draws as a plate, and how high.

The height model is bare earth, so an outline filed over a pipe, an underpass or a road that is painted on
the ground has nothing under it in the game, and its plate would lie on the road or in the grass. A plate is
drawn only where something really passes below it, and nothing drawn already carries the traffic there.
"""
import json
import math
import os

import numpy as np
from shapely.geometry import LineString
from shapely.strtree import STRtree

import region as R
from av_shapes import along, grid_in

DECK_SHARE = 0.2    # a drawn deck running through covers at least this share of a too wide outline
THROUGH = 0.9       # a line runs through an outline when this many mean widths of it lie inside
BEAM_WIDTH = 0.6    # narrower outlines (mean width) are edge beams or railings, never a way to walk
NARROW = 1.0        # up to this mean width an outline is a plank over water, but no bridge over land
BEAM_REACH = 0.6    # an edge beam lies this close to the slab it belongs to
VALLEY = 0.8        # ground this far below the line between both ends counts as passing below (m)
ON_LAKE = 0.25      # share of the outline over lake water
ON_TOP = 1.5        # a road or track down to this far below the deck runs on it, a lower one passes below (m)
SLAB = 0.48         # plate thickness
STEP_UP = 0.15      # the plate stands this far out of the ground at its ends
OVER_WATER = 0.25


def load_roads():
    """swissTLM3D road axes as [(kind, line, heights)]; kind is 'road' (vehicles, on the ground) or 'bridge'."""
    path = R.tlm_file("strasse")
    if os.environ.get("ZUGOPIA_NO_TLM_ROAD") or not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        feats = json.load(f)["features"]
    level, out = R.lake_level(), []
    for feat in feats:
        a = feat["attrs"]
        kb = a.get("KUNSTBAUTE") or ""
        if "Bruecke" in kb or "Steg" in kb:
            kind = "bridge"
        elif kb in ("Keine", "k_W", "") and "Weg" not in (a.get("OBJEKTART") or "") and not str(a.get("STUFE", "0")).startswith("-"):
            kind = "road"
        else:
            continue
        for p in feat["paths"]:
            if len(p) >= 2:
                out.append((kind, LineString([R.to_local(e, n) for e, n, _ in p]), [h - level for _, _, h in p]))
    return out


class Lines:
    """Plan lines with heights, asked for the ones that run through an outline."""

    def __init__(self, items):
        self.items = [(tag, line, np.asarray(ys, dtype=float)) for tag, line, ys in items]
        self.tree = STRtree([line for _, line, _ in self.items])

    def through(self, pg):
        """[(tag, height in the middle, direction)] of the lines running from one side of pg to another."""
        out = []
        for i in self.tree.query(pg, predicate="intersects"):
            tag, line, ys = self.items[i]
            inside = line.intersection(pg)
            if inside.length < THROUGH * 2.0 * pg.area / pg.length:
                continue
            pts = np.vstack([np.asarray(g.coords) for g in getattr(inside, "geoms", [inside]) if g.geom_type == "LineString"])
            d = pts[-1] - pts[0]
            if math.hypot(*d) < 0.2:
                continue
            d = d / math.hypot(*d)
            c = np.asarray(line.coords)
            s = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
            mid = inside.interpolate(0.5, normalized=True) if inside.geom_type == "LineString" else inside.representative_point()
            out.append((tag, float(np.interp(line.project(mid), s, ys)), d))
        return out


def _xz(pts):
    return LineString([(p[0], p[2]) for p in pts])


class Deck:
    """The plane of a plate between the two ends of its outline, seen along direction `axis`."""

    def __init__(self, pg, axis, ground):
        self.d = axis
        pts = np.vstack([along(pg.exterior.coords, 0.5), grid_in(pg, 0.5)])
        hs = np.array([ground(x, z) for x, z in pts])
        s = pts @ axis
        self.s0, self.len = float(s.min()), max(0.1, float(s.max() - s.min()))
        end = min(0.8, self.len / 4)
        self.h0 = float(hs[s <= self.s0 + end].max())
        self.h1 = float(hs[s >= self.s0 + self.len - end].max())
        self.pts, self.hs = pts, hs
        # How far the ground dips under the straight line from end to end, in most of the lanes side by side
        lanes, dips = np.round(pts @ np.array([-axis[1], axis[0]])).astype(int), []
        for lane in np.unique(lanes):
            k = np.flatnonzero(lanes == lane)
            k = k[np.argsort(s[k])]
            if s[k[-1]] - s[k[0]] >= 0.5 * self.len:
                dips.append(float((np.interp(s[k], s[k[[0, -1]]], hs[k[[0, -1]]]) - hs[k]).max()))
        self.valley = float(np.median(dips)) if dips else 0.0

    def line(self, s):
        t = np.clip((s - self.s0) / self.len, 0.0, 1.0)
        return self.h0 + (self.h1 - self.h0) * t

    def top(self, pts, waters=()):
        """Plate heights at pts: over the ends, the ground in between and the water below."""
        lift = max(STEP_UP, float((self.hs - self.line(self.pts @ self.d)).max()) + 0.08)
        for x, z, y in waters:
            lift = max(lift, y + OVER_WATER - float(self.line(np.array([x, z]) @ self.d)))
        return self.line(np.asarray(pts) @ self.d) + lift


class PlateRule:
    def __init__(self, ground, is_lake, decks=(), tracks=(), rivers=(), river_widths=()):
        self.ground, self.is_lake = ground, is_lake
        self.decks = Lines([("deck", _xz(b["pts"]), [p[1] for p in b["pts"]]) for b in decks if len(b["pts"]) >= 2]
                           + [("deck", _xz(t["pts"]), [p[1] for p in t["pts"]]) for t in tracks if t.get("bridge") and len(t["pts"]) >= 2])
        self.traffic = Lines([(k, ln, ys) for k, ln, ys in load_roads()]
                             + [("rail", _xz(t["pts"]), [p[1] for p in t["pts"]]) for t in tracks if not t.get("bridge") and len(t["pts"]) >= 2])
        self.streams = Lines([(w, _xz(r), [p[1] for p in r]) for r, w in zip(rivers, river_widths) if len(r) >= 2])

    def judge(self, pg, deck_share):
        """(why it is not drawn or None, why it is drawn or None, Deck)"""
        box_ = np.asarray(pg.minimum_rotated_rectangle.exterior.coords)[:4]
        u, v = box_[1] - box_[0], box_[2] - box_[1]
        if math.hypot(*u) < math.hypot(*v):
            u, v = v, u
        axes = [w / max(math.hypot(*w), 1e-6) for w in (u, v)]
        decks = [Deck(pg, a, self.ground) for a in axes]
        best = max(decks, key=lambda k: k.valley)
        if deck_share >= DECK_SHARE and self.decks.through(pg):
            return "a drawn deck runs through it", None, best
        if 2.0 * pg.area / pg.length < BEAM_WIDTH:
            return "edge beam", None, best
        level = max(best.h0, best.h1)
        traffic = self.traffic.through(pg)
        for tag, y, _ in traffic:
            if tag in ("road", "rail") and y > level - ON_TOP:
                return f"a {tag} on the ground carries it", None, best
        for _, _, d in self.streams.through(pg):
            # the plate spans the stream, so it slopes across it
            return None, "a stream", decks[int(abs(axes[1] @ d) < abs(axes[0] @ d))]
        pts = grid_in(pg, 0.5)
        if len(pts) and np.mean([self.is_lake(x, z) for x, z in pts]) >= ON_LAKE:
            return None, "the lake", decks[0]
        if any(tag == "bridge" for tag, _, _ in traffic):
            return None, "a surveyed bridge without a drawn deck", best
        if best.valley >= VALLEY and 2.0 * pg.area / pg.length > NARROW:
            low = [tag for tag, y, _ in traffic if y <= level - ON_TOP]
            return None, f"a {low[0]}" if low else "low ground", best
        return "nothing passes below", None, best

    def waters(self, pg):
        """Stream water about as the game draws it (streams.ts) at and just beside an outline."""
        out, near = [], pg.buffer(3.0)
        for i in self.streams.tree.query(near, predicate="intersects"):
            width, line, ys = self.streams.items[i]
            c = np.asarray(line.coords)
            s = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
            part = line.intersection(near)
            for g in getattr(part, "geoms", [part]):
                if g.geom_type != "LineString":
                    continue
                a, b = np.asarray(g.coords)[[0, -1]]
                across = np.array([a[1] - b[1], b[0] - a[0]]) / max(math.hypot(*(b - a)), 1e-6) * max(width, 2.4) * 0.55
                for d in np.arange(0.0, g.length + 0.5, 1.0):
                    p = g.interpolate(d)
                    bank = max(self.ground(p.x + across[0] * u, p.y + across[1] * u) for u in (-1.0, -0.5, 0.0, 0.5, 1.0))
                    out.append((p.x, p.y, max(float(np.interp(line.project(p), s, ys)) + 0.2, bank + 0.07)))
        return out
