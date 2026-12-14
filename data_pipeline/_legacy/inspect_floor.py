import os
import glob
import struct
import pyogrio
import requests
from shapely.geometry import Polygon
from shapely.ops import unary_union

raw = os.path.join(os.path.dirname(__file__), "raw")
gdb = glob.glob(os.path.join(raw, "swissbuildings3d", "*.gdb"))[0]

def parse_wkb_to_2d_polygon(wkb: bytes):
    """Parse WKB Polygon, MultiPolygon, PolyhedralSurface (15), or TIN (16) into a 2D Shapely geometry."""
    endian = "<" if wkb[0] == 1 else ">"
    pos = 1

    def read_uint32():
        nonlocal pos
        v = struct.unpack_from(endian + "I", wkb, pos)[0]
        pos += 4
        return v

    def read_doubles(n):
        nonlocal pos
        v = struct.unpack_from(endian + f"{n}d", wkb, pos)
        pos += 8 * n
        return v

    def read_geom():
        nonlocal pos
        # sub-geom has its own byte order byte except top-level
        gtype_raw = read_uint32()
        has_z = bool(gtype_raw & 0x80000000) or (1000 <= gtype_raw < 2000) or (3000 <= gtype_raw < 4000)
        has_m = bool(gtype_raw & 0x40000000) or (2000 <= gtype_raw < 4000)
        dims = 2 + (1 if has_z else 0) + (1 if has_m else 0)
        gtype = (gtype_raw & 0xFF) if gtype_raw >= 0x80000000 else (gtype_raw % 1000)

        if gtype in (3, 17):  # Polygon or Triangle
            num_rings = read_uint32()
            rings = []
            for _ in range(num_rings):
                npts = read_uint32()
                coords = read_doubles(npts * dims)
                pts = [(coords[k * dims], coords[k * dims + 1]) for k in range(npts)]
                rings.append(pts)
            if rings and len(rings[0]) >= 3:
                return [Polygon(rings[0], rings[1:])]
            return []
        elif gtype in (6, 7, 15, 16):  # MultiPolygon, GeometryCollection, PolyhedralSurface, TIN
            n = read_uint32()
            polys = []
            for _ in range(n):
                pos += 1  # sub-endian byte
                polys.extend(read_geom())
            return polys
        return []

    polys = [p.buffer(0) for p in read_geom() if p.is_valid or p.area > 0]
    if not polys:
        return None
    return unary_union(polys)

meta, fids, geoms, fields = pyogrio.raw.read(
    gdb, layer="Floor", bbox=(2681410, 1224230, 2681870, 1224690)
)
ok = 0
specials = []
for i in range(len(geoms)):
    poly = parse_wkb_to_2d_polygon(geoms[i])
    if poly is not None and not poly.is_empty:
        ok += 1
        row = {meta["fields"][j]: fields[j][i] for j in range(len(meta["fields"]))}
        if row.get("NAME_KOMPLETT") or (row.get("OBJEKTART") and row.get("OBJEKTART") != "Gebaeude"):
            c = poly.centroid
            specials.append((row.get("OBJEKTART"), row.get("NAME_KOMPLETT"), round(row.get("GESAMTHOEHE") or 0, 1), round(c.x, 1), round(c.y, 1)))
print(f"Parsed {ok}/{len(geoms)} building footprints cleanly!")
for s in specials[:20]:
    print(" ", s)

# Check OSM response
q = '[out:json][timeout:25];way["highway"](47.164,8.513,47.168,8.518);out body;>;out skel qt;'
r = requests.post("https://overpass-api.de/api/interpreter", data={"data": q}, timeout=30)
print("OSM status:", r.status_code, "len:", len(r.text), "sample:", r.text[:250])
