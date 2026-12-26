"""
Fountains and drinking taps -> app/public/data/<map>/tlm/fountains.json, drawn by app/src/v3/layers/fountains.layer.ts.

Where they may be: spots.py merges the town's furniture register (which lists taps and fountains without a type), the
land survey (`Brunnen` outlines), the town's POI list and OpenStreetMap. What is really there: ../spot_reviews.json,
from photos (../review_spots.py). A fountain is drawn only if a photo showed it and what kind it is: a spot without a
verdict (another map, a new area) is NOT drawn. manifest.props.fountains (the raw register) is no longer read.

  fountains [{"id", "at": [x, z, yaw], "kind", "ring": [[a, b]..], "h", "mat", "post", "postAt", "side", "flowers", "model", "y", "parts"}]
            ring = outer edge of the basin in the fountain's own frame (a along yaw): the surveyed outline where it is
            the basin, else the size read off the photos. "model" = one of app/src/v3/layers/fountainModels.ts.
            "y" = height it stands at where that is not the ground (the lake, a garage lid); "parts" = traced basins, blocks, bowls ...
  removed   [[x, z], ...] spots that turned out to be no fountain: tlm_water.py puts no pool there either

Runs before every bake that keeps clear of fountains (_common.World reads this file).
Run:  python data_pipeline\\tlm_layers\\bake_fountains.py [--region <id>]
"""
import spots as S
from _common import *
from _common import V4_DIR, os, struct

DRAWN = ("tap", "trough", "round_basin", "column_fountain", "modern_basin", "art_fountain", "water_jet", "floor_jets")
GONE = ("not_visible", "not_a_fountain", "gone")
# Rim heights (m) where no photo from the ground gives one
RIM = {"trough": 0.6, "round_basin": 0.6, "column_fountain": 0.75, "modern_basin": 0.4, "art_fountain": 0.4}


def bearing_yaw(deg):
    """Compass bearing of the +a axis -> yaw (a point (a, 0) lies at (a cos yaw, -a sin yaw))."""
    return math.radians(90.0 - deg)


def outline(b):
    """Basin outline from the reviewed size, in the fountain's frame."""
    l, w, shape = b["length"], b["width"], b["shape"]
    n = {"octagon": 8, "hexagon": 6, "round": 20, "oval": 20}.get(shape)
    if n:
        t0 = math.pi / n if n < 20 else 0.0
        k = 1 / math.cos(math.pi / n) if n < 20 else 1.0  # (a size is measured across the flats)
        return [(l / 2 * k * math.cos(t0 + i * 2 * math.pi / n), w / 2 * k * math.sin(t0 + i * 2 * math.pi / n)) for i in range(n)]
    if shape == "half_round":
        return [(l / 2 * math.cos(i * math.pi / 10), w * math.sin(i * math.pi / 10) - w / 2) for i in range(11)]
    if shape == "rounded_rectangle":
        r = min(l, w) * 0.25
        return [(su * (l / 2 - r) + r * math.cos(a), sv * (w / 2 - r) + r * math.sin(a))
                for su, sv, a0 in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)) for a in (math.radians(a0 + 30 * i) for i in range(4))]
    return [(-l / 2, -w / 2), (l / 2, -w / 2), (l / 2, w / 2), (-l / 2, w / 2)]


def local(ring, x, z, yaw):
    (ux, uz), (vx, vz) = rect_axes(yaw)
    return [((px - x) * ux + (pz - z) * uz, (px - x) * vx + (pz - z) * vz) for px, pz in ring]


SHORT = {"kind": "k", "height": "h", "thickness": "t", "diameter": "d", "colour": "c", "style": "s"}


def part(p, to_frame):
    """One traced part of a fountain in the short form of the layer; places and outlines in the fountain's frame."""
    out = {b: p[a] for a, b in SHORT.items() if p.get(a) not in (None, "")}
    if p.get("line"):
        out["r"] = [to_frame(q) for q in p["line"]]
    elif p.get("shape") and p.get("size"):
        ang = bearing_yaw(p.get("bearing", 0))
        (ux, uz), (vx, vz) = rect_axes(ang)
        e, n = p["at"]
        out["r"] = [to_frame((e + a * ux + b * vx, n - (a * uz + b * vz))) for a, b in outline({"length": p["size"][0], "width": p["size"][1], "shape": p["shape"]})]
    elif p.get("at"):
        out["a"] = to_frame(p["at"])
    if p.get("water_to"):
        out["to"] = to_frame(p["water_to"])
    if p.get("dry"):
        out["dry"] = 1
    return out


def clear_walls(fountains):
    """The land survey also files some basins as `Mauer`: takes those walls (and their solid tops) out of av_structures.bin."""
    path = os.path.join(V4_DIR, "av_structures.bin")
    if not os.path.exists(path):
        return
    with open(path, "rb") as f:
        raw = f.read()
    hd = list(struct.unpack("<5I", raw[:20]))
    body = np.frombuffer(raw, np.float32, offset=20)
    zones = []
    for f in fountains:
        if f.get("ring"):
            (ux, uz), (vx, vz) = rect_axes(f["at"][2])
            q = Polygon([(f["at"][0] + a * ux + b * vx, f["at"][1] + a * uz + b * vz) for a, b in f["ring"]]).buffer(0.4)
            zones.append((q, q.bounds))
    # a surveyed wall round a small court is filled to its outer edge: where that lid lies over a fountain, the whole wall goes
    lids = body[hd[0]: hd[0] + hd[1]].reshape(-1, 9)
    corner = [[(round(float(t[c]), 2), round(float(t[c + 2]), 2)) for c in (0, 3, 6)] for t in lids]
    by = {}
    for i, cs in enumerate(corner):
        for c in cs:
            by.setdefault(c, []).append(i)
    lid, rim = set(), set()
    for f in fountains:
        x, z = f["at"][:2]
        spot, e = Point(x, z).buffer(max(0.3, 0.8 * f["r"])), max(0.3, 0.8 * f["r"])
        near = np.flatnonzero((lids[:, [0, 3, 6]].min(1) <= x + e) & (lids[:, [0, 3, 6]].max(1) >= x - e) & (lids[:, [2, 5, 8]].min(1) <= z + e) & (lids[:, [2, 5, 8]].max(1) >= z - e))
        over = [(i, Polygon(corner[i]).buffer(0).intersection(spot).area) for i in near if i not in lid]
        if sum(a for _, a in over) < 0.25 * spot.area:  # (a wall that only touches the rim stays)
            continue
        stack = [i for i, a in over if a > 0]
        while stack:
            i = stack.pop()
            if i not in lid:
                lid.add(i)
                rim.update(corner[i])
                stack += [j for c in corner[i] for j in by[c] if j not in lid]
    parts, gone, at = [], 0, 0
    for k, n in enumerate(hd):
        part = body[at: at + n]
        at += n
        if k < 2 and n:
            t = part.reshape(-1, 9)
            keep = np.ones(len(t), dtype=bool)
            if k == 1 and lid:
                keep[list(lid)] = False
            if k == 0 and rim:
                keep &= np.array([not all((round(float(a[c]), 2), round(float(a[c + 2]), 2)) in rim for c in (0, 3, 6)) for a in t])
            for q, (x0, z0, x1, z1) in zones:
                near = np.flatnonzero((t[:, [0, 3, 6]].min(1) > x0) & (t[:, [0, 3, 6]].max(1) < x1) & (t[:, [2, 5, 8]].min(1) > z0) & (t[:, [2, 5, 8]].max(1) < z1))
                for i in near:
                    if all(q.contains(Point(t[i, c], t[i, c + 2])) for c in (0, 3, 6)):
                        keep[i] = False
            gone += int((~keep).sum())
            part = t[keep].ravel()
            hd[k] = len(part)
        parts.append(part)
    if gone:
        with open(path, "wb") as f:
            f.write(struct.pack("<5I", *hd) + np.concatenate(parts).astype(np.float32).tobytes())
    print(f"  {gone} wall triangles of the survey taken out of basins")


def main():
    w = World()
    spots = S.fountain_spots()
    lost = S.match_reviews(spots, S.load_reviews("fountains"), "fountains")
    out, removed, kinds, unreviewed, inside = [], [], {}, 0, []
    for s in spots:
        v = s["review"]
        if v is None:
            unreviewed += 1
            continue
        if v["is"] not in DRAWN:
            if v["is"] in GONE:
                removed.append([r2(s["x"]), r2(s["z"])])
            kinds[v["is"]] = kinds.get(v["is"], 0) + 1
            continue
        b = v.get("basin")
        e, n = v.get("shift") or (0.0, 0.0)
        x, z = s["x"] + e, s["z"] - n
        yaw = bearing_yaw(v["face"] if "face" in v else b["bearing"] if b else 0.0)
        surveyed = s["poly"] is not None and v.get("outline") is True
        if surveyed:
            poly = s["poly"].simplify(0.06)
            x, z = poly.centroid.x, poly.centroid.y
            ring = local(list(poly.exterior.coords)[:-1], x, z, yaw)
        elif b:
            by = bearing_yaw(b["bearing"])
            (ux, uz), (vx, vz) = rect_axes(by)
            ring = local([(x + p * ux + q * vx, z + p * uz + q * vz) for p, q in outline(b)], x, z, yaw)
        else:
            ring = []
        if len(ring) >= 3 and Polygon(ring).exterior.is_ccw is False:
            ring = ring[::-1]
        size = max([math.hypot(*p) for p in ring], default=0.4)
        f = {"id": s["id"], "at": [r2(x), r2(z), r2(yaw, 3)], "kind": v["is"], "r": r2(size)}
        if ring:
            f["ring"] = [[r2(p), r2(q)] for p, q in ring]
            f["h"] = r2((b or {}).get("height") or RIM.get(v["is"], 0.5))
            if b and b.get("wall"):
                f["wall"] = b["wall"]
        if v.get("material"):
            f["mat"] = v["material"]
        if v.get("post", "none") != "none":
            f["post"] = v["post"]
            if v.get("post_at"):
                f["postAt"] = [r2(q) for q in local([(s["x"] + v["post_at"][0], s["z"] - v["post_at"][1])], x, z, yaw)[0]]
        if v.get("side_basin"):
            q = v["side_basin"]
            f["side"] = [*(r2(c) for c in local([(s["x"] + q["centre"][0], s["z"] - q["centre"][1])], x, z, yaw)[0]), r2(q["length"]), r2(q["width"])]
        for key in ("flowers", "model"):
            if v.get(key):
                f[key] = v[key]
        if v.get("parts"):
            f["parts"] = [part(p, lambda q: [r2(c) for c in local([(s["x"] + q[0], s["z"] - q[1])], x, z, yaw)[0]]) for p in v["parts"]]
        if w.lake(x, z):
            f["y"] = 0.24  # out in the lake: stands on the water
        else:  # on the raised lid of an underground garage: stands on it, not in it
            lid = w.roof_height(x, z, around=True)
            if lid is not None and 0.05 < lid - float(w.height(x, z)) < 2.5:
                f["y"] = r2(lid)
        if w.building(x, z, walls=False)[0]:
            inside.append(f"{s['id']} ({x:.0f}, {z:.0f})")
        out.append(f)
        kinds[v["is"]] = kinds.get(v["is"], 0) + 1
    # one real fountain that two sources place apart
    kept = []
    for f in sorted(out, key=lambda f: ("model" not in f, "ring" not in f, -f["r"])):
        twin = next((k for k in kept if math.dist(f["at"][:2], k["at"][:2]) < max(1.0, 0.7 * k["r"])), None)
        if twin:
            print(f"  {f['id']} is the same fountain as {twin['id']}")
            continue
        kept.append(f)
    kept.sort(key=lambda f: f["id"])
    print(f"  {len(spots)} spots: {kinds}, {unreviewed} never checked (not drawn)")
    if inside:
        print(f"  under a roof or in a house: {', '.join(inside)}")
    clear_walls(kept)
    print(f"[fountains] {len(kept)} drawn, {sum('model' in f for f in kept)} with their own model, {len(removed)} left out")
    write_json("fountains.json", {"fountains": kept, "removed": removed,
                                  "stats": {"spots": len(spots), "drawn": len(kept), "kinds": kinds, "neverChecked": unreviewed, "lostReviews": lost}})


if __name__ == "__main__":
    main()
