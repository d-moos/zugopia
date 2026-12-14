"""
swissTLM3D sports grounds -> app/public/data/<map>/tlm/sports.json

Reads the map's tlm3d_sportbaute_ply cache (region.tlm_file; Zug: 41 `Sportplatz` rectangles) and
tlm3d_sportbaute_lin (Zug: 1 `Laufbahn`). A missing cache counts as no features.

Each pitch becomes an oriented rectangle [cx, cz, length, width, yaw, kind], the marking style picked
from its size (every TLM Sportplatz is a 4-corner rectangle):
  volley    <= 20 x 10 m           beach volleyball, sand + net
  basket    <= 32 x 19 m, long     hard court + hoops
  tennis    30-42 x 14-21 m        clay court + net
  court     other < 70 m           small artificial-turf pitch + small goals
  football  >= 70 m                grass pitch, full markings + goals
The running track becomes polylines (centre of a 7 m red band), clipped to the world.

Skipped: pitches more than 25 % covered by building footprints (sports-hall roofs), on the lake, or
outside the world.

Run:  python data_pipeline\\tlm_layers\\tlm_sports.py [--region <id>]
"""
from _common import *


def classify(L, W):
    if L <= 20.5 and W <= 11:
        return "volley"
    if L <= 32 and W <= 19 and L / max(W, 1) >= 1.45:
        return "basket"
    if 30 <= L <= 42 and 14 <= W <= 21:
        return "tennis"
    if L < 70:
        return "court"
    return "football"


def main():
    w = World()
    pitches, skipped, placed = [], [], []
    for f in load_raw("sportbaute_ply")["features"]:
        poly = polygon_of(f)
        c = poly.centroid
        if not WORLD.contains(c):
            skipped.append({"reason": "centre outside the world", "x": r2(c.x, 0), "z": r2(c.y, 0)})
            continue
        cx, cz, L, W, yaw = min_rect(poly)
        g = grid_in(poly, 2.0, 2.0, yaw)
        if len(g):
            bld = float(w.building(g[:, 0], g[:, 1]).mean())
            lake = float(w.lake(g[:, 0], g[:, 1]).mean())
            road = float(w.road(g[:, 0], g[:, 1]).mean())
            rail = float((w.rail_dist(g[:, 0], g[:, 1]) < 3.4).mean())
        else:
            bld = lake = road = rail = 0.0
        tlm_y, terr_y = mean_y(f), float(w.height(cx, cz))
        if bld > 0.25:
            skipped.append({"reason": f"{bld:.0%} on building footprints", "x": r2(cx, 0), "z": r2(cz, 0)})
            continue
        if lake > 0.1 or road > 0.3 or rail > 0.05:
            skipped.append({"reason": f"lake {lake:.0%} road {road:.0%} rail {rail:.0%}", "x": r2(cx, 0), "z": r2(cz, 0)})
            continue
        if not WORLD.buffer(-1).contains(poly):
            # trim to the world: shrink the rectangle along its axes until its corners are inside
            while L > 8 and not WORLD.buffer(-1).contains(Polygon(corners(cx, cz, L, W, yaw))):
                L -= 2
            if not WORLD.buffer(-1).contains(Polygon(corners(cx, cz, L, W, yaw))):
                skipped.append({"reason": "outside the world", "x": r2(cx, 0), "z": r2(cz, 0)})
                continue
        rect = Polygon(corners(cx, cz, L, W, yaw))
        clash = next((p for p in placed if p.intersection(rect).area > 0.2 * min(p.area, rect.area)), None)
        if clash is not None:
            skipped.append({"reason": "overlaps another pitch (duplicate outline)", "x": r2(cx, 0), "z": r2(cz, 0)})
            continue
        placed.append(rect)
        kind = classify(L, W)
        pitches.append([r2(cx), r2(cz), r2(L), r2(W), r2(yaw, 4), kind])
        print(f"  {kind:9s} {L:5.1f} x {W:4.1f} at ({cx:7.1f}, {cz:7.1f})  tlmY-terrain {tlm_y - terr_y:+5.1f}  bld {bld:.0%} road {road:.0%}")

    tracks = []
    for f in load_raw("sportbaute_lin")["features"]:
        for path in f["paths"]:
            pts = [(p[0], p[1]) for p in ring_local(path)]
            run = []
            inside = WORLD.buffer(-4)
            for x, z in pts:
                if inside.contains(Point(x, z)):
                    run.append([r2(x), r2(z)])
                else:
                    if len(run) >= 2:
                        tracks.append(run)
                    run = []
            if len(run) >= 2:
                tracks.append(run)
    track_len = sum(LineString(t).length for t in tracks)
    total_len = sum(LineString([(p[0], p[1]) for p in ring_local(path)]).length
                    for f in load_raw("sportbaute_lin")["features"] for path in f["paths"])
    print(f"  track: {track_len:.0f} m of {total_len:.0f} m inside the world in {len(tracks)} pieces")
    for s in skipped:
        print("  skipped:", s)
    write_json("sports.json", {
        "pitches": pitches,
        "tracks": tracks,
        "trackWidth": 7.0,
        "stats": {"pitches": len(pitches), "skipped": skipped,
                  "trackInsideM": round(track_len), "trackTotalM": round(total_len)},
    })


def corners(cx, cz, L, W, yaw):
    (ux, uz), (vx, vz) = rect_axes(yaw)
    return [(cx + su * L / 2 * ux + sv * W / 2 * vx, cz + su * L / 2 * uz + sv * W / 2 * vz)
            for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1))]


if __name__ == "__main__":
    main()
