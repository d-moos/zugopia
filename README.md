# Zugopia — City of Zug & Zugerberg 3D Swiss Diorama

A cozy, playable **Three.js + TypeScript + Vite** 3D miniature diorama of **Zug, Lake Zug, and Zugerberg (Switzerland)** inspired by ***The Legend of Zelda: Link's Awakening* (Switch)** and ***Pokémon Pokopia***, built from **100% official Swiss Open Government Data**.

---

## Quickstart

### Run the 3D Web App
```powershell
cd app
npm.cmd install
npm.cmd run dev
```
Open **http://localhost:5173/** in your browser.

### Production Build Check
```powershell
cd app
npm.cmd run build
```

### Rebuild World Data from Swiss Open Data
The raw Swiss OGD datasets live in `data_pipeline/raw/` (git-ignored; `python data_pipeline\fetch_region.py zug` downloads them). To re-bake the 4 m carved heightmap, 500 m binary chunks, `av_structures.bin`, and `world_manifest.json`:
```powershell
python data_pipeline\build_v4_zug.py
```

### Maps
The game ships three maps, switched at the top left of the HUD: **Zug** (9 × 12.5 km: all of Zug, Baar and Steinhausen), **Seengen** (Hallwilersee, Schloss Hallwyl) and **Lenzburg** (old town, Schloss Lenzburg, Staufberg). A map is one entry in `data_pipeline/regions.json`. The raw open data is not in the repository: fetch it once per map (Zug: about 3.3 GB, 20 minutes to rebuild; the others about 1.2 GB). To add or rebuild one:
```powershell
python data_pipeline\fetch_region.py seengen
```
```powershell
python data_pipeline\rebuild_all.py --region seengen
```

---

## Controls & Features

| Key / Control | Action |
| :--- | :--- |
| `WASD` / Arrow Keys | Walk / drive / sail / fly |
| `Shift` | Sprint / Turbo |
| `Space` / `F` (or `Ctrl`) | Hop (land) · Climb / Descend (helicopter) |
| `C` | Spawn / Despawn Swiss Bicycle (5× speed) |
| `X` | Launch / Dock Lake Zug Boat (near shoreline) |
| `V` | Spawn / Land Swiss REGA Helicopter |
| `Q` / `E` or Left/Right Drag | Rotate isometric camera |
| Scroll / `+` / `-` | Wide-range zoom (`14 m` close-up → `1,800 m` panorama) |
| Top-right HUD pills | Teleport (`Seepromenade`, `Zytturm`, `Zug Bahnhof`, `Burg Zug`, `Schönegg`, `Zugerberg Top`), Quality (`⚡ Balanced` / `🔥 Ultra` / `🚀 Fast`), Lighting (`☀️ Daylight` / `🌅 Golden Hour` / `🌙 Cozy Dusk`), Transit overlay, Tilt-Shift |

---

## Project Structure

```text
zugopia/
├── AGENTS.md                         # Persistent technical guide for AI coding agents
├── README.md                         # This file
├── .agents/rules/
│   └── zugopia-guardrails.md         # Always-on Antigravity workspace guardrails
├── app/                              # Three.js + TypeScript + Vite frontend
│   ├── index.html
│   ├── public/data/v4/               # Baked runtime assets (4m DEM, 49 binary chunks, AV bin, manifest)
│   └── src/
│       ├── main.ts                   # Scene, lighting, camera, HUD, teleports & render loop
│       ├── pbrTextures.ts            # Procedural paired PBR albedo/normal/roughness maps
│       ├── textures.ts               # Roof/clock/plaster/asphalt/grass procedural textures
│       ├── postfx/dioramaComposer.ts # 3-tier quality composer (Sky IBL, N8AO, Bloom, 2-pass Bokeh Tilt-Shift)
│       └── v3/                       # Active runtime world systems
│           ├── types.ts              # Manifest interfaces & O(1) bilinear GlobalTerrainSampler
│           ├── chunkManager.ts       # 500m chunk streamer, PBR building/terrain shaders & grass masks
│           ├── transit.ts            # Carved railways, open Zug Bahnhof glass hall, bridges, tunnels, SBB/ZBB/ZVB/MS Zug
│           ├── worldProps.ts         # Surveyed AV walls/stairs/piers, Stadtmobiliar, Wanderwege signs & fences
│           ├── heroZone.ts           # Continuous ribbon Seepromenade seawall, lamps, smoke, birds, swans & petals
│           ├── globalBackdrop.ts     # Lake Zug depth-foam shader, Alps, clouds & batched hero landmarks (Zytturm, Burg Zug, St. Oswald)
│           ├── foliage.ts            # Low-poly Vertex-AO trees & cadastral-masked 3D grass/wildflowers
│           └── player.ts             # Chibi explorer with Walk / Bike / Boat / Helicopter physics
└── data_pipeline/                    # Python Swiss OGD fetch & binary world-baking pipeline
    ├── build_v4_zug.py               # Master v4 world builder (4m carved DEM, chunks, manifest)
    ├── build_av_structures.py        # Extrudes AV ms:SOSF retaining walls, 3D staircases & Lake Zug piers
    ├── fetch_v4_zug_av.py            # Downloads 50 AV ms:LCSF land-cover tiles
    ├── fetch_v4_sosf.py              # Downloads 50 AV ms:SOSF Einzelobjekte tiles
    ├── fetch_v4_gwr.py               # Downloads 4,052 BFS GWR Federal Building Register records
    ├── fetch_v4_wanderwege.py        # Downloads 63 swisstopo Wanderwege hiking trail segments
    ├── raw/                          # Cached official Swiss OGD source files
    └── _legacy/                      # Archived v1–v3 exploratory scripts (do not use)
```

---

## Official Swiss Open Government Data Sources & Attribution

- **Elevation:** `swisstopo` *swissALTI3D* (2 m tiles stitched & rail-carved into a 4 m grid)
- **3D Buildings:** `swisstopo` *swissBUILDINGS3D 3.0* (2025 CityGML) + `swissIMAGE` orthophoto roof sampling
- **Building Metadata:** `BFS` *Gebäude- und Wohnungsregister (GWR)* (`ch.bfs.gebaeude_wohnungs_register`)
- **Cadastral Ground & Structures:** `Amtliche Vermessung` Kanton Zug (`ms:LCSF` 19-class ground cover + `ms:SOSF` retaining walls, staircases, piers & footbridges)
- **Cultural Monuments:** `BABS` *Kulturgüterschutzinventar (KGS)* (`ch.babs.kulturgueter`)
- **Public Transport & Trails:** `BAV` *Haltestellen des öffentlichen Verkehrs* (`ch.bav.haltestellen-oev`), `swisstopo` Base Vector Tiles, and `swisstopo Wanderwege` (`ch.swisstopo.swisstlm3d-wanderwege`)
- **City of Zug Open Data:** *Baumkataster Stadt Zug*, *Stadtmobiliar Stadt Zug*, and *Zug POIs*
