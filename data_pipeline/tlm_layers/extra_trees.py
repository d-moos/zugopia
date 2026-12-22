"""
Extra trees for the v4 world: swissTLM3D single trees (TLM_EINZELBAUM_OST), then the single trees of
the national habitat map that TLM lacks, all sized by the swissSURFACE3D canopy height model. The
habitat map also says which of them are evergreen. Hand-over module for build_v4_zug.py.

Inputs (all cached under data_pipeline/raw, the build stays offline):
    tlm3d_einzelbaum_zug_v4.json   fetch_v4_tlm_layer.py TLM_BB/swissTLM3D_TLM_EINZELBAUM_OST --out tlm3d_einzelbaum_zug_v4.json --margin 50
    swisssurface3d_chm_2m.npz      tlm_layers/fetch_surface3d_chm.py
    av_zug_v4/lcsf_*.gml, sosf_*.gml   (AV ground cover: buildings, roads, rails, water, forest)
    habitat_plants.json            tlm_layers/fetch_habitat.py (optional: without it, TLM trees only)

Derived cache (rebuilt automatically when an input is newer):
    tlm_trees_prepared_v4.npz      per TLM and habitat tree: x, z, ground class, measured height,
                                   evergreen; 2 m building mask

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
import sys
import xml.etree.ElementTree as ET

import numpy as np
from PIL import Image, ImageDraw
from scipy.spatial import cKDTree
from shapely import STRtree, points as shp_points
from shapely.geometry import LineString, Polygon

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import region as R  # noqa: E402  (the map being built: --region, see region.py)

RAW_DIR = R.RAW_DIR
TLM_PATH = R.tlm_file("einzelbaum")
HABITAT_PATH = R.tagged("habitat_plants")
CHM_PATH = os.path.join(RAW_DIR, "swisssurface3d_chm_2m.npz")
AV_DIR = R.AV_DIR
PREP_PATH = os.path.join(RAW_DIR, "tlm_trees_prepared_v4.npz")
RAIL_PATH = R.tlm_file("eisenbahn")
CHUNK_DIR = R.CHUNK_DIR
RAIL_CLEARANCE = 4.5  # m from a surface/bridge rail axis (the bed is carved +-5.2 m)

ORIGIN_E, ORIGIN_N = R.ORIGIN_E, R.ORIGIN_N
MIN_X, MAX_X, MIN_Z, MAX_Z = R.MIN_X, R.MAX_X, R.MIN_Z, R.MAX_Z
CHUNK_SIZE = R.CHUNK_SIZE
MOUNTAIN_Y = R.MOUNTAIN_Y  # y of the mountain line (regions.json 'mountainY'); inf on a lowland map
GML = "{http://www.opengis.net/gml}"

# Spawn and fast-travel targets (regions.json landmarks `travel`): keep trunk colliders off them
CLEAR_POINTS = [(float(l["travel"]["x"]), float(l["travel"]["z"])) for l in R.CFG.get("landmarks", []) if l.get("travel")]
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

# Habitat map trees. HABITAT_REACH: a TLM and a habitat tree this close are the same tree. The nearest
# partner lies within 4 m for 9 of 10 TLM trees (chance pairs only start to dominate at 5 m), while two
# habitat trees are never much closer than 4 m. Under a bigger crown the reach is the crown radius,
# up to HABITAT_REACH_MAX (the cell size of _near).
HABITAT_REACH, HABITAT_REACH_MAX = 4.0, 8.0
HABITAT_MIN_M = 3.0  # lower ones are bushes (hedges layer)
SPREAD_CELL = 50.0   # m: over the cap, a chunk is thinned evenly over cells of this size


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
    if os.path.exists(HABITAT_PATH):
        files.append(HABITAT_PATH)
    return max(os.path.getmtime(f) for f in files)


def _ground_class(x, z, polys, axes):
    """Ground class (LC_*) per point; axes: rail lines outside tunnels, which count as AV road/rail."""
    lc = np.full(len(x), LC_OTHER, dtype=np.uint8)
    if not len(x):
        return lc
    pts = shp_points(np.column_stack([x, z]))
    rail_hit = np.zeros(len(x), dtype=bool)
    if axes:
        pi, _ = STRtree(axes).query(pts, predicate="dwithin", distance=RAIL_CLEARANCE)
        rail_hit[np.unique(pi)] = True
    # later classes win: garden/meadow < forest < water < road < building
    for cls in (LC_GARDEN, LC_MEADOW, LC_FOREST, LC_WATER, LC_ROAD, LC_BUILDING):
        if not polys[cls]:
            continue
        pi, _ = STRtree(polys[cls]).query(pts, predicate="intersects")
        lc[np.unique(pi)] = cls
    lc[rail_hit & (lc != LC_BUILDING)] = LC_ROAD
    return lc


def _habitat_trees():
    """(x, z, reach, evergreen) arrays of the habitat map's single trees; empty without the cache."""
    rows = []
    if os.path.exists(HABITAT_PATH):
        with open(HABITAT_PATH, encoding="utf-8") as f:
            rows = json.load(f)["trees"]
    a = np.array(rows, dtype=np.float64).reshape(-1, 5)
    a = a[(a[:, 0] >= MIN_X) & (a[:, 0] < MAX_X) & (a[:, 1] >= MIN_Z) & (a[:, 1] < MAX_Z)]
    reach = np.clip(np.sqrt(a[:, 2] / math.pi), HABITAT_REACH, HABITAT_REACH_MAX)
    return a[:, 0], a[:, 1], reach, a[:, 4].astype(np.int8)


def _match_evergreen(x, z, hx, hz, reach, evergreen):
    """Evergreen flag (1 / 0, -1 unknown) of the nearest habitat tree whose reach covers each point."""
    out = np.full(len(x), -1, dtype=np.int8)
    if not len(hx) or not len(x):
        return out
    d, i = cKDTree(np.column_stack([hx, hz])).query(np.column_stack([x, z]), k=4, distance_upper_bound=HABITAT_REACH_MAX)
    i = np.minimum(i, len(hx) - 1)  # misses have d = inf
    hit = d <= reach[i]
    first = hit.argmax(axis=1)
    found = hit.any(axis=1)
    out[found] = evergreen[i[np.arange(len(x)), first]][found]
    return out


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
            ts.append(h - R.lake_level())
    x = np.array(xs, dtype=np.float64)
    z = np.array(zs, dtype=np.float64)

    polys = _av_polygons()
    # rail corridors: swissTLM3D axes outside tunnels (SBB + Zugerbergbahn), as AV road/rail
    with open(RAIL_PATH, encoding="utf-8") as f:
        rail = json.load(f)
    axes = [LineString([(q[0] - ORIGIN_E, -(q[1] - ORIGIN_N)) for q in path])
            for ft in rail["features"] if "Tunnel" not in ft["attrs"].get("KUNSTBAUTE", "")
            for path in ft["paths"] if len(path) >= 2]
    lc = _ground_class(x, z, polys, axes)
    hx, hz, reach, h_ever = _habitat_trees()
    h_lc = _ground_class(hx, hz, polys, axes)
    ever = _match_evergreen(x, z, hx, hz, reach, h_ever)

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

    def canopy(xs, zs, mask):
        return np.array([sampler.height_at(a, b, 3.0, mask_buildings=mask) for a, b in zip(xs, zs)], dtype=np.float32)

    h, h_raw = canopy(x, z, True), canopy(x, z, False)

    np.savez_compressed(PREP_PATH, x=x.astype(np.float32), z=z.astype(np.float32), tlm_y=np.array(ts, dtype=np.float32),
                        lc=lc, h=h, h_raw=h_raw, ever=ever, hab_x=hx.astype(np.float32), hab_z=hz.astype(np.float32),
                        hab_lc=h_lc, hab_h=canopy(hx, hz, True), hab_h_raw=canopy(hx, hz, False), hab_ever=h_ever,
                        hab_reach=reach.astype(np.float32), bmask=np.packbits(bmask, axis=None), bshape=np.array(bmask.shape))
    if verbose:
        counts = {LC_NAMES[i]: int((lc == i).sum()) for i in range(len(LC_NAMES))}
        print(f"[extra_trees] prepared {len(x)} TLM + {len(hx)} habitat trees -> {PREP_PATH} ({os.path.getsize(PREP_PATH) / 1024:.0f} KB) {counts}")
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
    out = {k: d[k] for k in d.files if k not in ("bmask", "bshape")}
    for k in ("x", "z", "hab_x", "hab_z"):
        out[k] = out[k].astype(np.float64)
    out["bmask"] = bmask
    return out


# ----------------------------------------------------------------------------------------------
# Kind, area, merge
# ----------------------------------------------------------------------------------------------
def _hash01(x, z, salt=""):
    """Deterministic 0..1 from a position (stable across runs, unlike an unseeded RNG)."""
    hsh = hashlib.blake2b(f"{x:.2f},{z:.2f},{salt}".encode(), digest_size=4).digest()
    return int.from_bytes(hsh, "little") / 2 ** 32


def tree_kind(x, y, z, lc, evergreen=-1):
    """Tree code (see TREE CODES). OBJEKTART is always 'Einzelbaum', so the kind follows place and
    height: woods get the forest mix; above y 105 m (519 m a.s.l., the Wytweide line) conifers;
    75-105 m mostly conifers; below, broadleaf, with Hochstamm cherry and apple trees on meadows
    (Zug cherry orchards) and some ornamental conifers in gardens. Outside the woods the habitat
    map's evergreen flag (1 / 0, -1 unknown) decides conifer or broadleaf wherever it is known."""
    r = _hash01(x, z, "kind")
    if lc == LC_FOREST:
        return forest_code(x, y, z)
    if evergreen == 1:
        return 1.0
    if evergreen == 0:
        if lc == LC_MEADOW and y <= MOUNTAIN_Y - 30.0:
            return 2.0 if r < 0.12 else (9.0 if r < 0.45 else 0.0)
        return 0.0
    if y > MOUNTAIN_Y:
        return 1.0
    if y > MOUNTAIN_Y - 30.0:
        return 1.0 if r < 0.74 else 0.0
    if lc == LC_MEADOW:
        return 2.0 if r < 0.12 else (9.0 if r < 0.45 else 0.0)
    if lc == LC_GARDEN:
        return 1.0 if r < 0.15 else 0.0
    return 1.0 if r < 0.08 else 0.0


def area_of(x, y, z):
    """Report areas: Zugerberg >= 700 m a.s.l.; Schönegg 520-700 m (the slope with the ZBB Talstation);
    below 520 m Oberwil south of z = 700 (N 1223300), City of Zug north of it."""
    a = y + R.lake_level()
    if a >= 700.0:
        return "Zugerberg"
    if a >= 520.0:
        return "Schoenegg"
    return "Oberwil" if z > 700.0 else "City"


def chunk_of(x, z):
    cx, cz = int(math.floor(x / CHUNK_SIZE)), int(math.floor(z / CHUNK_SIZE))
    if cx not in R.CX_RANGE or cz not in R.CZ_RANGE:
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


def _thin_evenly(lst, limit):
    """At most `limit` of the (height, tree, source) candidates (tallest first): the tallest of every
    SPREAD_CELL cell, then the second tallest of every cell and so on, so dense groups are thinned
    before lone trees disappear."""
    if len(lst) <= limit:
        return lst, []
    rank, seen = [], {}
    for i, (_, t, _) in enumerate(lst):
        cell = (int(t[0] // SPREAD_CELL), int(t[2] // SPREAD_CELL))
        seen[cell] = seen.get(cell, -1) + 1
        rank.append((seen[cell], i))
    keep = {i for _, i in sorted(rank)[:limit]}
    return [c for i, c in enumerate(lst) if i in keep], [c for i, c in enumerate(lst) if i not in keep]


def load_extra_trees(trees_by_chunk, sample_h, dedupe_radius=3.0, forest_radius=7.5, cap_ratio=1.0,
                     cap_floor=300, s_max=S_MAX, stats=None, habitat=None):
    """New TLM and habitat map trees, NOT yet in trees_by_chunk, as {(cx, cz): [(x, y, z, crown, flag), ...]}.

    Dropped: points in AV building footprints, on AV road/rail surfaces or splat road pixels, within
    RAIL_CLEARANCE of a rail axis, in AV water or where the
    ground is below y 0.45 (the lake cut of collect_trees), within CLEAR_RADIUS of a spawn/teleport
    point, trees the 2024 canopy model no longer shows (< 2.5 m), duplicates of an existing tree
    within dedupe_radius, and trees inside AV forest with an existing (generated) forest tree within
    forest_radius. Habitat trees pass the same tests after the TLM ones; they are also dropped below
    HABITAT_MIN_M and where an existing or TLM tree stands within their reach (HABITAT_REACH).
    Cap: a chunk gains at most max(cap_floor, cap_ratio * existing) trees of both kinds together,
    keeping the tallest (cap_ratio=None disables it); with habitat trees, evenly spread.
    habitat=False (or ZUGOPIA_NO_HABITAT_TREES=1) ignores the habitat map. `stats`, if a dict,
    receives counts and per-tree details.
    """
    p = prepare(verbose=False)
    if habitat is None:
        habitat = not os.environ.get("ZUGOPIA_NO_HABITAT_TREES")
    habitat = habitat and os.path.exists(HABITAT_PATH) and len(p["hab_x"]) > 0
    grid = _existing_grid(trees_by_chunk)
    existing_n = {k: len(v) for k, v in trees_by_chunk.items()}
    reasons = ("building", "road/rail", "water/lake", "spawn", "felled", "wall", "duplicate", "forest", "cap")
    drops = dict.fromkeys(reasons, 0)
    hab_drops = dict.fromkeys(reasons + ("small",), 0) if habitat else {}
    roads = _SplatRoads()
    cand = {}
    rec = stats.setdefault("records", []) if stats is not None else None

    def refusal(x, y, z, lc, h, h_raw, radius):
        """Why no tree may stand here, or None."""
        if lc == LC_BUILDING:
            return "building"
        if lc == LC_ROAD or roads.is_road(x, z):
            return "road/rail"
        if lc == LC_WATER or R.LAKE_FLOOR < y < 0.45:
            return "water/lake"
        if any((x - a) ** 2 + (z - b) ** 2 < CLEAR_RADIUS ** 2 for a, b in CLEAR_POINTS):
            return "spawn"
        if h < MIN_CANOPY_M:
            # canopy only inside the (dilated) footprint next door: a tree hard against a wall
            return "wall" if h_raw >= MIN_CANOPY_M else "felled"
        if _near(grid, x, z, radius):
            return "duplicate"
        if lc == LC_FOREST and _near(grid, x, z, forest_radius):
            return "forest"
        return None

    def collect(xs, zs, lcs, hs, hs_raw, evergreen, radius, tally, source, min_h=0.0):
        standing = []
        for x, z, lc, h, h_raw, ev, rad in zip(xs, zs, lcs, hs, hs_raw, evergreen, radius):
            x, z, lc, h = float(x), float(z), int(lc), float(h)
            ck = chunk_of(x, z)
            if ck is None:
                continue
            y = float(sample_h(x, z))
            why = refusal(x, y, z, lc, h, h_raw, rad)
            if why is None and h < min_h:
                why = "small"
            if why in (None, "duplicate", "forest"):
                standing.append((x, z))
            if why:
                tally[why] += 1
                if rec is not None:
                    rec.append((x, y, z, h, why))
                continue
            flag = tree_kind(x, y, z, lc, int(ev))
            cand.setdefault(ck, []).append(
                (h, (round(x, 2), round(y, 3), round(z, 2), crown_for_height(h, flag, s_max), flag), source))
        return standing

    n = len(p["x"])
    standing = collect(p["x"], p["z"], p["lc"], p["h"], p["h_raw"], p["ever"] if habitat else np.full(n, -1),
                       np.full(n, dedupe_radius), drops, 0)
    if habitat:
        # TLM trees that are drawn, or stand for a tree that is, cover the habitat trees around them
        for x, z in standing:
            grid.setdefault((int(x // 8.0), int(z // 8.0)), []).append((x, z))
        collect(p["hab_x"], p["hab_z"], p["hab_lc"], p["hab_h"], p["hab_h_raw"], p["hab_ever"],
                p["hab_reach"], hab_drops, 1, HABITAT_MIN_M)

    out = {}
    hab_kept = hab_con = con = 0
    for ck, lst in cand.items():
        lst.sort(key=lambda t: (-t[0], t[1][0], t[1][2]))
        over = []
        if cap_ratio is not None:
            limit = max(cap_floor, int(cap_ratio * existing_n.get(ck, 0)))
            lst, over = _thin_evenly(lst, limit) if habitat else (lst[:limit], lst[limit:])
        for h, t, source in over:
            (hab_drops if source else drops)["cap"] += 1
            if rec is not None:
                rec.append((t[0], t[1], t[2], h, "cap"))
        for h, t, source in lst:
            is_con = int(t[4]) in CONIFER_CODES
            con += is_con
            hab_kept += source
            hab_con += source and is_con
            if rec is not None:
                rec.append((t[0], t[1], t[2], h, "new"))
        out[ck] = [t for _, t, _ in lst]
        if stats is not None:
            stats.setdefault("heights", {})[ck] = [h for h, _, _ in lst]
    if stats is not None:
        stats.update(drops=drops, habitat_drops=hab_drops, kept=sum(len(v) for v in out.values()), conifer=con,
                     habitat_kept=hab_kept, habitat_conifer=hab_con, candidates=sum(len(v) for v in cand.values()))
    return out


def add_extra_trees(trees_by_chunk, sample_h, **kw):
    """The one call for build_v4_zug.py: extends trees_by_chunk in place, prints a summary, returns the count."""
    st = {}
    extra = load_extra_trees(trees_by_chunk, sample_h, stats=st, **kw)
    for ck, lst in extra.items():
        trees_by_chunk.setdefault(ck, []).extend(lst)
    print(f"[trees] swissTLM3D single trees: +{st['kept'] - st['habitat_kept']} ({st['conifer'] - st['habitat_conifer']} conifer), dropped {st['drops']}")
    if st["habitat_drops"]:
        print(f"[trees] habitat map single trees: +{st['habitat_kept']} ({st['habitat_conifer']} conifer), dropped {st['habitat_drops']}")
    return st["kept"]
