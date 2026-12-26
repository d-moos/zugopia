"""
Playgrounds -> app/public/data/<map>/tlm/playgrounds.json, drawn by app/src/v3/layers/playgrounds.layer.ts.

Where: the town's furniture register (`Spielplaetze`, through spots.py). What stands there: ../spot_reviews.json, from
photos (../review_spots.py). A playground is drawn only if a photo showed it; one without a verdict is not drawn.
manifest.props.playgrounds (the raw register) is no longer read.

  playgrounds [{"id", "at": [x, z], "areas": [[ring, surface]..], "pieces": [[kind, x, z, length, width, yaw, colour]..]}]
              "chutes" = winding slides [[line from the top], colour];  ring and pieces in metres from "at" (x = east, z = south)

Runs before every bake that keeps clear of playgrounds (_common.World reads this file).
Run:  python data_pipeline\\tlm_layers\\bake_playgrounds.py [--region <id>]
"""
import spots as S
from _common import *
from tlm_sports import fell


def main():
    w = World()
    spots = [s for s in S.playground_spots() if s["hint"].get("register")]
    lost = S.match_reviews(spots, S.load_reviews("playgrounds"), "playgrounds")
    out, count, moved = [], {}, 0
    for s in spots:
        v = s["review"]
        count[v["is"] if v else "never checked"] = count.get(v["is"] if v else "never checked", 0) + 1
        if not v or v["is"] != "playground":
            continue
        x0, z0 = s["x"], s["z"]
        areas = []
        for a in v.get("areas", []):
            ring = [(e, -n) for e, n in a["ring"]]
            if Polygon(ring).buffer(0).area > 1:
                areas.append([[[r2(x, 1), r2(z, 1)] for x, z in ring], a["surface"]])
        pieces = []
        for p in v.get("pieces", []):
            x, z = p["at"][0], -p["at"][1]
            l, wd = max(0.4, p["size"][0]), max(0.4, p["size"][1])
            if w.building(x0 + x, z0 + z, walls=False)[0]:  # (photos lean, houses do not)
                moved += 1
                continue
            if p["kind"] in ("water_play", "unknown_piece") and any(math.hypot(x0 + x - fx, z0 + z - fz) < fr + 1.5 for fx, fz, fr in w.fountains):
                continue  # drawn as a fountain already
            pieces.append([p["kind"], r2(x), r2(z), r2(l, 1), r2(wd, 1), r2(math.radians(90 - p["bearing"]), 3), p["colour"]])
        p = {"id": s["id"], "at": [r2(x0), r2(z0)], "areas": areas, "pieces": pieces}
        chutes = [[[[r2(e), r2(-n)] for e, n in c["line"]], c["colour"]] for c in v.get("chutes", [])]
        if chutes:
            p["chutes"] = chutes
        out.append(p)
    # no tree through a swing: tree positions are good to a few metres only
    zones = []
    for p in out:
        for kind, x, z, l, wd, yaw, _ in p["pieces"]:
            (ux, uz), (vx, vz) = rect_axes(yaw)
            c = [(p["at"][0] + x + a * l / 2 * ux + b * wd / 2 * vx, p["at"][1] + z + a * l / 2 * uz + b * wd / 2 * vz) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
            zones.append(Polygon(c).buffer(0.5))
    print(f"  {fell(zones)} trees taken out of play equipment")
    print(f"[playgrounds] {len(spots)} in the register: {count}; {sum(len(p['pieces']) for p in out)} pieces, {moved} inside a building left out")
    write_json("playgrounds.json", {"playgrounds": out, "stats": {"spots": len(spots), "verdicts": count, "lostReviews": lost}})


if __name__ == "__main__":
    main()
