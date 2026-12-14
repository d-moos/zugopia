import os
import json
import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.ndimage import gaussian_filter

"""
Generates a 512x512 RGBA terrain surface splatmap directly from the real Zug Altstadt
GIS dataset (zug_altstadt.json):
  R = Altstadt cobblestone / paved town plazas & courtyards
  G = Lush spring park / garden / hillside grass
  B = Stone quay / sidewalks / road corridors & stone retaining paths
  A = Steep rocky / terraced cliff earth & shoreline pebbles (encoded in RGB mix + height)

Actually, since Three.js MeshStandardMaterial reads RGB nicely without premultiplied-alpha
pitfalls, we encode 4 clean weights across R, G, B (with implicit 4th channel = rock/earth):
  R = Paved Altstadt Cobblestone / Plazas
  G = Lush Meadow / Park Grass
  B = Light Flagstone / Sidewalk / Quay Stone
  (Where slope is steep or shoreline edge -> procedural rock/stone blends in shader!)
"""

DATA_PATH = os.path.join(os.path.dirname(__file__), "..", "app", "public", "data", "zug_altstadt.json")
OUT_IMG = os.path.join(os.path.dirname(__file__), "..", "app", "public", "data", "terrain_splat.png")


def main():
    with open(DATA_PATH, encoding="utf-8") as f:
        data = json.load(f)

    hs = float(data["meta"]["halfSize"])
    grid_n = int(data["terrain"]["gridN"])
    heights = np.array(data["terrain"]["heights"], dtype=np.float32).reshape((grid_n, grid_n))

    SIZE = 1024

    def to_px(x: float, z: float):
        u = (x + hs) / (2.0 * hs) * (SIZE - 1)
        v = (z + hs) / (2.0 * hs) * (SIZE - 1)
        return (u, v)

    # Upsample heightmap to 1024x1024 for crisp slope & shoreline calculations
    h_img = Image.fromarray(heights, mode="F").resize((SIZE, SIZE), Image.BILINEAR)
    h_arr = np.array(h_img, dtype=np.float32)

    # Compute terrain slope magnitude (meters rise per pixel -> per ~0.94m)
    gy, gx = np.gradient(h_arr)
    slope = np.hypot(gx, gy) / ((2.0 * hs) / SIZE)

    cobble_img = Image.new("L", (SIZE, SIZE), 0)
    stone_img = Image.new("L", (SIZE, SIZE), 0)
    park_img = Image.new("L", (SIZE, SIZE), 0)

    d_cobble = ImageDraw.Draw(cobble_img)
    d_stone = ImageDraw.Draw(stone_img)
    d_park = ImageDraw.Draw(park_img)

    # 1. Paint paved urban yards around buildings (Altstadt cobblestone vs Neustadt/Vorstadt stone)
    for b in data["buildings"]:
        pts = [to_px(p[0], p[1]) for p in b["pts"]]
        if len(pts) < 3:
            continue
        cx, cz = b["cx"], b["cz"]
        # Altstadt historic core (centered around old origin shifted by new origin: E=2681620, N=1224620 -> Zytturm is at x~23, z~148)
        in_altstadt = (-100 <= cx <= 140 and 20 <= cz <= 320)
        in_downtown = (-180 <= cx <= 190 and -360 <= cz <= 20)
        pad_px = 12 if in_altstadt else (10 if in_downtown else 5)
        if in_altstadt:
            d_cobble.polygon(pts, fill=245)
            for i in range(len(pts)):
                d_cobble.line([pts[i], pts[(i + 1) % len(pts)]], fill=240, width=pad_px * 2)
        elif in_downtown:
            d_stone.polygon(pts, fill=220)
            for i in range(len(pts)):
                d_stone.line([pts[i], pts[(i + 1) % len(pts)]], fill=210, width=pad_px * 2)
        else:
            d_cobble.polygon(pts, fill=145)
            for i in range(len(pts)):
                d_cobble.line([pts[i], pts[(i + 1) % len(pts)]], fill=130, width=pad_px * 2)

    # 2. Paint famous Zug stone plazas (coords relative to ORIGIN_E=2681620, ORIGIN_N=1224620)
    # Local x = E - 2681620, z = -(N - 1224620)
    plazas = [
        (35, 140, 28, 24, False),     # Kolinplatz (cobblestone)
        (23, 148, 24, 24, False),     # Zytturm / Ober Altstadt
        (-15, 43, 36, 30, True),      # Landsgemeindeplatz (light flagstone)
        (81, -47, 36, 32, True),      # Postplatz (flagstone)
        (27, -358, 42, 34, True),     # Bundesplatz (flagstone)
        (-122, -116, 26, 70, True),   # Vorstadtquai promenade
        (-80, 75, 24, 90, True),      # Seepromenade
        (116, 261, 24, 24, False),    # Burg Zug courtyard
        (112, 187, 22, 20, False),    # St. Oswald square
    ]
    for px, pz, rx, rz, is_flag in plazas:
        x0, y0 = to_px(px - rx, pz - rz)
        x1, y1 = to_px(px + rx, pz + rz)
        if is_flag:
            d_stone.ellipse([x0, y0, x1, y1], fill=255)
        else:
            d_cobble.ellipse([x0, y0, x1, y1], fill=255)

    # 3. Paint all real swisstopo roads & footpaths into stone/cobble channels!
    for r in data["roads"]:
        pts = [to_px(p[0], p[1]) for p in r["pts"]]
        if len(pts) < 2:
            continue
        cls = r["cls"]
        if cls in ("primary", "secondary"):
            d_stone.line(pts, fill=255, width=13)
        elif cls in ("tertiary", "minor"):
            d_cobble.line(pts, fill=255, width=10)
        else:
            d_stone.line(pts, fill=235, width=6)

    # 4. Carve real swisstopo green parks & gardens back out!
    for pk in data["parks"]:
        pts = [to_px(p[0], p[1]) for p in pk["pts"]]
        if len(pts) >= 3:
            d_park.polygon(pts, fill=255)

    green_zones = [
        (77, 323, 42, 34),    # Stadtgarten Zug
        (-69, 63, 22, 20),    # Fasanerie lawn
        (-32, 2, 24, 24),     # Voliere park
        (-155, -240, 36, 55), # Vorstadt lakefront park
    ]
    for gx_c, gz_c, rx, rz in green_zones:
        x0, y0 = to_px(gx_c - rx, gz_c - rz)
        x1, y1 = to_px(gx_c + rx, gz_c + rz)
        d_park.ellipse([x0, y0, x1, y1], fill=240)

    # Soften masks gently for cozy painterly transitions
    cobble_arr = np.array(cobble_img.filter(ImageFilter.GaussianBlur(radius=3.5)), dtype=np.float32) / 255.0
    stone_arr = np.array(stone_img.filter(ImageFilter.GaussianBlur(radius=2.5)), dtype=np.float32) / 255.0
    park_arr = np.array(park_img.filter(ImageFilter.GaussianBlur(radius=3.0)), dtype=np.float32) / 255.0

    # Lakeshore stone quay band: wherever land meets Lake Zug (0.12 < h < 1.35m)
    shore_stone = np.clip(1.0 - np.abs(h_arr - 0.55) / 0.75, 0.0, 1.0)
    shore_stone = gaussian_filter(shore_stone, sigma=1.2)
    stone_arr = np.maximum(stone_arr, shore_stone * 0.92)

    # Parks reduce cobble (unless it's a direct road/stone path)
    cobble_arr = cobble_arr * (1.0 - park_arr * 0.85)

    # Steep hillside cliffs (slope > 0.32) -> push into rock/earth (low R, G, B -> 4th channel in shader!)
    rock_arr = np.clip((slope - 0.28) / 0.35, 0.0, 1.0)
    rock_arr = gaussian_filter(rock_arr, sigma=1.4)

    # Compute normalized weights: R=Cobble, G=Grass, B=Flagstone/Road/Quay, (1-R-G-B)=Rock/Earth
    w_rock = rock_arr * 0.92
    rem = 1.0 - w_rock
    w_stone = np.clip(stone_arr, 0, 1) * rem
    w_cobble = np.clip(cobble_arr * (1.0 - stone_arr * 0.75), 0, 1) * (rem - w_stone)
    w_grass = np.clip(rem - w_stone - w_cobble, 0, 1)

    # Underwater stays sandy/stone seabed
    underwater = h_arr <= 0.12
    w_stone[underwater] = 0.8
    w_grass[underwater] = 0.0
    w_cobble[underwater] = 0.0

    rgb = np.stack([
        np.clip(w_cobble * 255, 0, 255),
        np.clip(w_grass * 255, 0, 255),
        np.clip(w_stone * 255, 0, 255),
    ], axis=-1).astype(np.uint8)

    Image.fromarray(rgb, mode="RGB").save(OUT_IMG)
    print(f"[SUCCESS] Baked 512x512 GIS terrain splatmap -> {OUT_IMG}")
    print(
        f"  Coverage avg: Cobble={w_cobble.mean()*100:.1f}%, "
        f"Grass={w_grass.mean()*100:.1f}%, "
        f"Stone/Road/Quay={w_stone.mean()*100:.1f}%, "
        f"Cliff/Earth={(1 - w_cobble - w_grass - w_stone).mean()*100:.1f}%"
    )


if __name__ == "__main__":
    main()
