"""
Windows of tall and long buildings.

Ordinary houses get single windows on at most six storeys (openings.py). A high-rise or a long block would then have
glass on its lowest storeys or on some of its walls only: here every visible wall gets rows from the ground to the roof.

  modern buildings   one record per storey and unbroken stretch of wall: a glazed row (style = ROW_OFFICE + width,
                     or ROW_FLATS + width for blocks of flats). The game cuts it into bays, so that a 25-storey tower
                     needs about 100 records and few triangles.
  older buildings    single windows as on any other house, spread evenly over all walls (at most MAX_SINGLE).
"""
import math

import openings as OP

ROW_OFFICE = 10.0       # window record style: 10 + width in m
ROW_FLATS = 1000.0      # window record style: 1000 + width in m
ROW_H = 1.55            # height of a glazed row (the game's bay geometry has the same height)
CELL = 1.7              # a row is made of cells this wide
MAX_SINGLE = 300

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


def place_rows(job, walls, wins):
    """Glazed rows of a modern building: one record [x, y, z, yaw, style] per storey and unbroken stretch of free wall
    (openings.py works out what is free)."""
    floor_h, rows = job.tall
    high = [f for f in walls if f.high_enough()]
    curved = curve_pieces([f for f in high if f.width >= 0.7])
    high = [f for f in high if f.width >= 2.4 or id(f) in curved]
    if not high:
        return
    top = max(f.poly.bounds[3] for f in high)
    n_rows = rows if rows is not None else max(1, int((top - job.datum) / floor_h))
    for f in high:
        piece = f.width < 2.4      # one flat piece of a rounded wall: a single pane from edge to edge
        least = 0.6 if piece else OP.MIN_PANE
        if piece:
            f.set_margin(0.06)
        room = f.room
        if room.is_empty:
            continue
        u0, y_lo, u1, y_hi = room.bounds
        n = max(1, int((u1 - u0) / CELL))
        w = (u1 - u0) / n
        # storeys are counted from the building's ground level; on a slope the downhill walls reach below it
        ys = [job.datum + k * floor_h + 0.95 + ROW_H / 2 for k in range(-max(0, int((job.datum - y_lo) / floor_h) + 1), n_rows)]
        ys = [y for y in ys if y - OP.ROW_DOWN > y_lo - 0.9 and y + OP.ROW_UP < y_hi + 0.9]
        ys = OP.settle(f, ys, 0.4, OP.ROW_DOWN, OP.ROW_UP)
        for y in OP.own_lines(f, ys, floor_h, n_rows, least / 2, OP.ROW_DOWN, OP.ROW_UP):
            free = f.gaps(y - OP.ROW_DOWN, y + OP.ROW_UP)
            run, had = [], len(wins)
            for i in range(n + 1 if free else 0):
                a = u0 + i * w
                ok = i < n and any(g0 <= a + 0.02 and a + w - 0.02 <= g1 for g0, g1 in free)
                depth = f.plane(a, a + w, y - OP.ROW_DOWN, y + OP.ROW_UP) if ok else None
                if run and (not ok or abs(depth - run[-1][1]) > 0.03):     # (a new record where the wall steps back)
                    width = round(len(run) * w, 1)
                    if width >= least:
                        wins.append(f.record(0.5 * (run[0][0] + run[-1][0]), y, (ROW_FLATS if job.flats else ROW_OFFICE) + width, width / 2, OP.ROW_DOWN, OP.ROW_UP))
                    run = []
                if ok:
                    run.append((a + w / 2, depth))
            if len(wins) == had and free:
                # too little is free for the cells of this wall: one pane as wide as the widest gap
                a, b = max(free, key=lambda g: g[1] - g[0])
                width = math.floor((b - a) * 10) / 10
                if width >= least:
                    wins.append(f.record(0.5 * (a + b), y, (ROW_FLATS if job.flats else ROW_OFFICE) + width, width / 2, OP.ROW_DOWN, OP.ROW_UP))
