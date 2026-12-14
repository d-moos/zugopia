"""
swissTLM3D TLM_VERKEHRSBAUTE_LIN 'Hafensteg' -> app/public/data/<map>/tlm/hafenstege.json

Harbour jetty centre lines at lake level. Zugopia already draws the surveyed AV 'Landungssteg'
polygons (38 in Zug; av_structures.bin, build_av_structures.py) and one generic 26 m dock per ship stop
(transit.ts block 2d). This script re-reads the AV piers with the same filters as
build_av_structures.py (it does not run or change it), measures how much of each TLM line lies on
an AV pier (buffered 1.5 m), and keeps only the stretches that are not already drawn.

Output: {"source", "width", "jetties": [{"pts": [[x, z], ...]}], "report": [...]}
Deck height is fixed at lake level (0.22..0.94 like the AV piers); the layer lifts it over land.

Run: python data_pipeline\\tlm_layers\\build_tlm_hafenstege.py [--region <id>]
"""
import glob
import math
import os
import xml.etree.ElementTree as ET

from shapely.geometry import LineString, MultiLineString, Point, Polygon
from shapely.ops import unary_union

from _tlm_common import ORIGIN_E, ORIGIN_N, R, in_world, load_manifest, load_tlm, to_local, write_json

AV_DIR = R.AV_DIR
GML = "{http://www.opengis.net/gml}"
COVER_BUF = 1.5      # m: a TLM line point within this of an AV pier counts as drawn
MIN_KEEP = 4.0       # m: shortest uncovered stretch worth drawing
DECK_W = 2.2


def load_av_piers():
    seen, piers = set(), []
    for path in sorted(glob.glob(os.path.join(AV_DIR, "sosf_*.gml"))):
        for elem in ET.parse(path).getroot().iter():
            if not elem.tag.endswith("SOSF"):
                continue
            tid, art = "", ""
            for c in elem:
                if c.tag.endswith("TID") and c.text:
                    tid = c.text.strip()
                elif c.tag.endswith("Art") and c.text:
                    art = c.text.strip()
            key = tid or elem.attrib.get(GML + "id", "")
            if key and key in seen:
                continue
            if key:
                seen.add(key)
            if art != "Landungssteg":
                continue
            for ext in elem.iter(GML + "exterior"):
                for pl in ext.iter(GML + "posList"):
                    nums = [float(v) for v in (pl.text or "").split()]
                    if len(nums) < 6:
                        continue
                    pts = [(nums[k] - ORIGIN_E, -(nums[k + 1] - ORIGIN_N)) for k in range(0, len(nums) - 1, 2)]
                    cx = sum(p[0] for p in pts) / len(pts)
                    cz = sum(p[1] for p in pts) / len(pts)
                    if not in_world(cx, cz, 8):
                        continue
                    pg = Polygon(pts)
                    if not pg.is_valid:
                        pg = pg.buffer(0)
                    if pg.is_empty or pg.geom_type != "Polygon" or not (3.0 <= pg.area <= 1800.0):
                        continue
                    piers.append(pg)
    return piers


def main():
    piers = load_av_piers()
    covered = unary_union(piers).buffer(COVER_BUF) if piers else Polygon()
    m = load_manifest()
    ship_docks = []
    for s in m.get("transitStops", []):
        if s["mode"] == "ship":
            ship_docks.append((s["name"], Point(s["x"], s["z"])))

    feats = [f for f in load_tlm("verkehrsbaute_lin")["features"] if f["attrs"].get("OBJEKTART") == "Hafensteg"]
    jetties, report, seen_lines = [], [], []
    for idx, f in enumerate(feats):
        for path in f["paths"]:
            loc = [to_local(p) for p in path]
            line = LineString([(x, z) for x, z, _ in loc])
            if line.length < 0.5:
                continue
            mid = line.interpolate(0.5, normalized=True)
            if not in_world(mid.x, mid.y):
                report.append({"i": idx, "len": round(line.length, 1), "status": "outside world"})
                continue
            dup = any(line.hausdorff_distance(o) < 0.5 for o in seen_lines)
            seen_lines.append(line)
            inside = line.intersection(covered).length
            frac = inside / line.length
            near_dock = min(((n, p.distance(line)) for n, p in ship_docks), key=lambda t: t[1], default=("", 1e9))
            rest = line.difference(covered)
            pieces = [rest] if rest.geom_type == "LineString" else list(getattr(rest, "geoms", []))
            kept = [g for g in pieces if g.geom_type == "LineString" and g.length >= MIN_KEEP]
            if dup:
                kept = []
            for g in kept:
                jetties.append({"pts": [[round(x, 2), round(z, 2)] for x, z in g.coords]})
            report.append({
                "i": idx, "x": round(mid.x, 1), "z": round(mid.y, 1), "len": round(line.length, 1),
                "y": round(sum(v[2] for v in loc) / len(loc), 2),
                "on_av": round(frac, 2), "added_m": round(sum(g.length for g in kept), 1),
                "duplicate": dup,
                "near_ship_dock": near_dock[0] if near_dock[1] < 40 else "",
                "ship_dock_dist": round(near_dock[1], 1) if ship_docks else None,
            })

    out = {
        "source": "swissTLM3D 2026-02 TLM_VERKEHRSBAUTE_LIN (Hafensteg), (c) swisstopo",
        "width": DECK_W,
        "jetties": jetties,
        "report": report,
    }
    path = write_json("hafenstege.json", out)
    print(f"[hafenstege] {len(feats)} Hafensteg lines vs {len(piers)} AV Landungssteg piers -> "
          f"{len(jetties)} new jetty pieces ({sum(LineString(j['pts']).length for j in jetties):.0f} m) -> {path}")
    for r in report:
        print("   ", r)


if __name__ == "__main__":
    main()
