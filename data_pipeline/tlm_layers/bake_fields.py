"""
Fields and meadows from the Habitat Map of Switzerland (fetch_habitat.py), written into the ALPHA channel
of the ground splat chunks/t_{cx}_{cz}.png (one more channel of a texture the terrain shader already
reads, so fields cost no extra texture). RGB stays untouched; running it twice gives the same file.

  alpha = 255 - v     v = 0        no field: plain grass, or no grass at all
                      v = 1 + 12 * kind + dir     dir = direction of the rows in 15 degree steps

  kind  0 maize        1 potatoes / beet     habitat 8.2.3 root and summer row crops, 8.1.7 berries
        2 ripe cereal  3 ploughed  4 rape  5 young cereal              habitat 8.2 arable fields (all six)
        6 ley / freshly mown grass, in stripes            4.0.1 temporary grassland, some of 4.5.1
        7 flowering hay meadow                                                        4.5.1, 4.5.2
        8 pasture                                                                           4.5.3
        9 wet meadow, sedge and reed                                            2.1 to 2.4 wetland

The map says that a parcel is arable, not what grows on it this year: which crop of its class a parcel
gets, and which meadows are freshly mown, comes from a hash of its position. The shader
(app/src/v3/groundMaterial.ts) and the grass tufts (foliage.ts) read the same codes.

Run after bake_ground_detail.py and tlm_sports.py:  python data_pipeline\\tlm_layers\\bake_fields.py [--region <id>]
"""
import glob
import hashlib
import json
import os

import numpy as np
import shapely
from PIL import Image, ImageDraw
from shapely import STRtree
from shapely.geometry import Polygon, box

from _common import CHUNK, CHUNK_DIR, R, World, math, min_rect

AREAS = R.tagged("habitat_areas")
MAIZE, ROOTS, CEREAL, PLOUGHED, RAPE, YOUNG, LEY, MEADOW, PASTURE, WET = range(10)
# Smaller parcels of a class are lawns, verges and vegetable beds
MIN_AREA = {"8": 700.0, "4": 1200.0, "2": 250.0}
# The class of root crops also holds house gardens (most of its area): a parcel with more than GARDEN of
# its ground within NEAR metres of buildings or garden walls is one, and stays lawn. Real fields are far below that.
NEAR, GARDEN = 12.0, 0.25
# It holds town parks as well: no crops where more than TOWN of the parcel is built-up area (d_*.png alpha)
TOWN, BUILT_UP = 0.3, 150
# And the grass of sports grounds and playgrounds (tlm/sports.json, playgrounds.json): a parcel with more than SPORTS of its ground on or within
# VERGE metres of one is its infield or verge, and stays lawn
SPORTS, VERGE = 0.2, 25.0
SIZE = 512


def pick(poly, options):
    """One of [(kind, weight), ...], stable for the parcel."""
    c = poly.representative_point()
    h = hashlib.blake2b(f"{c.x:.0f},{c.y:.0f}".encode(), digest_size=4).digest()
    r = int.from_bytes(h, "little") / 2 ** 32 * sum(w for _, w in options)
    for kind, w in options:
        r -= w
        if r <= 0:
            return kind
    return options[-1][0]


def kind_of(code, poly):
    if code.startswith("8.2.3"):
        return pick(poly, [(MAIZE, 6), (ROOTS, 4)])
    if code.startswith("8.2"):
        return pick(poly, [(CEREAL, 34), (YOUNG, 17), (MAIZE, 16), (PLOUGHED, 13), (RAPE, 12), (ROOTS, 8)])
    if code == "8.1.7":
        return ROOTS
    if code == "4.0.1":
        return LEY
    if code in ("4.5.1", "4.5.2"):
        return pick(poly, [(MEADOW, 7), (LEY, 3)])
    if code == "4.5.3":
        return PASTURE
    if code[:3] in ("2.1", "2.2", "2.3", "2.4"):
        return WET
    return None


class Setting:
    """Built-up or open country, from the ground detail maps of bake_ground_detail.py."""

    def __init__(self):
        self.maps = {}

    def built_up(self, x, z):
        cx, cz = int(x // CHUNK), int(z // CHUNK)
        if (cx, cz) not in self.maps:
            path = os.path.join(CHUNK_DIR, f"d_{cx}_{cz}.png")
            self.maps[cx, cz] = np.array(Image.open(path))[..., 3] if os.path.exists(path) else None
        a = self.maps[cx, cz]
        n = 0 if a is None else a.shape[0]
        return a is not None and a[int((z / CHUNK - cz) * n), int((x / CHUNK - cx) * n)] > BUILT_UP


def sports_grounds():
    """Outlines of the sports grounds and playgrounds the game draws (their bakes run before this script)."""
    from tlm_sports import world_poly
    out = []
    for name in ("sports.json", "playgrounds.json"):
        path = os.path.join(R.TLM_OUT_DIR, name)
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        out += [world_poly(g["ring"], *g["at"]) for g in data.get("grounds", [])]
        out += [Polygon([(p["at"][0] + x, p["at"][1] + z) for x, z in ring]).buffer(0) for p in data.get("playgrounds", []) for ring, _ in p["areas"]]
    return [p for p in out if not p.is_empty]


def is_garden(poly, kind, world, setting, sports):
    x0, z0, x1, z1 = poly.bounds
    n = max(6, min(24, int(max(x1 - x0, z1 - z0) / 6)))
    x, z = (a.ravel() for a in np.meshgrid(np.linspace(x0, x1, n + 2)[1:-1], np.linspace(z0, z1, n + 2)[1:-1]))
    inside = shapely.contains_xy(poly, x, z)
    x, z = x[inside], z[inside]
    if not len(x):
        return False
    # A garden wall is a sign of a garden too, but beside a meadow a wall mostly holds up a road or a railway
    if world.building(x, z, NEAR, walls=kind <= YOUNG).mean() > GARDEN:
        return True
    near = [q for q in sports if q.distance(poly) < VERGE]
    if near and kind <= MEADOW and shapely.contains_xy(shapely.union_all(near).buffer(VERGE), x, z).mean() > SPORTS:
        return True
    return kind <= YOUNG and np.mean([setting.built_up(a, b) for a, b in zip(x, z)]) > TOWN


def parcels():
    if not os.path.exists(AREAS):
        print("[fields] no habitat cache (fetch_habitat.py): no fields")
        return []
    with open(AREAS, encoding="utf-8") as f:
        data = json.load(f)
    world, setting, sports = World(), Setting(), sports_grounds()
    out = []
    for code, rings in data:
        if len(rings[0]) < 4:
            continue
        poly = Polygon(rings[0], [h for h in rings[1:] if len(h) >= 4]).buffer(0)
        # opened by 2 m: slivers along roads and hedges are no fields
        if poly.area < MIN_AREA[code[0]] or poly.buffer(-4.0).is_empty:
            continue
        kind = kind_of(code, poly)
        if kind is not None and not is_garden(poly, kind, world, setting, sports):
            yaw = min_rect(poly)[4]
            out.append((poly, 1 + 12 * kind + int(round(yaw / math.radians(15))) % 12))
    return out


def main():
    fields, sports_here = parcels(), sports_grounds()
    tree = STRtree([p for p, _ in fields]) if fields else None
    share = np.zeros(10)
    n = 0
    for path in sorted(glob.glob(os.path.join(CHUNK_DIR, "t_*.png"))):
        cx, cz = (int(v) for v in os.path.basename(path)[2:-4].split("_"))
        x0, z0 = cx * CHUNK, cz * CHUNK
        img = Image.new("L", (SIZE, SIZE), 0)
        if tree is not None:
            draw = ImageDraw.Draw(img)
            pitches = [q for q in sports_here if q.intersects(box(x0, z0, x0 + CHUNK, z0 + CHUNK))]
            near = sorted((fields[i] for i in tree.query(box(x0, z0, x0 + CHUNK, z0 + CHUNK))), key=lambda t: -t[0].area)

            def px(ring):  # splat texel i sits at i / 511 of the chunk
                return [((x - x0) / CHUNK * (SIZE - 1), (z - z0) / CHUNK * (SIZE - 1)) for x, z in ring.coords]
            for poly, v in near:  # largest first: a parcel in another one's hole is drawn after it
                for part in getattr(poly, "geoms", [poly]):
                    draw.polygon(px(part.exterior), fill=v)
                    for hole in part.interiors:
                        draw.polygon(px(hole), fill=0)
            for q in pitches:
                if q.geom_type == "Polygon" and not q.is_empty:
                    draw.polygon(px(q.exterior), fill=0)
        v = np.array(img)
        rgb = np.array(Image.open(path).convert("RGB"))
        v[rgb[..., 1] < 60] = 0  # no grass in the survey: roads, yards, woods
        for k in range(10):
            share[k] += ((v >= 1 + 12 * k) & (v < 13 + 12 * k)).sum()
        out = Image.fromarray(np.dstack([rgb, 255 - v]), mode="RGBA") if v.any() else Image.fromarray(rgb, mode="RGB")
        out.save(path, optimize=True)
        n += 1
    ha = share * (CHUNK / SIZE) ** 2 / 1e4
    names = ["maize", "roots", "cereal", "ploughed", "rape", "young", "ley", "meadow", "pasture", "wet"]
    print(f"[fields] {len(fields)} parcels in {n} chunks, ha: " + ", ".join(f"{a} {b:.0f}" for a, b in zip(names, ha)))


if __name__ == "__main__":
    main()
