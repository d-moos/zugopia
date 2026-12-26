"""
Garden hedges and bushes from the Habitat Map of Switzerland (fetch_habitat.py) -> tlm/hedges.bin,
drawn by app/src/v3/layers/hedges.layer.ts.

A mapped shrub is an outline seen from the air. A small one becomes one bush of its size and direction;
a larger one is filled with bushes on a loose grid. Left out: bushes in buildings, walls, roads, rails,
lake and core props, in mapped vineyards and orchards (tlm_areas.py draws those), and on trunks.
The gardens of one 500 m cell keep at most CELL_CAP bushes, the largest shrubs first.

hedges.bin (little endian)
  u32 cells
  per cell    i32 cx, i32 cz, u32 bushes
  per bush    u16 x, u16 z (500 m / 65535 from the cell corner),
              u8 length, u8 width (1/20 m), u8 height (1/50 m), u8 yaw (pi / 256, THREE rotation.y)

Run:  python data_pipeline\\tlm_layers\\bake_hedges.py [--region <id>]
"""
import json
import os
import struct

from _common import *
from _common import OUT_DIR, R, cKDTree
from bake_fields import sports_grounds

PLANTS = R.tagged("habitat_plants")
SINGLE = 16.0        # m2: up to this size a shrub is one bush
SPACING = 3.3        # m between the bushes that fill a larger one
CELL_CAP = 900
MIN_AREA = 3.0


def bushes_of(ring, top, rng):
    """[(x, z, length, width, height, yaw)] for one shrub outline."""
    poly = Polygon(ring).buffer(0)
    if poly.is_empty or poly.area < MIN_AREA:
        return []
    # the outline's top is its tallest twig or a branch above it: the body of the bush is about half that
    tall = min(3.0, max(0.8, 0.5 * top))
    if poly.area <= SINGLE:
        x, z, length, width, yaw = min_rect(poly)
        return [(x, z, min(5.0, 0.92 * length), min(4.0, 0.92 * width), tall, yaw)]
    core = poly.buffer(-0.9)
    _, _, _, _, yaw = min_rect(poly)
    pts = grid_in(core if not core.is_empty else poly, SPACING, SPACING, yaw)
    if not len(pts):
        c = poly.representative_point()
        pts = np.array([[c.x, c.y, 0, 0]])
    out = []
    for x, z, *_ in pts:
        d = rng.uniform(3.2, 4.3)
        out.append((x + rng.uniform(-0.5, 0.5), z + rng.uniform(-0.5, 0.5), d, d * rng.uniform(0.78, 1.0),
                    tall * rng.uniform(0.8, 1.1), rng.uniform(0, math.pi)))
    return out


def main():
    path = os.path.join(OUT_DIR, "hedges.bin")
    if not os.path.exists(PLANTS):
        print("[hedges] no habitat cache (fetch_habitat.py): nothing drawn")
        if os.path.exists(path):
            os.remove(path)
        return
    with open(PLANTS, encoding="utf-8") as f:
        shrubs = json.load(f)["shrubs"]
    rng = np.random.default_rng(53)
    rows = []
    for top, flat in shrubs:
        ring = np.array(flat).reshape(-1, 2)
        if len(ring) >= 4:
            new = bushes_of(ring, top, rng)
            rows += [(*b, len(new)) for b in new]
    b = np.array(rows).reshape(-1, 7)
    w = World()
    x, z = b[:, 0], b[:, 1]
    total = len(b)
    ok = w.free(x, z, 0.7, rail_clear=4.5, trunk_clear=0.9)
    crops = [polygon_of(f) for f in load_raw("nutzungsareal")["features"] if f["attrs"].get("OBJEKTART") in ("Reben", "Obstanlage", "Friedhof")]
    if crops:
        import shapely
        area = unary_union(crops)
        shapely.prepare(area)
        ok &= ~shapely.contains_xy(area, x, z)
    # nor on sports grounds: from the air a goal or a basketball hoop was mapped as a shrub
    sports = sports_grounds()
    if sports:
        import shapely
        area = unary_union(sports).buffer(0.4)
        shapely.prepare(area)
        ok &= ~shapely.contains_xy(area, x, z)
    if len(w.fountains):  # a bush keeps its whole width clear of a fountain
        d, i = cKDTree(w.fountains[:, :2]).query(b[:, :2])
        ok &= d > w.fountains[i, 2] + 0.5 * np.maximum(b[:, 2], b[:, 3]) + 0.2
    b = b[ok]
    cells = {}
    for r in b:
        cells.setdefault((int(math.floor(r[0] / CHUNK)), int(math.floor(r[1] / CHUNK))), []).append(r)
    capped = 0
    head, body = [struct.pack("<I", len(cells))], []
    kept = 0
    for (cx, cz), lst in sorted(cells.items()):
        lst.sort(key=lambda r: (-r[6], r[0], r[1]))
        capped += max(0, len(lst) - CELL_CAP)
        lst = lst[:CELL_CAP]
        kept += len(lst)
        head.append(struct.pack("<iiI", cx, cz, len(lst)))
        for px, pz, length, width, tall, yaw, _ in lst:
            body.append(struct.pack("<HHBBBB", round((px - cx * CHUNK) / CHUNK * 65535), round((pz - cz * CHUNK) / CHUNK * 65535),
                                    min(255, round(length * 20)), min(255, round(width * 20)), min(255, round(tall * 50)),
                                    int(yaw % math.pi / math.pi * 256) % 256))
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(path, "wb") as f:
        f.write(b"".join(head + body))
    print(f"[hedges] {len(shrubs)} mapped shrubs -> {kept} bushes in {len(cells)} cells ({os.path.getsize(path) / 1024:.0f} KB); "
          f"left out {total - len(b)} on buildings, roads, water, crops or trunks, {capped} over the cell cap")


if __name__ == "__main__":
    main()
