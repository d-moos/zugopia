"""
Facade extras of hero buildings (heroes.json), worked out from the surveyed shape alone.

swissBUILDINGS3D walls come as loose triangles. HeroShape joins them into flat facades, finds out which side
is outside, what of each facade is really visible (above the ground and above lower roofs in front of it), and
answers questions like "the widest facade facing south" or "every gable". The functions below it place one kind
of extra each and return plain numbers for manifest.heroes; app/src/v3/layers/heroes.layer.ts draws them.

No coordinates anywhere: a building is described by facts ("arched windows, 3.4 m storeys, stepped gable") and
compass directions, so the same extras work for any building of any map.
"""
import math

import shapely
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

# The extras this module places (the others are in build_v4_zug.hero_record)
KEYS = ("letters", "crest", "sundial", "rose", "mural", "canopies", "portico", "pediment", "turrets", "bands", "steppedGable", "quoins", "timber", "dome", "lantern", "belfry", "windows")

COMPASS = {"n": (0, -1), "ne": (0.7071, -0.7071), "e": (1, 0), "se": (0.7071, 0.7071),
           "s": (0, 1), "sw": (-0.7071, 0.7071), "w": (-1, 0), "nw": (-0.7071, -0.7071)}


# Roof overhangs end this far (m) in front of a wall
EAVES = 1.7
# Stone frame round a hero window (heroFacades.ts): the shutters start beside it
SURROUND = 0.2
# Shutters narrower than this are left out / the least width a row of windows keeps free for them
MIN_SHUTTER, SHUTTER = 0.22, 0.27
# Coloured zones lower than this are string courses
COURSE = 0.8
# Corner stones reach this far along both walls
QUOIN = 0.92


def polys(g, min_area=0.0):
    if g is None or g.is_empty:
        return []
    return [p for p in (g.geoms if hasattr(g, "geoms") else [g]) if p.geom_type == "Polygon" and p.area > min_area]


def r2(*v):
    return [round(float(q), 2) for q in v]


class Facade:
    """One flat piece of outer wall: point at (u, y) = (x0 + dx u, y, z0 + dz u), outward normal (nx, nz)."""

    def __init__(self, x0, z0, dx, dz, nx, nz, poly):
        self.x0, self.z0, self.dx, self.dz, self.nx, self.nz = x0, z0, dx, dz, nx, nz
        self.poly = poly        # surveyed wall outline in (u, y)
        self.seen = poly        # the part of it that is visible
        self.free = None        # the part where windows may go (openings.free_part), None = wherever it is visible
        self.yaw = math.atan2(nx, nz)

    def at(self, u, out=0.0):
        return self.x0 + self.dx * u + self.nx * out, self.z0 + self.dz * u + self.nz * out

    @property
    def width(self):
        return self.poly.bounds[2] - self.poly.bounds[0]

    def top(self, u):
        """Height of the wall's upper edge at u."""
        cut = self.poly.intersection(LineString([(u, -1e4), (u, 1e4)]))
        return cut.bounds[3] if not cut.is_empty else None

    def bottom(self, u):
        cut = self.seen.intersection(LineString([(u, -1e4), (u, 1e4)]))
        return cut.bounds[1] if not cut.is_empty else None


class HeroShape:
    def __init__(self, roof_rings, wall_rings, body, sample_h):
        """Rings and body in local metres: rings of (x, y, z), body as a polygon in (x, z)."""
        self.body, self.sample_h = body, sample_h
        self.roofs = []
        for ring in roof_rings:
            pg = Polygon([(p[0], p[2]) for p in ring]).buffer(0)
            if pg.area > 0.02:
                self.roofs.append((pg, pg.bounds, self._plane(ring)))
        ring = max(polys(body), key=lambda p: p.area).exterior
        gnd = sorted(sample_h(*ring.interpolate(k / 48, normalized=True).coords[0]) for k in range(48))
        self.datum = gnd[16]    # ground level the storeys are counted from (lower third of the ground around it)
        self.blocked = []       # places taken by signs, clocks ...: (x, z, y, half width, half height)
        self.holes = []         # what interrupts a string course: door, windows with frame and shutters, signs, dials ...
        self.cornered = False   # has corner stones
        self.courses = []       # heights (from, to) of the string courses
        self.panes = []         # hero windows as (x, z, y, yaw, half width, half height), frame included
        self.facades = self._facades(wall_rings)

    @staticmethod
    def _plane(ring):
        nx = ny = nz = 0.0
        for a, b in zip(ring, ring[1:] + ring[:1]):
            nx += (a[1] - b[1]) * (a[2] + b[2])
            ny += (a[2] - b[2]) * (a[0] + b[0])
            nz += (a[0] - b[0]) * (a[1] + b[1])
        return (nx, ny, nz, ring[0]) if abs(ny) > 1e-6 else None

    def roof_y(self, x, z):
        """Highest roof above (x, z), or None."""
        best, pt = None, Point(x, z)
        for pg, (x0, z0, x1, z1), pl in self.roofs:
            if pl is None or not (x0 - 0.01 <= x <= x1 + 0.01 and z0 - 0.01 <= z <= z1 + 0.01) or pg.distance(pt) > 0.01:
                continue
            nx, ny, nz, p = pl
            y = p[1] - (nx * (x - p[0]) + nz * (z - p[2])) / ny
            best = y if best is None else max(best, y)
        return best

    def _facades(self, wall_rings):
        planes = []
        faces = []
        for ring in wall_rings:
            pts = ring[:-1] if ring[0] == ring[-1] else ring
            a = b = pts[0]
            far = 0.0
            for p in pts:
                for q in pts:
                    d = math.hypot(p[0] - q[0], p[2] - q[2])
                    if d > far:
                        far, a, b = d, p, q
            if far < 0.15:
                continue
            faces.append((far, pts, ((b[0] - a[0]) / far, (b[2] - a[2]) / far), a))
        for far, pts, d, a in sorted(faces, key=lambda f: -f[0]):
            for pl in planes:
                (dx, dz), o = pl["d"], pl["o"]
                if all(abs((p[0] - o[0]) * dz - (p[2] - o[2]) * dx) < 0.14 for p in pts) and (far < 1.0 or abs(d[0] * dz - d[1] * dx) < 0.05):
                    break
            else:
                pl = {"d": d, "o": a, "g": [], "off": []}
                planes.append(pl)
            (dx, dz), o = pl["d"], pl["o"]
            g = Polygon([((p[0] - o[0]) * dx + (p[2] - o[2]) * dz, p[1]) for p in pts]).buffer(0)
            if g.area > 0.005:
                pl["g"].append(g)
                pl["off"] += [(p[0] - o[0]) * dz - (p[2] - o[2]) * dx for p in pts]
        out = []
        for pl in planes:
            (dx, dz), o = pl["d"], pl["o"]
            for g in polys(shapely.union_all([p.buffer(0.03, join_style=2) for p in pl["g"]], grid_size=0.001).buffer(-0.03, join_style=2) if pl["g"] else None, 1.0):
                f = self._orient(o, dx, dz, g)
                if f is not None:
                    # onto the outermost of the nearly flush pieces, so that nothing drawn on it sinks into the wall
                    s = 1.0 if f.nx * dz - f.nz * dx > 0 else -1.0
                    out_by = max(s * v for v in pl["off"])
                    f.x0, f.z0 = f.x0 + f.nx * out_by, f.z0 + f.nz * out_by
                    self._clip_seen(f)
                    if not f.seen.is_empty:
                        out.append(f)
        return out

    def _orient(self, o, dx, dz, g):
        """Which side is outside: the one without the building (or, for an inner wall, with the lower roof)."""
        nx, nz = dz, -dx
        u0, _, u1, _ = g.bounds
        vote = 0
        body = self.body.buffer(0.02)
        # A footprint taken from the roof reaches past the wall by the eaves: then ask again beyond them
        for reach in (0.4, EAVES):
            for t in (0.2, 0.5, 0.8):
                u = u0 + (u1 - u0) * t
                x, z = o[0] + dx * u, o[2] + dz * u
                sides = []
                for s in (1, -1):
                    px, pz = x + s * nx * reach, z + s * nz * reach
                    inside = body.contains(Point(px, pz))
                    h = self.roof_y(px, pz) if inside and reach < EAVES else None
                    sides.append(h if h is not None else (1e3 if inside else -1e3))
                vote += (sides[0] < sides[1] - 0.3) - (sides[1] < sides[0] - 0.3)
            if vote:
                break
        if vote == 0:
            return None
        if vote < 0:
            nx, nz = -nx, -nz
        return Facade(o[0], o[2], dx, dz, nx, nz, g)

    def _clip_seen(self, f):
        """Takes away what lies below the ground or behind a lower part of the building in front of it."""
        u0, y0, u1, _ = f.poly.bounds
        n = max(2, int((u1 - u0) / 0.5) + 1)
        w = (u1 - u0) / n
        hidden = []
        for k in range(n):
            u = u0 + (k + 0.5) * w
            x, z = f.at(u, 0.6)
            floor = self.sample_h(x, z)
            if self.body.contains(Point(x, z)) and self.body.contains(Point(*f.at(u, EAVES))):   # not just under the eaves
                h = self.roof_y(x, z)
                floor = max(floor, h) if h is not None else 1e4
            if floor > y0:
                hidden.append(box(u - w / 2 - 1e-3, y0 - 1, u + w / 2 + 1e-3, floor))
        if hidden:
            # (millimetre grid: nearly identical edges would otherwise break the geometry library)
            f.seen = shapely.difference(f.poly, shapely.union_all(hidden, grid_size=0.001), grid_size=0.001).buffer(0)

    # ---- questions about the shape ----

    def face(self, which, front=None, middle=False, y=None):
        """The facade meant by heroes.json: 'front' (entrance wall) or a compass direction (widest wall facing it, or
        the one nearest to the middle of that side)."""
        if which in (None, "front") and front is not None:
            near = [f for f in self.facades if f.nx * front["nx"] + f.nz * front["nz"] > 0.9
                    and abs((front["x"] - f.x0) * f.nx + (front["z"] - f.z0) * f.nz) < 1.0]
            if near:
                return max(near, key=lambda f: f.seen.area)
            which = None
        c = COMPASS.get(which) if which else None
        cands = [f for f in self.facades if c is None or f.nx * c[0] + f.nz * c[1] > 0.8]
        if y is not None:   # a wall that is there at this height
            cands = [f for f in cands if f.seen.bounds[1] < self.datum + y < f.poly.bounds[3]] or cands
        if middle and cands and c:
            m = self.body.envelope.centroid
            return min(cands, key=lambda f: abs((f.at(sum(f.seen.bounds[::2]) / 2)[0] - m.x) * -c[1] + (f.at(sum(f.seen.bounds[::2]) / 2)[1] - m.y) * c[0]))
        return max(cands, key=lambda f: f.seen.area, default=None)

    def gables(self, min_rise=2.0, min_width=4.0):
        """Gable walls: (facade, u and y of the left end, the peak and the right end), highest first."""
        out = []
        for f in self.facades:
            u0, _, u1, y1 = f.poly.bounds
            if u1 - u0 < min_width:
                continue
            tops = [(u, f.top(u)) for u in (u0 + (u1 - u0) * (k + 0.5) / 60 for k in range(60))]
            tops = [t for t in tops if t[1] is not None]
            if len(tops) < 40:
                continue
            up, yp = max(tops, key=lambda t: t[1])
            (ul, yl), (ur, yr) = tops[0], tops[-1]
            if yp - max(yl, yr) < min_rise or not (u0 + 0.2 * (u1 - u0) < up < u1 - 0.2 * (u1 - u0)):
                continue
            x, z = f.at(up, 0.8)
            other = self.roof_y(x, z) if self.body.contains(Point(x, z)) else None
            if other is not None and other > yp - 1.0:
                continue    # the roof goes on behind it: no free gable
            out.append((f, (u0, yl), (up, yp), (u1, yr)))
        # gables that come down to the ground (the front of the house) before those of dormers and rear parts
        return sorted(out, key=lambda g: (g[0].seen.bounds[1] > self.datum + 2.5, -g[2][1]))

    def block(self, x, z, y, hw, hh, course=False):
        """No window here; `course`: a string course may still run through behind it."""
        # (a hand's breadth of wall between a door or a sign and the sill of the next window)
        self.blocked.append((x, z, y, hw if course else hw + 0.08, hh))
        if not course:
            self.holes.append((x, z, y, hw, hh))

    def cut_out(self, f, g):
        """A string course g on facade f, interrupted by windows, doors and signs."""
        holes = []
        for x, z, y, hw, hh in self.holes:
            if abs((x - f.x0) * f.nx + (z - f.z0) * f.nz) < 0.5:
                u = (x - f.x0) * f.dx + (z - f.z0) * f.dz
                holes.append(box(u - hw, y - hh, u + hw, y + hh))
        return g.difference(unary_union(holes)) if holes else g

    def free(self, x, z, y, hw, hh):
        return not any(math.hypot(x - bx, z - bz) < hw + bw and abs(y - by) < hh + bh for bx, bz, by, bw, bh in self.blocked)


def hang_dial(shape, x, z, y, yaw, r):
    """(x, z, yaw) of a tower dial right in front of the outermost wall under it. The sides of tower_sides() come from the
    roof: where the walls turn out to face another way, the dial goes to the middle of the nearest wall of the tower."""
    nx, nz = math.sin(yaw), math.cos(yaw)
    out, turned = None, []
    for f in shape.facades:
        u = (x - f.x0) * f.dx + (z - f.z0) * f.dz
        d = (f.x0 - x) * nx + (f.z0 - z) * nz
        a, _, b, _ = f.poly.bounds
        m = 0.5 * (a + b)
        if f.nx * nx + f.nz * nz > 0.9 and abs(d) < 2.5 and f.poly.intersects(box(u - r, y - r, u + r, y + r)):
            out = d if out is None else max(out, d)
        elif f.nx * nx + f.nz * nz > 0.65 and math.dist(f.at(m), (x, z)) < 4.0 and f.poly.contains(box(m - r, y - r, m + r, y + r)):
            turned.append((math.dist(f.at(m), (x, z)), *f.at(m, 0.18), f.yaw))
    if out is None and turned:
        # (four walls for four dials: each takes the next one round the same way)
        return max(turned, key=lambda t: math.sin(t[3] - yaw))[1:]
    return (x + nx * (out + 0.18), z + nz * (out + 0.18), yaw) if out is not None else (x, z, yaw)


def tower_sides(rings, apex, sample_h, side=(2.5, 14.0)):
    """The tower under the highest roof point: (its plan outline, eave height, [(x, z, yaw, width)] of its four
    sides), or None. The tower is the group of roof faces around the top that start in the upper part of the building."""
    gnd = sample_h(apex[0], apex[2])
    cut = gnd + 0.55 * (apex[1] - gnd)
    high = [(Polygon([(q[0], q[2]) for q in ring]).buffer(0), min(q[1] for q in ring)) for ring in rings if len(ring) >= 4 and min(q[1] for q in ring) >= cut]
    high = [(g, y) for g, y in high if g.area > 0.05]
    tower = None
    for g in (polys(unary_union([g for g, _ in high]).buffer(0.05)) if high else []):
        if g.buffer(0.6).contains(Point(apex[0], apex[2])):
            tower = g
    if tower is None:
        return None
    eave = min(y for g, y in high if g.intersects(tower))
    rect = tower.minimum_rotated_rectangle
    c = list(rect.exterior.coords)[:4]
    sides = []
    for i in range(4):
        a, b = c[i], c[(i + 1) % 4]
        w = math.hypot(b[0] - a[0], b[1] - a[1])
        if not (side[0] <= w <= side[1]):
            continue
        mx, mz = 0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])
        nx, nz = mx - rect.centroid.x, mz - rect.centroid.y
        nl = math.hypot(nx, nz) + 1e-9
        sides.append((mx, mz, math.atan2(nx / nl, nz / nl), w))
    return tower, eave, sides


# ---- extras ----

def windows(shape, spec):
    """Rows of windows on every visible facade. spec: style rect | arched | lancet | strip | slit, w, h, gap (between
    centres), sill (first sill above the ground), storey (row height), rows (most rows), from / to (m above the
    ground), minWall (narrowest wall), around (round towers: that many windows spread around it), faces ([compass]),
    own (rows start at the foot of each wall: stepped terraces)."""
    w, h = spec.get("w", 1.2), spec.get("h", 1.7)
    gap, sill, storey = spec.get("gap", 2.6), spec.get("sill", 1.2), spec.get("storey", 3.2)
    lo, hi = shape.datum + spec.get("from", -9.0), shape.datum + spec.get("to", 1e3)
    dirs = [COMPASS[c] for c in spec.get("faces", [])]
    facades = [f for f in shape.facades if f.width >= spec.get("minWall", w + 0.9)
               and (not dirs or any(f.nx * c[0] + f.nz * c[1] > 0.8 for c in dirs))]
    if spec.get("around"):
        n, first = int(spec["around"]), max(facades, key=lambda f: f.seen.area, default=None)
        pick = []
        for k in range(n if first else 0):
            a = first.yaw + 2 * math.pi * k / n
            pick.append(max(facades, key=lambda f: math.cos(f.yaw - a)))
        facades = list(dict.fromkeys(pick))
    out = []
    strip = spec.get("style") == "strip"
    if spec.get("shutters"):
        gap = max(gap, w + 2 * SURROUND + 0.6)     # a pair of narrow shutters has room between two windows
    for f in facades:
        room = part_of(shape, f, f.seen if f.free is None else f.free, spec).buffer(-0.12 if strip else -0.22, join_style=2)
        room = room.intersection(box(-1e4, lo, 1e4, hi + 1e-6))
        if room.is_empty:
            continue
        u0, _, u1, y1 = room.bounds
        us = columns(u0, u1, w, gap, spec.get("shutters"), shape.cornered)
        start = len(shape.panes)
        rows = []
        for row in range(int(spec.get("rows", 60))):
            y0 = (room.bounds[1] if spec.get("own") else shape.datum) + sill + row * storey
            # How far the row may move: it keeps clear of the next one. Rows that heroes.json counts may also become lower.
            reach = 1.2 if spec.get("rows") == 1 else max(0.0, min(1.2 if "rows" in spec else 0.45, storey - h - 0.9))
            low = h if strip else min(0.6 * h if "rows" in spec else h, h - reach)
            if y0 + low > y1 + 1e-6:
                break
            if y0 < lo:
                continue
            if strip:
                panes = strip_panes(shape, f, room, y0, h, w)
            else:
                # a row may move as long as it keeps clear of the next one
                panes = single_panes(shape, f, room, us, y0, w, h, spec, reach, start)
                cut = taken(shape, f, y0, h)
                if not cut.is_empty:
                    # beside a door, a sign or a painting the row starts afresh
                    own = [u for a, b in free_spans(room.difference(cut), u0, u1, y0 + 0.01, y0 + 0.6 * h, 0) if b - a >= w
                           for u in columns(a, b, w, gap, spec.get("shutters"))]
                    other = single_panes(shape, f, room, own, y0, w, h, spec, reach, start)
                    panes = other if len(other) > len(panes) else panes
            # A row has shutters on all its windows, as wide as the tightest place allows, or on none
            rows.append((panes, min((shutter_width(f, u, y, pw, ph, [p[0] for p in panes if p[0] != u], shape) for u, y, pw, ph in panes), default=0) if spec.get("shutters") else 0))
        wide = min((side for _, side in rows if side), default=0)      # ... and all rows of a wall have the same
        for panes, shutter in rows:
            for u, y, pw, ph in panes:
                x, z = f.at(u)
                rec = r2(x, y + ph / 2, z) + [round(f.yaw, 4)] + r2(pw, ph)
                if spec.get("shutters"):
                    rec.append(wide if shutter else 0)
                out.append(rec)
                side = 0.06 if strip else min(SURROUND, 0.17 * pw) + 0.06
                shape.panes.append((x, z, y + ph / 2, f.yaw, pw / 2 + side, ph / 2 + side))
                shape.holes.append((x, z, y + ph / 2 - 0.02, pw / 2 + side + (rec[6] if len(rec) > 6 else 0), ph / 2 + 0.24))
    return {"style": spec.get("style", "rect"), "pts": out, **({"pane": w} if strip else {}),
            **{k: spec[k] for k in ("frame", "band", "glass", "shutters") if k in spec}} if out else None


def columns(a, b, w, gap, shutters, cornered=False):
    """Middles of a row of windows between a and b, which is wall without the 22 cm that every window keeps."""
    n, room = max(1, int((b - a - w) / gap + 1e-6) + 1), b - a - w

    def side(k):
        """Shutter width if k windows share the wall."""
        return min(0.5 * w, (b - a + 0.44 - k * (w + 2 * SURROUND) - 0.08 * (k - 1)) / (2 * k)) if shutters else 0.0

    def rest(k):
        """Way from the first to the last middle: the outer shutters need their place too."""
        return room - 2 * max(0.0, SURROUND + side(k) - 0.22) if side(k) >= MIN_SHUTTER else room

    while shutters and n > 1 and side(n) < SHUTTER:
        n -= 1
    pitch = min(gap, rest(n) / (n - 1)) if n > 1 else gap
    if cornered and n > 1:
        # Between corner stones: a little closer or wider, so that the row fills the wall
        if rest(n + 1) / n >= max(0.87 * gap, w + 2 * SURROUND + (0.6 if shutters else 0.2)) and (not shutters or side(n + 1) >= 0.4 * w):
            n, pitch = n + 1, rest(n + 1) / n
        else:
            pitch = min(rest(n) / (n - 1), 1.13 * gap)
    return [0.5 * (a + b) + (k - (n - 1) / 2) * pitch for k in range(n)]


def free_spans(room, a, b, lo, hi, along):
    """Stretches of a box of the wall that are free over its whole height (along = 0) or its whole width (along = 1)."""
    if hi <= lo or b <= a:
        return []
    cuts = sorted((g.bounds[along], g.bounds[along + 2]) for g in polys(box(a, lo, b, hi).difference(room), 1e-4))
    out, at = [], (a, lo)[along]
    for c, d in cuts:
        if c > at:
            out.append((at, c))
        at = max(at, d)
    end = (b, hi)[along]
    return out + ([(at, end)] if end > at else [])


def taken(shape, f, y0, h):
    """The places on facade f that a door, sign ... takes from a row of windows."""
    out = []
    for x, z, y, hw, hh in shape.blocked:
        if abs((x - f.x0) * f.nx + (z - f.z0) * f.nz) < 1.0 and abs(y - y0 - h / 2) < hh + h / 2:
            u = (x - f.x0) * f.dx + (z - f.z0) * f.dz
            out.append(box(u - hw - 0.1, y0 - 1, u + hw + 0.1, y0 + h + 1))
    return unary_union(out)


def strip_panes(shape, f, room, y0, h, w):
    """Unbroken panes [u, foot, width, height] of a glazed storey: from edge to edge, on both sides of the door."""
    u0, _, u1, _ = room.bounds
    spans = free_spans(room.difference(taken(shape, f, y0, h)), u0, u1, y0 + 0.01, y0 + h - 0.01, 0)
    return [(0.5 * (a + b), y0, b - a - 0.12, h) for a, b in spans if b - a > min(0.9, 0.5 * w)]


def pane_outline(style, u, y, w, h):
    """Outline of a window opening (foot y) as heroFacades.ts draws it."""
    a, top = w / 2, y + h
    if style == "arched":
        head = [(a * math.cos(t), top - a + a * math.sin(t)) for t in (math.pi * k / 12 for k in range(13))]
    elif style == "lancet":
        half = [((1 - t) ** 2 * a + 2 * t * (1 - t) * 0.92 * a, (1 - t) ** 2 * (top - 1.5 * a) + 2 * t * (1 - t) * (top - 0.55 * a) + t * t * top) for t in (k / 6 for k in range(7))]
        head = half + [(-x, v) for x, v in half[-2::-1]]
    else:
        head = [(a, top), (-a, top)]
    return Polygon([(u - a, y), (u + a, y)] + [(u + x, v) for x, v in head])


def single_panes(shape, f, room, us, y0, w, h, spec, reach, start):
    """Windows [u, foot, width, height] of one row. Where an eave, a canopy or a neighbour's roof takes most of it, the row
    moves by up to `reach`; what still does not fit becomes lower."""
    def fits(u, y, ph=h):
        x, z = f.at(u)
        a, b = w / 2 + min(SURROUND, 0.17 * w), ph / 2 + min(SURROUND, 0.17 * w)      # (with the stone frame)
        # (the whole opening with its arch: a tip in a gable's slope or in the roof of a porch pokes through it)
        return (room.contains(pane_outline(spec.get("style"), u, y + 0.01, w - 0.02, ph - 0.01)) and shape.free(x, z, y + ph / 2, a, b)
                and not any(math.hypot(x - px, z - pz) < a + pa and abs(y + ph / 2 - py) < b + pb and math.cos(yaw - f.yaw) > 0.9 for px, pz, py, yaw, pa, pb in others))

    others = shape.panes[:start]        # windows of the entries before this one and of the other walls

    def crossed(y):
        return sum(y - 0.25 < b and y + h + 0.25 > a for a, b in shape.courses)

    ok, line, n = [fits(u, y0) for u in us], y0, 0
    if not all(ok):
        n = sum(ok)
        for k in range(1, int(max(0.0, reach) / 0.15) + 1):
            for d in (-0.15 * k, 0.15 * k):
                if crossed(line + d) > crossed(line):
                    continue
                t = [fits(u, line + d) for u in us]
                if sum(t) > max(sum(ok), 1.3 * n):
                    ok, y0 = t, line + d
    out = [(u, y0, w, h) for u, o in zip(us, ok) if o]
    low = []
    for u, o in zip(us, ok):
        if not o and h > 1.4:
            spans = free_spans(room, u - w / 2 + 0.01, u + w / 2 - 0.01, y0, y0 + h, 1)
            a, b = max(spans, key=lambda s: s[1] - s[0], default=(0, 0))
            while b - a >= 0.45 * h and b + 0.05 <= y0 + h and room.contains(pane_outline(spec.get("style"), u, a + 0.01, w - 0.02, b - a + 0.04)):
                b += 0.05       # (an arch reaches further up than a square window)
            if b - a >= 0.6 * h:
                low.append((u, a, b))
    if low:     # all of one height
        a, b = max(q[1] for q in low), min(q[2] for q in low)
        if b - a >= 0.55 * h:
            out += [(u, a, w, b - a) for u, _, _ in low if fits(u, a, b - a)]
    return sorted(out)


def shutter_width(f, u, y0, w, h, others, shape):
    """Width of the two shutters of a window: half a pane, less where the next window, a corner or a sign is near, 0 without room."""
    side = min([0.5 * w] + [0.5 * (abs(v - u) - w - 2 * SURROUND) - 0.04 for v in others])
    for k in range(40):
        s = side - 0.02 * k
        if s < MIN_SHUTTER:
            break
        a = w / 2 + SURROUND + s
        x, z = f.at(u)
        if (f.free if f.free is not None else f.seen).contains(box(u - a, y0 + 0.02, u + a, y0 + h - 0.02)) and shape.free(x, z, y0 + h / 2, a, h / 2):
            return round(s, 2)
    return 0


def stepped_gable(shape, spec):
    """Stairs of masonry rising above the roof line of the gable walls (Treppengiebel)."""
    out = []
    gs = shape.gables()
    if spec.get("faces"):
        dirs = [COMPASS[c] for c in spec["faces"]]
        gs = [g for g in gs if any(g[0].nx * c[0] + g[0].nz * c[1] > 0.8 for c in dirs)]
    for f, (ul, yl), (up, yp), (ur, yr) in gs[:int(spec.get("count", 2))]:
        over = 0.0      # how far the roof reaches out over the gable wall
        while over < 1.4 and shape.roof_y(*f.at(up, over + 0.1)) is not None:
            over += 0.1
        steps = []
        for ue, ye in ((ul, yl), (ur, yr)):
            n = max(3, round((yp - ye) / spec.get("step", 1.25)))
            for k in range(n):
                a, b = ue + (up - ue) * k / n, ue + (up - ue) * (k + 1) / n
                foot = min(f.top(min(max(a, ul + 0.05), ur - 0.05)) or ye, ye + (yp - ye) * k / n)
                steps.append(r2(min(a, b), max(a, b), foot - 0.5, ye + (yp - ye) * (k + 1) / n + 0.55))
                if f.free is not None:      # the masonry stands in front of the wall below it
                    f.free = f.free.difference(box(min(a, b) - 0.1, foot - 0.6, max(a, b) + 0.1, 1e4))
        x, z = f.at(0.0)
        out.append({"x": round(x, 2), "z": round(z, 2), "yaw": round(f.yaw, 4), "side": 1 if f.dx * f.nz - f.dz * f.nx > 0 else -1,
                    "over": round(over, 2), "steps": steps})
    return {"gables": out, **{k: spec[k] for k in ("color", "cap") if k in spec}} if out else None


def quoins(shape, spec):
    """Corner stones: every right-angled outer corner from the ground to the eave."""
    out = []
    for body in polys(shape.body, 20.0):
        ring = list(body.simplify(0.3).exterior.coords)[:-1]
        sign = 1.0 if body.exterior.is_ccw else -1.0
        for i, p in enumerate(ring):
            a, b = ring[i - 1], ring[(i + 1) % len(ring)]
            la, lb = math.hypot(p[0] - a[0], p[1] - a[1]), math.hypot(b[0] - p[0], b[1] - p[1])
            if min(la, lb) < 2.2:
                continue
            d1, d2 = ((p[0] - a[0]) / la, (p[1] - a[1]) / la), ((b[0] - p[0]) / lb, (b[1] - p[1]) / lb)
            if (d1[0] * d2[1] - d1[1] * d2[0]) * sign < 0.9:    # convex and about 90 degrees
                continue
            tops = []
            for f in shape.facades:
                u = (p[0] - f.x0) * f.dx + (p[1] - f.z0) * f.dz
                u0, _, u1, _ = f.poly.bounds
                if abs((p[0] - f.x0) * f.nx + (p[1] - f.z0) * f.nz) < 0.45 and min(abs(u - u0), abs(u - u1)) < 0.6:
                    t = f.top(min(max(u, u0 + 0.05), u1 - 0.05))
                    if t is not None:
                        tops.append(t)
            if not tops:
                continue
            # inward diagonal of the corner = the way from it along both walls
            ix, iz = -d1[0] + d2[0], -d1[1] + d2[1]
            y0 = min(shape.sample_h(*p), shape.datum) - 0.2
            shape.cornered = True
            shape.block(p[0], p[1], 0.5 * (y0 + min(tops)), QUOIN, 0.5 * (min(tops) - y0), True)
            for f in shape.facades:
                u = (p[0] - f.x0) * f.dx + (p[1] - f.z0) * f.dz
                if f.free is not None and abs((p[0] - f.x0) * f.nx + (p[1] - f.z0) * f.nz) < 0.45:
                    f.free = f.free.difference(box(u - QUOIN, y0 - 1, u + QUOIN, min(tops)))
            out.append(r2(p[0], p[1]) + [round(math.atan2(-d1[1], d1[0]), 4)] + r2(y0, min(tops) - 0.15, ix, iz))
    return {"pts": out, "color": spec.get("color", "#b9b1a0")} if out else None


def part_of(shape, f, g, spec):
    """'part': [a, b] keeps only that share of the building's width on this side (0 = left end seen from outside,
    1 = right end), for a survey object that is really two houses."""
    if "part" not in spec:
        return g
    us = [(x - f.x0) * f.dx + (z - f.z0) * f.dz for p in polys(shape.body) for x, z in p.exterior.coords]
    u0, u1 = min(us), max(us)
    a, b = spec["part"]
    if f.dx * f.nz - f.dz * f.nx < 0:
        a, b = 1 - b, 1 - a
    return g.intersection(box(u0 + (u1 - u0) * a, -1e3, u0 + (u1 - u0) * b, 1e4))


def bands(shape, spec):
    """Horizontal zones of the walls in another colour ('from' / 'to' metres above the ground): a stone ground
    floor, a slate-clad mansard storey, a string course (a zone under COURSE m high stands proud of the wall)."""
    out = []
    dirs = [COMPASS[c] for c in spec.get("faces", [])]
    lo, hi = shape.datum + spec.get("from", -9.0), shape.datum + spec.get("to", 1e3)
    for f in shape.facades:
        if f.width < 0.4 or (dirs and not any(f.nx * c[0] + f.nz * c[1] > 0.8 for c in dirs)):
            continue
        side = 1 if f.dx * f.nz - f.dz * f.nx > 0 else -1
        b = f.seen.bounds
        zone = part_of(shape, f, f.seen.intersection(box(b[0] - 1, lo, b[2] + 1, hi)), spec)
        for g in polys(shape.cut_out(f, zone) if hi - lo < COURSE else zone, 0.03 if hi - lo < COURSE else 0.15):
            g = g.simplify(0.06)
            x, z = f.at(0.0)
            out.append({"x": round(x, 2), "z": round(z, 2), "yaw": round(f.yaw, 4), "pts": [r2(side * u, y) for u, y in list(g.exterior.coords)[:-1]]})
    return {"zones": out, "color": spec["color"], "raised": hi - lo < COURSE} if out else None


def timber(shape, spec):
    """Half-timbering: beams, posts and braces on the walls between 'from' and 'to' metres above the ground."""
    lo, hi = shape.datum + spec.get("from", 3.0), shape.datum + spec.get("to", 1e3)
    storey, bay = spec.get("storey", 2.7), spec.get("bay", 1.7)
    dirs = [COMPASS[c] for c in spec.get("faces", [])]
    out = []
    for f in shape.facades:
        if f.width < spec.get("minWall", 3.0) or (dirs and not any(f.nx * c[0] + f.nz * c[1] > 0.8 for c in dirs)):
            continue
        u0, _, u1, y1 = f.seen.bounds
        area = part_of(shape, f, f.seen.intersection(box(u0 - 1, lo, u1 + 1, hi)), spec).buffer(-0.1, join_style=2)
        for g in polys(area, 2.0):
            a, y0, b, y1 = g.bounds
            lines = []
            rows = max(1, round((y1 - y0) / storey))
            dy = (y1 - y0) / rows
            n = max(2, round((b - a) / bay))
            for k in range(rows + 1):
                y = min(max(y0 + k * dy, y0 + 0.02), y1 - 0.02)
                lines.append(((a, y), (b, y)))
                if k < rows:
                    lines.append(((a, y + dy * 0.42), (b, y + dy * 0.42)))   # window sill rail
            for k in range(n + 1):
                u = min(max(a + (b - a) * k / n, a + 0.02), b - 0.02)
                lines.append(((u, y0), (u, y1)))
            du = (b - a) / n
            for k in range(rows):
                y = y0 + k * dy
                lines += [((a, y), (a + du, y + dy)), ((b, y), (b - du, y + dy))]
            lines += list(zip(list(g.exterior.coords)[:-1], list(g.exterior.coords)[1:]))
            seg = []
            for ln in lines:
                cut = LineString(ln).intersection(g)
                for part in (cut.geoms if hasattr(cut, "geoms") else [cut]):
                    if part.geom_type == "LineString" and part.length > 0.35:
                        c = list(part.coords)
                        seg.append(r2(*c[0], *c[-1]))
            x, z = f.at(0.0)
            out.append({"x": round(x, 2), "z": round(z, 2), "yaw": round(f.yaw, 4), "side": 1 if f.dx * f.nz - f.dz * f.nx > 0 else -1, "seg": seg})
    return {"walls": out, "color": spec.get("color", "#6e2f22")} if out else None


def on_face(shape, spec, front, width, height, out=0.0):
    """Centre of an item of this size on the facade 'face': at 'y' metres above the ground, moved 'along' it
    (-1 left end .. 1 right end, seen from outside)."""
    f = shape.face(spec.get("face", "front"), front, spec.get("middle", False), spec.get("y"))
    if f is None:
        return None
    u0, _, u1, y1 = f.seen.bounds
    side = 1 if f.dx * f.nz - f.dz * f.nx > 0 else -1
    u = 0.5 * (u0 + u1) + side * spec.get("along", 0.0) * max(0.0, (u1 - u0 - width) / 2)
    base = max(shape.datum, f.bottom(min(max(u, u0 + 0.05), u1 - 0.05)) or shape.datum)
    top = f.top(min(max(u, u0 + 0.05), u1 - 0.05)) or y1
    if top - height / 2 < base:
        return None     # no wall of this height there
    y = max(shape.datum + spec["y"], base + height / 2 + 0.2) if "y" in spec else top - height / 2 - 0.5
    x, z = f.at(u, out + spec.get("out", 0.0))
    return f, x, min(y, top - height / 2) if not spec.get("above") else y, z, base, top


def letters(shape, spec, front):
    """Raised lettering straight on the wall (or, with 'above', standing free over the roof edge)."""
    h = spec.get("h", 1.0)
    w = spec.get("w", len(spec["text"]) * h * 0.72)
    hit = on_face(shape, spec, front, w, h, 0.12)
    if hit is None:
        return None
    f, x, y, z, _, top = hit
    if spec.get("above"):
        y = top + h / 2 + 0.35
    w = w if spec.get("middle") else min(w, f.width * 0.92)
    shape.block(x, z, y, w / 2 + 0.1, h / 2 + 0.1)
    return {"text": spec["text"], "color": spec.get("color", "#e9c46a"), "x": round(x, 2), "y": round(y, 2), "z": round(z, 2),
            "yaw": round(f.yaw, 4), "w": round(w, 2), "h": round(h, 2), **({"above": True} if spec.get("above") else {})}


def crest(shape, spec, front):
    """Coat of arms on the wall."""
    s = spec.get("size", 2.0)
    hit = on_face(shape, spec, front, s, s * 1.2, 0.1)
    if hit is None:
        return None
    f, x, y, z, _, _ = hit
    shape.block(x, z, y, s / 2, s * 0.6)
    return {"x": round(x, 2), "y": round(y, 2), "z": round(z, 2), "yaw": round(f.yaw, 4), "size": s, "colors": spec.get("colors", ["#ffffff", "#1e6fc0", "#ffffff"])}


def wall_clock(shape, spec, front):
    """A single dial on a wall ('face': one side or a list) instead of one on each side of the tower."""
    r = spec.get("r", 0.9)
    faces = []
    for side in spec["face"] if isinstance(spec["face"], list) else [spec["face"]]:
        hit = on_face(shape, {**spec, "face": side}, front, 2 * r, 2 * r, 0.14)
        if hit is not None:
            f, x, y, z, _, _ = hit
            shape.block(x, z, y, r, r)
            faces.append(r2(x, y, z) + [round(f.yaw, 4), r])
    return {"faces": faces} if faces else None


def rose(shape, spec, front):
    """Round tracery window."""
    r = spec.get("r", 1.8)
    hit = on_face(shape, spec, front, 2 * r, 2 * r, 0.05)
    if hit is None:
        return None
    f, x, y, z, _, _ = hit
    shape.block(x, z, y, r + 0.3, r + 0.3)
    return {"x": round(x, 2), "y": round(y, 2), "z": round(z, 2), "yaw": round(f.yaw, 4), "r": r, "color": spec.get("color", "#d2ccbb")}


def mural(shape, spec, front):
    """Painting on the facade."""
    w, h = spec.get("w", 4.0), spec.get("h", 4.0)
    hit = on_face(shape, spec, front, w, h, 0.05)
    if hit is None:
        return None
    f, x, y, z, _, _ = hit
    shape.block(x, z, y, w / 2, h / 2)
    return {"x": round(x, 2), "y": round(y, 2), "z": round(z, 2), "yaw": round(f.yaw, 4), "w": w, "h": h}


def canopies(shape, spec, front):
    """Small tiled roofs on timber brackets over windows (Klebdach). spec: face, rows = [[y, along, width], ...]."""
    out = []
    for y, along, w in spec["rows"]:
        hit = on_face(shape, {**spec, "y": y, "along": along}, front, w, 0.4)
        if hit is not None:
            f, x, y, z, _, _ = hit
            out.append(r2(x, y, z) + [round(f.yaw, 4), w])
    return {"pts": out, "depth": spec.get("depth", 0.9), "roof": spec.get("roof", "#7a5040"), "beam": spec.get("beam", "#4a342a")} if out else None


def sundial(shape, spec, front):
    """Painted sundial panel."""
    s = spec.get("size", 2.4)
    hit = on_face(shape, spec, front, s, s, 0.1)
    if hit is None:
        return None
    f, x, y, z, _, _ = hit
    shape.block(x, z, y, s / 2, s / 2)
    return {"x": round(x, 2), "y": round(y, 2), "z": round(z, 2), "yaw": round(f.yaw, 4), "size": s, "color": spec.get("color", "#a8424a")}


def pediment(shape, spec, front):
    """Decorative gable over the middle of a facade: kind triangle | arch, w = share of the facade width, attic =
    height of the piece of wall it stands on above the eave, bay = pilasters below it."""
    f = shape.face(spec.get("face", "front"), front, spec.get("middle", False), spec.get("y"))
    if f is None:
        return None
    w = max(4.0, f.width * spec.get("w", 0.4))
    h = spec.get("h", w * 0.24)
    hit = on_face(shape, spec, front, w, 0.5, 0.0)
    if hit is None:
        return None
    _, x, _, z, base, top = hit
    y = shape.datum + spec["y"] if "y" in spec else top
    return {"kind": spec.get("kind", "triangle"), "x": round(x, 2), "y": round(y, 2), "z": round(z, 2), "yaw": round(f.yaw, 4),
            "w": round(w, 2), "h": round(h, 2), "base": round(base, 2), "color": spec.get("color", "#efe6d2"),
            **({k: spec[k] for k in ("field", "bay", "attic", "oval") if k in spec})}


def portico(shape, spec, front):
    """Row of columns carrying a balcony in front of the entrance."""
    w, h, d = spec.get("w", 9.0), spec.get("h", 5.0), spec.get("depth", 2.6)
    hit = on_face(shape, spec, front, w, h, 0.0)
    if hit is None:
        return None
    f, x, _, z, base, _ = hit
    foot = shape.sample_h(x + f.nx * d, z + f.nz * d)
    ground = max(shape.datum, foot)
    top = max(ground + h, base + 0.1 if base > ground + 1 else 0.0)     # over the roof of a surveyed porch
    shape.block(x, z, (foot + top) / 2, w / 2 + 0.2, (top - foot) / 2 + 0.7, True)
    return {"x": round(x, 2), "y": round(foot, 2), "z": round(z, 2), "yaw": round(f.yaw, 4), "w": round(w, 2), "h": round(top - foot, 2),
            "depth": d, "count": int(spec.get("count", 4)), "color": spec.get("color", "#e8e0cd")}


def turrets(shape, spec, front):
    """Small round corner turrets (oriels) with a pointed roof at both ends of a facade."""
    f = shape.face(spec.get("face", "front"), front)
    if f is None:
        return None
    u0, _, u1, _ = f.seen.bounds
    r = spec.get("r", 1.1)
    out = []
    for u in (u0 + 0.05, u1 - 0.05):
        x, z = f.at(u, 0.1)
        top = f.top(u) or shape.datum + 10
        y0, y1 = top - spec.get("drop", 4.0), top + spec.get("rise", 0.3)
        shape.block(x, z, (y0 + y1) / 2, r + 0.1, (y1 - y0) / 2 + r, True)
        out.append(r2(x, y0, z, y1))
    return {"pts": out, "r": r, "color": spec.get("color", "#efe6d2"), "roof": spec.get("roof", "#7b3b2c"), "spire": spec.get("spire", 3.4)}


def dome(spec, rings, apex):
    """Dome with a small lantern in place of the pointed roof under the highest roof point."""
    # The pointed or round roof right under the highest point: the faces that meet there
    top = [ring for ring in rings if min(math.dist(q, apex) for q in ring) < 1.0]
    cone = [Polygon([(q[0], q[2]) for q in ring]).buffer(0.05) for ring in top if max(q[1] for q in ring) - min(q[1] for q in ring) > 0.8]
    if not cone:
        return None
    tower = unary_union(cone)
    eave = min(q[1] for ring in top for q in ring)
    c = tower.centroid
    r = math.sqrt(tower.area / math.pi)
    return {"x": round(c.x, 2), "y": round(eave - 0.1, 2), "z": round(c.y, 2), "r": round(r * spec.get("r", 1.02), 2),
            "h": round(max(apex[1] - eave, r) * spec.get("h", 1.05), 2), "color": spec.get("color", "#6d4a3c")}


def lantern(shape, spec, apex, front):
    """Small open bell turret or roof lantern: on the highest roof point, or with 'face' on the eave of that side."""
    r = spec.get("r", 0.9)
    f = shape.face(spec["face"], front) if "face" in spec else None
    if f is not None:
        u = 0.5 * (f.seen.bounds[0] + f.seen.bounds[2])
        x, z = f.at(u, -r * 0.8)
        apex = (x, (f.top(u) or apex[1]) + spec.get("lift", 1.2), z)
    return {"x": round(apex[0], 2), "y": round(apex[1] - 0.4, 2), "z": round(apex[2], 2), "r": r, "h": spec.get("h", 2.4),
            "color": spec.get("color", "#efe6d2"), "roof": spec.get("roof", "#3d4652")}


def belfry(shape, spec, rings, apex, sample_h):
    """Louvred bell openings on each side of the tower, just under its roof. With 'y' (m above the ground): 'count'
    openings on every wall of the tower that is there at that height, for towers whose roof starts lower."""
    if "y" in spec:
        w, h, n = spec.get("w", 1.4), spec.get("h", 3.0), int(spec.get("count", 1))
        y, step = shape.datum + spec["y"], w + 0.7
        out = []
        for f in shape.facades:
            u0, _, u1, _ = f.poly.bounds
            um = 0.5 * (u0 + u1)
            if u1 - u0 > 14 or math.hypot(f.at(um)[0] - apex[0], f.at(um)[1] - apex[2]) > 9 or not f.seen.contains(box(um - n * step / 2 + 0.3, y - h / 2, um + n * step / 2 - 0.3, y + h * 0.3)):
                continue
            for k in range(n):
                x, z = f.at(um + (k - (n - 1) / 2) * step)
                shape.block(x, z, y, w / 2, h / 2)
                out.append(r2(x, y, z) + [round(f.yaw, 4)] + r2(w, h))
        return {"pts": out, "style": spec.get("style", "lancet"), "frame": spec.get("frame", "#cfc6b4")} if out else None
    hit = tower_sides(rings, apex, sample_h)
    if hit is None:
        return None
    _, eave, sides = hit
    out = []
    for mx, mz, yaw, w in sides:
        bw, bh = min(spec.get("w", 1.4), 0.5 * w), spec.get("h", 3.0)
        out.append(r2(mx, eave - spec.get("drop", 0.8) - bh / 2, mz) + [round(yaw, 4)] + r2(bw, bh))
    return {"pts": out, "style": spec.get("style", "lancet"), "frame": spec.get("frame", "#cfc6b4")} if out else None


def facade_extras(rec, extras, shape, front, rings, apex):
    """All extras of this module, in an order that lets the windows keep clear of the rest."""
    # what heights in heroes.json are measured from, and how high the main walls of each side are above it
    sides = []
    for c in COMPASS:
        f = shape.face(c)
        if f is not None and f.width > 3:
            sides.append(f"{c} {f.width:.0f} x {f.poly.bounds[3] - shape.datum:.1f}")
    print(f"[heroes] {rec['egid']} {rec['name']}: ground at y {shape.datum:.1f}; walls (m wide x high): {', '.join(sides)}")

    def put(key, value):
        if value is not None:
            rec[key] = value
        else:
            print(f"[heroes] {rec['egid']} {rec['name']}: no place found for '{key}'")

    if "face" in extras.get("clock", {}):
        put("clock", wall_clock(shape, extras["clock"], front))
    def several(key, fn):
        """One result per entry of the list, naming the entries that found no place."""
        many = extras[key] if isinstance(extras[key], list) else [extras[key]]
        found = [fn(s) for s in many]
        for i, v in enumerate(found):
            if v is None and any(found):
                print(f"[heroes] {rec['egid']} {rec['name']}: no place found for '{key}' no. {i + 1}")
        put(key, [v for v in found if v is not None] or None)

    for key, fn in (("letters", letters), ("crest", crest), ("sundial", sundial), ("rose", rose), ("mural", mural), ("canopies", canopies), ("portico", portico), ("pediment", pediment), ("turrets", turrets)):
        if key in extras:
            several(key, lambda s: fn(shape, s, front))
    if "steppedGable" in extras:
        put("steppedGable", stepped_gable(shape, extras["steppedGable"]))
    if "quoins" in extras:
        put("quoins", quoins(shape, extras["quoins"]))
    if "timber" in extras:
        put("timber", timber(shape, extras["timber"]))
    if "dome" in extras:
        put("dome", dome(extras["dome"], rings, apex))
    if "lantern" in extras:
        put("lantern", lantern(shape, extras["lantern"], apex, front))
    if "belfry" in extras:
        put("belfry", belfry(shape, extras["belfry"], rings, apex, shape.sample_h))
    for b in extras["bands"] if isinstance(extras.get("bands"), list) else [extras.get("bands") or {}]:
        if b.get("to", 1e3) - b.get("from", -9.0) < COURSE:
            shape.courses.append((shape.datum + b["from"], shape.datum + b["to"]))
    if "windows" in extras:
        several("windows", lambda s: windows(shape, s))
    if "bands" in extras:
        several("bands", lambda s: bands(shape, s))
