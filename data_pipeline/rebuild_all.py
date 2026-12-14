"""
Runs the whole offline pipeline in dependency order: the core world build, then every script that
reads its outputs (swissTLM3D plug-in layers, place names, lake depth, the HUD map) and the collider check.

    python data_pipeline\\rebuild_all.py            # everything
    python data_pipeline\\rebuild_all.py --layers   # skip the core build, rerun only what depends on it
"""
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))

CORE = ["build_v4_zug.py"]
# Order matters: names reads the area caches; the map bake draws the boundary from names.json.
DEPENDENTS = [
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
    "bake_ui_map.py",
    "verify_colliders.py",
]


def main():
    scripts = DEPENDENTS if "--layers" in sys.argv else CORE + DEPENDENTS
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
