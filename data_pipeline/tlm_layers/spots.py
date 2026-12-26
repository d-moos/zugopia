"""
Every place on a map that some source calls a sports ground, a fountain or a playground, merged so that
each real place is one spot with one id. Shared by the bakes (tlm_sports.py, bake_fountains.py,
bake_playgrounds.py) and by the photo review (../review_spots.py), so a verdict always finds its place.

A spot: {"id", "alias": [other ids of the same place], "x", "z", "poly" (shapely, or None), "hint": {...}}
Ids, best first:
  sports      tlm:<UUID>       swissTLM3D outline        osm:<way/123>  only OpenStreetMap has it
  fountains   inv:<invnummer>  the town's furniture register      poi:<poi_id>  the town's POI list
              osm:<node/123>   OpenStreetMap                      av:<gml:id>   only the land survey has it
              (gml ids may be renumbered by a new download: the bakes report every id they no longer find)
  playgrounds inv:<invnummer>, osm:<...>
Verdicts per id: ../spot_reviews.json.
"""
import json
import os
import re
import xml.etree.ElementTree as ET

from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

from _common import R, WORLD, glob, load_raw, min_rect, polygon_of, ring_local

GML = "{http://www.opengis.net/gml}"
REVIEWS = os.path.join(R.HERE, "spot_reviews.json")

# How far apart two sources may put the same fountain (m, to the outline where there is one)
SAME_AV, SAME_OSM, SAME_POI = 3.0, 6.0, 15.0


# ---------- sources ----------
def osm_features():
    path = R.raw("osm_leisure.json")
    if not os.path.exists(path):
        print("[spots] no osm_leisure.json (python data_pipeline/fetch_osm.py): no OpenStreetMap hints")
        return []
    with open(path, encoding="utf-8") as f:
        feats = json.load(f)["features"]
    for ft in feats:
        paths = [[R.to_local(*p) for p in ring] for ring in ft["paths"]]
        ft["paths"] = paths
        if ft["type"] == "Point":
            ft["geom"] = Point(paths[0][0])
        elif ft["type"] == "LineString":
            closed = len(paths[0]) > 3 and paths[0][0] == paths[0][-1]
            ft["geom"] = Polygon(paths[0]).buffer(0) if closed and ft["tags"].get("leisure") != "track" else LineString(paths[0])
        else:
            shell = Polygon(paths[0]).buffer(0)
            holes = [Polygon(h).buffer(0) for h in paths[1:] if len(h) > 3]
            ft["geom"] = shell.difference(unary_union(holes)) if holes else shell
    return [f for f in feats if not f["geom"].is_empty]


def av_outlines(kind, *arts):
    """Outlines of the land survey: kind 'sosf' (single objects) or 'lcsf' (ground cover) -> [(gml id, polygon)]."""
    def ring(el):
        v = [float(t) for t in el.find(f".//{GML}posList").text.split()]
        return [R.to_local(v[k], v[k + 1]) for k in range(0, len(v) - 1, 2)]

    out, seen = [], set()
    for path in sorted(glob.glob(os.path.join(R.AV_DIR, f"{kind}_*.gml"))):
        with open(path, encoding="utf-8") as f:
            text = f.read()
        if not any(f">{a}<" in text for a in arts):
            continue
        for el in ET.fromstring(text.encode("utf-8")).iter():
            if el.tag.split("}")[-1] != kind.upper():
                continue
            tags = {c.tag.split("}")[-1]: (c.text or "").strip() for c in el}
            gid = el.attrib.get(GML + "id", "")
            if tags.get("Art") not in arts or gid in seen:
                continue
            seen.add(gid)
            for pg in el.iter(GML + "Polygon"):
                ext = pg.find(GML + "exterior")
                if ext is None or len(ring(ext)) < 4:
                    continue
                p = Polygon(ring(ext), [h for h in map(ring, pg.findall(GML + "interior")) if len(h) >= 4]).buffer(0)
                if not p.is_empty:
                    out.append((gid, p))
    return out


def city_points(kind, wanted):
    """[(properties, x, z)] of a town's own point dataset (raw/<map>/<kind>_*.geojson)."""
    hits = sorted(glob.glob(R.raw(f"{kind}_*.geojson")))
    out = []
    if not hits:
        return out
    from fetch_osm import wgs84_to_lv95
    with open(hits[0], encoding="utf-8", errors="replace") as f:
        feats = json.load(f).get("features", [])
    for ft in feats:
        g, p = ft.get("geometry"), ft.get("properties") or {}
        if not g or g.get("type") != "Point" or not wanted(p):
            continue
        a, b = g["coordinates"][:2]
        x, z = R.to_local(a, b) if a > 1e6 else R.to_local(*wgs84_to_lv95(b, a))
        if WORLD.contains(Point(x, z)):
            out.append((p, x, z))
    return out


# ---------- fountains ----------
POI_WORDS = re.compile(r"brunnen|fountain|wasserbecken|wasserspiel|springbrunnen", re.I)


def poi_text(p):
    return " ".join(str(p.get(k) or "") for k in ("beschreibung_deutsch", "bildbeschreibungen_deutsch", "beschreibung_englisch"))


def fountain_spots():
    spots = []

    def add(sid, x, z, poly=None, **hint):
        s = {"id": sid, "alias": [], "x": x, "z": z, "poly": poly, "polySource": hint.pop("polySource", None), "hint": hint}
        spots.append(s)
        return s

    def nearest(x, z, reach, shape=None):
        shape = shape or Point(x, z)
        best = min(spots, key=lambda s: (s["poly"] or Point(s["x"], s["z"])).distance(shape), default=None)
        return best if best and (best["poly"] or Point(best["x"], best["z"])).distance(shape) <= reach else None

    for p, x, z in city_points("stadtmobiliar", lambda p: "Brunnen" in (p.get("kategorie") or "")):
        add(f"inv:{p['invnummer']}", x, z, register=True)
    # survey outlines: a register point belongs to the outline it lies in or next to (the nearest one first)
    outlines = [(g, p) for g, p in av_outlines("sosf", "Brunnen") if WORLD.contains(p.centroid)]
    pairs = sorted(((p.distance(Point(s["x"], s["z"])), i, k) for i, (_, p) in enumerate(outlines) for k, s in enumerate(list(spots))),
                   key=lambda t: t[0])
    used_o, used_s = set(), set()
    for d, i, k in pairs:
        if d > SAME_AV:
            break
        if i in used_o or k in used_s:
            continue
        used_o.add(i)
        used_s.add(k)
        gid, p = outlines[i]
        s = spots[k]
        s["alias"].append(f"av:{gid}")
        s["regXZ"] = (s["x"], s["z"])
        s["poly"], s["polySource"], s["x"], s["z"] = p, "av", p.centroid.x, p.centroid.y
    for i, (gid, p) in enumerate(outlines):
        if i not in used_o:
            add(f"av:{gid}", p.centroid.x, p.centroid.y, p, polySource="av", survey=True)
    for f in osm_features():
        t, g = f["tags"], f["geom"]
        water = (t.get("amenity") in ("fountain", "drinking_water", "watering_place") or t.get("man_made") in ("water_tap", "water_well")
                 or t.get("artwork_type") == "fountain" or (t.get("tourism") == "artwork" and POI_WORDS.search(" ".join(t.values()))))
        if not water or not WORLD.contains(g.centroid):
            continue
        poly = g if g.geom_type == "Polygon" else None
        s = nearest(g.centroid.x, g.centroid.y, SAME_OSM, g)
        if s:
            s["alias"].append(f"osm:{f['id']}")
            if poly is not None and s["poly"] is None:
                s["poly"], s["polySource"] = poly, "osm"
                s["x"], s["z"] = poly.centroid.x, poly.centroid.y
        else:
            s = add(f"osm:{f['id']}", g.centroid.x, g.centroid.y, poly, polySource="osm" if poly is not None else None)
        s["hint"].setdefault("osm", []).append({k: v for k, v in t.items() if k not in ("wikidata",)})
    for p, x, z in city_points("pois", lambda p: POI_WORDS.search(poi_text(p))):
        pid = f"poi:{int(p['poi_id'])}"
        s = next((s for s in spots if pid == s["id"] or pid in s["alias"]), None) or nearest(x, z, SAME_POI)
        if s is None:
            if p.get("kategorie") not in ("art", "sight"):
                continue  # (a playground or bath whose text mentions water)
            s = add(pid, x, z)
        elif pid != s["id"] and pid not in s["alias"]:
            s["alias"].append(pid)
        d = s["hint"].setdefault("poi", {}).setdefault(pid, {"name": p.get("bildbeschreibungen_deutsch"), "text": p.get("beschreibung_deutsch"),
                                                             "kind": p.get("kategorie"), "at": (round(x, 1), round(z, 1)), "photos": []})
        d["photos"] += [u for u in re.split(r"[;, ]+(?=http)", p.get("bilder_urls") or "") if u.startswith("http")]
    return spots


# ---------- sports ----------
OSM_SPORT = ("pitch", "track", "miniature_golf", "horse_riding", "skate_park", "ice_rink")
NOT_A_GROUND = ("table_tennis", "chess", "fitness", "gymnastics", "exercise", "climbing", "swimming", "scuba_diving", "shooting", "free_flying")


def sports_spots():
    spots = []

    def add(sid, poly, kind, line=None, **hint):
        c = poly.centroid
        spots.append({"id": sid, "alias": [], "x": c.x, "z": c.y, "poly": poly, "kind": kind, "line": line, "hint": hint})

    for f in load_raw("sportbaute_ply")["features"]:
        p = polygon_of(f)
        if WORLD.contains(p.centroid):
            add("tlm:" + f["attrs"]["UUID"].strip("{}"), p, "area")
    for f in load_raw("sportbaute_lin")["features"]:
        for path in f["paths"]:
            ln = LineString([(p[0], p[1]) for p in ring_local(path)])
            if WORLD.contains(ln.centroid):
                art = f["attrs"].get("OBJEKTART", "")
                add("tlm:" + f["attrs"]["UUID"].strip("{}"), ln.buffer(3.5 if art == "Laufbahn" else 1.0), "line", ln, survey=art)
    surveyed = list(spots)
    for f in osm_features():
        t, g = f["tags"], f["geom"]
        if t.get("leisure") not in OSM_SPORT and t.get("sport") not in ("equestrian", "skateboard", "ice_skating", "ice_hockey"):
            continue
        if t.get("sport") in NOT_A_GROUND or t.get("indoor") == "yes" or "building" in t or g.geom_type == "Point" or not WORLD.contains(g.centroid):
            continue
        line = g if g.geom_type == "LineString" else None
        area = g.buffer(3.0) if line is not None else g
        if area.area < 20:
            continue
        oid = f"osm:{f['id']}"
        same = [s for s in surveyed if s["kind"] == "area" and s["poly"].intersection(area).area > 0.4 * min(area.area, s["poly"].area)]
        if t.get("leisure") == "track":
            same = [s for s in surveyed if s["line"] is not None and s["hint"].get("survey") == "Laufbahn" and s["poly"].intersects(area)]
        for s in same:
            s["alias"].append(oid)
            s["hint"].setdefault("osm", []).append({**t, "area": round(area.area)})
            s.setdefault("others", []).append(area)
        if not same:
            add(oid, area, "line" if line is not None else "area", line, osm=[{**t, "area": round(area.area)}])
    # what the town writes about its sports places, for the spots around it
    for p, x, z in city_points("pois", lambda p: p.get("kategorie") in ("sport", "activity")):
        near = [s for s in spots if s["poly"].distance(Point(x, z)) < 40]
        for s in near:
            s["hint"].setdefault("poi", {}).setdefault(f"poi:{int(p['poi_id'])}", {
                "text": p.get("beschreibung_deutsch"), "name": p.get("bildbeschreibungen_deutsch"), "photos": [p.get("bilder_urls")]})
    return spots


# ---------- playgrounds ----------
def playground_spots():
    spots = []
    for p, x, z in city_points("stadtmobiliar", lambda p: "Spielplaetze" in (p.get("kategorie") or "")):
        spots.append({"id": f"inv:{p['invnummer']}", "alias": [], "x": x, "z": z, "poly": None, "hint": {"register": True}})
    for f in osm_features():
        t, g = f["tags"], f["geom"]
        if t.get("leisure") != "playground" or not WORLD.contains(g.centroid):
            continue
        s = min((s for s in spots if s["hint"].get("register")), key=lambda s: g.distance(Point(s["x"], s["z"])), default=None)
        if s and g.distance(Point(s["x"], s["z"])) < 25:
            s["alias"].append(f"osm:{f['id']}")
            if g.geom_type == "Polygon" and s["poly"] is None:
                s["poly"] = g
        else:
            spots.append({"id": f"osm:{f['id']}", "alias": [], "x": g.centroid.x, "z": g.centroid.y,
                          "poly": g if g.geom_type == "Polygon" else None, "hint": {}})
            s = spots[-1]
        s["hint"].setdefault("osm", []).append(t)
    for p, x, z in city_points("pois", lambda p: "pielplatz" in poi_text(p)):
        s = min(spots, key=lambda s: Point(x, z).distance(s["poly"] or Point(s["x"], s["z"])), default=None)
        if s and Point(x, z).distance(s["poly"] or Point(s["x"], s["z"])) < 45:
            d = s["hint"].setdefault("poi", {}).setdefault(f"poi:{int(p['poi_id'])}", {"name": p.get("bildbeschreibungen_deutsch"), "text": p.get("beschreibung_deutsch"), "photos": []})
            d["photos"] += [u for u in re.split(r"[;, ]+(?=http)", p.get("bilder_urls") or "") if u.startswith("http")]
    return spots


# ---------- verdicts ----------
def load_reviews(kind):
    """{id: verdict} of this map for 'sports' / 'fountains' / 'playgrounds'."""
    if not os.path.exists(REVIEWS):
        return {}
    with open(REVIEWS, encoding="utf-8") as f:
        return json.load(f).get(R.HERO_MAP, {}).get(kind, {})


def match_reviews(spots, reviews, label):
    """Gives every spot its verdict (by id, else by an alias) and reports the ids nothing on the map answers to."""
    found = set()
    for s in spots:
        key = next((k for k in (s["id"], *s["alias"]) if k in reviews), None)
        s["review"] = reviews.get(key)
        if key:
            found.add(key)
    lost = sorted(set(reviews) - found)
    if lost:
        print(f"[{label}] WARNING: {len(lost)} reviewed ids are no longer in the data (renumbered by a new download?): {', '.join(lost)}")
    return lost


if __name__ == "__main__":
    import collections
    f = fountain_spots()
    print("fountains", len(f), collections.Counter(s["id"].split(":")[0] for s in f), "with outline", sum(s["poly"] is not None for s in f))
    s = sports_spots()
    print("sports", len(s), collections.Counter((q["id"].split(":")[0], q["kind"]) for q in s))
    for q in s:
        if q["id"].startswith("osm"):
            print("  ", q["id"], round(q["x"]), round(q["z"]), round(q["poly"].area), q["hint"]["osm"][0].get("leisure"), q["hint"]["osm"][0].get("sport"), q["hint"]["osm"][0].get("name", ""))
    p = playground_spots()
    print("playgrounds", len(p), collections.Counter(q["id"].split(":")[0] for q in p))
