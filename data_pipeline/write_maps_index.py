#!/usr/bin/env python3
"""
Writes app/src/maps.json: the maps the game can switch between (HUD, top left).

One entry per region in regions.json whose data has been built (app/public/data/<out>/world_manifest.json
exists). Everything the app needs to know about a map before it has loaded any of its data is here:
where its files are, its size, where a new game starts, and its landmarks.

Landmarks of a map = the hand-written 'landmarks' of regions.json, then the heroes of heroes.json that
have a 'landmark' entry (position and arrival point worked out by build_v4_zug.py from the building),
then its train stations and ship landings (on a map without hand-written landmarks, or with
'stopLandmarks': true in regions.json).

    python write_maps_index.py        (rebuild_all.py runs it after every build)
"""
import json
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
APP_DATA = os.path.join(HERE, "..", "app", "public", "data")
OUT_JSON = os.path.join(HERE, "..", "app", "src", "maps.json")
CHUNK = 500.0
# Stations / landings closer than this to an earlier landmark are left out
STOP_LANDMARK_GAP = 220.0


def slug(name):
    out = "".join(c.lower() if c.isalnum() else "_" for c in name)
    while "__" in out:
        out = out.replace("__", "_")
    return out.strip("_")


def stop_landmarks(manifest, taken):
    """Train stations and ship landings as landmarks (the arrival point is the stop itself)."""
    out = []
    for mode, kind, what in (("train", "station", "Railway station"), ("funicular", "station", "Funicular station"), ("ship", "lake", "Ship landing")):
        for s in manifest.get("transitStops", []):
            if s["mode"] != mode:
                continue
            if any(math.hypot(s["x"] - l["x"], s["z"] - l["z"]) < STOP_LANDMARK_GAP for l in taken + out):
                continue
            name = s["name"] if mode == "ship" else f"{s['name']} Bahnhof"
            out.append({"id": f"{mode}_{slug(s['name'])}", "name": name, "short": s["name"], "blurb": f"{what} ({s.get('op') or 'SBB'}).",
                        "x": round(s["x"], 1), "z": round(s["z"], 1), "travel": {"x": round(s["x"], 1), "z": round(s["z"], 1)}, "kind": kind})
    return out


def map_entry(rid, cfg, hero_order):
    path = os.path.join(APP_DATA, cfg["out"], "world_manifest.json")
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        manifest = json.load(f)
    meta = manifest["meta"]
    heroes = sorted(manifest.get("heroes") or [], key=lambda h: hero_order.get(h["egid"], 1e9))

    landmarks = [dict(l) for l in cfg.get("landmarks", [])]
    landmarks += [h["landmark"] for h in heroes if h.get("landmark")]
    if cfg.get("stopLandmarks", not cfg.get("landmarks")):
        landmarks += stop_landmarks(manifest, landmarks)

    spawn = cfg.get("spawn")
    spawn_yaw = None
    if isinstance(spawn, str):
        hero = next((h for h in heroes if h["egid"] == spawn), None)
        spawn = None
        if hero and hero.get("landmark", {}).get("travel"):
            lm = hero["landmark"]
            spawn = [lm["travel"]["x"], lm["travel"]["z"]]
            # the camera starts behind the player, looking at the building (its offset is sin / cos of the yaw)
            if math.hypot(spawn[0] - lm["x"], spawn[1] - lm["z"]) > 1.0:
                spawn_yaw = round(math.atan2(spawn[0] - lm["x"], spawn[1] - lm["z"]), 2)
        else:
            print(f"[maps] {rid}: spawn hero {cfg['spawn']} has no arrival point, falling back")
    if spawn is None:
        first = next((l for l in landmarks if l.get("travel")), None)
        if first:
            spawn = [first["travel"]["x"], first["travel"]["z"]]
        else:
            stops = manifest.get("transitStops") or [{"x": 0.0, "z": 0.0}]
            spawn = [stops[0]["x"], stops[0]["z"]]
    if not landmarks:
        landmarks = [{"id": rid, "name": cfg["label"], "short": cfg["label"], "blurb": cfg.get("title", ""),
                      "x": spawn[0], "z": spawn[1], "travel": {"x": spawn[0], "z": spawn[1]}, "kind": "town"}]

    entry = {
        "id": rid,
        "label": cfg["label"],
        "title": cfg.get("title", cfg["label"]),
        "dir": cfg["out"],
        "bounds": meta["bounds"],
        "spawn": [round(float(spawn[0]), 1), round(float(spawn[1]), 1)],
        "lake": meta.get("lake"),
        "mountainY": meta.get("mountainY"),
        "story": bool(cfg.get("story")),
        "attribution": cfg.get("attribution", ""),
        "landmarks": landmarks,
    }
    if spawn_yaw is not None:
        entry["spawnYaw"] = spawn_yaw
    ui_map = os.path.join(APP_DATA, cfg["out"], "ui_map.json")
    if os.path.exists(ui_map):
        with open(ui_map, encoding="utf-8") as f:
            mpp = json.load(f).get("metersPerPixel", 2.5)
        if mpp != 2.5:
            entry["mapMpp"] = mpp
    for key in ("homeMuni", "pavilion", "ambience"):
        if key in cfg:
            entry[key] = cfg[key]
    return entry


def main():
    with open(os.path.join(HERE, "regions.json"), encoding="utf-8") as f:
        regions = json.load(f)["regions"]
    hero_order = {}
    hero_path = os.path.join(HERE, "heroes.json")
    if os.path.exists(hero_path):
        with open(hero_path, encoding="utf-8") as f:
            hero_order = {str(k): i for i, k in enumerate(json.load(f).get("heroes") or {})}
    maps = []
    # the map with the story is the app's first (default) map
    for rid, cfg in sorted(regions.items(), key=lambda kv: not kv[1].get("story")):
        if cfg.get("hidden"):
            print(f"[maps] {rid}: hidden, left out")
            continue
        entry = map_entry(rid, cfg, hero_order)
        if entry is None:
            print(f"[maps] {rid}: not built yet (no app/public/data/{cfg['out']}/world_manifest.json), left out")
            continue
        maps.append(entry)
        print(f"[maps] {rid}: {entry['title']} | spawn {entry['spawn']} | {len(entry['landmarks'])} landmarks: "
              + ", ".join(l["short"] for l in entry["landmarks"]))
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump({"_doc": "Written by data_pipeline/write_maps_index.py from regions.json, heroes.json and each map's manifest. Do not edit.",
                   "maps": maps}, f, ensure_ascii=False, indent=1)
    print(f"[maps] wrote {os.path.normpath(OUT_JSON)} ({len(maps)} maps)")


if __name__ == "__main__":
    main()
