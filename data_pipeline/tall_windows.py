"""
Windows of tall and long buildings.

build_v4_zug.py places the windows of ordinary houses wall triangle by wall triangle and stops after 5-6 storeys,
14 columns per triangle or 180 windows. A high-rise or a long block then has glass on its lowest storeys or on some
of its walls only. Such buildings are handled here instead: hero_extras.HeroShape joins the triangles into facades,
and every visible wall gets rows from the ground to the roof.

  modern buildings   one record per storey and unbroken stretch of wall: a glazed row (style = ROW_OFFICE + width,
                     or ROW_FLATS + width for blocks of flats). The game cuts it into bays, so that a 25-storey tower
                     needs about 100 records and few triangles.
  older buildings    single windows as on any other house, spread evenly over all walls (at most MAX_SINGLE).
"""
import math

from shapely.geometry import box
from shapely.prepared import prep

import hero_extras as HX

ROW_OFFICE = 10.0       # window record style: 10 + width in m
ROW_FLATS = 1000.0      # window record style: 1000 + width in m
ROW_H = 1.55            # height of a glazed row (the game's bay geometry has the same height)
CELL = 1.7              # a row is made of cells this wide
MAX_SINGLE = 300
SHOP, ENTRANCE = 3, 4
OUT = 0.14              # window records stand this far in front of the wall

# More storeys than the ordinary rule covers / more windows than it may place
TALL_STOREYS = 6.4
LONG_WINDOWS = 200
# Above this height (m) per registered floor a building is a hall
HALL_STOREY = 7.0
# Tall things without storeys
NO_STOREYS = ("Lagertank", "Hochkamin", "Treibhaus")


def storeys(gwr_floors, vis_h, modern, high_rise):
    """(storey height, rows of windows) for a visible height; rows is None = up to the roof."""
    usual = 3.25 if modern else 2.95
    if not gwr_floors:
        return usual, None
    each = vis_h / gwr_floors
    if each <= 4.6:
        return max(2.55, min(3.65, (vis_h - 0.8) / gwr_floors)), None
    if high_rise:
        return usual, None          # the register counts too few floors
    if each <= HALL_STOREY:
        return (vis_h - 0.8) / gwr_floors, gwr_floors       # high storeys (offices, schools): spread up to the roof
    return 3.65, gwr_floors         # a hall or a silo: no more rows than floors


def applies(obj_art, sacral, perimeter, vis_h, floor_h, rows):
    if sacral or obj_art in NO_STOREYS:
        return False
    n = vis_h / min(3.65, floor_h)
    n = n if rows is None else min(rows, n)
    return n > TALL_STOREYS or perimeter * min(n, 6) / 3.4 > LONG_WINDOWS


def curve_pieces(facades):
    """ids of the narrow facades that belong to a rounded wall: one that goes on at a slight angle at either end."""
    ends = {}
    for f in facades:
        u0, _, u1, _ = f.poly.bounds
        for u in (u0, u1):
            x, z = f.at(u)
            ends.setdefault((round(x), round(z)), []).append((f, x, z))
    out = set()
    for f in facades:
        if f.width >= 2.4:
            continue
        u0, _, u1, _ = f.poly.bounds
        for u in (u0, u1):
            x, z = f.at(u)
            near = [e for i in (-1, 0, 1) for j in (-1, 0, 1) for e in ends.get((round(x) + i, round(z) + j), ())]
            if any(g is not f and math.hypot(x - gx, z - gz) < 0.4 and 0.75 < f.nx * g.nx + f.nz * g.nz < 0.998 for g, gx, gz in near):
                out.add(id(f))
    return out


def find_door(shape, walls):
    """(facade, u, floor height) of the entrance: on the first of these walls that stands on the ground somewhere,
    as near to its middle as possible (not on the roof of an annex in front of it)."""
    for f in walls:
        u0, _, u1, _ = f.seen.bounds
        um = 0.5 * (u0 + u1)
        fits = prep(f.seen.buffer(0.05))
        for i in range(2 * int((u1 - u0) / 2 - 1.3) + 1):
            u = um + (0.5 * ((i + 1) // 2)) * (1 if i % 2 else -1)
            foot = f.bottom(u)
            if foot is None or not u0 + 1.25 < u < u1 - 1.25:
                continue
            ground = shape.sample_h(*f.at(u, 0.5))
            if foot - ground < 1.2 and fits.contains(box(u - 1.2, max(foot, ground) + 0.3, u + 1.2, max(foot, ground) + 2.6)):
                return f, u, max(foot, ground)
    return None, None, None


def place(shape, style, floor_h, rows, flats, has_shops, faces_street):
    """(window records [x, y, z, yaw, style], door records [x, y, z, yaw])."""
    wins, doors = [], []
    high = [f for f in shape.facades if f.seen.bounds[3] - f.seen.bounds[1] >= 2.4]
    curved = curve_pieces([f for f in high if f.width >= 0.7]) if style == 2 else set()
    walls = [f for f in high if f.width >= 2.4 or id(f) in curved]
    if not walls:
        return wins, doors

    def mid(f):
        b = f.seen.bounds
        return f.at(0.5 * (b[0] + b[2]))

    street = {id(f): faces_street(*mid(f), f.nx, f.nz) for f in walls}
    on_ground = [f for f in walls if f.seen.bounds[1] < shape.datum + 1.5 and f.width >= 4.2]
    front, door_u, door_y = find_door(shape, sorted(on_ground, key=lambda f: (not street[id(f)], -f.seen.area)))
    top = max(f.poly.bounds[3] for f in walls)
    n_rows = rows if rows is not None else max(1, int((top - shape.datum) / floor_h))
    spacing = 3.1
    if style != 2:
        spacing = max(spacing, sum(f.seen.area for f in walls) / floor_h / MAX_SINGLE)

    for f in walls:
        piece = f.width < 2.4      # one flat piece of a rounded wall: a single pane from edge to edge
        room = f.seen.buffer(-0.06 if piece else -0.22, join_style=2)
        if room.is_empty:
            continue
        u0, y_lo, u1, y_hi = room.bounds
        fits = prep(room)
        if f is front:
            x, z = f.at(door_u, OUT)
            if style == 2 or has_shops:
                wins.append([x, door_y + 1.25, z, f.yaw, float(ENTRANCE)])
            else:
                doors.append([x, door_y + 1.15, z, f.yaw])
        # storeys are counted from the building's ground level; on a slope the downhill walls reach below it
        for k in range(-max(0, int((shape.datum - y_lo) / floor_h)), n_rows):
            y0 = shape.datum + k * floor_h + 0.95
            if y0 + ROW_H > y_hi:
                break
            if y0 < y_lo:
                continue
            if k == 0 and has_shops and street[id(f)]:
                n = int((u1 - u0 - 0.4) / 3.4)
                done = False
                for i in range(n):
                    u = 0.5 * (u0 + u1) + (i - (n - 1) / 2) * 3.4
                    if f is front and abs(u - door_u) < 2.8:
                        continue
                    gx, gz = f.at(u, 0.5)
                    g = shape.sample_h(gx, gz)
                    if abs(g - shape.datum) < 0.9 and fits.contains(box(u - 1.35, g + 0.35, u + 1.35, g + 2.5)):
                        x, z = f.at(u, OUT)
                        wins.append([x, g + 1.45, z, f.yaw, float(SHOP)])
                        done = True
                if done:
                    continue
            by_door = 1.7 if f is front and y0 < door_y + 2.8 and y0 + ROW_H > door_y else 0.0
            if style == 2:
                n = max(1, int((u1 - u0) / CELL))
                w = (u1 - u0) / n
                run = []
                for i in range(n + 1):
                    u = u0 + (i + 0.5) * w
                    ok = i < n and fits.contains(box(u - w / 2 + 0.02, y0, u + w / 2 - 0.02, y0 + ROW_H)) and not (by_door and abs(u - door_u) < by_door + w / 2)
                    if ok:
                        run.append(u)
                    elif run:
                        if len(run) * w >= (0.6 if piece else 1.6):
                            x, z = f.at(0.5 * (run[0] + run[-1]), OUT)
                            wins.append([x, y0 + ROW_H / 2, z, f.yaw, (ROW_FLATS if flats else ROW_OFFICE) + round(len(run) * w, 1)])
                        run = []
            else:
                n = max(1, int((u1 - u0 - 1.5) / spacing) + 1)
                for i in range(n):
                    u = 0.5 * (u0 + u1) + (i - (n - 1) / 2) * spacing
                    if by_door and abs(u - door_u) < by_door:
                        continue
                    if fits.contains(box(u - 0.6, y0 - 0.05, u + 0.6, y0 + 1.4)):
                        x, z = f.at(u, OUT)
                        wins.append([x, y0 + 0.7, z, f.yaw, float(style)])
    return wins, doors
