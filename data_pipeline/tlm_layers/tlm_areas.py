"""
swissTLM3D land-use and leisure areas -> app/public/data/<map>/tlm/areas.json

Reads the map's tlm3d_nutzungsareal and tlm3d_freizeitareal caches (region.tlm_file; Zug:
raw/tlm3d_nutzungsareal_zug_v4.json, fetch with fetch_v4_tlm_layer.py
TLM_AREALE/swissTLM3D_TLM_NUTZUNGSAREAL / _FREIZEITAREAL). A missing cache counts as no areas.

Ground detail per OBJEKTART (positions only; heights are sampled at runtime):
  Obstanlage            rows of small fruit trees           -> fruitTrees [x, z, scale, tint]
  Reben                 vine rows along the fall line        -> vineRows [[x, z], ...]
  Friedhof              rows of headstones                   -> graves [x, z, yaw, variant]
  Schrebergartenareal   beds and sheds                       -> beds [x, z, yaw, len, wid], sheds [x, z, yaw]
  Oeffentliches Parkareal  flower beds (+ benches if < 2)    -> flowerBeds [x, z, r], benches [x, z, yaw]
  Schwimmbadareal       raft, diving platform, cabins        -> rafts, divers [x, z, yaw], cabins [x, z, yaw, n]
Other kinds (schools, hospitals, historic sites, zoo areas, ...) get nothing: their names are the names session's.

Run:  python data_pipeline\\tlm_layers\\tlm_areas.py [--region <id>]
"""
import random

from _common import *


def plane_gradient(w, poly):
    minx, minz, maxx, maxz = poly.bounds
    xs, zs = np.meshgrid(np.linspace(minx, maxx, 12), np.linspace(minz, maxz, 12))
    xs, zs = xs.ravel(), zs.ravel()
    ins = np.array([poly.contains(Point(a, b)) for a, b in zip(xs, zs)])
    if ins.sum() < 4:
        return 0.0, 0.0
    xs, zs = xs[ins], zs[ins]
    hs = w.height(xs, zs)
    A = np.column_stack([xs, zs, np.ones_like(xs)])
    (gx, gz, _), *_ = np.linalg.lstsq(A, hs, rcond=None)
    return float(gx), float(gz)


def orchard(w, poly, rng, out, stats):
    _, _, L, W, yaw = min_rect(poly)
    pts = grid_in(poly.buffer(-2.0), 7.0, 6.0, yaw, rng.uniform(0, 3), rng.uniform(0, 3))
    existing = w.trees_in(poly)
    kept = 0
    if len(pts):
        x = pts[:, 0] + np.array([rng.uniform(-0.6, 0.6) for _ in pts])
        z = pts[:, 1] + np.array([rng.uniform(-0.6, 0.6) for _ in pts])
        ok = w.free(x, z, r=2.4, allow_paved=False, need_grass=True) & (w.tree_dist(x, z) > 3.5)
        for a, b in zip(x[ok], z[ok]):
            out["fruitTrees"].append([r2(a), r2(b), r2(rng.uniform(0.85, 1.15)), rng.randint(0, 3)])
            kept += 1
        stats["skipped"] += int((~ok).sum())
    stats["drawn"] += kept
    stats.setdefault("existingTreesInside", 0)
    stats["existingTreesInside"] += existing


def vineyard(w, poly, rng, out, stats):
    gx, gz = plane_gradient(w, poly)
    g = math.hypot(gx, gz)
    if g < 1e-3:
        _, _, _, _, yaw = min_rect(poly)
        dx, dz = math.cos(yaw), -math.sin(yaw)
    else:
        dx, dz = gx / g, gz / g  # rows run down the fall line
    px, pz = -dz, dx
    c = poly.centroid
    minx, minz, maxx, maxz = poly.bounds
    R = math.hypot(maxx - minx, maxz - minz)
    inner = poly.buffer(-0.8)
    rows = 0
    for k in range(-int(R / 1.9), int(R / 1.9) + 1):
        ox, oz = c.x + px * k * 1.9, c.y + pz * k * 1.9
        line = LineString([(ox - dx * R, oz - dz * R), (ox + dx * R, oz + dz * R)])
        seg = inner.intersection(line)
        parts = [seg] if seg.geom_type == "LineString" else list(getattr(seg, "geoms", []))
        for p in parts:
            if p.is_empty or p.length < 3:
                continue
            n = max(2, int(p.length / 1.5) + 1)
            samples = [p.interpolate(i / (n - 1), normalized=True) for i in range(n)]
            xs = np.array([s.x for s in samples])
            zs = np.array([s.y for s in samples])
            ok = w.free(xs, zs, r=0.5, allow_paved=False, need_grass=True)
            run = []
            for a, b, f in zip(xs, zs, ok):
                if f:
                    run.append([r2(a), r2(b)])
                else:
                    stats["skipped"] += 1
                    if len(run) >= 3:
                        out["vineRows"].append(run)
                        rows += 1
                    run = []
            if len(run) >= 3:
                out["vineRows"].append(run)
                rows += 1
    stats["drawn"] += rows


def cemetery(w, poly, rng, out, stats):
    _, _, _, _, yaw = min_rect(poly)
    pts = grid_in(poly.buffer(-1.5), 1.5, 2.8, yaw)
    if not len(pts):
        return
    iu, iv = pts[:, 2].astype(int), pts[:, 3].astype(int)
    # paths: every 5th row and a cross path every 12 stones
    keep = (np.mod(iv, 5) != 0) & (np.mod(iu, 12) != 0)
    pts = pts[keep]
    x, z = pts[:, 0], pts[:, 1]
    # AV maps most grave fields as `uebrige_befestigte` (paved): allow paving, never buildings or roads
    ok = w.free(x, z, r=0.8, allow_paved=True) & (w.tree_dist(x, z) > 1.3)
    for a, b in zip(x[ok], z[ok]):
        out["graves"].append([r2(a), r2(b), r2(yaw + math.pi / 2, 3), rng.randint(0, 3)])
    stats["drawn"] += int(ok.sum())
    stats["skipped"] += int((~ok).sum())


def allotments(w, poly, rng, out, stats):
    _, _, _, _, yaw = min_rect(poly)
    plots = grid_in(poly.buffer(-3.0), 12.0, 9.0, yaw)
    (ux, uz), (vx, vz) = rect_axes(yaw)
    for x, z, _, _ in plots:
        if not w.free(x, z, r=3.0, allow_paved=False, need_grass=True)[0]:
            stats["skipped"] += 1
            continue
        sx, sz = x + ux * 4.0 + vx * 2.5, z + uz * 4.0 + vz * 2.5
        if w.free(sx, sz, r=1.6, allow_paved=False, trunk_clear=2.2)[0]:
            out["sheds"].append([r2(sx), r2(sz), r2(yaw + rng.choice([0, math.pi / 2]), 3)])
        for k in (-1, 1):
            bx, bz = x - ux * 1.5 + vx * k * 1.6, z - uz * 1.5 + vz * k * 1.6
            out["beds"].append([r2(bx), r2(bz), r2(yaw, 3), 5.5, 1.3])
        stats["drawn"] += 1


def park(w, poly, rng, out, stats, name):
    bench_inside = 0
    for bx, bz in w.benches:
        if poly.buffer(3).contains(Point(bx, bz)):
            bench_inside += 1
    inner = poly.buffer(-3.0)
    if inner.is_empty:
        return
    cand = grid_in(inner, 4.0, 4.0, 0.0)
    if not len(cand):
        return
    ok = w.free(cand[:, 0], cand[:, 1], r=2.2, allow_paved=False, need_grass=True) & (w.tree_dist(cand[:, 0], cand[:, 1]) > 2.5)
    cand = cand[ok][:, :2]
    if not len(cand):
        stats["skipped"] += 1
        return
    c = np.array([poly.centroid.x, poly.centroid.y])
    # farthest-point picks starting from the point nearest the centroid
    order = [int(np.argmin(((cand - c) ** 2).sum(1)))]
    want = 3 if poly.area > 5000 else 2
    while len(order) < min(want, len(cand)):
        d = np.min([((cand - cand[i]) ** 2).sum(1) for i in order], axis=0)
        j = int(np.argmax(d))
        if d[j] < 12 ** 2:
            break
        order.append(j)
    for i in order:
        x, z = cand[i]
        r = 1.8 if poly.area > 5000 else 1.4
        out["flowerBeds"].append([r2(x), r2(z), r])
        stats["drawn"] += 1
        if bench_inside < 2:
            # a bench 3.6 m from the bed, facing it
            for a in np.linspace(0, 2 * math.pi, 8, endpoint=False):
                bx, bz = x + math.cos(a) * 3.6, z + math.sin(a) * 3.6
                if w.free(bx, bz, r=1.2, allow_paved=True, trunk_clear=1.8)[0]:
                    # bench seat faces local +X after yaw (worldProps convention: back at +0.26 x)
                    # the sitter faces local -X, which rotation.y = yaw maps to (-cos yaw, sin yaw)
                    fx, fz = (x - bx) / 3.6, (z - bz) / 3.6
                    yaw = math.atan2(fz, -fx)
                    out["benches"].append([r2(bx), r2(bz), r2(yaw, 3)])
                    break
    stats.setdefault("parksWithBenchesAlready", 0)
    if bench_inside >= 2:
        stats["parksWithBenchesAlready"] += 1


def bath(w, poly, rng, out, stats, name):
    clip = poly.intersection(WORLD)
    if clip.is_empty or clip.area < 0.5 * poly.area:
        stats["skipped"] += 1
        stats.setdefault("skipReasons", []).append(f"{name}: outside the world")
        return
    c = clip.centroid
    # water direction: mean of lake samples around the area
    ring = grid_in(poly.buffer(70), 4.0, 4.0, 0.0)
    wet = ring[w.lake(ring[:, 0], ring[:, 1])] if len(ring) else ring
    if not len(wet):
        stats["skipped"] += 1
        stats.setdefault("skipReasons", []).append(f"{name}: no lake within 70 m")
        return
    land = grid_in(poly, 3.0, 3.0, 0.0)
    land = land[~w.lake(land[:, 0], land[:, 1])] if len(land) else land
    lc = land[:, :2].mean(0) if len(land) else np.array([c.x, c.y])
    # nearest water sample to the land centroid gives the beach direction
    k = int(np.argmin(((wet[:, :2] - lc) ** 2).sum(1)))
    d = wet[k, :2] - lc
    d /= max(1e-6, np.linalg.norm(d))
    # march to the shore
    shore = None
    for s in np.arange(0, 200, 1.0):
        p = lc + d * s
        if w.lake(p[0], p[1]):
            shore = p
            break
    if shore is None:
        stats["skipped"] += 1
        return
    yaw = math.atan2(d[0], d[1])  # rotation.y that turns local +Z to d
    placed = []

    def clear_of_ship(p, r):
        if w.ship_tree is None:
            return True
        dd, _ = w.ship_tree.query(p)
        return dd > r

    side = np.array([-d[1], d[0]])

    def water_ok(p, back, pier_clear):
        q = p - d * back
        return (w.lake(p[0], p[1]) and w.lake(q[0], q[1]) and clear_of_ship(p, 40)
                and float(w.pier_dist(p[0], p[1])[0]) > pier_clear)

    # raft 22-32 m offshore, slid sideways to stay > 7 m from any pier or jetty
    done = False
    for off in (24, 30, 20):
        for o in (0, 8, -8, 16, -16, 24, -24):
            raft = shore + d * off + side * o
            if water_ok(raft, 8, 7.0):
                out["rafts"].append([r2(raft[0]), r2(raft[1]), r2(yaw + rng.uniform(-0.3, 0.3), 3)])
                placed.append("raft")
                done = True
                break
        if done:
            break
    if not done:
        stats.setdefault("skipReasons", []).append(f"{name}: no raft spot clear of piers / ship route")
    for o in (10, -10, 0, 16, -16, 22, -22):
        dive = shore + d * 9 + side * o
        if water_ok(dive, 3, 5.0) and (not out["rafts"] or math.dist(dive, out["rafts"][-1][:2]) > 10):
            out["divers"].append([r2(dive[0]), r2(dive[1]), r2(yaw, 3)])
            placed.append("diving platform")
            break
    # cabins: a row on land 8-20 m back from the shore, sliding sideways to find room
    for back in (9, 13, 17, 21):
        done = False
        for slide in (0, -8, 8, -16, 16, -24, 24):
            p = shore - d * back + side * slide
            pts = [p + side * o for o in (-4.5, -1.5, 1.5, 4.5)]
            xs = np.array([q[0] for q in pts])
            zs = np.array([q[1] for q in pts])
            if w.free(xs, zs, r=1.6, allow_paved=True, trunk_clear=2.2).all() and all(poly.buffer(8).contains(Point(*q)) for q in pts):
                out["cabins"].append([r2(p[0]), r2(p[1]), r2(yaw, 3), 4])
                placed.append("cabins")
                done = True
                break
        if done:
            break
    stats["drawn"] += len(placed)
    stats.setdefault("baths", []).append({"name": name, "placed": placed})


def main():
    w = World()
    rng = random.Random(4141)
    out = {k: [] for k in ("fruitTrees", "vineRows", "graves", "beds", "sheds", "flowerBeds", "benches",
                           "rafts", "divers", "cabins")}
    stats = {}
    for layer in ("nutzungsareal", "freizeitareal"):
        for f in load_raw(layer)["features"]:
            kind = f["attrs"].get("OBJEKTART", "")
            name = fix_name(f["attrs"].get("NAME", ""))
            poly = polygon_of(f)
            if poly.is_empty or not poly.intersects(WORLD):
                continue
            st = stats.setdefault(kind, {"areas": 0, "drawn": 0, "skipped": 0})
            st["areas"] += 1
            p = poly.intersection(WORLD)
            if p.area < 1e-6:  # only touches the world edge: nothing to draw on
                continue
            if kind == "Obstanlage":
                orchard(w, p, rng, out, st)
            elif kind == "Reben":
                vineyard(w, p, rng, out, st)
            elif kind == "Friedhof":
                cemetery(w, p, rng, out, st)
            elif kind == "Schrebergartenareal":
                allotments(w, p, rng, out, st)
            elif kind == "Oeffentliches Parkareal":
                park(w, p, rng, out, st, name)
            elif kind == "Schwimmbadareal":
                bath(w, poly, rng, out, st, name)
    out["stats"] = stats
    for k, v in stats.items():
        print(f"  {k:28s} {v}")
    print("  counts:", {k: len(v) for k, v in out.items() if isinstance(v, list)})
    write_json("areas.json", out)


if __name__ == "__main__":
    main()
