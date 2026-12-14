"""Before/after check of the swissTLM3D road & stream heights in a build of one map (region.py: --region <id>).

Compares two builds (default: a backup folder of the previous build vs the map's output folder, app/public/data/v4
for Zug) against the map's cached surveyed axes, region.tlm_file("strasse") and region.tlm_file("fliessgewaesser"):
  * road/foot bridge decks: height against the surveyed deck level, steepest grade
  * tunnel portals: distance and height against the surveyed underpass/tunnel ends
  * terrain: surveyed road points the 4 m terrain buries by > 1 m; cells changed between the builds and
    whether every change lies inside a road, stream or rail corridor
  * streams: open stream points buried > 0.25 m by the terrain; river line height against the survey
  * spot checks, taken from the build's manifest: the roads at every road underpass / tunnel portal and
    under every rail bridge span (in Zug: the Bahnhof underpass, the rail viaducts SW of the station)

Usage:  python data_pipeline/verify_tlm_roads_streams.py [--region <id>] <before_dir> [after_dir]
"""
import json
import math
import os
import sys

import numpy as np

import region as R  # the map being checked: --region, see region.py

HERE = os.path.dirname(os.path.abspath(__file__))
LAKE = R.lake_level()
# Heightmap grid of the builds being compared: set by load_build() from manifest.meta (Zug: 751 x 1126 @ 4 m)
COLS, ROWS, STEP, X0, Z0 = 0, 0, 4.0, R.MIN_X, R.MIN_Z


def load_build(d):
    global COLS, ROWS, STEP, X0, Z0
    with open(os.path.join(d, "world_manifest.json"), encoding="utf-8") as f:
        m = json.load(f)
    hm, b = m["meta"]["heightmap"], m["meta"]["bounds"]
    grid = (hm["cols"], hm["rows"], hm["step"], b["minX"], b["minZ"])
    if COLS and grid != (COLS, ROWS, STEP, X0, Z0):
        raise SystemExit(f"{d}: its heightmap grid {grid} differs from the other build's: not the same map")
    COLS, ROWS, STEP, X0, Z0 = grid
    q = np.fromfile(os.path.join(d, "terrain_height_4m.bin"), dtype=np.uint16).reshape(ROWS, COLS)
    return m, q.astype(np.float64) / hm["scale"] + hm["offset"]


def sampler(H):
    def h(x, z):
        fx = min(max((x - X0) / STEP, 0), COLS - 1.001)
        fz = min(max((z - Z0) / STEP, 0), ROWS - 1.001)
        c, r = int(fx), int(fz)
        u, v = fx - c, fz - r
        return (H[r, c] * (1 - u) * (1 - v) + H[r, c + 1] * u * (1 - v) + H[r + 1, c] * (1 - u) * v + H[r + 1, c + 1] * u * v)
    return h


def tlm(name):
    path = R.tlm_file(name)
    if not os.path.exists(path):
        print(f"no cache {os.path.basename(path)}: no {name} axes to check against")
        return []
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    out = []
    for feat in data["features"]:
        for p in feat["paths"]:
            out.append((feat["attrs"], [(e - R.ORIGIN_E, h - LAKE, -(n - R.ORIGIN_N)) for e, n, h in p]))
    return out


in_world = R.in_world


def dense(pts, step):
    out = [pts[0]]
    for (x0, y0, z0), (x1, y1, z1) in zip(pts, pts[1:]):
        k = max(1, int(math.ceil(math.hypot(x1 - x0, z1 - z0) / step)))
        out += [(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, z0 + (z1 - z0) * t) for t in (s / k for s in range(1, k + 1))]
    return out


class Axes:
    """Nearest 3D axis point in plan (brute force over a coarse grid)."""

    def __init__(self, lines, cell=25.0):
        self.cell, self.g = cell, {}
        for pts in lines:
            for p in dense(pts, 1.0):
                self.g.setdefault((int(p[0] // cell), int(p[2] // cell)), []).append(p)

    def near(self, x, z, r):
        best = None
        gx, gz = int(x // self.cell), int(z // self.cell)
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                for p in self.g.get((gx + i, gz + j), ()):
                    d = math.hypot(p[0] - x, p[2] - z)
                    if d <= r and (best is None or d < best[0]):
                        best = (d, p)
        return best


def pct(a, q):
    return float(np.percentile(a, q)) if len(a) else float("nan")


def bridge_stats(m, br_axes):
    dev, unmatched, grades = [], 0, {"road": 0.0, "foot": 0.0}
    for b in m.get("roadBridges", []):
        pts = b["pts"]
        for x, y, z in pts:
            hit = br_axes.near(x, z, 3.0)
            if hit is None:
                unmatched += 1
            else:
                dev.append(abs(y - hit[1][1]))
        # grade over >= 3 m of run, so 2-point stubs do not dominate
        acc = 0.0
        for i in range(len(pts)):
            for j in range(i + 1, len(pts)):
                run = math.hypot(pts[j][0] - pts[i][0], pts[j][2] - pts[i][2])
                if run >= 3.0:
                    grades[b["kind"]] = max(grades[b["kind"]], abs(pts[j][1] - pts[i][1]) / run)
                    break
    n = sum(len(b["pts"]) for b in m.get("roadBridges", []))
    return {"bridges": len(m.get("roadBridges", [])), "pts": n, "matched": len(dev), "unmatched": unmatched,
            "dev_median": pct(dev, 50), "dev_p95": pct(dev, 95), "dev_max": max(dev) if dev else float("nan"),
            "grade_road": grades["road"], "grade_foot": grades["foot"]}


def portal_stats(m, ends):
    rows = []
    for p in m.get("tunnelPortals", []):
        if p["kind"] != "road":
            continue
        if not ends:
            continue
        best = min(ends, key=lambda e: math.hypot(e[0] - p["x"], e[2] - p["z"]))
        rows.append((math.hypot(best[0] - p["x"], best[2] - p["z"]), abs(p["y"] - best[1])))
    d = [r[0] for r in rows]
    dy = [r[1] for r in rows]
    return {"road_portals": len(rows), "dist_median": pct(d, 50), "dist_max": max(d) if d else float("nan"),
            "dy_median": pct(dy, 50), "dy_max": max(dy) if dy else float("nan")}


def buried_roads(h, roads, thr=1.0):
    n = bad = 0
    for a, pts in roads:
        if a["KUNSTBAUTE"] in ("Bruecke", "Steg", "Unterfuehrung", "Tunnel", "Treppe") or a["STUFE"] not in ("0", 0):
            continue
        for x, y, z in dense(pts, 4.0):
            if in_world(x, z, -4):
                n += 1
                bad += h(x, z) - y > thr
    return n, bad


def stream_stats(m, h, streams):
    n = buried = 0
    for _, pts in streams:
        for x, y, z in dense(pts, 4.0):
            if in_world(x, z, -2):
                n += 1
                buried += h(x, z) - y > 0.25
    ax = Axes([p for _, p in streams])
    dev = []
    for line in m.get("rivers", []):
        for x, y, z in line:
            hit = ax.near(x, z, 3.0)
            if hit:
                dev.append(y - hit[1][1])
    return {"open_pts": n, "buried": buried, "rivers": len(m.get("rivers", [])),
            "river_pts": sum(len(r) for r in m.get("rivers", [])), "river_minus_survey_median": pct(dev, 50),
            "river_minus_survey_p95": pct(dev, 95)}


def corridor_mask(roads, streams, m):
    """Cells within reach of the road/stream carving (+1 m for differently spaced sample points) and of the rail beds."""
    widths = {"10m Strasse": 10, "8m Strasse": 8, "6m Strasse": 6, "4m Strasse": 4, "3m Strasse": 3, "Platz": 6, "Verbindung": 4}
    mask = np.zeros((ROWS, COLS), dtype=bool)

    def stamp(x, z, r):
        c0, c1 = int(max(0, (x - r - X0) // STEP)), int(min(COLS - 1, (x + r - X0) // STEP + 1))
        r0, r1 = int(max(0, (z - r - Z0) // STEP)), int(min(ROWS - 1, (z + r - Z0) // STEP + 1))
        for rr in range(r0, r1 + 1):
            for cc in range(c0, c1 + 1):
                if math.hypot(X0 + cc * STEP - x, Z0 + rr * STEP - z) < r:
                    mask[rr, cc] = True

    for a, pts in roads:
        r = widths.get(a["OBJEKTART"], 2.0) * 0.5 + 0.6 + 6.0 + 1.0
        for x, _, z in dense(pts, 3.0):
            if in_world(x, z, 10):
                stamp(x, z, r)
    # width per stream name as the build drew it (manifest.riverNames / riverWidths; a surveyed river is wider)
    drawn = {}
    for name, w in zip(m.get("riverNames") or [], m.get("riverWidths") or []):
        drawn[name] = max(drawn.get(name, 0.0), float(w))
    for a, pts in streams:
        name = a.get("NAME", "")
        w = max(drawn.get(name, 0.0), 3.0 if name else 1.6)
        for x, _, z in dense(pts, 3.0):
            if in_world(x, z, 10):
                stamp(x, z, max(1.5, w * 0.5 + 0.5) + 7.0 + 1.0)
    for tr in m.get("railTracks", []):
        for x, _, z in tr["pts"]:
            stamp(x, z, 14.0)
    return mask


def spot(h, roads, label, x0, z0, r):
    """Surface/underpass road points near (x0, z0): surveyed level vs terrain."""
    gaps = []
    for a, pts in roads:
        if a["KUNSTBAUTE"] in ("Bruecke", "Steg"):
            continue
        for x, y, z in dense(pts, 2.0):
            if math.hypot(x - x0, z - z0) <= r:
                gaps.append(h(x, z) - y)
    g = np.array(gaps)
    if not len(g):
        return f"{label}: no surveyed road pts"
    return f"{label}: {len(g)} road pts, terrain - surveyed road: median {np.median(g):+.2f} m, max {g.max():+.2f} m, > 1 m: {(g > 1).sum()}"


def spots(m):
    """Places where the terrain must give way to a surveyed road, from the build's manifest: every road
    underpass / tunnel portal (r 30 m) and the ground under every rail bridge span (r 60 m)."""
    out = []

    def add(what, x, z, r):
        if all(q[0] != what or math.hypot(x - q[1], z - q[2]) > r for q in out):
            out.append((what, x, z, r))

    for p in m.get("tunnelPortals", []):
        if p["kind"] == "road":
            add("road portal", p["x"], p["z"], 30)
    for t in m.get("railTracks", []):
        if t.get("bridge") and len(t["pts"]) >= 2:
            mid = t["pts"][len(t["pts"]) // 2]
            add("roads under rail bridge", mid[0], mid[2], 60)
    return out


def main():
    before_dir = sys.argv[1]
    after_dir = sys.argv[2] if len(sys.argv) > 2 else R.OUT_DIR
    roads, streams_all = tlm("strasse"), tlm("fliessgewaesser")
    streams = [(a, p) for a, p in streams_all if a["OBJEKTART"] == "Fliessgewaesser" and a["VERLAUF"] == "Oberirdisch"]
    br_axes = Axes([p for a, p in roads if a["KUNSTBAUTE"] in ("Bruecke", "Steg")])
    under = [(a, p) for a, p in roads if a["KUNSTBAUTE"] in ("Unterfuehrung", "Tunnel") or a["STUFE"] in ("-1", "-2")]
    ends = [p for _, pts in under for p in (pts[0], pts[-1])]

    builds = {k: load_build(d) for k, d in (("before", before_dir), ("after", after_dir))}
    for k, (m, H) in builds.items():
        h = sampler(H)
        print(f"== {k}: {os.path.abspath(before_dir if k == 'before' else after_dir)}")
        b = bridge_stats(m, br_axes)
        print(f"  bridges: {b['bridges']} ({b['pts']} deck pts, {b['unmatched']} not on a surveyed bridge axis)")
        print(f"    deck - surveyed level: median {b['dev_median']:.2f} m, p95 {b['dev_p95']:.2f} m, max {b['dev_max']:.2f} m")
        print(f"    steepest grade: road {b['grade_road'] * 100:.1f} %, foot {b['grade_foot'] * 100:.1f} %")
        p = portal_stats(m, ends)
        print(f"  road portals: {p['road_portals']}, to nearest surveyed underpass end: median {p['dist_median']:.1f} m, "
              f"max {p['dist_max']:.1f} m; |y - surveyed|: median {p['dy_median']:.2f} m, max {p['dy_max']:.2f} m")
        n, bad = buried_roads(h, roads)
        print(f"  surface road pts buried > 1 m by the 4 m terrain: {bad} of {n}")
        s = stream_stats(m, h, streams)
        print(f"  open stream pts buried > 0.25 m: {s['buried']} of {s['open_pts']}; rivers {s['rivers']} lines / {s['river_pts']} pts, "
              f"river y - surveyed: median {s['river_minus_survey_median']:+.2f} m, p95 {s['river_minus_survey_p95']:+.2f} m")
        for what, sx, sz, sr in spots(m):
            print("  " + spot(h, roads, f"{what} ({sx:.0f},{sz:.0f}) r{sr}", sx, sz, sr))

    Hb, Ha = builds["before"][1], builds["after"][1]
    diff = Ha - Hb
    changed = np.abs(diff) > 0.05
    mask = corridor_mask(roads, streams, builds["after"][0])
    out = changed & ~mask
    print("== terrain change after - before")
    print(f"  cells changed > 5 cm: {int(changed.sum()):,} (lowered {int((diff < -0.05).sum()):,}, raised {int((diff > 0.05).sum()):,}); "
          f"lowered by up to {-diff.min():.2f} m, raised by up to {diff.max():.2f} m")
    print(f"  changed cells outside road/stream/rail corridors: {int(out.sum())}"
          + (f" (max |change| {np.abs(diff[out]).max():.2f} m)" if out.any() else ""))


if __name__ == "__main__":
    main()
