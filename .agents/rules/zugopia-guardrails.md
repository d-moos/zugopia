---
trigger: always_on
description: Core architecture, visual style, performance budget, and Windows workflow guardrails for Zugopia.
---

# Zugopia Workspace Guardrails

1. **Active Pipeline & Paths:**
   - Only modify the active v4 pipeline (`data_pipeline/build_v4_zug.py`, `data_pipeline/build_av_structures.py`) and active Three.js runtime (`app/src/main.ts`, `app/src/v3/*`, `app/src/postfx/dioramaComposer.ts`, `app/src/pbrTextures.ts`). Ignore `data_pipeline/_legacy/`.
   - Always use `npm.cmd` (never `npm`) on Windows PowerShell.
   - Coordinate origin is fixed at LV95 `ORIGIN_E = 2682000.0`, `ORIGIN_N = 1224000.0`, `LAKE_LEVEL = 413.72 m` (`x = E - ORIGIN_E`, `z = -(N - ORIGIN_N)`).

2. **Visual Craft (*Link's Awakening* / *Pokopia*):**
   - Ground every new world feature in real Swiss Open Government Data (`swisstopo`, `Amtliche Vermessung`, `BFS GWR`, `BAV ÖV`, `BABS KGS`, `Stadt Zug`) rather than random procedural scatter.
   - Keep 3D grass tufts strictly masked to cadastral grass (`ChunkManager.isGrassAt`). Never allow grass to sprout on roads, cobblestones, or plazas.
   - Keep Swiss OGD attribution visible in the bottom-right HUD.

3. **Performance & Verification Discipline:**
   - Default `⚡ Balanced` quality preset must remain **≥ 60 FPS** with **0 console/WebGL/network errors**.
   - Use `MeshStandardMaterial` (not `MeshPhysicalMaterial`) for bulk chunk geometry/foliage, always call `computeBoundingSphere()` on `InstancedMesh`es, and batch static landmark sub-meshes by material.
   - Keep `N8AOPass.configuration.gammaCorrection = false` in `dioramaComposer.ts`.
   - Always run `npm.cmd run build` after TypeScript edits and verify visual changes in the live browser across affected viewpoints without breaking Walk (`WASD`), Bike (`C`), Boat (`X`), or Helicopter (`V`) controls.
