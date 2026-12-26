"""
Photo sheets for checking by eye what really stands at every sports ground, fountain and playground.

    python data_pipeline\\review_spots.py --kind sports|fountains|playgrounds [--region <id>] [--only <id,id>]
                                          [--shots | --compare]

Writes to raw/<map>/review/ (git-ignored: the photos are copyrighted and the repo is public, never commit them):
  spots_<kind>.json   every spot with its size, hints and sheet files
  <kind>/<id>_c.jpg   (--compare) the game over the photos, after --shots and review_shots.mjs
  <kind>/<id>_1.jpg   close crops from several flights;  _2.jpg other years + wide crop;  _g.jpg ground photos
Sports crops are turned so that the long side of the outline lies level: right = +u, down = +v, ticks in metres
from its centre. Fountain and playground crops are north up, ticks in metres from the marked point.
Everything downloaded is kept, so a second run only fetches what is missing. Verdicts go to spot_reviews.json.
"""
import argparse
import hashlib
import io
import json
import math
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote

import requests
from PIL import Image, ImageDraw, ImageFont, ImageStat

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "tlm_layers")]
import region as R  # noqa: E402
import spots as S  # noqa: E402
from _common import min_rect  # noqa: E402

UA = {"User-Agent": "photo-review-script/1.0"}
SWISSTOPO = ("https://wms.geo.admin.ch/?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=ch.swisstopo.swissimage-product"
             "&STYLES=&CRS=EPSG:2056&TIME={}&FORMAT=image/jpeg")
CANTON = "https://services.geo.zg.ch/ows/Orthofotos?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS={}&STYLES=&CRS=EPSG:2056&FORMAT=image/jpeg"
# Flights over canton Zug. The federal TIME repeats the last flight: 2016 (25 cm), 2019, 2022 and 2025 differ
FLIGHTS = {
    "2024 canton": CANTON.format("zg_truedop_2024_kt_zg"),
    "2022 spring canton": CANTON.format("zg_orthofoto_2022_kt_zg"),
    "2025 federal": SWISSTOPO.format(2025),
    "2022 summer canton": CANTON.format("zg_truedop_2022_kt_zg"),
    "2022 federal": SWISSTOPO.format(2022),
    "2019 federal": SWISSTOPO.format(2019),
    "2016 canton": CANTON.format("zg.orthofoto_2016_kt_zg"),
}
DIR = R.raw("review")
FONT = ImageFont.truetype("arial.ttf", 15) if os.name == "nt" else ImageFont.load_default()
SMALL = ImageFont.truetype("arial.ttf", 11) if os.name == "nt" else ImageFont.load_default()


def safe(sid):
    return re.sub(r"[^A-Za-z0-9]+", "-", sid)


HOLD = threading.local()
WIKI = threading.Semaphore(1)  # Wikimedia asks for few requests at a time


def fetch(url, path, tries=4):
    if os.path.exists(path):
        return path
    if "wikimedia" in url and not getattr(HOLD, "on", False):
        with WIKI:
            HOLD.on = True
            try:
                time.sleep(0.4)
                return fetch(url, path, 8)
            finally:
                HOLD.on = False
    for k in range(tries):
        try:
            r = requests.get(url, headers=UA, timeout=90)
            if r.status_code == 200 and r.content[:2] in (b"\xff\xd8", b"\x89P") or r.content[:4] == b"RIFF":
                with open(path + ".part", "wb") as f:
                    f.write(r.content)
                os.replace(path + ".part", path)
                return path
            if r.status_code == 429:
                time.sleep(min(60, float(r.headers.get("retry-after") or 5)) + 1)
                continue
            if r.status_code in (400, 404):
                small = re.sub(r"/thumb(/./../[^/]+)/.*$", r"\1", url)
                return fetch(small, path, 1) if small != url else None
        except requests.RequestException:
            pass
        time.sleep(1.5 * (k + 1))
    print(f"[review] could not fetch {url[:140]}")
    return None


def aerial(spot, name, x, z, half, px, tag=""):
    e, n = x + R.ORIGIN_E, R.ORIGIN_N - z
    path = os.path.join(DIR, "aerial", f"{safe(spot)}{tag}_{safe(name)}.jpg")
    return fetch(f"{FLIGHTS[name]}&BBOX={e - half:.2f},{n - half:.2f},{e + half:.2f},{n + half:.2f}&WIDTH={px}&HEIGHT={px}", path)


def opened(path):
    """The picture, or None if it is missing or blank (outside the flight's area)."""
    if not path:
        return None
    im = Image.open(path).convert("RGB")
    return None if min(ImageStat.Stat(im.resize((32, 32))).mean) > 250 else im


# ---------- panels ----------
def panel(im, half, yaw, hu, hv, width, title, outline=(), down="v"):
    """Crop of +-hu x +-hv metres round the centre of a square picture (half its size in m), turned by yaw, with a metre scale."""
    M = 26
    scale = (width - 2 * M) / (2 * hu)
    w, h = width - 2 * M, int(2 * hv * scale)
    k = im.size[0] / (2 * half)
    c, s = math.cos(yaw), -math.sin(yaw)   # rect axes: u = (c, s), v = (-s, c) in (x, z)
    a, b, d, e = c * k / scale, -s * k / scale, s * k / scale, c * k / scale
    mid = im.size[0] / 2
    crop = im.transform((w, h), Image.AFFINE, (a, b, mid - a * w / 2 - b * h / 2, d, e, mid - d * w / 2 - e * h / 2), Image.BICUBIC, fillcolor="white")
    out = Image.new("RGB", (width, h + 2 * M + 18), "white")
    out.paste(crop, (M, M + 18))
    dr = ImageDraw.Draw(out)
    dr.text((4, 1), title, fill="black", font=FONT)
    x0, y0 = M + w / 2, M + 18 + h / 2
    step = 1 if hu < 12 else 5 if hu < 60 else 10
    for q in range(-int(hu // step) * step, int(hu // step) * step + 1, step):
        X = x0 + q * scale
        dr.line([(X, M + 12), (X, M + 18)], fill="red")
        dr.line([(X, M + 18 + h), (X, M + 24 + h)], fill="red")
        dr.text((X, M + 11), str(q), fill="red", font=SMALL, anchor="mb")
    for q in range(-int(hv // step) * step, int(hv // step) * step + 1, step):
        Y = y0 + q * scale
        dr.line([(M - 6, Y), (M, Y)], fill="red")
        dr.line([(M + w, Y), (M + w + 6, Y)], fill="red")
        dr.text((M - 7, Y), str(q if down == "v" else -q), fill="red", font=SMALL, anchor="rm")
    for pts, col, wd in outline:
        dr.line([(x0 + u * scale, y0 + v * scale) for u, v in pts], fill=col, width=wd)
    return out


def stack(panels, cols, path, quality=88):
    panels = [p for p in panels if p]
    if not panels:
        return None
    rows = [panels[i:i + cols] for i in range(0, len(panels), cols)]
    W = max(sum(p.size[0] for p in r) for r in rows)
    H = sum(max(p.size[1] for p in r) for r in rows)
    out, y = Image.new("RGB", (W, H), "white"), 0
    for r in rows:
        x = 0
        for p in r:
            out.paste(p, (x, y))
            x += p.size[0]
        y += max(p.size[1] for p in r)
    out.save(path, quality=quality)
    return os.path.basename(path)


def to_rect(poly, cx, cz, yaw):
    c, s = math.cos(yaw), -math.sin(yaw)
    return [((x - cx) * c + (z - cz) * s, -(x - cx) * s + (z - cz) * c) for x, z in (poly.exterior.coords if poly.geom_type == "Polygon" else poly.convex_hull.exterior.coords)]


def corner_marks(hu, hv, l=2.0):
    """The outline's corners only, just outside it, so that no painted line is hidden."""
    g = 0.35
    return [([(su * (hu + g), sv * (hv + g - l)), (su * (hu + g), sv * (hv + g)), (su * (hu + g - l), sv * (hv + g))], "yellow", 2)
            for su in (-1, 1) for sv in (-1, 1)]


# ---------- one sheet per spot ----------
def sports_sheet(s):
    out = os.path.join(DIR, "sports", safe(s["id"]))
    cx, cz, L, W, yaw = min_rect(s["poly"])
    s["x"], s["z"], s["size"], s["yaw"] = cx, cz, [round(L, 1), round(W, 1)], yaw
    m = 4 if L < 60 else 7
    hu, hv = L / 2 + m, W / 2 + m
    half = math.hypot(hu, hv) + 1
    px = int(min(1700, 2 * half / 0.05))
    big = L >= 60
    pics = {n: opened(aerial(s["id"], n, cx, cz, half, px)) for n in FLIGHTS}
    marks = corner_marks(L / 2, W / 2)
    if s["poly"].area < 0.9 * L * W or s["kind"] == "line":
        marks += [(to_rect(s["poly"], cx, cz, yaw), "yellow", 1)]
    view = lambda n, w, o=(): pics[n] and panel(pics[n], half, yaw, hu, hv, w, n, o)
    wide_half = max(45, L * 0.9)
    wide = opened(aerial(s["id"], "2025 federal", cx, cz, wide_half, 900, "_wide"))
    ring = [(x - cx, z - cz) for x, z in (s["poly"].exterior.coords if s["poly"].geom_type == "Polygon" else s["poly"].convex_hull.exterior.coords)]
    wide = wide and panel(wide, wide_half, 0.0, wide_half, wide_half, 740, "WIDE, 2025 federal, north up (outline in yellow)", [(ring, "yellow", 2)])
    names = list(FLIGHTS)
    files = []
    if big:
        files += [stack([view(names[0], 1480, marks)], 1, out + "_1.jpg"), stack([view(names[1], 1480, marks)], 1, out + "_2.jpg"),
                  stack([view(names[2], 1480, marks)], 1, out + "_3.jpg"),
                  stack([view(n, 740, marks) for n in names[3:]] + [wide], 2, out + "_4.jpg")]
    else:
        files += [stack([view(n, 740, marks) for n in names[:4]], 2, out + "_1.jpg"), stack([view(n, 740, marks) for n in names[4:]] + [wide], 2, out + "_2.jpg")]
    return [f for f in files if f]


def point_sheet(s, folder, reach):
    out = os.path.join(DIR, folder, safe(s["id"]))
    x, z = s["x"], s["z"]
    half = reach
    if s["poly"] is not None:
        a = [max(abs(p[0] - x), abs(p[1] - z)) for p in s["poly"].exterior.coords]
        half = max(reach, max(a) + 3)
        s["size"] = [round(v, 1) for v in min_rect(s["poly"])[2:4]]
    px = int(min(900, max(480, 2 * half / 0.04)))
    names = [n for n in FLIGHTS]
    pics = {n: opened(aerial(s["id"], n, x, z, half, px)) for n in names}
    g = 0.8 * half
    centre = [([(-half, 0), (-g, 0)], "yellow", 2), ([(half, 0), (g, 0)], "yellow", 2), ([(0, -half), (0, -g)], "yellow", 2), ([(0, half), (0, g)], "yellow", 2)]
    view = lambda n, o=centre, t="": pics[n] and panel(pics[n], half, 0.0, half, half, 500, n + t, o, "n")
    files = [stack([view(n) for n in names[:6]], 3, out + "_1.jpg")]
    wide_half = max(28, half * 2.2)
    wn = "2024 canton" if pics["2024 canton"] else "2025 federal"
    wide = opened(aerial(s["id"], wn, x, z, wide_half, 800, "_wide"))
    marks = []
    if s["poly"] is not None:
        marks.append(([(px_ - x, pz - z) for px_, pz in s["poly"].exterior.coords], "yellow", 1))
    cross = [([(math.cos(t / 6) * 2.2, math.sin(t / 6) * 2.2) for t in range(38)], "red", 1)]
    row = [view(names[6]), next((view(n, centre + marks, " + surveyed outline") for n in names if pics[n] and marks), None),
           wide and panel(wide, wide_half, 0.0, wide_half, wide_half, 740, f"WIDE, {wn}, north up (spot in the red circle)", cross + marks, "n")]
    files.append(stack(row, 3, out + "_2.jpg"))
    return [f for f in files if f]


# ---------- ground photos ----------
COMMONS = "https://commons.wikimedia.org/w/api.php"
FOUNTAIN_WORDS = re.compile(r"brunnen|fountain|fontana|fontaine|brünneli|springbrunnen", re.I)


def commons_photos(spots):
    """Every geotagged Commons photo round the spots -> {title: {lat, lon}}. Wikimedia allows about ten questions a
    minute, so it is asked for wide circles, and only where an answer is full (500 photos) for smaller ones."""
    path = os.path.join(DIR, "commons", "photos.json")
    known = json.load(open(path, encoding="utf-8")) if os.path.exists(path) else {"cells": {}, "photos": {}}

    def ask(x, z, radius):
        lon, lat = lonlat(x, z)
        for k in range(12):
            r = requests.get(COMMONS, headers=UA, timeout=60, params={
                "action": "query", "format": "json", "list": "geosearch", "gscoord": f"{lat}|{lon}", "gsradius": radius, "gslimit": 500, "gsnamespace": 6})
            d = r.json() if r.status_code == 200 else {}
            if "query" in d:
                return d["query"]["geosearch"]
            if "busy" in str(d.get("error")) and k > 0 and radius > 200:
                return None  # (too many photos for one question: ask for smaller circles)
            print(f"[review] Commons: {r.status_code} {str(d.get('error', ''))[:120]}", flush=True)
            time.sleep(float(r.headers.get("retry-after") or 10) + 1)
        raise SystemExit("[review] Wikimedia Commons does not answer: try again later")

    def cover(size, i, j):
        if not any(i * size <= s["x"] < (i + 1) * size and j * size <= s["z"] < (j + 1) * size for s in spots):
            return
        key = f"{size} {i} {j}"
        if key not in known["cells"]:
            got = ask((i + 0.5) * size, (j + 0.5) * size, int(size * 0.7072) + 60)
            known["photos"].update({g["title"]: {"lat": g["lat"], "lon": g["lon"]} for g in got or []})
            known["cells"][key] = 500 if got is None else len(got)
            with open(path, "w", encoding="utf-8") as f:
                json.dump(known, f, ensure_ascii=False)
            print(f"[review] Commons cell {key}: {known['cells'][key]} photos", flush=True)
        if known["cells"][key] >= 500 and size > 200:
            for di in (0, 1):
                for dj in (0, 1):
                    cover(size // 2, 2 * i + di, 2 * j + dj)

    for i, j in sorted({(math.floor(s["x"] / 3200), math.floor(s["z"] / 3200)) for s in spots}):
        cover(3200, i, j)
    return known["photos"]


def commons_file(title, width=960):
    """Address of a Commons picture in one of the sizes Wikimedia keeps ready (no question to its API needed)."""
    name = title.split(":", 1)[1].replace(" ", "_")
    h = hashlib.md5(name.encode("utf-8")).hexdigest()
    q = quote(name)
    return f"https://upload.wikimedia.org/wikipedia/commons/thumb/{h[0]}/{h[:2]}/{q}/{width}px-{q}"


PHOTOS = {}


def commons_near(x, z, radius=60):
    lon, lat = lonlat(x, z)
    out = []
    for title, c in PHOTOS.items():
        d = math.hypot((c["lat"] - lat) * 111195, (c["lon"] - lon) * 111195 * math.cos(math.radians(lat)))
        if d <= radius and re.search(r"\.(jpe?g|png)$", title, re.I):
            out.append((d, title, commons_file(title)))
    return sorted(out)


def lonlat(x, z):
    y, n = (x + R.ORIGIN_E - 2600000.0) / 1e6, (R.ORIGIN_N - z - 1200000.0) / 1e6
    lon = 2.6779094 + 4.728982 * y + 0.791484 * y * n + 0.1306 * y * n * n - 0.0436 * y ** 3
    lat = 16.9023892 + 3.238272 * n - 0.270978 * y * y - 0.002528 * n * n - 0.0447 * y * y * n - 0.0140 * n ** 3
    return lon * 100 / 36, lat * 100 / 36


def ground_photos(s, kind):
    """[(caption, file)] of photos taken from the ground: the town's POI list, then Wikimedia Commons near the spot."""
    got = []
    for pid, d in s["hint"].get("poi", {}).items():
        for i, u in enumerate(dict.fromkeys(d["photos"])):
            if u:
                p = fetch(u, os.path.join(DIR, "ground", f"{safe(pid)}_{i}.jpg"))
                got.append((f"town POI list: {(d['name'] or '')[:70]}", p))
    if kind == "fountains":
        near = commons_near(s["x"], s["z"])
        near = [c for c in near if FOUNTAIN_WORDS.search(c[1])] + [c for c in near if not FOUNTAIN_WORDS.search(c[1]) and c[0] < 18][:4]
        for d, title, url in near[:10]:
            p = os.path.join(DIR, "ground", safe(title)[:90] + ".jpg")
            if not FOUNTAIN_WORDS.search(title) and not os.path.exists(p):
                continue  # (Wikimedia wants few downloads: only pictures that name a fountain)
            p = fetch(url, p)
            got.append((f"Commons, camera or object {d:.0f} m away: {title[5:80]}", p))
    return [(c, p) for c, p in got if p]


def ground_sheet(s, photos, folder):
    if not photos:
        return []
    ps = []
    for i, (cap, path) in enumerate(photos[:9]):
        try:
            im = Image.open(path).convert("RGB")
        except Exception:
            continue
        im.thumbnail((490, 420))
        p = Image.new("RGB", (500, 450), "white")
        p.paste(im, (5, 25))
        ImageDraw.Draw(p).text((4, 5), f"[{i + 1}] {cap}", fill="black", font=SMALL)
        ps.append(p)
    f = stack(ps, 3, os.path.join(DIR, folder, safe(s["id"]) + "_g.jpg"))
    return [f] if f else []


# ---------- what the game draws, beside the photos ----------
def shots(todo, kind):
    """List for review_shots.mjs: every spot from straight above, turned like its sheet."""
    out = []
    for s in todo:
        if kind == "sports":
            cx, cz, L, W, yaw = min_rect(s["poly"])
            half = max(L, W) / 2 + (4 if L < 60 else 7)
        else:
            cx, cz, yaw, half = s["x"], s["z"], 0.0, 16.0 if kind == "playgrounds" else 6.0
            if kind == "fountains" and s["poly"] is not None:
                half = max(half, max(max(abs(p[0] - cx), abs(p[1] - cz)) for p in s["poly"].exterior.coords) + 3)
        out.append({"name": safe(s["id"]), "x": round(cx, 2), "z": round(cz, 2), "yaw": round(yaw, 5), "half": round(half, 2)})
        if kind != "sports":
            d = half * 1.5
            out.append({"name": safe(s["id"]) + "_side", "x": round(cx, 2), "z": round(cz, 2), "from": [d * 0.5, d * 0.55, d]})
    path = os.path.join(DIR, f"shots_{kind}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f)
    print(f"[review] {len(out)} views: node data_pipeline/review_shots.mjs {path} {os.path.join(DIR, 'shots', kind)}")


def compare(s, kind):
    """<id>_c.jpg: the game (top) over the photos, same crop and scale."""
    shot = os.path.join(DIR, "shots", kind, safe(s["id"]) + ".jpg")
    if not os.path.exists(shot):
        return []
    game = Image.open(shot).convert("RGB")
    names = list(FLIGHTS)
    if kind == "sports":
        cx, cz, L, W, yaw = min_rect(s["poly"])
        m = 4 if L < 60 else 7
        hu, hv, half = L / 2 + m, W / 2 + m, math.hypot(L / 2 + m, W / 2 + m) + 1
        w = 980 if L < 60 else 1400
        flat = [panel(game, max(hu, hv), 0.0, hu, hv, w if L >= 60 else 740, "THE GAME")]
        pics = [(n, opened(aerial(s["id"], n, cx, cz, half, int(min(1700, 2 * half / 0.05))))) for n in names]
        pics = [panel(im, half, yaw, hu, hv, w if L >= 60 else 740, "PHOTO " + n) for n, im in pics if im][:1 if L >= 60 else 3]
        f = stack(flat + pics, 1 if L >= 60 else 2, os.path.join(DIR, kind, safe(s["id"]) + "_c.jpg"))
        return [f]
    half = next(q["half"] for q in json.load(open(os.path.join(DIR, f"shots_{kind}.json"))) if q["name"] == safe(s["id"]))
    top = panel(game, half, 0.0, half, half, 500, "THE GAME from above", (), "n")
    side = Image.open(shot.replace(".jpg", "_side.jpg")).convert("RGB").resize((500, 500))
    ImageDraw.Draw(side).text((6, 4), "THE GAME from the south", fill="black", font=FONT)
    old = Image.open(os.path.join(DIR, kind, safe(s["id"]) + "_1.jpg"))
    row = stack([top, side], 2, os.path.join(DIR, kind, "tmp_" + safe(s["id"]) + ".jpg"))
    a = Image.open(os.path.join(DIR, kind, row))
    out = Image.new("RGB", (max(a.size[0], old.size[0]), a.size[1] + old.size[1]), "white")
    out.paste(a, (0, 0))
    out.paste(old, (0, a.size[1]))
    a.close()
    os.remove(os.path.join(DIR, kind, row))
    f = safe(s["id"]) + "_c.jpg"
    out.save(os.path.join(DIR, kind, f), quality=88)
    return [f]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", action="store_true", help="only write the list of views for review_shots.mjs")
    ap.add_argument("--compare", action="store_true", help="only make the <id>_c.jpg sheets: the game over the photos")
    ap.add_argument("--kind", required=True, choices=["sports", "fountains", "playgrounds"])
    ap.add_argument("--only", default="")
    ap.add_argument("--workers", type=int, default=8)
    a = ap.parse_args()
    for d in ("aerial", "ground", "commons", a.kind):
        os.makedirs(os.path.join(DIR, d), exist_ok=True)
    spots = {"sports": S.sports_spots, "fountains": S.fountain_spots, "playgrounds": S.playground_spots}[a.kind]()
    only = {o for o in a.only.split(",") if o}
    todo = [s for s in spots if s["id"] in only] if only else [s for s in spots if a.kind != "playgrounds" or s["hint"].get("register")]
    t0 = time.time()
    if a.shots:
        return shots(todo, a.kind)
    if a.compare:
        with ThreadPoolExecutor(a.workers) as ex:
            n = sum(len(f) for f in ex.map(lambda s: compare(s, a.kind), todo))
        return print(f"[review] {n} sheets with the game over the photos, {time.time() - t0:.0f} s")
    if a.kind == "fountains":
        PHOTOS.update(commons_photos(spots))

    def work(s):
        try:
            sheets = sports_sheet(s) if a.kind == "sports" else point_sheet(s, a.kind, 6.0 if a.kind == "fountains" else 16.0)
            photos = ground_photos(s, a.kind)
            return s, sheets + ground_sheet(s, photos, a.kind), [os.path.basename(p) for _, p in photos]
        except Exception as e:
            print(f"[review] {s['id']}: {type(e).__name__} {e}")
            return s, [], []

    rows = []
    with ThreadPoolExecutor(a.workers) as ex:
        for i, (s, sheets, photos) in enumerate(ex.map(work, todo)):
            rows.append({"id": s["id"], "alias": s["alias"], "x": round(s["x"], 1), "z": round(s["z"], 1), "size": s.get("size"),
                         "kind": s.get("kind"), "outline": s.get("polySource"), "hint": s["hint"], "sheets": sheets, "photos": photos})
            if (i + 1) % 25 == 0:
                print(f"[review] {a.kind} {i + 1}/{len(todo)}  {time.time() - t0:.0f} s", flush=True)
    if not only:
        with open(os.path.join(DIR, f"spots_{a.kind}.json"), "w", encoding="utf-8") as f:
            json.dump(rows, f, ensure_ascii=False, indent=1)
    bad = [r["id"] for r in rows if not r["sheets"]]
    print(f"[review] {a.kind}: {len(rows)} spots, {sum(len(r['sheets']) for r in rows)} sheets, {len(bad)} without a sheet {bad[:10]}, {time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
