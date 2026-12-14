"""
Build app/public/data/<map>/tlm/names.json: official swisstopo place names for the map labels, the area
title and discovery names. Runs offline from the map's raw caches (nothing is downloaded; paths from
region.py: region.tlm_file(<layer>) / region.tagged(<stem>), e.g. raw/tlm3d_flurname_zug_v4.json for Zug,
raw/<map>/tlm3d_flurname.json for the other maps). A missing cache is skipped:

  tlm3d_siedlungsname_zentrum   quarters, quarter parts, localities (+ population class)
  tlm3d_flurname                field and local names
  tlm3d_name_pkt                summits and passes
  tlm3d_gebietsname             area names (forests); Grossregion rows are dropped
  tlm3d_nutzungsareal           named land-use areas -> points of interest
  tlm3d_freizeitareal           named leisure areas  -> points of interest
  tlm3d_stehendes_gewaesser     label of the map's lake (region.LAKE_NAME), if it has one
  swissnames3d                  swissNAMES3D: school names, streams, named buildings,
                                chapels, terrain names the TLM layers lack
  swissboundaries3d             municipal boundary lines + municipality polygons

Refresh the two non-TLM caches with tlm_layers/fetch_names_boundaries.py, the TLM ones with
fetch_v4_tlm_layer.py <member>.

Output (local metres, x = E - ORIGIN_E, z = -(N - ORIGIN_N), y = Z - lake level):
  places[]: name, kind, cat (poi category), imp (1..5 label importance), x, z, y,
            r   area radius in m (> 0: the place names the area around it, weighted Voronoi d / r),
            dr  discovery radius in m (0: not discoverable),
            poly optional [[x, z], ...] outline (forest areas; inside = in the area)
  boundaries[]: {kind: "municipal", pts: [[x, z], ...]} clipped to the world
  municipalities[]: {name, poly: [[[x, z], ...], ...]} clipped + simplified outlines (area fallback)

Run:  python data_pipeline\\tlm_layers\\build_names.py [--region <id>]
"""
from __future__ import annotations

import json
import math
import os
import sys
from collections import Counter

from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import polylabel, unary_union

HERE = os.path.dirname(os.path.abspath(__file__))
PIPE = os.path.dirname(HERE)
sys.path.insert(0, PIPE)
import region as R  # noqa: E402  (the map being built: --region, see region.py)

OUT_DIR = R.TLM_OUT_DIR
OUT = os.path.join(OUT_DIR, "names.json")

ORIGIN_E, ORIGIN_N, LAKE = R.ORIGIN_E, R.ORIGIN_N, R.lake_level()  # LAKE: height a.s.l. of y = 0
MIN_X, MAX_X, MIN_Z, MAX_Z = R.MIN_X, R.MAX_X, R.MIN_Z, R.MAX_Z
WORLD = box(MIN_X, MIN_Z, MAX_X, MAX_Z)
EDGE_PAD = 25.0  # a label point must lie this far inside the world


def local(e, n, h=LAKE):
    return float(e) - ORIGIN_E, -(float(n) - ORIGIN_N), float(h) - LAKE


def inside(x, z, pad=EDGE_PAD):
    return MIN_X + pad <= x <= MAX_X - pad and MIN_Z + pad <= z <= MAX_Z - pad


def load(path):
    if not os.path.exists(path):
        print(f"[names] missing cache {os.path.basename(path)}: skipped")
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def german(name: str) -> str:
    """Multilingual names come as 'Zugersee | Lac de Zoug | ...'; the German form is listed first for
    every name inside the Zug world (checked: Zug, Zugersee; a map in another language region needs its own
    rule). Grossregion rows, where it is not, are dropped."""
    return name.split(" | ")[0].strip()


def short_label(name: str) -> str:
    return name.split(",")[0].strip()


def polygon_of(paths) -> Polygon | MultiPolygon | None:
    """Shapefile rings in LV95 -> shapely geometry in local metres (outer rings clockwise, holes ccw)."""
    shells, holes = [], []
    for ring in paths:
        pts = [local(p[0], p[1])[:2] for p in ring]
        if len(pts) < 4:
            continue
        r = Polygon(pts)
        if not r.is_valid:
            r = r.buffer(0)
        # shapefile outer rings are clockwise -> negative signed area in x/N; z flips the sign
        signed = sum(pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1] for i in range(len(pts) - 1))
        (shells if signed > 0 else holes).append(r)
    if not shells:
        shells, holes = holes, []
    geom = unary_union(shells)
    if holes:
        geom = geom.difference(unary_union(holes))
    return geom if not geom.is_empty else None


def label_point(geom) -> tuple[float, float] | None:
    """Pole of inaccessibility of the largest part inside the world (the label sits well inside)."""
    g = geom.intersection(WORLD.buffer(-EDGE_PAD))
    if g.is_empty:
        return None
    if isinstance(g, MultiPolygon) or g.geom_type == "GeometryCollection":
        parts = [p for p in getattr(g, "geoms", []) if p.geom_type == "Polygon"]
        if not parts:
            return None
        g = max(parts, key=lambda p: p.area)
    if g.geom_type != "Polygon":
        return None
    p = polylabel(g, tolerance=2.0)
    return p.x, p.y


POP_RANK = {"< 20": 0, "20 bis 49": 1, "50 bis 99": 2, "100 bis 999": 3, "1'000 bis 1'999": 4,
            "2'000 bis 9'999": 5, "10'000 bis 49'999": 6}

# POI categories for named areas and buildings; (category, importance, discoverable)
POI_CAT = {
    "Historisches Areal": ("historic", 2, True),
    "Oeffentliches Parkareal": ("park", 2, True),
    "Schwimmbadareal": ("bath", 2, True),
    "Zooareal": ("zoo", 2, True),
    "Freizeitanlagenareal": ("museum", 2, True),
    "Messeareal": ("market", 1, True),
    "Klosterareal": ("convent", 1, True),
    "Spitalareal": ("hospital", 1, False),
    "Massnahmenvollzugsanstaltsareal": ("prison", 1, False),
    "Schul- und Hochschulareal": ("school", 1, False),
    "Kapelle": ("chapel", 2, True),
    "Gebaeude": ("building", 1, True),
    "Offenes Gebaeude": ("building", 1, True),
    "Oeffentliches Parkplatzareal": ("parking", 1, False),
}


def open_water_point() -> tuple[float, float] | None:
    """Water cell farthest from the shore in the runtime 4 m heightmap (y <= 0.14 m is lake)."""
    import numpy as np
    from scipy import ndimage
    path = os.path.join(R.OUT_DIR, "terrain_height_4m.bin")
    if not os.path.exists(path):
        return None
    hm = R.load_manifest()["meta"]["heightmap"]
    nx, nz = hm["cols"], hm["rows"]
    y = np.fromfile(path, dtype="<u2", count=nx * nz).reshape(nz, nx) / hm["scale"] + hm["offset"]
    water = (y <= 0.14) & (y > R.lake_floor())
    water[:, :1] = water[:, -1:] = water[:1, :] = water[-1:, :] = False  # keep away from the world edge
    if not water.any():
        return None
    dist = ndimage.distance_transform_edt(water)
    iz, ix = np.unravel_index(int(np.argmax(dist)), dist.shape)
    return MIN_X + ix * hm["step"], MIN_Z + iz * hm["step"]


class Places:
    def __init__(self):
        self.items: list[dict] = []
        self.dropped = Counter()

    def find(self, name, x, z, within):
        for p in self.items:
            if p["name"] == name and math.hypot(p["x"] - x, p["z"] - z) < within:
                return p
        return None

    def add(self, src, **p):
        if not inside(p["x"], p["z"]):
            self.dropped[f"{src}: outside world"] += 1
            return
        dup = self.find(p["name"], p["x"], p["z"], 700.0)
        if dup:
            self.dropped[f"{src}: duplicate name"] += 1
            if p["imp"] > dup["imp"]:  # keep the more important record (position, kind, radii, source)
                dup.update(p)
                dup["src"] = src
            return
        p["src"] = src
        p.setdefault("r", 0.0)
        p.setdefault("dr", 0.0)
        self.items.append(p)


def settlement(places: Places):
    d = load(R.tlm_file("siedlungsname_zentrum"))
    for ft in d["features"] if d else []:
        a = ft["attrs"]
        e, n, h = ft["paths"][0][0]
        x, z, y = local(e, n, h)
        name = german(a["NAME"])
        art = a["OBJEKTART"]
        pop = POP_RANK.get(a.get("EINWOHNERK", ""), 0)
        if pop >= 6:  # the city itself: one big label, it names no area (every quarter is in it)
            places.add("TLM_SIEDLUNGSNAME_ZENTRUM", name=name, kind="town", imp=5, x=x, z=z, y=y)
            continue
        if art == "Quartier" and pop >= 4:
            imp, r, kind = 4, 650.0, "quarter"
        elif art == "Ort" and pop >= 5:
            imp, r, kind = 4, 650.0, "town"
        elif art == "Ort" and pop >= 3:
            imp, r, kind = 3, 450.0, "hamlet"
        else:  # Quartierteil, Ortsteil, small Ort
            imp = 3 if pop >= 3 else 2
            r = 380.0 if pop >= 3 else 260.0
            kind = "district" if art in ("Quartierteil", "Quartier") else "hamlet"
        places.add("TLM_SIEDLUNGSNAME_ZENTRUM", name=name, kind=kind, imp=imp, x=x, z=z, y=y,
                   r=r, dr=min(110.0, r * 0.3))


def points(places: Places):
    d = load(R.tlm_file("name_pkt"))
    for ft in d["features"] if d else []:
        a = ft["attrs"]
        e, n, h = ft["paths"][0][0]
        x, z, y = local(e, n, h)
        art = a["OBJEKTART"]
        kind = "summit" if "huegel" in art.lower() or "gipfel" in art.lower() else "pass"
        places.add("TLM_NAME_PKT", name=german(a["NAME"]), kind=kind, imp=3 if kind == "summit" else 2,
                   x=x, z=z, y=y, r=180.0, dr=70.0)
    d = load(R.tlm_file("flurname"))
    for ft in d["features"] if d else []:
        e, n, h = ft["paths"][0][0]
        x, z, y = local(e, n, h)
        places.add("TLM_FLURNAME", name=german(ft["attrs"]["NAME"]), kind="field", imp=1, x=x, z=z, y=y,
                   r=240.0, dr=90.0)


def areas(places: Places):
    d = load(R.tlm_file("gebietsname"))
    for ft in d["features"] if d else []:
        a = ft["attrs"]
        if a["OBJEKTART"] != "Gebiet":
            places.dropped[f"TLM_GEBIETSNAME: {a['OBJEKTART']}"] += 1
            continue
        geom = polygon_of(ft["paths"])
        if geom is None:
            continue
        pt = label_point(geom)
        if pt is None:
            places.dropped["TLM_GEBIETSNAME: outside world"] += 1
            continue
        clip = geom.intersection(WORLD).simplify(12.0)
        polys = [clip] if clip.geom_type == "Polygon" else [g for g in getattr(clip, "geoms", []) if g.geom_type == "Polygon"]
        ring = max(polys, key=lambda g: g.area).exterior.coords if polys else []
        places.add("TLM_GEBIETSNAME", name=german(a["NAME"]), kind="forest", imp=3, x=pt[0], z=pt[1], y=0.0,
                   r=0.0, dr=0.0, poly=[[round(px, 1), round(pz, 1)] for px, pz in ring])

    lake = load(R.tlm_file("stehendes_gewaesser")) if R.LAKE_NAME else None
    names = {german(ft["attrs"].get("NAME", "")) for ft in lake["features"]} if lake else set()
    if R.LAKE_NAME in names:
        # the TLM lake polygons are shoreline strips; label the open water farthest from any shore
        pt = open_water_point()
        if pt:
            places.add("TLM_STEHENDES_GEWAESSER", name=R.LAKE_NAME, kind="lake", imp=5, x=pt[0], z=pt[1], y=0.0)

    for cache, layer in (("nutzungsareal", "TLM_NUTZUNGSAREAL"),
                         ("freizeitareal", "TLM_FREIZEITAREAL")):
        d = load(R.tlm_file(cache))
        for ft in d["features"] if d else []:
            a = ft["attrs"]
            if not a.get("NAME") or a["OBJEKTART"] not in POI_CAT:
                continue
            cat, imp, disc = POI_CAT[a["OBJEKTART"]]
            if cat == "school":  # named per school (not per schoolhouse) from swissNAMES3D below
                continue
            geom = polygon_of(ft["paths"])
            pt = label_point(geom) if geom is not None else None
            if pt is None:
                places.dropped[f"{layer}: outside world"] += 1
                continue
            full = german(a["NAME"])
            places.add(layer, name=short_label(full), full=full, kind="poi", cat=cat, imp=imp,
                       x=pt[0], z=pt[1], y=0.0, r=0.0, dr=60.0 if disc else 0.0)


SN3D_KIND = {
    "Fliessgewaesser": ("stream", 2, 0.0, 0.0),
    "Graben": ("terrain", 1, 200.0, 80.0),
    "Grat": ("terrain", 2, 260.0, 90.0),
    "Huegelzug": ("terrain", 3, 0.0, 0.0),
    "Seeinsel": ("terrain", 2, 0.0, 0.0),
}


def swissnames(places: Places, town: str | None):
    """`town`: the map's main municipality; its generic 'Primarschule <town>' rows rank last at a school site."""
    d = load(R.tagged("swissnames3d"))
    if not d:
        return
    generic = (f"Primarschule {town}", "Tagesschule") if town else ("Tagesschule",)
    # drop the informal French / Italian forms; 'k_W' (no value) is kept: most school names carry it
    rows = [r for r in d["rows"] if not r.get("SPRACHCODE", "").startswith(("Franz", "Italien", "Raetorom"))]
    # schools: one row per ISCED level and school; prefer the schoolhouse name ('k_W') at a site,
    # else the name at the highest level; the generic 'Primarschule <town>' only if nothing else
    sites: dict[tuple, list] = {}
    for r in rows:
        if r["OBJEKTART"] == "Schul- und Hochschulareal":
            sites.setdefault((round(float(r["E"]) / 30), round(float(r["N"]) / 30)), []).append(r)
    for site in sites.values():
        def rank(r):
            lvl = r.get("ISCED_STUFE", "")
            return (lvl == "k_W", not short_label(r["NAME"]).startswith(generic),
                    lvl, -len(r["NAME"]))
        best = max(site, key=rank)
        x, z, y = local(best["E"], best["N"], best["Z"])
        full = german(best["NAME"])
        places.add("swissNAMES3D", name=short_label(full), full=full, kind="poi", cat="school", imp=1,
                   x=x, z=z, y=y)
    for r in rows:
        art = r["OBJEKTART"]
        x, z, y = local(r["E"], r["N"], r["Z"])
        name = german(r["NAME"])
        if art == "Schul- und Hochschulareal":
            continue
        if art in SN3D_KIND:
            kind, imp, rad, dr = SN3D_KIND[art]
            places.add("swissNAMES3D", name=name, kind=kind, imp=imp, x=x, z=z, y=y, r=rad, dr=dr)
        elif art in POI_CAT and POI_CAT[art][0] in ("chapel", "building", "parking"):
            cat, imp, disc = POI_CAT[art]
            places.add("swissNAMES3D", name=short_label(name), full=name, kind="poi", cat=cat, imp=imp,
                       x=x, z=z, y=y, dr=50.0 if disc else 0.0)
        elif art == "Strasse":
            places.add("swissNAMES3D", name=name, kind="street", imp=1, x=x, z=z, y=y)
        else:
            places.dropped[f"swissNAMES3D: {art} (TLM layer has it)"] += 1


def boundaries():
    d = load(R.tagged("swissboundaries3d"))
    lines, munis = [], []
    if not d:
        return lines, munis
    for ft in d["layers"].get("TLM_HOHEITSGRENZE", {}).get("features", []):
        for path in ft["paths"]:
            ls = LineString([local(p[0], p[1])[:2] for p in path]).intersection(WORLD)
            for g in getattr(ls, "geoms", [ls]):
                if g.geom_type == "LineString" and g.length > 5:
                    lines.append({"kind": "municipal", "len": round(g.length),
                                  "pts": [[round(x, 1), round(z, 1)] for x, z in g.simplify(1.5).coords]})
    for ft in d["layers"].get("TLM_HOHEITSGEBIET", {}).get("features", []):
        geom = polygon_of(ft["paths"])
        if geom is None:
            continue
        clip = geom.intersection(WORLD)
        if clip.area < 1000:
            continue
        clip = clip.simplify(8.0)
        polys = [clip] if clip.geom_type == "Polygon" else [g for g in clip.geoms if g.geom_type == "Polygon"]
        munis.append({"name": german(ft["attrs"]["NAME"]), "bfs": int(ft["attrs"].get("BFS_NUMMER") or 0),
                      "areaKm2": round(clip.area / 1e6, 3), "label": label_point(clip),
                      "poly": [[[round(x, 1), round(z, 1)] for x, z in p.exterior.coords] for p in polys]})
    return lines, munis


def main():
    places = Places()
    settlement(places)
    points(places)
    areas(places)
    lines, munis = boundaries()
    # the map's main municipality: the one whose polygon covers most of the world box
    town = max(munis, key=lambda m: m["areaKm2"])["name"] if munis else None
    swissnames(places, town)
    # neighbouring municipalities get a label on their side of the border (a municipality that already has a
    # place of its name, like the town itself, gets none)
    for m in munis:
        if m["label"] and not places.find(m["name"], m["label"][0], m["label"][1], 1e9):
            lx, lz = m["label"]
            places.add("swissBOUNDARIES3D", name=m["name"], kind="municipality", imp=4, x=lx, z=lz, y=0.0)
        m.pop("label", None)

    for p in places.items:
        for k in ("x", "z", "y", "r", "dr"):
            p[k] = round(float(p[k]), 1)
    places.items.sort(key=lambda p: (-p["imp"], p["name"]))
    os.makedirs(OUT_DIR, exist_ok=True)
    out = {
        "source": "swissTLM3D 2026-02 (TLM_NAMEN, TLM_AREALE, TLM_GEWAESSER), swissNAMES3D, swissBOUNDARIES3D",
        "world": {"minX": MIN_X, "maxX": MAX_X, "minZ": MIN_Z, "maxZ": MAX_Z},
        "places": places.items,
        "boundaries": lines,
        "municipalities": munis,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))

    by = Counter((p["kind"], p.get("cat", "")) for p in places.items)
    print(f"[names] {len(places.items)} places -> {OUT} ({os.path.getsize(OUT) / 1024:.0f} KB)")
    for (k, c), v in sorted(by.items()):
        print(f"[names]   {k}{'/' + c if c else ''}: {v}")
    print(f"[names]   by source: {dict(Counter(p['src'] for p in places.items))}")
    for why, v in sorted(places.dropped.items()):
        print(f"[names]   dropped {v:3d}  {why}")
    for b in lines:
        print(f"[names] boundary {b['kind']}: {b['len']} m inside the world")
    for m in munis:
        print(f"[names] municipality {m['name']}: {m['areaKm2']} km2 inside the world")


if __name__ == "__main__":
    main()
