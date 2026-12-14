"""
Bake the stylised storybook basemap used by the HUD radar and the map page.

The map comes from region.py (--region <id>); <out> is its output folder (app/public/data/v4 for Zug).

Inputs (runtime assets only, nothing is downloaded and build_v4_zug.py is not rerun):
  <out>/terrain_height_4m.bin   Uint16 grid (Zug: 751 x 1126), y = v / 50 - 10 (m above lake level; size and
                                encoding from manifest.meta.heightmap)
  <out>/chunks/t_{cx}_{cz}.png  512 x 512 RGB cadastral splat per 500 m chunk
  <out>/chunks/b_{cx}_{cz}.bin  roof triangle buckets (building footprints)
  <out>/world_manifest.json     rails, funicular, rivers, ship route
  <out>/tlm/names.json          municipal boundary (tlm_layers/build_names.py); optional

Outputs:
  <out>/ui_map.png   the world box at 2.5 m/px, north up (row 0 = minZ, col 0 = minX; Zug: 1200 x 1800 px)
  <out>/ui_map.json  bounds / pixel size

Orientation (verified against chunkManager.ts and the data):
  chunk PNG row 0 = north edge (z = cz*500), col 0 = west edge (x = cx*500). PlaneGeometry.rotateX(-pi/2)
  puts uv.v = 1 at local z = -250 and TextureLoader flipY maps image row 0 to v = 1. Overlaying the
  manifest railTracks on the mosaic lines them up with the splat's rail corridors.

Run:  python data_pipeline/bake_ui_map.py [--region <id>]
"""
from __future__ import annotations

import json
import math
import struct
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

import region  # the map being built: --region, see region.py

DATA = Path(region.OUT_DIR)

MIN_X, MAX_X, MIN_Z, MAX_Z = region.MIN_X, region.MAX_X, region.MIN_Z, region.MAX_Z
MAX_SIDE_PX = 2600
# metres per output pixel: 2.5 until the longer side would pass MAX_SIDE_PX, then 5, 7.5 ...
MPP = 2.5 * max(1, math.ceil(max(MAX_X - MIN_X, MAX_Z - MIN_Z) / 2.5 / MAX_SIDE_PX))
W = int(round((MAX_X - MIN_X) / MPP))  # Zug: 1200
H = int(round((MAX_Z - MIN_Z) / MPP))  # Zug: 1800
CS = region.CHUNK_SIZE
TILE = 512
SS = 2  # supersampling for vector overlays

WATER_Y = 0.14  # same threshold the terrain mesh uses (h <= 0.14 -> under water)


def hex_rgb(h: str) -> np.ndarray:
    h = h.lstrip("#")
    return np.array([int(h[i : i + 2], 16) for i in (0, 2, 4)], np.float32)


C = {
    "lake": hex_rgb("#7fd3da"),
    "lake_deep": hex_rgb("#62c2cf"),
    "shore": hex_rgb("#ffffff"),
    "beach": hex_rgb("#e9f7f2"),
    "meadow_lo": hex_rgb("#c4e290"),
    "meadow_hi": hex_rgb("#93c46c"),
    "meadow_top": hex_rgb("#7db35e"),
    "forest_lo": hex_rgb("#6aa651"),
    "forest_hi": hex_rgb("#4f8a40"),
    "paved": hex_rgb("#ecdcb8"),
    "road": hex_rgb("#fff8e6"),
    "road_case": hex_rgb("#d6c196"),
    "ink": hex_rgb("#3b2a1e"),
}
ROOF = [hex_rgb(h) for h in ("#d98a5b", "#c96f4a", "#a7958c", "#e6dac4", "#a9c58a", "#a9b9c6")]


# --------------------------------------------------------------------------------------------- inputs
def load_height() -> np.ndarray:
    hm = region.load_manifest()["meta"]["heightmap"]
    raw = np.fromfile(DATA / "terrain_height_4m.bin", dtype=np.uint16)
    rows, cols, step = hm["rows"], hm["cols"], hm["step"]
    assert raw.size == rows * cols, raw.size
    y = raw.reshape(rows, cols).astype(np.float32) / hm["scale"] + hm["offset"]
    # sample at the centres of the output pixels (bilinear)
    xs = MIN_X + (np.arange(W) + 0.5) * MPP
    zs = MIN_Z + (np.arange(H) + 0.5) * MPP
    cc = (xs - MIN_X) / step
    rr = (zs - MIN_Z) / step
    R, Cc = np.meshgrid(rr, cc, indexing="ij")
    return ndimage.map_coordinates(y, [R, Cc], order=1, mode="nearest")


def load_splat() -> np.ndarray:
    """Full-resolution mosaic of all chunk splats, float32 0..1, shape (Zug: 9*512, 6*512, 3)."""
    ncx = int((MAX_X - MIN_X) / CS)
    ncz = int((MAX_Z - MIN_Z) / CS)
    mos = np.zeros((ncz * TILE, ncx * TILE, 3), np.float32)
    have = np.zeros((ncz * TILE, ncx * TILE), bool)
    for cx in range(int(MIN_X // CS), int(MAX_X // CS)):
        for cz in range(int(MIN_Z // CS), int(MAX_Z // CS)):
            p = DATA / "chunks" / f"t_{cx}_{cz}.png"
            if not p.exists():
                continue
            a = np.asarray(Image.open(p).convert("RGB"), np.float32) / 255.0
            c0 = int((cx * CS - MIN_X) / CS) * TILE
            r0 = int((cz * CS - MIN_Z) / CS) * TILE
            mos[r0 : r0 + TILE, c0 : c0 + TILE] = a
            have[r0 : r0 + TILE, c0 : c0 + TILE] = True
    return mos, have


def box_down(a: np.ndarray) -> np.ndarray:
    """Area-average a full-res single channel down to the output grid."""
    return np.asarray(Image.fromarray(a.astype(np.float32), mode="F").resize((W, H), Image.BOX), np.float32)


def load_roofs() -> list[tuple[int, np.ndarray]]:
    """Roof triangles per bucket (world-space x,z), from the chunk building binaries."""
    out = []
    for p in sorted((DATA / "chunks").glob("b_*.bin")):
        buf = p.read_bytes()
        header = struct.unpack_from("<21I", buf, 0)
        body = np.frombuffer(buf, dtype="<f4", offset=21 * 4)
        ptr = 0
        for i in range(6):
            n = header[i]
            if n >= 9:
                tri = body[ptr : ptr + n].reshape(-1, 3, 3)
                out.append((i, tri[:, :, [0, 2]]))
            ptr += n
    return out


# --------------------------------------------------------------------------------------------- helpers
def to_px(x, z, s=1.0):
    return ((x - MIN_X) / MPP * s, (z - MIN_Z) / MPP * s)


def mix(a, b, t):
    t = np.clip(t, 0, 1)[..., None]
    return a * (1 - t) + b * t


def dashed(draw: ImageDraw.ImageDraw, pts, dash: float, gap: float, fill, width: int, phase: float = 0.0):
    """Draw a dashed polyline (pixel units)."""
    on = True
    left = dash - phase
    for (x0, y0), (x1, y1) in zip(pts[:-1], pts[1:]):
        seg = math.hypot(x1 - x0, y1 - y0)
        if seg < 1e-6:
            continue
        ux, uy = (x1 - x0) / seg, (y1 - y0) / seg
        t = 0.0
        while t < seg:
            step = min(left, seg - t)
            if on:
                draw.line(
                    [(x0 + ux * t, y0 + uy * t), (x0 + ux * (t + step), y0 + uy * (t + step))],
                    fill=fill,
                    width=width,
                )
            t += step
            left -= step
            if left <= 1e-6:
                on = not on
                left = dash if on else gap


def round_line(draw, pts, fill, width):
    draw.line(pts, fill=fill, width=width, joint="curve")
    r = width / 2
    for x, y in (pts[0], pts[-1]):
        draw.ellipse([x - r, y - r, x + r, y + r], fill=fill)


# --------------------------------------------------------------------------------------------- bake
def main() -> None:
    print(f"[ui_map] output {W} x {H} px at {MPP} m/px")
    y = load_height()
    water = (y <= WATER_Y) & (y > region.lake_floor())  # not the dry land below the lake level
    # tidy specks: tiny ponds / dry islands in the lake
    water = ndimage.binary_opening(water, iterations=1)
    water = ndimage.binary_closing(water, iterations=2)

    mos, have = load_splat()
    r_full = mos[..., 0]
    # widen thin roads a little so 1-3 px lanes survive the downsample
    r_full = ndimage.maximum_filter(r_full, size=3)
    # very large solid R patches (sports grounds, yards, plazas) read better as paved than as road
    big_r = ndimage.binary_opening(mos[..., 0] > 0.5, structure=np.ones((13, 13), bool))
    r_road = np.where(big_r, 0.0, r_full)
    r_plaza = np.where(big_r, mos[..., 0], 0.0)

    road = box_down(r_road)
    grass = box_down(mos[..., 1])
    paved = np.clip(box_down(mos[..., 2]) + box_down(r_plaza), 0, 1)
    covered = box_down(have.astype(np.float32))
    forest = np.clip(covered - road - grass - paved, 0, 1)
    forest = ndimage.gaussian_filter(forest, 0.6)

    # ---- altitude-tinted greens
    alt = np.clip(y / 560.0, 0, 1)  # 0 at the lake, 1 near the summit
    meadow = mix(C["meadow_lo"], C["meadow_hi"], alt / 0.55)
    meadow = mix(meadow, C["meadow_top"], (alt - 0.55) / 0.45)
    forest_c = mix(C["forest_lo"], C["forest_hi"], alt)

    img = meadow.copy()
    img = mix(img, forest_c, np.clip(forest * 1.4, 0, 1))
    # forest edge: slightly darker rim reads as canopy
    fmask = forest > 0.45
    edge = fmask & ~ndimage.binary_erosion(fmask, iterations=1)
    img[edge] = img[edge] * 0.86
    img = mix(img, C["paved"], np.clip(paved * 1.1, 0, 1))

    # ---- hillshade (NW light), soft and multiplicative
    ys = ndimage.gaussian_filter(y, 1.6)
    gz, gx = np.gradient(ys, MPP)  # gz: d/dz (down the image), gx: d/dx
    el = math.radians(42.0)
    lx, lz = -math.sqrt(0.5), -math.sqrt(0.5)  # towards the light: north-west = (-x, -z)
    nx, nz, ny = -gx, -gz, np.ones_like(gx)  # surface normal of y = f(x, z)
    nlen = np.sqrt(nx * nx + nz * nz + ny * ny)
    shade = (nx * lx * math.cos(el) + nz * lz * math.cos(el) + ny * math.sin(el)) / nlen
    shade = np.clip(shade, 0, 1)
    flat = math.sin(el)
    k = 1.0 + (shade - flat) * 0.85
    k = np.clip(k, 0.62, 1.18)
    img = img * k[..., None]

    # ---- faint contour lines every 50 m on land
    lvl = np.floor((ys + region.lake_level()) / 50.0)
    contour = (np.abs(np.diff(lvl, axis=0, prepend=lvl[:1])) + np.abs(np.diff(lvl, axis=1, prepend=lvl[:, :1]))) > 0
    contour &= ~water
    img[contour] = img[contour] * 0.93

    # ---- roads: warm casing + cream core (on top of shading so they stay crisp and flat)
    case = ndimage.grey_dilation(road, size=(3, 3))
    img = mix(img, C["road_case"], np.clip((case - 0.12) * 2.2, 0, 1) * 0.85)
    img = mix(img, C["road"], np.clip((road - 0.10) * 2.6, 0, 1))

    # ---- buildings from roof triangles (rasterised at 2x, then area-averaged)
    roofs = load_roofs()
    bl = Image.new("L", (W * SS, H * SS), 0)
    bcol = Image.new("RGB", (W * SS, H * SS), (0, 0, 0))
    dl, dc = ImageDraw.Draw(bl), ImageDraw.Draw(bcol)
    for bucket, tris in roofs:
        col = tuple(int(v) for v in ROOF[bucket])
        px = (tris[..., 0] - MIN_X) / MPP * SS
        pz = (tris[..., 1] - MIN_Z) / MPP * SS
        for t in range(tris.shape[0]):
            poly = [(px[t, 0], pz[t, 0]), (px[t, 1], pz[t, 1]), (px[t, 2], pz[t, 2])]
            dl.polygon(poly, fill=255)
            dc.polygon(poly, fill=col)
    bmask = np.asarray(bl.resize((W, H), Image.BOX), np.float32) / 255.0
    bcolor = np.asarray(bcol.resize((W, H), Image.BOX), np.float32)
    bcolor = bcolor / np.maximum(bmask[..., None], 1e-3)
    # soft drop shadow (down-right), then the roof itself
    sh = ndimage.shift(bmask, (1.2, 1.2), order=1)
    img = img * (1 - 0.28 * np.clip(sh - bmask, 0, 1))[..., None]
    rim = np.clip(ndimage.grey_dilation(bmask, size=(2, 2)) - bmask, 0, 1)
    img = mix(img, C["ink"] * 0.9 + img * 0.1, rim * 0.35)
    img = mix(img, bcolor, np.clip(bmask * 1.15, 0, 1))
    print(f"[ui_map] roofs: {sum(t.shape[0] for _, t in roofs)} triangles")

    # ---- water last, so it overrides whatever the splat says on the lake
    dist = ndimage.distance_transform_edt(water) * MPP  # metres from shore
    lake = mix(C["lake"], C["lake_deep"], (dist - 40.0) / 260.0)
    shallow = np.clip(1 - dist / 22.0, 0, 1) * 0.35
    lake = mix(lake, C["beach"], shallow)
    img = np.where(water[..., None], lake, img)
    # white shoreline line just outside the water
    landside = ndimage.binary_dilation(water, iterations=2) & ~water
    img[landside] = C["shore"] * 0.92 + img[landside] * 0.08

    base = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), "RGB")

    # ---- vector overlays at 2x
    man = json.loads((DATA / "world_manifest.json").read_text(encoding="utf-8"))
    ov = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    P = lambda pts: [to_px(p[0], p[2], SS) for p in pts]

    # municipal boundary (swissBOUNDARIES3D via tlm/names.json): soft paper underlay + violet dash-dot
    names_path = DATA / "tlm" / "names.json"
    if names_path.exists():
        try:
            borders = json.loads(names_path.read_text(encoding="utf-8")).get("boundaries") or []
        except (OSError, ValueError):
            borders = []
        for b in borders:
            pts = [to_px(x, z, SS) for x, z in b.get("pts", [])]
            if len(pts) < 2:
                continue
            d.line(pts, fill=(255, 246, 224, 150), width=4 * SS, joint="curve")
            dashed(d, pts, 7 * SS, 2.5 * SS, (138, 90, 158, 235), int(1.6 * SS))
        if borders:
            print(f"[ui_map] municipal boundary: {len(borders)} line(s)")

    for river in man.get("rivers") or []:
        if len(river) > 1:
            round_line(d, P(river), (90, 185, 205, 255), 5 * SS // 2)
    ship = man.get("shipRoute") or []
    if len(ship) > 1:
        dashed(d, P(ship), 7 * SS, 6 * SS, (255, 255, 255, 170), 2 * SS)

    # all rail tracks thin and solid; the main SBB line dashed on top
    for t in man.get("railTracks") or []:
        if t.get("kind") == "funicular" or len(t["pts"]) < 2:
            continue
        d.line(P(t["pts"]), fill=(107, 84, 67, 200), width=max(1, SS))
    sbb = man.get("sbbTrainPath") or []
    if len(sbb) > 1:
        pts = P(sbb)
        d.line(pts, fill=(255, 246, 224, 255), width=5 * SS // 2 + 2, joint="curve")
        dashed(d, pts, 6 * SS, 4 * SS, (107, 84, 67, 255), 5 * SS // 2)

    fun = man.get("zbbFunicularPath") or []
    if len(fun) > 1:
        pts = P(fun)
        d.line(pts, fill=(255, 246, 224, 230), width=4 * SS, joint="curve")
        dashed(d, pts, 2.2 * SS, 2.6 * SS, (216, 71, 58, 255), 3 * SS)

    ov = ov.resize((W, H), Image.LANCZOS)
    base = Image.alpha_composite(base.convert("RGBA"), ov).convert("RGB")

    out_png = DATA / "ui_map.png"
    # quantise only if the full-colour PNG is too large
    base.save(out_png, optimize=True)
    size = out_png.stat().st_size
    if size > 1_400_000:
        q = base.quantize(colors=192, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG)
        q.save(out_png, optimize=True)
        print(f"[ui_map] quantised {size/1e6:.2f} MB -> {out_png.stat().st_size/1e6:.2f} MB")
    else:
        print(f"[ui_map] {size/1e6:.2f} MB")

    meta = {
        "image": "ui_map.png",
        "width": W,
        "height": H,
        "metersPerPixel": MPP,
        "minX": MIN_X,
        "maxX": MAX_X,
        "minZ": MIN_Z,
        "maxZ": MAX_Z,
        "northUp": True,
    }
    (DATA / "ui_map.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"[ui_map] wrote {out_png}")


if __name__ == "__main__":
    main()
