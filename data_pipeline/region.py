"""
The map a pipeline script works on. Every script imports its world box, raw-data folder and output
folder from here instead of repeating them:

    python data_pipeline\\build_v4_zug.py --region seengen        (or set ZUGOPIA_REGION=seengen)

Maps are declared in regions.json. Importing this module removes `--region <id>` from sys.argv (so
argparse scripts need no extra option) and exports ZUGOPIA_REGION, so child processes build the same map.
ZUGOPIA_OUT=<dir> redirects the output folder (used to build a map into a scratch folder and diff it).
ZUGOPIA_RAW=<dir> reads the raw data from elsewhere (a git worktree has none: point it at the main checkout's).

Local metres:  x = E - ORIGIN_E,  z = -(N - ORIGIN_N),  y = height a.s.l. - lake level (datum).
"""
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def _pick():
    argv = sys.argv
    for i, a in enumerate(argv):
        if a == "--region" and i + 1 < len(argv):
            rid = argv[i + 1]
            del argv[i:i + 2]
            return rid
        if a.startswith("--region="):
            del argv[i]
            return a.split("=", 1)[1]
    return os.environ.get("ZUGOPIA_REGION") or "zug"


with open(os.path.join(HERE, "regions.json"), encoding="utf-8") as _f:
    REGIONS = json.load(_f)["regions"]

ID = _pick()
if ID not in REGIONS:
    raise SystemExit(f"unknown region '{ID}' (regions.json has: {', '.join(REGIONS)})")
os.environ["ZUGOPIA_REGION"] = ID
CFG = REGIONS[ID]
HERO_MAP = CFG.get("heroesOf", ID)  # heroes.json entries of this map id are this map's heroes
LABEL = CFG["label"]
TITLE = CFG["title"]

E_MIN, E_MAX, N_MIN, N_MAX = (float(v) for v in CFG["bounds"])
ORIGIN_E, ORIGIN_N = (float(v) for v in CFG["origin"])
MIN_X, MAX_X = E_MIN - ORIGIN_E, E_MAX - ORIGIN_E
MIN_Z, MAX_Z = -(N_MAX - ORIGIN_N), -(N_MIN - ORIGIN_N)
CHUNK_SIZE = 500.0
CX_RANGE = range(int(math.floor(MIN_X / CHUNK_SIZE)), int(math.ceil(MAX_X / CHUNK_SIZE)))
CZ_RANGE = range(int(math.floor(MIN_Z / CHUNK_SIZE)), int(math.ceil(MAX_Z / CHUNK_SIZE)))

RAW_ROOT = os.environ.get("ZUGOPIA_RAW") or os.path.join(HERE, "raw")
RAW_DIR = os.path.join(RAW_ROOT, CFG["raw"]) if CFG.get("raw") else RAW_ROOT
TAG = CFG.get("tag", "")
OUT_DIR = os.environ.get("ZUGOPIA_OUT") or os.path.join(ROOT, "app", "public", "data", CFG["out"])
CHUNK_DIR = os.path.join(OUT_DIR, "chunks")
TLM_OUT_DIR = os.path.join(OUT_DIR, "tlm")

LAKE = CFG.get("lake")  # {"name", "label", "bathy"?} or None
LAKE_NAME = LAKE["name"] if LAKE else None
# Heightmap rule the game relies on: a 4 m cell is lake iff LAKE_FLOOR < y <= 0.14. Ground lower than
# LAKE_FLOOR is dry land below the lake (the valley a river runs down after it leaves the lake);
# build_v4_zug.settle_lake_level() moves every other cell out of the band. Written to manifest.meta.lakeFloor.
LAKE_FLOOR = -0.6
MOUNTAIN_Y = float(CFG.get("mountainY", "inf"))  # local y of the mountain line (see regions.json)


def raw(*parts):
    return os.path.join(RAW_DIR, *parts)


def tagged(stem, ext=".json"):
    """Per-map cache file: gwr -> raw/gwr_zug_v4.json (Zug) or raw/<map>/gwr.json."""
    return os.path.join(RAW_DIR, f"{stem}{TAG}{ext}")


def tlm_file(layer):
    return tagged(f"tlm3d_{layer}")


AV_DIR = os.path.join(RAW_DIR, f"av{TAG}")
BAV_FILE = raw("bav_transit_zug_baar.json") if not CFG.get("raw") else raw("bav_transit.json")  # (old name in the raw root)


def load_manifest():
    with open(os.path.join(OUT_DIR, "world_manifest.json"), encoding="utf-8") as f:
        return json.load(f)


def lake_floor():
    """Lowest height that is still lake in the built map (manifest meta.lakeFloor); -inf where the map
    has no land below its lake, so 'lake_floor() < y <= 0.14' is the lake test for every map."""
    v = load_manifest()["meta"].get("lakeFloor")
    return float("-inf") if v is None else float(v)


_measured_level = None


def set_lake_level(level):
    """Called by the core build once it has measured the lake level (new maps have no manifest yet)."""
    global _measured_level
    _measured_level = float(level)


def lake_level():
    """Height a.s.l. of y = 0: fixed in regions.json, else what the core build measured."""
    global _measured_level
    if "datum" in CFG:
        return float(CFG["datum"])
    if _measured_level is None:
        _measured_level = float(load_manifest()["meta"]["lakeLevel"])
    return _measured_level


def in_world(x, z, pad=0.0):
    return MIN_X - pad <= x <= MAX_X + pad and MIN_Z - pad <= z <= MAX_Z + pad


def to_local(e, n):
    return e - ORIGIN_E, -(n - ORIGIN_N)


def wgs84_bbox(margin=0.0):
    """Approximate lon/lat box of the world (for STAC bbox queries), from LV95 (swisstopo formulas)."""
    def conv(e, n):
        y = (e - 2600000.0) / 1e6
        x = (n - 1200000.0) / 1e6
        lon = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y ** 3
        lat = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.0140 * x ** 3
        return lon * 100 / 36, lat * 100 / 36
    lon0, lat0 = conv(E_MIN - margin, N_MIN - margin)
    lon1, lat1 = conv(E_MAX + margin, N_MAX + margin)
    return lon0, lat0, lon1, lat1


class Info:
    """The same facts for any map id (the fetchers handle several maps in one pass)."""

    def __init__(self, rid):
        c = REGIONS[rid]
        self.id, self.cfg = rid, c
        self.e0, self.e1, self.n0, self.n1 = (float(v) for v in c["bounds"])
        self.raw_dir = os.path.join(RAW_ROOT, c["raw"]) if c.get("raw") else RAW_ROOT
        self.tag = c.get("tag", "")
        self.av_dir = os.path.join(self.raw_dir, f"av{self.tag}")
        self.bav_file = os.path.join(self.raw_dir, "bav_transit_zug_baar.json" if not c.get("raw") else "bav_transit.json")
        self.lake = c.get("lake")

    def raw(self, *parts):
        return os.path.join(self.raw_dir, *parts)

    def tagged(self, stem, ext=".json"):
        return os.path.join(self.raw_dir, f"{stem}{self.tag}{ext}")

    def box(self, margin=0.0):
        return self.e0 - margin, self.e1 + margin, self.n0 - margin, self.n1 + margin
