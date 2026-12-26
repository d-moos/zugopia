"""
Runs the whole offline pipeline of one map in dependency order: the core world build, then every script
that reads its outputs (swissTLM3D plug-in layers, place names, lake depth, the HUD map), the collider check
and, when it exists, write_maps_index.py.

    python data_pipeline\\rebuild_all.py                    # everything (Zug)
    python data_pipeline\\rebuild_all.py --layers           # skip the core build, rerun only what depends on it
    python data_pipeline\\rebuild_all.py --region seengen   # another map from regions.json (or ZUGOPIA_REGION)

region.py takes --region off the command line and exports ZUGOPIA_REGION, so every child script builds the
same map; ZUGOPIA_OUT (a scratch output folder) is inherited the same way.
"""
import os
import subprocess
import sys
import time

import region as R  # the map being built: --region, see region.py

HERE = os.path.dirname(os.path.abspath(__file__))

CORE = ["build_v4_zug.py"]
# Order matters: names reads the area caches; the map bake draws the boundary from names.json.
DEPENDENTS = [
    "tlm_layers/bake_fountains.py",          # these two before every bake that keeps clear of fountains and playgrounds
    "tlm_layers/bake_playgrounds.py",
    "tlm_layers/build_tlm_perrons.py",       # needs manifest.railTracks + stationCanopies
    "tlm_layers/build_tlm_hafenstege.py",    # needs av_structures.bin
    "tlm_layers/build_tlm_haltestellen.py",  # needs manifest.transitStops
    "tlm_layers/tlm_areas.py",               # these four need chunks, splat, heightmap, manifest
    "tlm_layers/tlm_sports.py",
    "tlm_layers/tlm_water.py",
    "tlm_layers/tlm_objects.py",
    "tlm_layers/build_names.py",             # needs terrain_height_4m.bin
    "tlm_layers/bake_lake_bathymetry.py",    # needs terrain_height_4m.bin
    "tlm_layers/bake_ground_detail.py",      # needs the t_*.png splat maps
    "tlm_layers/bake_fields.py",             # adds the field codes to the t_*.png alpha; needs chunks (buildings)
    "tlm_layers/bake_hedges.py",             # needs chunks (buildings, trees), splat, manifest
    "tlm_layers/bake_cafes.py",              # needs the d_*.png carriageway distance from the bake above
    "bake_ui_map.py",
    "verify_colliders.py",
]
MAPS_INDEX = "write_maps_index.py"  # the list of maps the game offers: rewritten last, once this map is built


def main():
    # a step's last line may hold characters the console code page lacks (place names): never fail on printing
    sys.stdout.reconfigure(errors="replace")
    scripts = DEPENDENTS if "--layers" in sys.argv else CORE + DEPENDENTS
    if os.path.exists(os.path.join(HERE, MAPS_INDEX)):
        scripts = scripts + [MAPS_INDEX]
    print(f"[rebuild] map '{R.ID}' ({R.TITLE}) -> {R.OUT_DIR}")
    failed = []
    for rel in scripts:
        t0 = time.time()
        res = subprocess.run([sys.executable, os.path.join(HERE, *rel.split("/"))], cwd=os.path.dirname(HERE),
                             capture_output=True, text=True, encoding="utf-8", errors="replace")
        tail = (res.stdout or "").strip().splitlines()[-1:] or [""]
        status = "ok" if res.returncode == 0 else f"FAILED ({res.returncode})"
        print(f"[{status:>10}] {rel:42s} {time.time() - t0:5.1f} s  {tail[0][:110]}")
        if res.returncode != 0:
            failed.append(rel)
            print((res.stderr or "")[-1500:])
    if failed:
        raise SystemExit(f"failed: {', '.join(failed)}")


if __name__ == "__main__":
    main()
