"""
Extra trees for the v4 world from swissTLM3D single trees (TLM_EINZELBAUM_OST), sized by the
swissSURFACE3D canopy height model. Hand-over module for build_v4_zug.py.

Inputs (all cached under data_pipeline/raw, the build stays offline):
    tlm3d_einzelbaum_zug_v4.json   fetch_v4_tlm_layer.py TLM_BB/swissTLM3D_TLM_EINZELBAUM_OST --out tlm3d_einzelbaum_zug_v4.json --margin 50
    swisssurface3d_chm_2m.npz      tlm_layers/fetch_surface3d_chm.py
    av_zug_v4/lcsf_*.gml, sosf_*.gml   (AV ground cover: buildings, roads, rails, water, forest)

Derived cache (rebuilt automatically when an input is newer):
    tlm_trees_prepared_v4.npz      per TLM tree: x, z, ground class, measured height; 2 m building mask

Build use (one call, after every other addition to trees_by_chunk and before parse_citygml_chunks):
    from tlm_layers.extra_trees import add_extra_trees
    add_extra_trees(trees_by_chunk, sample_h)

Tree tuple, as in collect_trees(): (x, y, z, crown, code) in local metres. The renderer
(app/src/v3/foliage.ts) scales a tree by about s = clamp(crown / 5.5, 0.75, 1.8) and picks its
shape and shade from the code, the ground height and the position.

TREE CODES
    0 broadleaf, species unknown     1 conifer, species unknown     2 blossom (cherry, magnolia ...)
    3 wide crown (plane, oak, chestnut)   4 oval (lime, hornbeam)   5 maple / ash / alder
    6 birch / aspen    7 willow / weeping    8 columnar    9 orchard fruit    10 purple leaf
    11 spruce   12 fir / cedar   13 pine   14 larch / swamp cypress   15 yew / cypress
    16 forest broadleaf    17 forest conifer
"""
import glob
import hashlib
import json
import math
import os
import xml.etree.ElementTree as ET

import numpy as np
from PIL import Image, ImageDraw
from shapely import STRtree, points as shp_points
from shapely.geometry import Polygon

HERE = os.path.dirname(os.path.abspath(__file__))
RAW_DIR = os.path.join(os.path.dirname(HERE), "raw")
TLM_PATH = os.path.join(RAW_DIR, "tlm3d_einzelbaum_zug_v4.json")
CHM_PATH = os.path.join(RAW_DIR, "swisssurface3d_chm_2m.npz")
AV_DIR = os.path.join(RAW_DIR, "av_zug_v4")
PREP_PATH = os.path.join(RAW_DIR, "tlm_trees_prepared_v4.npz")
RAIL_PATH = os.path.join(RAW_DIR, "tlm3d_eisenbahn_zug_v4.json")
CHUNK_DIR = os.path.join(os.path.dirname(os.path.dirname(HERE)), "app", "public", "data", "v4", "chunks")
RAIL_CLEARANCE = 4.5  # m from a surface/bridge rail axis (the bed is carved +-5.2 m)

# Same constants as build_v4_zug.py (not imported: the build runs as __main__)
ORIGIN_E, ORIGIN_N, LAKE_LEVEL = 2682000.0, 1224000.0, 413.72
MIN_X, MAX_X, MIN_Z, MAX_Z = -1500.0, 1500.0, -2000.0, 2500.0
CHUNK_SIZE = 500.0
GML = "{http://www.opengis.net/gml}"

# Spawn and fast-travel targets (app/src/ui/hud/landmarks.ts `travel`): keep trunk colliders off them
CLEAR_POINTS = [(-496.0, -592.0), (-392.0, -447.0), (-271.0, -342.0), (-354.0, -1324.0), (88.0, 1184.0), (1008.0, 1938.0)]
CLEAR_RADIUS = 6.0

# Ground classes of a TLM tree point (prepared cache)
LC_OTHER, LC_BUILDING, LC_ROAD, LC_WATER, LC_FOREST, LC_MEADOW, LC_GARDEN = 0, 1, 2, 3, 4, 5, 6
LC_NAMES = ["other", "building", "road/rail", "water", "forest", "meadow", "garden"]

CONIFER_CODES = {1, 11, 12, 13, 14, 15, 17}

# Rendered height per unit scale s (BROAD_HEIGHT / CONIFER_HEIGHT in foliage.ts)
BROAD_H_PER_S, CONIFER_H_PER_S = 5.35, 7.31
RENDER_H_PER_S = {c: (CONIFER_H_PER_S if c in CONIFER_CODES else BROAD_H_PER_S) for c in range(18)}
S_MIN, S_MAX = 0.75, 1.8  # renderer clamp in foliage.ts

# Botanical genus (first word of the Baumkataster name) -> code
GENUS_CODES = {
    3: "Platanus Platanus-Hybr. Quercus Aesculus Juglans Fagus Castanea Ulmus Robinia Gleditsia Ailanthus "
       "Paulownia Catalpa Zelkova Celtis Sophora Pterocarya Gymnocladus",
    4: "Tilia Carpinus Corylus Liquidambar Liriodendron Sorbus Cercidiphyllum Parrotia Gingko Ginkgo",
    5: "Acer Fraxinus Alnus",
    6: "Betula",
    7: "Salix",
    2: "Prunus Amelanchier Magnolia Cornus Crataegus",
    9: "Malus Malus-Hybriden Pyrus Cydonia Mespilus Eriolobus Apfel Birne",
    11: "Picea Tsuga",
    12: "Abies Pseudotsuga Cedrus Sequoiadendron",
    13: "Pinus",
    14: "Larix Taxodium Metasequoia",
    15: "Taxus Thuja Chamaecyparis Cupressus Juniperus",
}
_CODE_OF_GENUS = {g: code for code, names in GENUS_CODES.items() for g in names.split()}


def species_code(typ, botanical):
    """Code for a Baumkataster record; typ is Laubbaum / Nadelbaum / Obstbaum / unknown."""
    name = (botanical or "").strip()
    low = name.lower()
    genus = name.split()[0] if name else ""
    conifer = "Nadel" in (typ or "")
    code = _CODE_OF_GENUS.get(genus)
    if "purpur" in low or "cerasifera nigra" in low:
        return 10
    if any(w in low for w in ("fastig", "column", "populus nigra italica")):
        return 15 if conifer or code == 15 else 8
    if "tristis" in low or ("pendula" in low and genus not in ("Betula", "Prunus")):
        return 7
    if low.startswith("populus tremula"):
        return 6
    if low.startswith("prunus domestica"):
        return 9
    if code is not None:
        return code
    if genus.startswith("Populus"):
        return 4
    if conifer:
        return 1
    return 9 if "Obst" in (typ or "") else 0


def forest_code(x, y, z):
    """16 broadleaf / 17 conifer for a tree standing in a wood: the conifer share rises with
    height (mixed beech woods near the lake, mostly spruce and fir up the Zugerberg) and comes
    in ~80 m patches."""
    share = 0.3 + 0.5 * max(0.0, min(1.0, y / 350.0))
    patch = _hash01(math.floor(x / 80.0), math.floor(z / 80.0), "stand")
    share = max(0.05, min(0.95, share + 0.6 * (patch - 0.5)))
    return 17.0 if _hash01(x, z, "forest") < share else 16.0

MIN_CANOPY_M = 2.5  # below this the 2024 surface model shows no tree: felled since the TLM survey


# ----------------------------------------------------------------------------------------------
# Canopy height model
# ----------------------------------------------------------------------------------------------
class CanopySampler:
    """Height above ground (m) from swissSURFACE3D 2024 minus swissALTI3D, 2 m cells.

    height_at(x, z) is the max over cells within `radius` m, ignoring cells inside AV building
    footprints (so a tree beside a house does not take the roof height). Local metres in, metres out.
    """

    def __init__(self, building_mask=None):
        d = np.load(CHM_PATH)
        self.meta = json.loads(str(d["meta"]))
        self.chm = d["chm"].astype(np.float32) * float(self.meta["scale"])
        self.cell = float(self.meta["cell"])
        self.rows, self.cols = self.chm.shape
        if building_mask is None:
            building_mask = prepare(verbose=False)["bmask"]
        if building_mask is not None:
            self.chm_masked = np.where(building_mask, 0.0, self.chm).astype(np.float32)
        else:
            self.chm_masked = self.chm

    def _rc(self, x, z):
        e, n = x + ORIGIN_E, ORIGIN_N - z
        return int((self.meta["N_top"] - n) // self.cell), int((e - self.meta["E0"]) // self.cell)

    def height_at(self, x, z, radius=3.0, mask_buildings=True):
        r, c = self._rc(x, z)
        k = max(0, int(math.ceil(radius / self.cell - 0.5)))
        if r < 0 or c < 0 or r >= self.rows or c >= self.cols:
            return 0.0
        g = self.chm_masked if mask_buildings else self.chm
        return float(g[max(0, r - k):r + k + 1, max(0, c - k):c + k + 1].max())


def rendered_height(crown, flag):
    """Height a tree with this crown value is drawn at by chunkManager.ts today."""
    s = max(S_MIN, min(S_MAX, crown / 5.5))
    return RENDER_H_PER_S[int(flag)] * s


def crown_for_height(height_m, flag, s_max=S_MAX):
    """Crown value that makes the renderer draw a tree `height_m` tall (clamped to its scale range).
    Pass a larger s_max once foliage.ts allows bigger trees; collect_trees() also uses this for
    Baumkataster trees without a surveyed crown diameter."""
    s = max(S_MIN, min(s_max, height_m / RENDER_H_PER_S[int(flag)]))
    return round(5.5 * s, 2)


# ----------------------------------------------------------------------------------------------
# Prepared cache (raw data only, no build state)
# ----------------------------------------------------------------------------------------------
def _poslist_rings(elem):
    rings = []
    for part in ("exterior", "interior"):
        for el in elem.iter(GML + part):
            for pl in el.iter(GML + "posList"):
                if pl.text:
                    v = [float(t) for t in pl.text.split()]
                    if len(v) >= 6:
                        rings.append((part, [(v[k] - ORIGIN_E, -(v[k + 1] - ORIGIN_N)) for k in range(0, len(v) - 1, 2)]))
    return rings


def _av_polygons():
    """{class: [shapely Polygon]} for the AV classes that decide where a tree may stand."""
    out = {LC_BUILDING: [], LC_ROAD: [], LC_WATER: [], LC_FOREST: [], LC_MEADOW: [], LC_GARDEN: []}
    seen = set()
    for kind, pattern in (("LCSF", "lcsf_*.gml"), ("SOSF", "sosf_*.gml")):
        for path in sorted(glob.glob(os.path.join(AV_DIR, pattern))):
            for elem in ET.parse(path).getroot().iter():
                if elem.tag.split("}")[-1] != kind:
                    continue
                art, tid = "", elem.attrib.get(GML + "id", "")
                for ch in elem:
                    t = ch.tag.split("}")[-1]
                    if t == "Art" and ch.text:
                        art = ch.text.strip()
                    elif t == "TID" and ch.text:
                        tid = ch.text.strip()
                if kind == "LCSF":
                    if art == "Gebaeude":
                        lc = LC_BUILDING
                    elif art in ("Strasse_Weg", "Bahn"):
                        lc = LC_ROAD
                    elif art.startswith("Gewaesser") or art == "Wasserbecken":
                        lc = LC_WATER
                    elif "Wald" in art or "bestockt" in art or "Wytweide" in art or "Gehoelz" in art:
                        lc = LC_FOREST
                    elif art in ("Acker_Wiese_Weide", "uebrige_Intensivkultur", "Reben"):
                        lc = LC_MEADOW
                    elif art in ("Gartenanlage", "uebrige_humusierte"):
                        lc = LC_GARDEN
                    else:
                        continue
                elif art == "schmale_bestockte_Flaeche":
                    lc = LC_FOREST
                else:
                    continue
                if (kind, tid) in seen:  # tiles overlap at their edges
                    continue
                seen.add((kind, tid))
                rings = _poslist_rings(elem)
                ext = [r for p, r in rings if p == "exterior"]
                holes = [r for p, r in rings if p == "interior"]
                if not ext:
                    continue
                pg = Polygon(ext[0], holes)
                if not pg.is_valid:
                    pg = pg.buffer(0)
                if not pg.is_empty:
                    out[lc].append(pg)
    return out


def _inputs_mtime():
    files = [TLM_PATH, CHM_PATH, RAIL_PATH, os.path.abspath(__file__)] + glob.glob(os.path.join(AV_DIR, "*.gml"))
    return max(os.path.getmtime(f) for f in files)


def prepare(force=False, verbose=True):
    """Writes raw/tlm_trees_prepared_v4.npz from the raw caches (about 10-20 s); returns its dict."""
    if not force and os.path.exists(PREP_PATH) and os.path.getmtime(PREP_PATH) >= _inputs_mtime():
        return _load_prepared()

    with open(TLM_PATH, encoding="utf-8") as f:
        tlm = json.load(f)
    xs, zs, ts = [], [], []
    for feat in tlm["features"]:
        e, n, h = feat["paths"][0][0]
        x, z = e - ORIGIN_E, -(n - ORIGIN_N)
        if MIN_X <= x < MAX_X and MIN_Z <= z < MAX_Z:
            xs.append(x)
            zs.append(z)
            ts.append(h - LAKE_LEVEL)
    x = np.array(xs, dtype=np.float64)
    z = np.array(zs, dtype=np.float64)

    polys = _av_polygons()
    pts = shp_points(np.column_stack([x, z]))
    lc = np.full(len(x), LC_OTHER, dtype=np.uint8)
    # rail corridors: swissTLM3D axes outside tunnels (SBB + Zugerbergbahn), as AV road/rail
    with open(RAIL_PATH, encoding="utf-8") as f:
        rail = json.load(f)
    from shapely.geometry import LineString
    axes = [LineString([(q[0] - ORIGIN_E, -(q[1] - ORIGIN_N)) for q in path])
            for ft in rail["features"] if "Tunnel" not in ft["attrs"].get("KUNSTBAUTE", "")
            for path in ft["paths"] if len(path) >= 2]
    rail_hit = np.zeros(len(x), dtype=bool)
    if axes:
        pi, _ = STRtree(axes).query(pts, predicate="dwithin", distance=RAIL_CLEARANCE)
        rail_hit[np.unique(pi)] = True
    # later classes win: garden/meadow < forest < water < road < building
    for cls in (LC_GARDEN, LC_MEADOW, LC_FOREST, LC_WATER, LC_ROAD, LC_BUILDING):
        if not polys[cls]:
            continue
        tree = STRtree(polys[cls])
        pi, _ = tree.query(pts, predicate="intersects")
        lc[np.unique(pi)] = cls
    lc[rail_hit & (lc != LC_BUILDING)] = LC_ROAD

    # 2 m building mask on the CHM grid (footprints + 1 cell) for the canopy sampler
    d = np.load(CHM_PATH)
    meta = json.loads(str(d["meta"]))
    rows, cols, cell = meta["rows"], meta["cols"], meta["cell"]
    img = Image.new("L", (cols, rows), 0)
    draw = ImageDraw.Draw(img)

    def px(p):
        return ((p[0] + ORIGIN_E - meta["E0"]) / cell, (meta["N_top"] - (ORIGIN_N - p[1])) / cell)

    for pg in polys[LC_BUILDING]:
        for g in getattr(pg, "geoms", [pg]):
            draw.polygon([px(p) for p in g.exterior.coords], fill=255, outline=255)
            for hole in g.interiors:
                draw.polygon([px(p) for p in hole.coords], fill=0)
    bmask = np.array(img) > 0
    bmask = _dilate(bmask)

    sampler = CanopySampler(building_mask=bmask)
    h = np.array([sampler.height_at(a, b, 3.0) for a, b in zip(x, z)], dtype=np.float32)
    h_raw = np.array([sampler.height_at(a, b, 3.0, mask_buildings=False) for a, b in zip(x, z)], dtype=np.float32)

    np.savez_compressed(PREP_PATH, x=x.astype(np.float32), z=z.astype(np.float32), tlm_y=np.array(ts, dtype=np.float32),
                        lc=lc, h=h, h_raw=h_raw, bmask=np.packbits(bmask, axis=None), bshape=np.array(bmask.shape))
    if verbose:
        counts = {LC_NAMES[i]: int((lc == i).sum()) for i in range(len(LC_NAMES))}
        print(f"[extra_trees] prepared {len(x)} TLM trees -> {PREP_PATH} ({os.path.getsize(PREP_PATH) / 1024:.0f} KB) {counts}")
    return _load_prepared()


def _dilate(m):
    o = m.copy()
    o[1:, :] |= m[:-1, :]
    o[:-1, :] |= m[1:, :]
    o[:, 1:] |= m[:, :-1]
    o[:, :-1] |= m[:, 1:]
    return o


def _load_prepared():
    d = np.load(PREP_PATH)
    shape = tuple(int(v) for v in d["bshape"])
    bmask = np.unpackbits(d["bmask"])[: shape[0] * shape[1]].reshape(shape).astype(bool)
    return {"x": d["x"].astype(np.float64), "z": d["z"].astype(np.float64), "tlm_y": d["tlm_y"],
            "lc": d["lc"], "h": d["h"], "h_raw": d["h_raw"], "bmask": bmask}


# ----------------------------------------------------------------------------------------------
# Kind, area, merge
# ----------------------------------------------------------------------------------------------
def _hash01(x, z, salt=""):
    """Deterministic 0..1 from a position (stable across runs, unlike an unseeded RNG)."""
    hsh = hashlib.blake2b(f"{x:.2f},{z:.2f},{salt}".encode(), digest_size=4).digest()
    return int.from_bytes(hsh, "little") / 2 ** 32


def tree_kind(x, y, z, lc):
    """Tree code (see TREE CODES). OBJEKTART is always 'Einzelbaum', so the kind follows place and
    height: woods get the forest mix; above y 105 m (519 m a.s.l., the Wytweide line) conifers;
    75-105 m mostly conifers; below, broadleaf, with Hochstamm cherry and apple trees on meadows
    (Zug cherry orchards) and some ornamental conifers in gardens."""
    r = _hash01(x, z, "kind")
    if lc == LC_FOREST:
        return forest_code(x, y, z)
    if y > 105.0:
        return 1.0
    if y > 75.0:
        return 1.0 if r < 0.74 else 0.0
    if lc == LC_MEADOW:
        return 2.0 if r < 0.12 else (9.0 if r < 0.45 else 0.0)
    if lc == LC_GARDEN:
        return 1.0 if r < 0.15 else 0.0
    return 1.0 if r < 0.08 else 0.0


def area_of(x, y, z):
    """Report areas: Zugerberg >= 700 m a.s.l.; Schönegg 520-700 m (the slope with the ZBB Talstation);
    below 520 m Oberwil south of z = 700 (N 1223300), City of Zug north of it."""
    a = y + LAKE_LEVEL
    if a >= 700.0:
        return "Zugerberg"
    if a >= 520.0:
        return "Schoenegg"
    return "Oberwil" if z > 700.0 else "City"


def chunk_of(x, z):
    cx, cz = int(math.floor(x / CHUNK_SIZE)), int(math.floor(z / CHUNK_SIZE))
    if cx < -3 or cx > 2 or cz < -4 or cz > 4:
        return None
    return (cx, cz)


class _SplatRoads:
    """R channel (road/rail) of the baked ground splat t_{cx}_{cz}.png. bake_av_ground_maps() writes
    these before collect_trees(), so at build time they are this run's; they include the vector-tile
    roads that the AV road polygons lack."""

    def __init__(self):
        self.cache = {}

    def is_road(self, x, z, thresh=127):
        ck = chunk_of(x, z)
        if ck not in self.cache:
            path = os.path.join(CHUNK_DIR, f"t_{ck[0]}_{ck[1]}.png")
            self.cache[ck] = np.array(Image.open(path))[:, :, 0] if os.path.exists(path) else None
        r = self.cache[ck]
        if r is None:
            return False
        n = r.shape[0]
        px = min(n - 1, int((x - ck[0] * CHUNK_SIZE) / CHUNK_SIZE * n))
        pz = min(n - 1, int((z - ck[1] * CHUNK_SIZE) / CHUNK_SIZE * n))
        return int(r[pz, px]) > thresh


def _existing_grid(trees_by_chunk, cell=8.0):
    grid = {}
    for lst in trees_by_chunk.values():
        for t in lst:
            grid.setdefault((int(t[0] // cell), int(t[2] // cell)), []).append((t[0], t[2]))
    return grid


def _near(grid, x, z, r, cell=8.0):
    gx, gz = int(x // cell), int(z // cell)
    r2 = r * r
    for i in (gx - 1, gx, gx + 1):
        for j in (gz - 1, gz, gz + 1):
            for (a, b) in grid.get((i, j), ()):
                if (a - x) ** 2 + (b - z) ** 2 <= r2:
                    return True
    return False


def load_extra_trees(trees_by_chunk, sample_h, dedupe_radius=3.0, forest_radius=7.5, cap_ratio=1.0,
                     cap_floor=300, s_max=S_MAX, stats=None):
    """New TLM trees, NOT yet in trees_by_chunk, as {(cx, cz): [(x, y, z, crown, flag), ...]}.

    Dropped: points in AV building footprints, on AV road/rail surfaces or splat road pixels, within
    RAIL_CLEARANCE of a rail axis, in AV water or where the
    ground is below y 0.45 (the lake cut of collect_trees), within CLEAR_RADIUS of a spawn/teleport
    point, trees the 2024 canopy model no longer shows (< 2.5 m), duplicates of an existing tree
    within dedupe_radius, and trees inside AV forest with an existing (generated) forest tree within
    forest_radius. Cap: a chunk gains at most max(cap_floor, cap_ratio * existing) trees, keeping the
    tallest (cap_ratio=None disables it). `stats`, if a dict, receives counts and per-tree details.
    """
    p = prepare(verbose=False)
    grid = _existing_grid(trees_by_chunk)
    existing_n = {k: len(v) for k, v in trees_by_chunk.items()}
    drops = {"building": 0, "road/rail": 0, "water/lake": 0, "spawn": 0, "felled": 0, "wall": 0, "duplicate": 0, "forest": 0, "cap": 0}
    roads = _SplatRoads()
    cand = {}
    rec = stats.setdefault("records", []) if stats is not None else None

    def drop(reason):
        drops[reason] += 1
        if rec is not None:
            rec.append((x, y, z, h, reason))

    for x, z, lc, h, h_raw in zip(p["x"], p["z"], p["lc"], p["h"], p["h_raw"]):
        y = float("nan")
        x, z, lc, h = float(x), float(z), int(lc), float(h)
        ck = chunk_of(x, z)
        if ck is None:
            continue
        if lc == LC_BUILDING:
            drop("building")
            continue
        if lc == LC_ROAD or roads.is_road(x, z):
            drop("road/rail")
            continue
        y = float(sample_h(x, z))
        if lc == LC_WATER or y < 0.45:
            drop("water/lake")
            continue
        if any((x - a) ** 2 + (z - b) ** 2 < CLEAR_RADIUS ** 2 for a, b in CLEAR_POINTS):
            drop("spawn")
            continue
        if h < MIN_CANOPY_M:
            # canopy only inside the (dilated) footprint next door: a tree hard against a wall
            drop("wall" if h_raw >= MIN_CANOPY_M else "felled")
            continue
        if _near(grid, x, z, dedupe_radius):
            drop("duplicate")
            continue
        if lc == LC_FOREST and _near(grid, x, z, forest_radius):
            drop("forest")
            continue
        flag = tree_kind(x, y, z, lc)
        cand.setdefault(ck, []).append((h, (round(x, 2), round(y, 3), round(z, 2), crown_for_height(h, flag, s_max), flag)))

    out = {}
    for ck, lst in cand.items():
        lst.sort(key=lambda t: (-t[0], t[1][0], t[1][2]))
        if cap_ratio is not None:
            limit = max(cap_floor, int(cap_ratio * existing_n.get(ck, 0)))
            drops["cap"] += max(0, len(lst) - limit)
            lst = lst[:limit]
        if rec is not None:
            rec.extend((t[0], t[1], t[2], h, "cap") for h, t in cand[ck][len(lst):])
            rec.extend((t[0], t[1], t[2], h, "new") for h, t in lst)
        out[ck] = [t for _, t in lst]
        if stats is not None:
            stats.setdefault("heights", {})[ck] = [h for h, _ in lst]
    if stats is not None:
        stats["drops"] = drops
        stats["kept"] = sum(len(v) for v in out.values())
        stats["candidates"] = sum(len(v) for v in cand.values())
    return out


def add_extra_trees(trees_by_chunk, sample_h, **kw):
    """The one call for build_v4_zug.py: extends trees_by_chunk in place, prints a summary, returns the count."""
    st = {}
    extra = load_extra_trees(trees_by_chunk, sample_h, stats=st, **kw)
    for ck, lst in extra.items():
        trees_by_chunk.setdefault(ck, []).extend(lst)
    con = sum(1 for v in extra.values() for t in v if int(t[4]) in CONIFER_CODES)
    print(f"[trees] swissTLM3D single trees: +{st['kept']} ({con} conifer), dropped {st['drops']}")
    return st["kept"]
