"""
Sports grounds -> app/public/data/<map>/tlm/sports.json, drawn by app/src/v3/layers/tlmSports.layer.ts.

Where they are: spots.py (swissTLM3D `Sportplatz` outlines, plus the pitches, tracks, skate parks, minigolf
and riding arenas only OpenStreetMap has). swissTLM3D calls every one of them just "Sportplatz".
What they are: the verdict in ../spot_reviews.json, found by looking at photos (../review_spots.py). It gives the
surface, its colour and every playing field on it, in metres from the centre of the outline.
A place without a verdict (a new area, another map) gets a sport only where the data make it certain:
  tennis            the outline is a tennis court to the half metre (23.8 x 11 m: nothing else has that size),
                    or OpenStreetMap says tennis and it is as large as a court with its run-off
  football          OpenStreetMap says soccer and it has the size of a full pitch
  beach volleyball, basketball   OpenStreetMap says so and the size fits
and otherwise a plain surface in the colour of the aerial photo, without lines, goals, nets or hoops.
`Scheibenstand` lines (shooting range targets) are not drawn; only `Laufbahn` lines are running tracks.

  grounds  {"id", "at": [x, z, yaw], "surf", "col", "ring": [[u, v]..], "holes", "lvl", "edge", "inner", "fields", "kit"}
           (at a height "y": a court on a flat roof)
  tracks   {"pts": [[x, z]..], "width", "lanes", "col", "line"}
Skipped: grounds mostly under buildings, on the lake, on a road or a railway, or outside the map.

Run:  python data_pipeline\\tlm_layers\\tlm_sports.py [--region <id>]
"""
import os

from PIL import Image

import spots as S
from _common import *
from _common import CHUNK_DIR, HEADER_N, R, struct

KITS = ("skatepark", "pumptrack", "minigolf", "equestrian", "boules")
SEAM = 1.3  # m: neighbouring courts of one surface nearer than this share it
SOLID = {"sports_ground", "plain_surface", "unclear"}


# ---------- without a verdict ----------
_tiles = {}


def photo_colour(poly):
    """Mean colour of the cached aerial photo inside the outline, as one of the layer's paint names (None: no photo)."""
    inner = poly.buffer(-1.5)
    pts = grid_in(inner if not inner.is_empty else poly, 2.0, 2.0, 0.0)
    cols = []
    for x, z in pts[:, :2] if len(pts) else []:
        e, n = x + R.ORIGIN_E, R.ORIGIN_N - z
        key = (int(e // 1000), int(n // 1000))
        if key not in _tiles:
            path = R.raw("swissimage", f"swissimage_{key[0]}_{key[1]}_2m.tif")
            _tiles[key] = np.array(Image.open(path).convert("RGB")) if os.path.exists(path) else None
        t = _tiles[key]
        if t is not None:
            k = t.shape[0] / 1000
            cols.append(t[min(t.shape[0] - 1, int((1000 - n % 1000) * k)), min(t.shape[1] - 1, int(e % 1000 * k))])
    if not cols:
        return None
    r, g, b = np.median(np.array(cols, float), axis=0)
    if g > r * 1.04 and g > b * 1.06:
        return "grass"
    if b > r * 1.12:
        return "blue"
    if r > g * 1.22:
        return "orange_clay" if g > b * 1.12 else "brick_red"
    if r > b * 1.25 and r + g + b > 420:
        return "sand"
    light = (r + g + b) / 3
    return "light_grey" if light > 170 else "grey" if light > 95 else "dark_grey"


def guess(s, L, W):
    tags = (s["hint"].get("osm") or [{}])[0]
    sport, made = tags.get("sport", ""), tags.get("surface", "")
    seen = photo_colour(s["poly"])
    near = lambda a, b, tol: abs(L - a) <= tol and abs(W - b) <= tol
    out = {"is": "plain_surface", "surface": "asphalt", "colour": seen or "grey", "fields": [], "guess": True}
    if seen == "grass" or (seen is None and made in ("", "grass")):
        out.update({"is": "plain_lawn", "surface": "natural_grass", "colour": "green"})
        if made in ("artificial_turf", "tartan"):
            out.update({"is": "plain_surface", "surface": "artificial_turf"})
    elif made == "clay" or (seen == "orange_clay" and (sport == "tennis" or near(23.77, 10.97, 0.5))):
        out.update({"surface": "clay", "colour": "orange_clay"})
    elif seen == "orange_clay":
        out.update({"surface": "rubber", "colour": "brick_red"})
    elif made == "sand" or seen == "sand":
        out.update({"surface": "sand", "colour": "sand"})
    box = lambda l, w: [-l / 2, l / 2, -w / 2, w / 2]
    if near(23.77, 10.97, 0.5) or (sport == "tennis" and 22 <= L <= 42 and 9.5 <= W <= 21):
        out.update({"is": "sports_ground", "fields": [{"sport": "tennis", "box": box(23.77, 10.97), "lines": "white", "net": True}]})
        out["ground"] = box(max(L, 34.0), max(W, 16.5)) if near(23.77, 10.97, 1.0) else None
        if out["surface"] == "natural_grass":
            out.update({"surface": "artificial_turf", "colour": "green"})
    elif sport == "soccer" and 88 <= L <= 120 and 45 <= W <= 80:
        out.update({"is": "sports_ground", "surface": "artificial_turf" if made == "artificial_turf" else "natural_grass", "colour": "green",
                    "fields": [{"sport": "football", "box": box(L, W), "lines": "white", "goals": 2}]})
    elif sport == "beachvolleyball" and L <= 30 and W <= 18:
        out.update({"is": "sports_ground", "surface": "sand", "colour": "sand",
                    "fields": [{"sport": "beach_volleyball", "box": box(min(16, L - 0.4), min(8, W - 0.4)), "lines": "blue", "net": True}]})
    elif sport == "basketball" and 22 <= L <= 34 and 12 <= W <= 20:
        out.update({"is": "sports_ground", "surface": "asphalt",
                    "fields": [{"sport": "basketball", "box": box(min(28, L - 0.6), min(15, W - 0.6)), "lines": "white", "hoops": 2}]})
        if seen == "grass":
            out["colour"] = "green"
    elif sport == "equestrian" and made in ("sand", ""):
        out.update({"is": "sports_ground", "surface": "sand", "colour": "sand", "fields": [{"sport": "equestrian", "box": box(L, W)}]})
    return out


# ---------- verdict -> what the game draws ----------
def rounded(box, r):
    u0, u1, v0, v1 = box
    r = min(r or 0, (u1 - u0) / 2.05, (v1 - v0) / 2.05)
    if r < 0.5:
        return [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
    out = []
    for cu, cv, a0 in ((u1 - r, v1 - r, 0), (u0 + r, v1 - r, 90), (u0 + r, v0 + r, 180), (u1 - r, v0 + r, 270)):
        out += [(cu + r * math.cos(math.radians(a0 + k * 15)), cv + r * math.sin(math.radians(a0 + k * 15))) for k in range(7)]
    return out


def to_frame(poly, cx, cz, yaw):
    (ux, uz), (vx, vz) = rect_axes(yaw)
    f = lambda ring: [((x - cx) * ux + (z - cz) * uz, (x - cx) * vx + (z - cz) * vz) for x, z in list(ring.coords)[:-1]]
    return f(poly.exterior), [f(h) for h in poly.interiors]


def world_poly(ring, cx, cz, yaw):
    (ux, uz), (vx, vz) = rect_axes(yaw)
    return Polygon([(cx + u * ux + v * vx, cz + u * uz + v * vz) for u, v in ring]).buffer(0)


def outer_end(b, d, ground):
    """-1 where the near end of a one-sided field (one hoop, a sand pit) is its lower one: the end closer to the ground's edge."""
    lo, hi = (b[2] - ground[2], ground[3] - b[3]) if d else (b[0] - ground[0], ground[1] - b[1])
    return -1 if lo < hi else 1


def extras(v):
    """Single objects and a pump track's riding line, as traced from the photos."""
    out = {}
    if v.get("pieces"):
        out["pieces"] = [[p["kind"], *(r2(q) for q in p["at"]), *(r2(q) for q in p["size"]), round(p["turn"]), *([p["height"]] if p.get("height") else [])]
                         for p in v["pieces"]]
    if v.get("path"):
        out["path"] = [[r2(a), r2(b)] for a, b in v["path"]]
        out["pathWidth"] = v.get("path_width") or 2.2
    return out


def painted(inner, oval, cx, cz, yaw):
    """Patches of another colour: [[ring in the ground's frame, colour], ...]; `in_oval` ones end at the running track."""
    out = []
    for i in inner or []:
        if "ring" in i:
            ring = i["ring"]
        else:
            u0, u1, v0, v1 = i["box"]
            ring = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
        if oval is not None and i.get("in_oval"):
            cut = world_poly(ring, cx, cz, yaw).intersection(oval)
            if cut.geom_type != "Polygon" or cut.is_empty:
                continue
            ring = to_frame(cut.simplify(0.2), cx, cz, yaw)[0]
        out.append([[[r2(a, 1), r2(b, 1)] for a, b in ring], i["colour"]])
    return out


def playing(fields, cx, cz, yaw, ground, placed):
    """The playing fields of one ground in the short form the layer reads. `placed`: every field so far (kind, x, z)."""
    fs, before = [], list(placed)
    (ux, uz), (vx, vz) = rect_axes(yaw)
    for f in fields:
        b = [float(q) for q in f["box"]]
        if f["sport"] in KITS or b[1] - b[0] < 1 or b[3] - b[2] < 1:
            continue
        d = 1 if f.get("long_side") == "v" else 0
        u, q = (b[0] + b[1]) / 2, (b[2] + b[3]) / 2
        at = (cx + u * ux + q * vx, cz + u * uz + q * vz)
        if any(k == f["sport"] and math.dist(at, p) < 3 for k, p in before):  # the neighbour's entry already has it
            continue
        placed.append((f["sport"], at))
        j = {"s": f["sport"], "b": [r2(a) for a in b]}
        if d:
            j["d"] = 1
        if f.get("lines") not in (None, "none"):
            j["c"] = f["lines"]
        for key, short in (("goals", "g"), ("goal_width_m", "gw"), ("hoops", "h"), ("lanes", "lanes")):
            if f.get(key):
                j[short] = f[key]
        if f.get("net"):
            j["n"] = 1
        # which end the hoop, the sand or the throwing ring is at (the ring is at the lower end in the layer)
        if f["sport"] in ("half_basketball", "long_jump") and (f.get("end") or outer_end(b, d, ground)) < 0:
            j["e"] = -1
        if f["sport"] == "throwing" and f.get("end") == 1:
            j["e"] = -1
        if f.get("turn"):
            j["t"] = f["turn"]
        if f.get("pit") is not None and f["sport"] == "long_jump":
            j["p"] = f["pit"]
        fs.append(j)
    return fs


def seams(kept):
    """Strips that close the hairline gaps between neighbouring grounds of the same surface (courts of one clay area)."""
    same, out = {}, []
    for shape, g in kept:
        if g["surf"] != "lawn" and "y" not in g:
            same.setdefault((g["surf"], g.get("col"), g.get("lvl", 0)), []).append(shape)
    for (surf, col, lvl), shapes in same.items():
        for i, a in enumerate(shapes):
            for b in shapes[i + 1:]:
                if a.distance(b) > SEAM:
                    continue
                both, d = unary_union([a, b]), SEAM / 2 + 0.05
                gap = both.buffer(d, join_style="mitre").buffer(-d, join_style="mitre").difference(both).buffer(0.03, join_style="mitre")
                for q in getattr(gap, "geoms", [gap]):
                    if q.geom_type != "Polygon" or q.area < 0.2:
                        continue
                    c = q.centroid
                    g = {"id": f"seam:{len(out)}", "at": [r2(c.x), r2(c.y), 0.0], "surf": surf, "ring": [[r2(p[0] - c.x), r2(p[1] - c.y)] for p in list(q.exterior.coords)[:-1]]}
                    if col:
                        g["col"] = col
                    if lvl:
                        g["lvl"] = lvl
                    out.append((q, g))
    return out


def roof_level(w, shape, yaw):
    """Height of the flat roof a ground lies on (None if the roof is not flat or not drawn there)."""
    g = grid_in(shape.buffer(-1), 3.0, 3.0, yaw)
    ys = [w.roof_height(x, z, around=True) for x, z in g[:, :2]]
    ys = [y for y in ys if y is not None]
    if len(ys) < 0.85 * len(g) or not ys:
        return None
    mid = float(np.median(ys))
    return mid if np.mean(np.abs(np.array(ys) - mid) < 0.35) > 0.85 else None


def fell(shapes):
    """Takes the trees that stand inside these outlines out of the chunk files. Returns how many."""
    zones = {}
    for q in shapes:
        if q.is_empty:
            continue
        x0, z0, x1, z1 = q.bounds
        for cx in range(int(x0 // CHUNK), int(x1 // CHUNK) + 1):
            for cz in range(int(z0 // CHUNK), int(z1 // CHUNK) + 1):
                zones.setdefault((cx, cz), []).append(q)
    gone = 0
    for (cx, cz), shapes in zones.items():
        path = os.path.join(CHUNK_DIR, f"b_{cx}_{cz}.bin")
        if not os.path.exists(path):
            continue
        with open(path, "rb") as f:
            raw = f.read()
        hd = list(struct.unpack(f"<{HEADER_N}I", raw[: HEADER_N * 4]))
        at = HEADER_N * 4 + (sum(hd[:15]) + hd[15] * 5 + hd[16] * 4) * 4
        trees = np.frombuffer(raw, np.float32, hd[17] * 5, at).reshape(-1, 5)
        keep = np.array([not any(q.contains(Point(t[0], t[2])) for q in shapes) for t in trees], dtype=bool)
        if keep.all():
            continue
        gone += int((~keep).sum())
        end = at + hd[17] * 20
        hd[17] = int(keep.sum())
        with open(path, "wb") as f:
            f.write(struct.pack(f"<{HEADER_N}I", *hd) + raw[HEADER_N * 4: at] + trees[keep].tobytes() + raw[end:])
    return gone


def main():
    w = World()
    spots = S.sports_spots()
    lost = S.match_reviews(spots, S.load_reviews("sports"), "sports")
    inside = WORLD.buffer(-1)
    grounds, tracks, skipped, tally, fields_at = [], [], [], {}, []

    def skip(s, why):
        skipped.append({"id": s["id"], "reason": why, "x": r2(s["x"], 0), "z": r2(s["z"], 0)})

    for s in spots:
        cx, cz, L, W, yaw = min_rect(s["poly"])
        v = s["review"]
        if s["hint"].get("survey") == "Scheibenstand":
            skip(s, "shooting range target")
            continue
        if v is None:
            if s["line"] is not None and s["hint"].get("survey") != "Laufbahn":
                skip(s, f"{s['hint'].get('survey') or 'track only OpenStreetMap has'}, not reviewed")
                continue
            if s["id"].startswith("osm:") and w.building(*s["poly"].centroid.coords[0])[0]:
                skip(s, "in or on a building")
                continue
            v = guess(s, L, W)
        elif v.get("size") and (abs(v["size"][0] - L) > 1.5 or abs(v["size"][1] - W) > 1.5):
            print(f"[sports] WARNING: the outline of {s['id']} was {v['size']} when it was reviewed and is {L:.1f} x {W:.1f} now")
        tally[v["is"]] = tally.get(v["is"], 0) + 1
        fields = v.get("fields") or []
        if any(p["kind"] == "throwing_circle" for p in v.get("pieces", [])):  # traced: its rings are single objects
            fields = [f for f in fields if f["sport"] != "throwing"]
        sports = {f["sport"] for f in fields}

        # running tracks: a band along the surveyed line or round an OpenStreetMap loop
        if s["hint"].get("survey") == "Laufbahn" or "running_track_oval" in sports:
            if v["is"] not in SOLID:
                continue
            t = next((f for f in fields if f["sport"] == "running_track_oval"), {})
            line = s["line"] if s["line"] is not None else LineString(s["poly"].exterior)
            width = v.get("width") or 7.0
            pts = [(x, z) for x, z in line.simplify(0.08).coords]
            if math.dist(pts[0], pts[-1]) < 12:
                pts = pts + [pts[0]] if pts[0] != pts[-1] else pts
                if s["line"] is not None:  # swissTLM3D surveys the kerb (398 m round a 400 m track): the lanes lie outside it
                    pts = list(Polygon(pts).buffer(0).buffer(width / 2).simplify(0.08).exterior.coords)
            if all(inside.contains(Point(p)) for p in pts):
                tracks.append({"pts": [[r2(x), r2(z)] for x, z in pts], "width": width, "lanes": t.get("lanes") or max(1, round(width / 1.22)),
                               "col": v.get("colour") or "brick_red", "line": "" if t.get("lines", "white") == "none" else t.get("lines", "white")})
            else:
                skip(s, "track reaches out of the map")
                continue
            oval = Polygon(pts).buffer(-width / 2 + 0.3) if s["line"] is not None else None
            if oval is None or oval.is_empty:
                continue
            out = {"id": s["id"], "at": [r2(cx), r2(cz), r2(yaw, 4)], "surf": "lawn", "ring": [[r2(a), r2(b)] for a, b in to_frame(oval.simplify(0.3), cx, cz, yaw)[0]]}
            if v.get("ring"):  # traced: the whole synthetic surface with everything on it
                oval = world_poly(v["ring"], cx, cz, yaw)
                out.update({"surf": v["surface"], "col": v["colour"], "ring": v["ring"], **extras(v)})
            out["inner"] = painted(v.get("inner"), oval, cx, cz, yaw)
            fs = playing([f for f in fields if f["sport"] != "running_track_oval"], cx, cz, yaw, v.get("ground") or [-L / 2, L / 2, -W / 2, W / 2], fields_at)
            if fs:
                out["fields"] = fs
            grounds.append((oval, out))
            continue

        if v["is"] not in SOLID and v["is"] != "plain_lawn":
            continue
        box = v.get("ground") or [-L / 2, L / 2, -W / 2, W / 2]
        kit = v.get("kit") or next((f["sport"] for f in fields if f["sport"] in KITS), None)
        odd = s["poly"].area < 0.88 * L * W and s["line"] is None  # not a rectangle: its own outline is better than a box
        if v.get("ring"):
            ring, holes = v["ring"], []
        else:
            ring, holes = to_frame(s["poly"].simplify(0.1), cx, cz, yaw) if odd else (rounded(box, v.get("corner")), [])
        shape = world_poly(ring, cx, cz, yaw)
        if not inside.contains(shape):
            cut = shape.intersection(inside)
            if cut.area < 0.5 * shape.area or cut.geom_type != "Polygon":
                skip(s, "outside the map")
                continue
            ring, holes, shape = *to_frame(cut, cx, cz, yaw), cut
        g = grid_in(shape, 2.0, 2.0, yaw)
        x, z = (g[:, 0], g[:, 1]) if len(g) else (np.array([cx]), np.array([cz]))
        part = {"on buildings": (w.houses_at(x, z).mean(), 0.35), "on the lake": (w.lake(x, z).mean(), 0.1), "on a road": (w.road(x, z).mean(), 0.45),
                "on rails": ((w.rail_dist(x, z) < 3.4).mean(), 0.05)}
        roof = roof_level(w, shape, yaw) if part["on buildings"][0] > 0.9 and not v.get("guess") else None
        if roof is not None:
            part = {}
        bad = next((f"{p:.0%} {k}" for k, (p, most) in part.items() if p > most), None)
        if bad:
            skip(s, bad)
            continue

        lawn = v.get("surface") == "natural_grass" and not any(f["sport"] == "football" or f.get("lines", "none") != "none" for f in fields)
        out = {"id": s["id"], "at": [r2(cx), r2(cz), r2(yaw, 4)], "surf": "lawn" if v["is"] == "plain_lawn" or lawn else v.get("surface") or "asphalt",
               "ring": [[r2(a), r2(b)] for a, b in ring]}
        if out["surf"] not in ("lawn", "natural_grass"):
            out["col"] = v.get("colour") or "grey"
        if roof is not None:
            out["y"] = r2(roof)
        if holes:
            out["holes"] = [[[r2(a), r2(b)] for a, b in h] for h in holes]
        out.update(extras(v))
        if v.get("edge") == "boards" and sports & {"street_hockey", "ice_rink"}:
            out["edge"] = "boards"
        if v.get("inner"):
            out["inner"] = painted(v["inner"], None, cx, cz, yaw)
        if kit:
            out["kit"] = kit
        fs = playing(fields, cx, cz, yaw, box, fields_at)
        # lanes and run-ups beside the ground have their own red surface, wherever nothing says otherwise
        if not v.get("ring"):
            for f in fields:
                if f["sport"] in ("running_track_straight", "long_jump"):
                    u0, u1, v0, v1 = f["box"]
                    strip = [(u0 - 0.1, v0 - 0.1), (u1 + 0.1, v0 - 0.1), (u1 + 0.1, v1 + 0.1), (u0 - 0.1, v1 + 0.1)]
                    if out["surf"] in ("lawn", "natural_grass") or world_poly(strip, cx, cz, yaw).difference(shape).area > 0.3 * (u1 - u0) * (v1 - v0):
                        out.setdefault("inner", []).append([[[r2(a, 1), r2(b, 1)] for a, b in strip], out.get("col") if out["surf"] == "rubber" else "brick_red"])
        if fs:
            out["fields"] = fs
        grounds.append((shape, out))

    # A smaller ground of another colour lies on top of the larger one; the same place twice is drawn once
    grounds.sort(key=lambda t: -t[0].area)
    kept = []
    for shape, g in grounds:
        under = [(q, o) for q, o in kept if q.intersection(shape).area > 1.0]
        twin = next((o for q, o in under if q.intersection(shape).area > 0.6 * q.union(shape).area and o.get("kit") == g.get("kit")
                     and (g.get("kit") or not g.get("fields"))), None)
        if twin:
            skipped.append({"id": g["id"], "reason": f"same place as {twin['id']}", "x": g["at"][0], "z": g["at"][1]})
            continue
        lvl = max([o.get("lvl", 0) + 1 for q, o in under if (o["surf"], o.get("col")) != (g["surf"], g.get("col")) and o["surf"] != "lawn"], default=0)
        if lvl and g["surf"] != "lawn":
            g["lvl"] = min(3, lvl)
        kept.append((shape, g))
    kept += seams(kept)
    # trees stand on no playing surface (their positions are good to a few metres only)
    hard = [shape.buffer(-0.4) for shape, g in kept if g["surf"] != "lawn" and not {"pieces", "path"} & set(g) and g.get("kit") not in ("minigolf", "pumptrack", "skatepark")]
    for _, g in kept:
        if g["surf"] == "lawn":  # on a lawn only the field itself is kept clear
            for f in g.get("fields", []):
                u0, u1, v0, v1 = f["b"]
                hard.append(world_poly([(u0, v0), (u1, v0), (u1, v1), (u0, v1)], *g["at"]).buffer(-0.5))
    print(f"  {fell(hard)} trees taken off playing surfaces")
    grounds = [g for _, g in kept]
    grounds.sort(key=lambda g: g["id"])

    count = {}
    print(f"  {sum(g['id'].startswith('seam') for g in grounds)} gaps between neighbouring courts closed")
    for g in grounds:
        for f in g.get("fields", []) + ([{"s": g["kit"]}] if "kit" in g else []):
            count[f["s"]] = count.get(f["s"], 0) + 1
    print(f"  verdicts {tally}")
    print(f"  {len(grounds)} grounds, fields {dict(sorted(count.items(), key=lambda t: -t[1]))}, {len(tracks)} track(s)")
    for q in skipped:
        print("  skipped:", q)
    write_json("sports.json", {"grounds": grounds, "tracks": tracks,
                               "stats": {"grounds": len(grounds), "fields": count, "verdicts": tally, "skipped": skipped, "lostReviews": lost}})


if __name__ == "__main__":
    main()
