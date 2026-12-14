# AGENTS.md — Zugopia Technical Context & Architecture Guide

This file provides persistent technical context so any new agent session can immediately inspect, fix, or extend **Zugopia** without rediscovering the architecture, coordinate system, or data pipeline.

---

## 1. Vision & Visual Direction

- **Target Style:** Cozy, sunlit miniature toy diorama inspired by ***The Legend of Zelda: Link's Awakening* (Switch)** and ***Pokémon Pokopia*** — soft glossy/ceramic roof highlights, tactile paired PBR normals, lush low-poly Vertex-AO foliage, depth-based turquoise shoreline foam, warm Tilt-Shift bokeh, and living miniature transit.
- **World Scope (`v4`):** **3.0 km × 4.5 km** (`13.5 km²`) covering **Full City of Zug + Lake Zug waterfront + Oberwil + Schönegg + Top of Zugerberg** (`413.72 m` Lake Zug → `1,038.1 m` Zugerberg summit). Baar was intentionally dropped in v4 to maximize density and 60+ FPS performance.
- **Tech Stack:** Three.js + TypeScript + Vite (`app/`) and Python 3 (`data_pipeline/`, using `numpy`, `scipy`, `PIL`, `shapely`, `mapbox_vector_tile`, `requests`).

---

## 2. Coordinate System & Key Landmarks (`v4`)

All world geometry uses a right-handed Three.js local meter grid derived from **Swiss LV95 (`EPSG:2056`)**:

- **Origin:** `ORIGIN_E = 2682000.0`, `ORIGIN_N = 1224000.0`, `LAKE_LEVEL = 413.72 m` a.s.l.
- **Transform:**
  - `x = E - 2682000.0` (East = `+X`, West / Lake Zug = `-X`)
  - `z = -(N - 1224000.0)` (South = `+Z`, North = `-Z`)
  - `y = elev_masl - 413.72` (Lake Zug water surface sits at `y = 0.24 m`)
- **Bounds:** `x ∈ [-1500, +1500]`, `z ∈ [-2000, +2500]`
- **Chunk Grid:** `500 m × 500 m` chunks (`cx ∈ [-3..+2]`, `cz ∈ [-4..+4]`, 49 active land chunks).

### Verified Landmark Coordinates `(x, z)`
| Landmark | Local `(x, z)` | Notes |
| :--- | :--- | :--- |
| **Seepromenade / Landsgemeindeplatz** | `(-496, -592)` | Default spawn; continuous ribbon stone seawall, surveyed wooden piers, *MS Zug* lake steamer |
| **Zytturm & Altstadt (Kolinplatz)** | `(-380, -465)` | Hero clocktower (`manifest.zytturm`); teleport at `(-392, -447)` with smooth `landmarkLift` |
| **Zug Bahnhof & Metalli** | `(-354, -1324)` | Open-frame glass-and-steel station hall (`EGID 190204092`), SBB tracks, Bahnhofstrasse underpass portal |
| **Burg Zug & St. Oswald** | `(-257, -358)` | Hero half-timbered keep (`EGID 322322`) inside surveyed `Mauer gross` Ringmauer; St. Oswald at `(-318, -366)` |
| **Schönegg (ZBB Talstation)** | `(88, 1184)` | `559 m` a.s.l.; Zugerbergbahn funicular lower station, alpine chalets, *Wanderweg* signposts |
| **Zugerberg Top (Bergstation)** | `(1008, 1938)` | `923–1038 m` a.s.l.; alpine conifers, organic *Wanderweg* gravel trail, yellow Swiss signposts |

---

## 3. Active Files & Runtime Data Formats

> **Note:** Active frontend modules live under `app/src/v3/` (folder name kept from v3) and load v4 runtime assets from `app/public/data/v4/`. Old v1–v3 Python scripts are archived in `data_pipeline/_legacy/` and should not be used.

### Runtime Assets (`app/public/data/v4/`)
- **`terrain_height_4m.bin`** (`1.65 MB`): `751 × 1126` `Uint16` grid (`4 m` spacing, `offset = -10.0`, `scale = 50.0` → 2 cm vertical precision). Clamped to water level (`<= 0.0 m`) inside the surveyed `swissTLM3D` Zugersee outline (`clamp_lake_dem_to_survey`, `ZUGOPIA_NO_TLM_LAKE=1` skips) so shoreline median error is `0.0 m`, then smoothly **carved along all ~100 stitched SBB & funicular rail corridors** (`~13,090` cells, then `~2,630` road cells and `~23,230` stream-bed cells; counts vary by a few between runs; vector-tile lines are clipped to the world box by segment, not by vertex, so long straight segments crossing the edge keep their inside part) so tracks never clip underground; the ground under rail bridge spans is left uncarved.
- **`av_structures.bin`** (`3.47 MB`): Packed `5×Uint32` header + `Float32` triangle buffers for surveyed `Amtliche Vermessung` `ms:SOSF` structures (`1,782` retaining walls, `562` 3D stepped staircases, `38` Lake Zug wooden piers + `550` mooring posts, `43` footbridges; about 76 more outlines are left to the drawn road/foot/rail bridge decks). Partitioned into a 3×3 frustum-culled sector grid in `worldProps.ts`.
- **`chunks/t_{cx}_{cz}.png`** (`512 × 512`, `~0.97 m/px`): RGB cadastral surface splat per 500 m chunk (`R = road/rail`, `G = grass/meadow`, `B = paved/plaza/Wanderweg`, `1 - R - G - B = forest/steep`). Also sampled into a `64 × 64` `grassMask` in `ChunkManager.isGrassAt(x, z)` so 3D grass tufts never sprout on paving.
- **`chunks/d_{cx}_{cz}.png`** (`512 × 512` RGBA) + **`tlm/roadmarks.json`**: ground detail baked by `python data_pipeline\tlm_layers\bake_ground_detail.py` (~15 s, needs only raw AV/TLM/GWR and the `t_*.png`). `R` = signed distance to the carriageway edge (`(R-128)/32` m; AV `Strasse_Weg` polygons a paved swissTLM3D vehicle road runs along), `G` = gravel way, `B` = ballast, `A` = `128` open country / `178` built-up / `228` old town (GWR building density and pre-1919 share, so no hand-drawn old-town box). `roadmarks.json` holds centre-line dashes on 6 m+ roads, drawn by `layers/roadMarkings.layer.ts`.
- **`chunks/b_{cx}_{cz}.bin`**: Packed `21×Uint32` header + `Float32` buffers per 500 m chunk: 6 roof material buckets, 8 GWR-driven wall material buckets, ground-level foundation plinths, gable-safe windows, doors, trees (`Baumkataster` + `AV` forests + `Wytweide` spruce clusters + swissTLM3D single trees), and building colliders. The extra single trees (`+5,785`) come from `tlm_layers/extra_trees.add_extra_trees()`, called right after `collect_trees()`: sized from the swissSURFACE3D canopy model (`crown_for_height`), deduplicated within 3 m against the existing trees, dropped on roads/rails/water/buildings, capped per chunk at max(300, existing). `ZUGOPIA_NO_TLM_TREES=1` skips them; counts: `python data_pipeline\tlm_layers\report_extra_trees.py`. **Colliders are exact footprint polygons, not boxes:** each record is 6 floats (`AABB cx, cz, halfX, halfZ, edgeOffset, edgeCount`) pointing into a trailing edge buffer (`x1, z1, x2, z2` per edge, exterior + courtyard holes; float count in header slot 20). Footprints come from the drawn **wall lines** (roofs overhang by 0.3–1.3 m eaves; roof outline is only the fallback) and are written into every chunk they touch, so `ChunkManager.hitsBuilding(x, z, radius)` only needs the chunk under the point. Surveyed thin `Mauer` walls from `build_av_structures.py` are stored in the same buffers with a **negative `edgeCount`** (low wall: blocks walking, cleared mid-hop; staircases/footbridges are cut out, broad terraces > 2.5 m mean width are left walkable). Tree trunks are not in the file: `ChunkManager` derives `treeColliders` (`x, z, 0.44·trunk width`, at most `MAX_TRUNK_RADIUS`) from the tree buffer at load. The player uses `hitsSolid` / `pushOutOfSolid` (buildings + walls + trunks); `hitsBuilding` is buildings + walls only. Check with `python data_pipeline\verify_colliders.py` after pipeline changes.
- **Tree variety (`app/src/v3/foliage.ts`):** a tree record is 5 floats (`x, y, z, crown, code`). `code` is the species / habitat (`TREE CODES` in `tlm_layers/extra_trees.py`): Baumkataster genus via `species_code()` (no surveyed crown -> size from the canopy model), woods via `forest_code()` (conifer share rises with height, in ~80 m patches). `buildChunkTrees()` turns code, ground height and a position hash into one of the `LOOKS` (seven instanced crown shapes, one trunk, per-instance shade, width, height and bark; unknown streets/parks get a mix, lakeside willows, sub-alpine spruce/fir/larch stands). New species = a row in `GENUS_CODES` or `LOOKS`, never a place. Keep each shape at `BROAD_HEIGHT` / `CONIFER_HEIGHT`, or `crown_for_height` sizes measured trees wrongly.
- **Roofs without walls (`AvRoofContext` in `build_v4_zug.py`):** swissBUILDINGS3D 3.0 models everything seen from the air as `RoofSurface` and extrudes wall bottoms 2–7 m into foundation skirts/basements (so `parse_citygml_chunks` filters on `max_elev - lake_level < 0.5`, exporting `3,400` walled buildings + `54` open roofs), checking flat roof levels against the cached AV polygons. Parts outside the `ms:LCSF Gebaeude` footprint (+1 m) that lie on an `ms:SOSF unterirdisches_Gebaeude` and within 2.5 m of the ground are **underground lids**: drawn as a solid deck (top in roof bucket 3, retaining skirt in the plinth buffer, collider only where > 1 m proud of the terrain) or dropped when flush. Parts on an `ms:SOSF Unterstand`, and wall-less `Offenes Gebaeude` / `Flugdach` objects (including pitched/arched canopies whose ridge clears ≥ 2.8 m while eaves dip lower), keep their real roof shape and get square posts in the plinth buffer (never inside a 3.4 m rail corridor). Only the Bahnhof hall still goes to `manifest.stationCanopies`. Surfaces are read from **all descendants** of a `Building` (6 buildings keep theirs in `BuildingPart`). `Im Bau` objects are bare shells without windows. Roof material is an area-weighted vote over all roof faces.
- **`world_manifest.json`** (`~375 KB`): Metadata, chunk index, hero monuments (`zytturm`, `burgZug`, `stOswald`), `stationCanopies`, `roadBridges`, `tunnelPortals`, `transitStops` (77 BAV stops with 22 `TLM_HALTESTELLE` >15 m position corrections & recomputed yaws applied via `apply_tlm_stop_corrections`, `ZUGOPIA_NO_TLM_STOPS=1` skips), `railTracks`, `sbbTrainPath`, `zbbFunicularPath`, `busRoutes`, `shipRoute`, `rivers` (176 open swissTLM3D stream runs) with parallel `riverWidths` / `riverNames`, `streamBankWalls`, and `props` (fountains, benches, playgrounds, cafés, POIs, streetlamps, `trailSigns`, `alpineFences`, `crosswalks`).
- **`tlm/*` plug-in layers (swissTLM3D & co.):** small assets baked by `data_pipeline/tlm_layers/*.py` (offline, read-only against chunks, heightmap and manifest) and drawn by `app/src/v3/layers/*.layer.ts`. Any `*.layer.ts` there is auto-loaded by `layers/index.ts` (`import.meta.glob`; export a `WorldLayer {name, install(ctx), update?}`), so a new layer needs no edit to `main.ts`.
  - `perrons.json` (surveyed SBB platforms, shelters, name boards; replaces the old generic platforms in `transit.ts`), `hafenstege.json` (4 harbour jetties the AV piers lack), `haltestellen.json` (surveyed stops cross-check; `0` remaining >15 m corrections once `apply_tlm_stop_corrections` runs).
  - `areas.json`, `sports.json`, `water.json`, `objects.json`: orchards, vine rows, cemetery, allotments, flower beds, lake-bath rafts; 39 painted pitches; 67 pools + 3 ponds; parking bays + cars, shrines, monument, reservoirs, antennas. Placement is decided offline in `tlm_layers/_common.py`; geometry is merged per 500 m cell and culled by distance. `?tlmoff=1` (or `?tlmoff=areas,sports,water,objects`) switches them off for A/B frame-rate checks. No colliders; grass tufts still grow through courts and pools.
  - `names.json`: 127 official place names + the Zug–Baar boundary (`hud/placeNames.ts`, `mapLabels.ts`; `nearestLandmark()` is place-aware).
  - `lake_depth.bin` + `.json`: swissBATHY3D lake bed (376 × 613 @ 8 m, `depth = v/100 − 10`), loaded by `globalBackdrop.ts` itself; the old flat-floor water shader is the fallback when the file is missing.
- **Rebuild everything:** `python data_pipeline\rebuild_all.py` runs `build_v4_zug.py` and then every dependent bake (the `tlm_layers` scripts, `bake_ui_map.py`, `verify_colliders.py`) in order; `--layers` skips the core build.

### Terrain Architecture (Quick Reference for Terrain Work)
1. **DEM Generation & Carving:** `data_pipeline/build_v4_zug.py` → `load_raw_4m_dem()` stitches 20 `swissALTI3D` 2 m `.xyz` tiles (`sigma = 0.55` Gaussian smoothing), then `carve_terrain_for_rails()` levels a ±5.2 m bed blending smoothly to natural ground at 14 m.
   - **Rail level & bridge spans:** swissALTI3D is bare earth (no bridge decks), so SBB track heights come from the surveyed **swissTLM3D `TLM_EISENBAHN`** 3D axes (`load_tlm_rail_heights`, matched within 1.5 m). The bed is carved to that level. Where it lies > 1.5 m above the ground (> 0.6 m where swissTLM3D or the vector tiles tag a bridge) the points are a **span**: they keep the rail level, and ground closer to a span than to any surface track point is left uncarved so roads still pass underneath (Bahnhof underpass, the viaducts south and south-west of the station). `split_tracks_at_spans` writes spans to `railTracks` as `bridge: true` pieces; `sbbTrainPath` uses `make_track_height`, not the terrain. The funicular and any track without a swissTLM3D axis use the fallback in `derive_rail_profile` (a dip of up to ~96 m in the ground profile is bridged straight between its rims; it cannot recover long viaducts). `ZUGOPIA_NO_TLM_RAIL=1` forces the fallback.
   - **Stitching & AV outlines:** surface and bridge vector-tile pieces are stitched as separate lists, so `stitch_polylines(..., max_lateral=1.5)` refuses joins that step sideways (parallel tracks are ~4.5 m apart, closer than the 8 m snap). AV files rail bridge decks and edge beams as `Bruecke_Passerelle`; `build_av_structures(rail_bridges=...)` leaves those under a `bridge` rail piece undrawn instead of laying footbridge slabs on the road below.
   - **Renderer (`transit.ts`):** bridge and surface pieces share the same +0.38 m lift and densifying; bridge pieces add steel plate girders (outer edges only, `RailGirders` in `bridges.ts`), and piers only on spans > 60 m (every ~30 m), so short road underpasses stay open. Road and foot bridges (`manifest.roadBridges`) are drawn by `bridges.ts`: stone arch decks with parapets for roads, timber plank decks with trestles for footways. They are visual only (the player walks the terrain). AV `Bruecke_Passerelle` outlines that lie >= 40 % on a drawn road/foot deck are dropped (`ROAD_DECK_COVER`), as are thin edge beams just beside one (`EDGE_BEAM_WIDTH` / `_REACH`, both in `build_av_structures.py`, which logs any slab it keeps next to a deck); the others are still plain prisms inside `av_structures.bin`.
   - **Road & stream level:** the same idea for roads and streams. `load_tlm_roads` reads swissTLM3D `TLM_STRASSE` 3D axes; `carve_terrain_for_roads` cuts ramps and cuttings to the surveyed level, `build_tlm_road_bridges` writes `roadBridges` (with width `w`, `src: "tlm"`) and `build_tlm_tunnel_portals` writes `tunnelPortals` at surveyed ends. `load_tlm_streams` + `carve_stream_beds` put open `TLM_FLIESSGEWAESSER` runs on their real bed (piped runs are hidden) and `load_tlm_bank_works` adds `streamBankWalls`. `ZUGOPIA_NO_TLM_ROAD=1` / `ZUGOPIA_NO_TLM_STREAM=1` fall back to the vector tiles. Check with `python data_pipeline\verify_tlm_roads_streams.py <before_dir> [after_dir]`.
2. **Ground Surface Baking:** `bake_av_ground_maps()` rasterizes 50 `ms:LCSF` tiles (`11,182` polygons, 19 classes) + 63 `swisstopo Wanderwege` trails into `t_{cx}_{cz}.png`.
3. **Chunk Terrain Mesh & Shader:** `app/src/v3/chunkManager.ts` → `buildChunkTerrain()` builds a `62 × 62` (`~8 m` quad) `PlaneGeometry` per 500 m chunk sampling `GlobalTerrainSampler`; the surface is `app/src/v3/groundMaterial.ts` (`applyGroundMaterial`). Every material is computed per pixel in world metres (no tiled textures): irregular slabs, old-town setts, asphalt, grass, forest floor, gravel, ballast, plus gutter + kerb (built-up) or gravel verge (country) from the distance field, and alpine gravel above `482 m` a.s.l. (`y > 68..128`). Kerbs are shading only; the 8 m mesh cannot carry a raised pavement. Keep joints faded by pixel size (`paving()`), or they shimmer at distance.
4. **Distant Backdrop & Water:** `app/src/v3/globalBackdrop.ts` builds a 1-draw-call global low-res backdrop (`y - 2.2 m` beneath loaded chunks; corners are lowered further only where its coarse triangles would poke through gullies, and the lake shader draws no water under dry land) + Lake Zug depth-based shoreline foam shader sampling a `DataTexture` built from the 4 m heightmap, with real depth from `tlm/lake_depth.bin` when present. Streams are built by `app/src/v3/streams.ts` from `manifest.rivers` / `riverWidths` (Lorze 12 m, named brooks 3 m, unnamed 1.6 m, drawn at least 2.4 m wide): smoothed mitred ribbons with a flow shader sharing the lake's colour uniforms, bank lips, and pebbles / grass tufts culled by `THREE.LOD` per 250 m cell. The follow camera (`main.ts`) lifts itself so it never ends up inside a hill.

---

### Building look (`chunkManager.ts`, `v3/buildingDetails.ts`, `textures.ts`)
- Textures are canvas textures on metre UVs laid on each face (`u` level along it, `v` up the slope), so tiles follow the eaves. Keep joints low-contrast (strong grids read as bathroom tiles). Do not use `DataTexture` normal maps on buildings: they have no mipmaps and weave at distance. Per-building colour comes from vertex colours.
- `buildRoofTrim` derives parapets, eave / verge boards, chimneys and roof boxes from the roof faces (no pipeline data).
- Window record style (5th float): `0` historic, `1` classic, `2` modern, `3` shop front (GWR `kat 1030` or `klas 1211/1230`, only on walls facing a street), `4` glazed entrance (instead of a door on modern / shop buildings). Caps: `MAX_WINDOWS` / `MAX_COLUMNS` in `build_v4_zug.py`. Level roof faces (< ~13°) of tiled roofs go to the flat bucket.
- At night each window is lit or dark by its position (`injectLitWindows`).

### In-Game HUD (`app/src/ui/hud/`)
- `app/src/ui/RpgHud.tsx` is the shell (hotkeys `E` / `M` / `Tab` / `Esc` / `F2`, attribution) mounting `ExploreHud`, `Radar`, `QuestBanner`, `DialogueScene`, `Book` (Map / Quests / Settings) and `DevLayer` (F2: FPS, scenarios, teleports). `index.html` holds no HUD markup.
- Engine ↔ HUD goes through `hud/hudBridge.ts`: `useHudStore` (slow state set from the 0.3 s tick in `main.ts`), `hudLive` (per-frame player/camera, read in `requestAnimationFrame`, never via React state) and `hudActions` (vehicles, quality, travel).
- Landmarks, fast-travel targets and discovery names live in `hud/landmarks.ts`.
- **Map basemap:** `app/public/data/v4/ui_map.png` + `ui_map.json` are baked by `python data_pipeline\bake_ui_map.py`. `build_v4_zug.py` does NOT regenerate them: rerun the bake (or `rebuild_all.py`) after any pipeline change that moves roads, buildings or shoreline.

### Feedback pins (click-to-pin)
- In game, `P` (or F2 → *Pin a problem*) → click the thing → type a note. The report is copied to the clipboard and, on the dev server, appended to `content/feedback.json` with `targetType: "world"` (also listed in Studio → Notes). **"Check my notes" = read that file.**
- To resolve a pin: `python data_pipeline\where_is.py <x> <z>` prints the swissBUILDINGS3D object (EGID, GWR address), AV ground cover and AV single objects there (~10 s). `kind: building` comes from the mesh, so it can also be a `Mauer` or an underground lid: trust `where_is.py`.
- The pin's view link (`?x&z&camDistance&camYaw&pin=x,y,z`) restores the camera and shows the red marker. Code: `v3/pinPicker.ts`, `ui/hud/PinTool.tsx`. Mesh `name`s are what a pin reports, so name new meshes.

### Deployment (GitHub Pages)
- Public repo `d-moos/zugopia`, live at `https://zug.moos.ch` (Cloudflare DNS: `CNAME zug -> d-moos.github.io`). **Every push to `main` publishes** via `.github/workflows/deploy.yml`.
- Production builds contain no Studio, F2 panel or `P` pin tool, and `content/feedback.json` is git-ignored and emptied from `bundle.json`. Never commit it.

---

### Extending the map (more of Canton Zug)
Visual upgrades must apply to any new area without hand work: put rules in the pipeline or derive them in the renderer from pipeline data, never per-place coordinates. Known limits to fix with the first extension:
- World bounds / origin constants are repeated (`build_v4_zug.py`, `build_av_structures.py`, `tlm_layers/_common.py`).
- `load_tlm_streams` gives only the Lorze 12 m (other named streams 3 m), so the Reuss or Sihl would be far too narrow.
- There is one lake level (413.72 m): stream mouths and lake clamping would not recognise a lake at another altitude (e.g. Aegerisee).
- `streams.ts` and `bridges.ts` build the whole world at load with all-pairs distance checks: bucket them per cell before the map grows much.

---

## 4. Cached Raw Open Data (`data_pipeline/raw/`)

All datasets are already cached locally so `python data_pipeline\build_v4_zug.py` runs completely offline in ~70 seconds:
- `swissalti3d/*.xyz` — 2 m elevation tiles
- `citygml/*.gml` — 2025 `swissBUILDINGS3D 3.0` CityGML
- `swissimage/*_2m.tif` — orthophoto tiles for real roof color classification
- `vt_z14/*.pbf` — `swisstopo` Base Vector Tiles (roads, rails, bridges, tunnels, rivers, wood)
- `av_zug_v4/lcsf_*.gml` (50 tiles) & `sosf_*.gml` (50 tiles) — `Amtliche Vermessung` WFS
- `gwr_zug_v4.json` — `4,052` official `BFS GWR` building records (`egid`, `gbauj`, `gbaup`, `gastw`, `gkat`, `gklas`)
- `wanderwege_zug_v4.json` — `63` official `swisstopo Wanderwege` trail segments
- `tlm3d_eisenbahn_zug_v4.json` — `165` `swissTLM3D` (`2026-02`) 3D rail axes with `KUNSTBAUTE` bridge/tunnel attributes; refetch with `python data_pipeline\fetch_v4_tlm_rail.py` (range-reads only the rail layer, ~10 MB compressed, out of the 3.6 GB nationwide archive)
- `tlm3d_<layer>_zug_v4.json` — one cache per swissTLM3D layer (`strasse`, `fliessgewaesser`, `verbauung`, `verkehrsbaute_ply` / `_lin`, `haltestelle`, `nutzungsareal`, `freizeitareal`, `sportbaute_ply` / `_lin`, `staubaute`, `verkehrsareal`, `einzelobjekt`, `versorgungsbaute_pkt`, `leitung`, `stehendes_gewaesser`, `siedlungsname_zentrum`, `flurname`, `name_pkt`, `gebietsname`, `einzelbaum`). Fetch any layer with `python data_pipeline\fetch_v4_tlm_layer.py <member> [--out name] [--margin 300]` (`--list` shows the members; roads are 517 MB and trees 222 MB to stream, nothing large is stored).
- `swisssurface3d_chm_2m.npz` — canopy height model (swissSURFACE3D Raster max per 2 m cell minus swissALTI3D, uint8 × 0.25 m); rebuild with `python data_pipeline\tlm_layers\fetch_surface3d_chm.py` (downloads 226 MB, keeps 1.5 MB). `tlm_trees_prepared_v4.npz` is derived and rebuilds itself.
- `swissbathy3d/swissbathy3d_zugersee_*.esriasciigrid.zip` (74.7 MB) — Lake Zug bathymetry
- `swissnames3d_zug_v4.json`, `swissboundaries3d_zug_v4.json` — refetch with `python data_pipeline\tlm_layers\fetch_names_boundaries.py`
- `bav_transit_zug_baar.json`, `baumkataster_zug.geojson`, `stadtmobiliar_zug.geojson`, `pois_zug.geojson`

---

## 5. Known Gotchas & Constraints

- **Windows PowerShell:** `npm.ps1` is blocked by execution policy — always use **`npm.cmd`** (`npm.cmd run dev`, `npm.cmd run build`).
- **Avoid complex inline `python -c` quoting** in PowerShell; write a small script file instead.
- **N8AO Washout Prevention:** `N8AOPass` (used in `🔥 Ultra` preset inside `dioramaComposer.ts`) MUST keep `configuration.gammaCorrection = false` to avoid double-sRGB milky washout with `OutputPass`.
- **Performance Budget:** Default `⚡ Balanced` preset must stay **≥ 60 FPS** (currently **155 FPS** across all 6 viewpoints). Use `MeshStandardMaterial` (not `MeshPhysicalMaterial` clearcoat) for bulk chunks/foliage, call `.computeBoundingSphere()` on every `InstancedMesh`, and keep directional `castShadow` restricted to nearby chunks (`dist < 450 m`).
- **Input Safety:** Preserve `contextmenu.preventDefault()` on the WebGL canvas and key-clearing on `blur` / `visibilitychange` in `player.ts` and `main.ts`.
- **Attribution:** Always keep `Data: © swisstopo (ALTI3D, CityGML, swissIMAGE) · BAV ÖV · AV Kanton Zug · Stadt Zug` visible in the HUD.
