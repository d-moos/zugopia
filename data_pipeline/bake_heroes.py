#!/usr/bin/env python3
"""
Works out manifest.heroes again without the core build (seconds instead of minutes): run it after a change
to heroes.json or to the hero placement code (hero_extras.py, hero_record() in build_v4_zug.py).

    python data_pipeline\\bake_heroes.py [--region <id>]     then: python data_pipeline\\write_maps_index.py

It cuts the hero buildings out of the cached CityGML sheets and sends only those through the core build's own
parse_citygml_chunks() with the finished heightmap, so the result is what a full build would write. Nothing
but the 'heroes' entry of world_manifest.json changes: the buildings themselves (chunks/b_*.bin) stay as they are.
"""
import glob
import json
import mmap
import os
import pickle
import re
import sys
import tempfile
import time

import numpy as np

import region as R
import build_v4_zug as B
import openings as OP

ROOT_TAG = re.compile(rb"<core:CityModel[^>]*>")


def cut_buildings(path, keys):
    """The top-level <bldg:Building> elements of one sheet that carry one of the keys (EGID value or gml:id):
    (opening tag of the file, [(key, element)])."""
    out = {}
    with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as mm:
        head = ROOT_TAG.search(mm[:8192]).group(0)
        if not keys:
            return head, []
        pat = rb"(?:\"EGID\">\s*<gen:value>|<bldg:Building gml:id=\")(" + b"|".join(re.escape(k.encode()) for k in keys) + rb")[<\"]"
        for m in re.finditer(pat, mm):
            a = mm.rfind(b"<bldg:Building ", 0, m.start() + 16)
            b = mm.find(b"</bldg:Building>", m.start())
            if a >= 0 and b >= 0:
                out[(a, b + 16)] = m.group(1).decode()
        return head, [(key, mm[a:b]) for (a, b), key in sorted(out.items())]


def hero_buildings(gml_files, keys):
    """{sheet name: file content with only the hero buildings}. Reading 2 GB of sheets takes longer than all the
    rest, so the elements found are kept in the temp folder: only new keys (or new sheets) are searched for."""
    cache_path = os.path.join(tempfile.gettempdir(), f"zugopia_hero_buildings_{R.ID}.pickle")
    stamp = [(os.path.basename(p), os.path.getsize(p), int(os.path.getmtime(p))) for p in gml_files]
    cache = {"stamp": stamp, "searched": set(), "found": []}
    if os.path.exists(cache_path):
        try:
            with open(cache_path, "rb") as f:
                old = pickle.load(f)
            cache = old if old["stamp"] == stamp else cache
        except (OSError, EOFError, KeyError, pickle.UnpicklingError):
            pass
    new = [k for k in keys if k not in cache["searched"]]
    if new:
        for path in gml_files:
            head, blds = cut_buildings(path, new)
            cache["found"] += [(os.path.basename(path), head, key, xml) for key, xml in blds]
        cache["searched"] |= set(new)
        with open(cache_path, "wb") as f:
            pickle.dump(cache, f)
    sheets = {}
    for name, head, key, xml in cache["found"]:
        if key in keys:
            sheets.setdefault(name, (head, []))[1].append(xml)
    return {name: b'<?xml version="1.0" encoding="UTF-8"?>\n' + head
            + b"".join(b"<core:cityObjectMember>" + x + b"</core:cityObjectMember>" for x in xmls) + b"</core:CityModel>" for name, (head, xmls) in sheets.items()}


def main():
    t0 = time.time()
    manifest_path = os.path.join(R.OUT_DIR, "world_manifest.json")
    with open(manifest_path, encoding="utf-8") as f:
        manifest = json.load(f)
    hm = manifest["meta"]["heightmap"]
    rel = np.fromfile(os.path.join(R.OUT_DIR, "terrain_height_4m.bin"), dtype=np.uint16).reshape(hm["rows"], hm["cols"]) / hm["scale"] + hm["offset"]
    sample_h = B.make_sampler(rel, hm["cols"], hm["rows"], hm["step"])
    lake_level = R.lake_level()
    R.set_lake_level(lake_level)
    keys = sorted(B.load_hero_defs())
    if not keys:
        print(f"[heroes] no heroes on map '{R.ID}'")
        return

    gml_files = sorted(glob.glob(os.path.join(B.RAW_DIR, "citygml", "*.gml")))
    if not gml_files:
        raise SystemExit(f"[heroes] no CityGML sheets in {B.RAW_DIR}: set ZUGOPIA_RAW to the raw folder (a git worktree has none)")
    with tempfile.TemporaryDirectory() as tmp:
        os.makedirs(os.path.join(tmp, "citygml"))
        for name, content in hero_buildings(gml_files, keys).items():
            with open(os.path.join(tmp, "citygml", name), "wb") as f:
                f.write(content)
        print(f"[heroes] {len(keys)} hero keys cut out of the CityGML sheets in {time.time() - t0:.1f} s")
        # The core build's own code, but it sees only these buildings and writes its chunk files to the scratch folder
        B.CHUNK_DIR = tmp
        B.CITYGML_DIR = os.path.join(tmp, "citygml")
        roads = B.load_tlm_roads(lake_level)
        streets = [r["pts"] for r in roads or [] if r["level"] == "surface" and not r["foot"] and r["w"] >= 4.0]
        trees = {(cx, cz): [] for cx in R.CX_RANGE for cz in R.CZ_RANGE}
        # (the neighbours, for what stands in front of the walls, come from the chunk files of the last full build)
        heroes = B.parse_citygml_chunks(lake_level, sample_h, trees, no_post_lines=[t["pts"] for t in manifest["railTracks"]], street_lines=streets,
                                        mesh_h=B.make_mesh_sampler(sample_h, manifest["tunnelPortals"]), drawn=OP.Drawn.from_files(R.CHUNK_DIR))[4]

    if not heroes:
        raise SystemExit("[heroes] none of the hero buildings was found: the manifest is left as it is")
    old = {h["egid"]: h for h in manifest.get("heroes") or []}
    order = {egid: i for i, egid in enumerate(old)}
    heroes.sort(key=lambda h: order.get(h["egid"], len(order)))     # (the full build's order: the cut-out sheets may have another)
    changed = [h["name"] for h in heroes if json.dumps(old.get(h["egid"]), sort_keys=True) != json.dumps(h, sort_keys=True)]
    manifest["heroes"] = heroes
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, separators=(",", ":"))
    print(f"[heroes] wrote {len(heroes)} heroes to {os.path.normpath(manifest_path)} in {time.time() - t0:.1f} s; new or changed: {', '.join(changed) or 'none'}")


if __name__ == "__main__":
    sys.stdout.reconfigure(errors="replace")
    main()
