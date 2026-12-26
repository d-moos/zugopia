"""
Café terraces: where the parasol tables of each café / restaurant / bar stand.

    python data_pipeline\\tlm_layers\\bake_cafes.py [--region <id>]        (~5 s)

Input   the town's own POI dataset, pois_*.geojson in the map's raw folder (Zug: raw/pois_zug.geojson,
        Stadt Zug POIs; one feature PER PHOTO, so a venue repeats 1-6 times),
        the chunk colliders, t_*.png splat, d_*.png carriageway distance, heightmap and manifest.
Output  app/public/data/<map>/tlm/cafes.json   {"sets": [[x, z, yaw, colour], ...]}
        drawn by app/src/v3/layers/cafes.layer.ts (one parasol + table + chairs per set).
        A map without such a dataset gets a valid file with no sets.

The POI point is only an address marker: it lies inside the building or in the middle of the street.
Rule for every venue (no place is special-cased):
  1. one venue per poi_id;
  2. the terrace goes to the closest spot within SEARCH m of the marker that stands against a
     building (at most FACADE_MAX m from one), is off the carriageway and clear of buildings,
     walls, drawn staircases, low roofs, rails, water, trees, street furniture, parking bays and
     steep ground, preferring paving over grass;
  3. up to MAX_SETS sets in a row along that façade, each passing the same test;
  4. a venue with no such spot gets nothing (better none than a parasol in the road).
Rerun after bake_ground_detail.py (it needs the d_*.png carriageway distance).
"""
import os
import sys

from scipy.ndimage import distance_transform_edt

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _common import *  # noqa: F401,F403,E402
from _common import BRES, CHUNK_DIR, ORIGIN_E, ORIGIN_N, R, V4_DIR, cKDTree, glob, json, struct  # noqa: E402
from PIL import Image  # noqa: E402

KINDS = ("cafe", "restaurant", "bar")
SEARCH = 12.0          # how far from the marker a terrace may stand (m)
CANOPY_R = 1.6         # parasol radius (m), keep in step with cafes.layer.ts
WALL_CLEAR = CANOPY_R + 0.3
ROAD_CLEAR = 1.7       # metres off the carriageway edge
FACADE_REACH = 4.5     # "along a façade" = this close to a building (preferred)
FACADE_MAX = 7.0       # a terrace further than this from any building belongs to nobody: not placed
SET_SPACING = 3.6
MAX_SETS = 3
MAX_STEP = 0.5         # ground may rise this much across the set (m)
STAIR_CLEAR = 2.2      # metres from any surveyed stair tread
ROOF_CLEAR = 3.2       # a roof over the set must be this far above the ground (parasol top 2.8 m)
WIN = 22.0            # half size of the building-distance window (m)


class Carriageway:
    """Signed distance to the carriageway edge from the d_*.png R channel (positive on the road)."""

    def __init__(self):
        self.maps = {}

    def at(self, x, z):
        cx, cz = int(math.floor(x / CHUNK)), int(math.floor(z / CHUNK))
        if (cx, cz) not in self.maps:
            path = os.path.join(CHUNK_DIR, f"d_{cx}_{cz}.png")
            self.maps[(cx, cz)] = np.array(Image.open(path))[..., 0] if os.path.exists(path) else None
        m = self.maps[(cx, cz)]
        if m is None:
            return -4.0
        i = min(511, max(0, int((x - cx * CHUNK) / CHUNK * 512)))
        j = min(511, max(0, int((z - cz * CHUNK) / CHUNK * 512)))
        return (float(m[j, i]) - 128.0) / 32.0


def load_venues():
    feats = []
    for path in sorted(glob.glob(R.raw("pois_*.geojson")))[:1]:  # same pick as load_city_geojson() in the core build
        with open(path, encoding="utf-8") as f:
            feats = json.load(f).get("features", [])
    venues = {}
    for ft in feats:
        geom, props = ft.get("geometry"), ft.get("properties") or {}
        if not geom or geom.get("type") != "Point" or props.get("kategorie") not in KINDS:
            continue
        e, n = geom["coordinates"][:2]
        if e < 1000000:  # the cached file is LV95; anything else is not ours to guess
            continue
        x, z = e - ORIGIN_E, -(n - ORIGIN_N)
        if not (X0 + 5 < x < X1 - 5 and Z0 + 5 < z < Z1 - 5):
            continue
        key = props.get("poi_id")
        venues.setdefault(key if key is not None else (round(x, 1), round(z, 1)), (x, z))
    return [(k, v[0], v[1]) for k, v in sorted(venues.items(), key=lambda kv: str(kv[0]))]


def main():
    w = World()
    road = Carriageway()
    venues = load_venues()

    props = w.manifest["props"]
    furniture = [(x, z, r + 0.6) for x, z, r in w.fountains] + w.playgrounds
    furniture += [(p[0], p[2], r) for key, r in (("benches", 1.3),
                                                 ("bins", 0.6), ("streetlamps", 0.6))
                 for p in props.get(key, [])]
    furniture += [(s["x"], s["z"], 4.0) for s in w.manifest.get("transitStops", []) if isinstance(s, dict) and "x" in s]
    # Parking bays and parked cars of the tlm_objects layer (baked before this script)
    try:
        with open(os.path.join(V4_DIR, "tlm", "objects.json"), encoding="utf-8") as f:
            obj = json.load(f)
        furniture += [(p[0], p[1], 1.6) for key in ("bays", "cars") for p in obj.get(key, [])]
    except FileNotFoundError:
        pass
    furn = np.array(furniture).reshape(-1, 3)

    # Surveyed outdoor staircases (cut out of the wall colliders, so the building mask does not hold them)
    stair_tree = None
    try:
        with open(os.path.join(V4_DIR, "av_structures.bin"), "rb") as f:
            raw = f.read()
        hd = struct.unpack("<5I", raw[:20])
        body = np.frombuffer(raw, dtype=np.float32, offset=20)
        treads = body[hd[0] + hd[1]: hd[0] + hd[1] + hd[2]].reshape(-1, 3)
        if len(treads):
            stair_tree = cKDTree(treads[:, [0, 2]])
    except FileNotFoundError:
        print("[cafes] WARNING: av_structures.bin missing, staircases are not avoided")
    furn_tree = cKDTree(furn[:, :2]) if len(furn) else None

    placed = []  # every set so far: (x, z)

    def window(px, pz):
        """Distance to the nearest building / wall cell around (px, pz), as a lookup."""
        i0 = max(0, int((px - WIN - X0) / BRES))
        j0 = max(0, int((pz - WIN - Z0) / BRES))
        sub = w.bmask_raw[j0: j0 + int(2 * WIN / BRES), i0: i0 + int(2 * WIN / BRES)]
        dist = distance_transform_edt(~sub) * BRES

        def bdist(x, z):
            i, j = int((x - X0) / BRES) - i0, int((z - Z0) / BRES) - j0
            if 0 <= j < dist.shape[0] and 0 <= i < dist.shape[1]:
                return float(dist[j, i])
            return 99.0
        return bdist

    def blocked(x, z, bdist):
        """Why a parasol set cannot stand here (None = it can)."""
        if bdist(x, z) < WALL_CLEAR:
            return "building"
        if bdist(x, z) > FACADE_MAX:
            return "no building near"
        if w.lake(x, z) or w.rail_dist(x, z)[0] < 4.5:
            return "water/rail"
        if w.tree_dist(x, z)[0] < 1.3:
            return "tree"
        if stair_tree is not None and stair_tree.query((x, z))[0] < STAIR_CLEAR:
            return "staircase"
        ring = [(x, z)] + [(x + CANOPY_R * math.cos(a), z + CANOPY_R * math.sin(a))
                           for a in np.linspace(0, 2 * math.pi, 8, endpoint=False)]
        if any(road.at(qx, qz) > -(ROAD_CLEAR - CANOPY_R) for qx, qz in ring[1:]) or road.at(x, z) > -ROAD_CLEAR:
            return "carriageway"
        hs = [float(w.height(qx, qz)) for qx, qz in ring]
        if max(hs) - min(hs) > MAX_STEP:
            return "slope"
        # Under a high roof (eaves, arcade) is fine; a lid deck or low canopy would cut through the parasol
        for (qx, qz), h in zip(ring, hs):
            roof = w.roof_height(qx, qz)
            if roof is not None and roof - h < ROOF_CLEAR:
                return "low roof"
        rgb = w._splat_at(x, z)
        if int(rgb.sum()) < 150:  # forest / steep class
            return "forest"
        if furn_tree is not None:
            for k in furn_tree.query_ball_point((x, z), CANOPY_R + 4.0):
                if math.hypot(x - furn[k, 0], z - furn[k, 1]) < CANOPY_R * 0.6 + furn[k, 2]:
                    return "furniture"
        return None if all(math.hypot(x - qx, z - qz) >= SET_SPACING for qx, qz in placed) else "other terrace"

    sets, dropped = [], []
    steps = np.arange(-SEARCH, SEARCH + 0.01, 1.0)
    for vi, (key, px, pz) in enumerate(venues):
        bdist = window(px, pz)
        best, why = None, {}
        for dx in steps:
            for dz in steps:
                d = math.hypot(dx, dz)
                if d > SEARCH:
                    continue
                x, z = px + dx, pz + dz
                bd = bdist(x, z)
                score = d + max(0.0, bd - FACADE_REACH) + (2.5 if w.grass(x, z) else 0.0)
                if best is None or score < best[0]:
                    reason = blocked(x, z, bdist)
                    if reason is None:
                        best = (score, x, z, bd)
                    else:
                        why[reason] = why.get(reason, 0) + 1
        if best is None:
            dropped.append((key, round(px, 1), round(pz, 1), why))
            continue
        _, x, z, bd = best
        # Row direction: along the façade (perpendicular to the building-distance gradient)
        gx = bdist(x + 1.0, z) - bdist(x - 1.0, z)
        gz = bdist(x, z + 1.0) - bdist(x, z - 1.0)
        gl = math.hypot(gx, gz)
        tx, tz = (-gz / gl, gx / gl) if gl > 1e-3 and bd < 9.0 else (1.0, 0.0)
        yaw = math.atan2(-tz, tx)
        row = [(x, z)]
        placed.append((x, z))
        if gl > 1e-3 and bd < 9.0:
            for sgn in (1, -1):
                for k in range(1, MAX_SETS):
                    if len(row) >= MAX_SETS:
                        break
                    qx, qz = x + sgn * k * SET_SPACING * tx, z + sgn * k * SET_SPACING * tz
                    # stay on the same façade line and near the venue
                    if abs(bdist(qx, qz) - bd) > 1.2 or math.hypot(qx - px, qz - pz) > SEARCH + SET_SPACING or blocked(qx, qz, bdist):
                        break
                    row.append((qx, qz))
                    placed.append((qx, qz))
        for qx, qz in row:
            sets.append([r2(qx), r2(qz), r2(yaw, 3), vi % 4])

    write_json("cafes.json", {"sets": sets, "venues": len(venues)})
    print(f"[cafes] {len(venues)} venues ({len(dropped)} without a usable spot within {SEARCH:.0f} m): "
          f"{len(sets)} parasol sets")
    for d in dropped:
        print(f"[cafes]   no terrace for poi {d[0]} at x={d[1]} z={d[2]}: {d[3]}")


if __name__ == "__main__":
    main()
