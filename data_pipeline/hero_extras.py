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

    def block(self, x, z, y, hw, hh):
        self.blocked.append((x, z, y, hw, hh))

    def free(self, x, z, y, hw, hh):
        return not any(math.hypot(x - bx, z - bz) < hw + bw and abs(y - by) < hh + bh for bx, bz, by, bw, bh in self.blocked)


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
    for f in facades:
        room = part_of(shape, f, f.seen, spec).buffer(-0.12 if strip else -0.22, join_style=2)
        if room.is_empty:
            continue
        u0, _, u1, y1 = room.bounds
        n = max(1, int((u1 - u0 - w) / gap + 1e-6) + 1)
        if strip:   # panes side by side over the full width
            n = max(1, round((u1 - u0) / w))
            gap_f = (u1 - u0) / n
            us = [u0 + (k + 0.5) * gap_f for k in range(n)]
            pw = gap_f - 0.12
        else:
            pw = w
            us = [0.5 * (u0 + u1) + (k - (n - 1) / 2) * gap for k in range(n)]
        for row in range(int(spec.get("rows", 60))):
            y0 = (room.bounds[1] if spec.get("own") else shape.datum) + sill + row * storey
            if y0 + h > min(y1, hi) + 1e-6:
                break
            if y0 < lo:
                continue
            hs = h * (0.75 if spec.get("style") in ("lancet", "arched") else 1.0)     # arches may reach into a slope
            run = []
            for u in us + [None]:
                ok = u is not None and room.contains(box(u - pw / 2 + 0.01, y0 + 0.01, u + pw / 2 - 0.01, y0 + hs)) \
                    and shape.free(*f.at(u), y0 + h / 2, pw / 2, h / 2)
                if ok:
                    run.append(u)
                if run and (not strip or not ok):   # a strip is stored as one long pane per unbroken run
                    x, z = f.at(0.5 * (run[0] + run[-1]))
                    out.append(r2(x, y0 + h / 2, z) + [round(f.yaw, 4)] + r2(run[-1] - run[0] + pw, h))
                    run = []
    return {"style": spec.get("style", "rect"), "pts": out, **({"pane": w} if strip else {}),
            **{k: spec[k] for k in ("frame", "band", "glass", "shutters") if k in spec}} if out else None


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
    floor, a slate-clad mansard storey, a string course (a zone under 0.8 m high stands proud of the wall)."""
    out = []
    dirs = [COMPASS[c] for c in spec.get("faces", [])]
    lo, hi = shape.datum + spec.get("from", -9.0), shape.datum + spec.get("to", 1e3)
    for f in shape.facades:
        if f.width < 0.4 or (dirs and not any(f.nx * c[0] + f.nz * c[1] > 0.8 for c in dirs)):
            continue
        side = 1 if f.dx * f.nz - f.dz * f.nx > 0 else -1
        b = f.seen.bounds
        for g in polys(part_of(shape, f, f.seen.intersection(box(b[0] - 1, lo, b[2] + 1, hi)), spec), 0.15):
            g = g.simplify(0.06)
            x, z = f.at(0.0)
            out.append({"x": round(x, 2), "z": round(z, 2), "yaw": round(f.yaw, 4), "pts": [r2(side * u, y) for u, y in list(g.exterior.coords)[:-1]]})
    return {"zones": out, "color": spec["color"], "raised": hi - lo < 0.8} if out else None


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
    shape.block(x, z, (foot + top) / 2, w / 2 + 0.2, (top - foot) / 2 + 0.7)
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
        shape.block(x, z, (y0 + y1) / 2, r + 0.1, (y1 - y0) / 2 + r)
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

    for key, fn in (("letters", letters), ("crest", crest), ("sundial", sundial), ("rose", rose), ("mural", mural), ("canopies", canopies), ("portico", portico), ("pediment", pediment), ("turrets", turrets), ("bands", lambda sh, s, _: bands(sh, s))):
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
    if "windows" in extras:
        several("windows", lambda s: windows(shape, s))
