# swisstopo data for Zugopia: what we use and what is still open

Working list of swisstopo open data, what each dataset holds inside the v4 world
(LV95 `E 2680500–2683500`, `N 1221500–1226000`) and how it could improve Zugopia.
Tick a row off when it is ingested, and note the script that does it.

Surveyed on 2026-12-14 against `swisstlm3d_2026-02` and the STAC catalogue at
`data.geo.admin.ch/api/stac/v0.9`.

**How to read "Checked":**
- **opened** — the layer was downloaded and the features inside the world were counted and listed.
- **fields only** — the layer is too large to pull casually; only its attribute names and the
  nationwide feature count were read. Local content is not confirmed.
- **catalogue only** — the product has tiles or a file covering Zug, but nothing was downloaded.

## Already ingested

| Dataset | Used for | Script |
| :--- | :--- | :--- |
| Habitat map (BAFU / WSL, not swisstopo) | Fields and meadows, garden hedges, single trees | `tlm_layers/fetch_habitat.py`, `bake_fields.py`, `bake_hedges.py`, `extra_trees.py` |
| swissALTI3D 2 m | Terrain heightmap | `build_v4_zug.py` → `load_raw_4m_dem()` |
| swissBUILDINGS3D 3.0 | Buildings, roofs | `build_v4_zug.py` → `parse_citygml_chunks` |
| swissIMAGE 2 m | Roof colour classification | `build_v4_zug.py` |
| Base vector tiles z14 | 2D roads, rails, bridges, tunnels, rivers, wood | `extract_vt_features()` |
| swissTLM3D Wanderwege (API layer) | Hiking trails | `fetch_v4_wanderwege.py` |
| swissTLM3D `TLM_EISENBAHN` | Real rail level, bridge spans | `fetch_v4_tlm_rail.py`, `load_tlm_rail_heights()` |
| swissTLM3D `TLM_STRASSE` | Real road level: ramps, cuttings, 42 bridge decks, 12 tunnel portals | `load_tlm_roads()`, `carve_terrain_for_roads()` in `build_v4_zug.py` |
| swissTLM3D `TLM_FLIESSGEWAESSER`, `TLM_VERBAUUNG` | 176 open stream runs on their real bed (piped runs hidden), widths, names, 10 bank walls | `load_tlm_streams()`, `carve_stream_beds()`, `load_tlm_bank_works()` |
| swissTLM3D `TLM_VERKEHRSBAUTE_PLY` / `_LIN` | Surveyed station platforms; 4 harbour jetties the AV piers lack | `tlm_layers/build_tlm_perrons.py`, `build_tlm_hafenstege.py` |
| swissTLM3D `TLM_HALTESTELLE` | Stop cross-check and 22 BAV stop position corrections (>15 m) applied to `manifest.transitStops` | `build_v4_zug.py` → `apply_tlm_stop_corrections()`, `tlm_layers/build_tlm_haltestellen.py` |
| swissTLM3D `TLM_SIEDLUNGSNAME_ZENTRUM`, `TLM_FLURNAME`, `TLM_NAME_PKT`, `TLM_GEBIETSNAME`, swissNAMES3D, swissBOUNDARIES3D | 127 place names for map, radar and discovery; Zug–Baar boundary on the map | `tlm_layers/fetch_names_boundaries.py`, `build_names.py` |
| swissTLM3D `TLM_NUTZUNGSAREAL`, `TLM_FREIZEITAREAL` | Orchard rows, vine rows, cemetery headstones, allotments, park flower beds, lake-bath rafts / diving platforms / cabins | `tlm_layers/tlm_areas.py` |
| swissTLM3D `TLM_SPORTBAUTE_PLY` / `_LIN` | 39 painted pitches with goals / nets / hoops; running track (90 m of it is inside the world) | `tlm_layers/tlm_sports.py` |
| swissTLM3D `TLM_STAUBAUTE`, `TLM_STEHENDES_GEWAESSER` | 67 garden pools, 3 ponds; Lake Zug outline clamps 4 m DEM cells inside Zugersee to water level and checks the shoreline | `build_v4_zug.py` → `clamp_lake_dem_to_survey()`, `tlm_layers/tlm_water.py`, `bake_lake_bathymetry.py` |
| swissTLM3D `TLM_VERKEHRSAREAL`, `TLM_EINZELOBJEKT`, `TLM_VERSORGUNGSBAUTE_PKT` | Parking bays + toy cars, 2 wayside shrines, monument, 6 reservoir portals, 7 antenna masts | `tlm_layers/tlm_objects.py` |
| swissTLM3D `TLM_EINZELBAUM_OST` | ~5,800 extra single trees (Oberwil, Schönegg, Zugerberg, city gaps) | `tlm_layers/extra_trees.py` |
| swissSURFACE3D Raster 2024 | Canopy height for tree sizes (2 m CHM) | `tlm_layers/fetch_surface3d_chm.py`, `CanopySampler` |
| swissBATHY3D Zugersee | Real lake-bed depth in the water shader | `tlm_layers/bake_lake_bathymetry.py` |

Rerun everything in order with `python data_pipeline\rebuild_all.py`.

## Status after the 2026-12-14 ingestion

All 20 rows of the table below are ingested (see above), with these corrections to the survey:

- Row 12: Zug lies entirely in the `_OST` half; `_WEST` is not needed.
- Row 13: the one `Verkehrsflaeche` is the Landsgemeindeplatz, not a car park.
- Row 15: besides the Zugerberg pond there are two small ponds on the eastern slope.
- Row 17 (`TLM_LEITUNG`): **0 features inside the world**; the line runs about 1.2 km north of it. Nothing is drawn.

Known gaps left open:

- Baumkataster trees are drawn at a median 0.75 of their measured height; `chunkManager.ts` clamps tree scale at 1.8.
- The new props, pools and pitches have no colliders, and grass tufts grow through courts and pools.
- swissSURFACE3D was not yet used as a second check on bridge-deck heights.

## swissTLM3D layers (survey table)

All layers sit in one nationwide archive (3.6 GB). `fetch_v4_tlm_rail.py` shows how to pull a
single layer out of it over HTTP range requests; the sizes below are the compressed `.shp` + `.dbf`
that such a fetch downloads. All geometry is 3D (LV95 + height).

### Suggested order

| # | Layer | Size | Checked | In the world | How it would improve Zugopia |
| :- | :--- | :--- | :--- | :--- | :--- |
| 1 | `TLM_STRASSEN/TLM_STRASSE` | 434 + 83 MB | fields only | not counted | 3D road axes with `KUNSTBAUTE`, `STUFE` (level), `BELAGSART` (surface), `KREISEL` (roundabout), `WANDERWEGE`, street name. Real road heights on bridges, ramps and underpasses, replacing the 2D vector-tile guesses behind `roadBridges` and `tunnelPortals`. Roads have the same bare-earth height problem the rails had. Street names for the map and HUD. |
| 2 | `TLM_BAUTEN/TLM_VERKEHRSBAUTE_PLY` | 1 MB | opened | 11 `Perron` | Surveyed platform outlines with height for all stations: real platforms in place of generic ones. |
| 3 | `TLM_BAUTEN/TLM_VERKEHRSBAUTE_LIN` | 0.2 MB | opened | 19 `Hafensteg` | Harbour jetties at lake level. Cross-check against the 38 AV piers; adds any the AV set lacks. |
| 4 | `TLM_OEV/TLM_HALTESTELLE` | 2.4 MB | opened | 75 (63 bus, 9 rail, 3 ship) | Named stops with height. Cross-check and gap-fill for the BAV stops, including all three ship landings. |
| 5 | `TLM_NAMEN/TLM_SIEDLUNGSNAME_ZENTRUM` | 5.8 MB | opened | 56 (25 `Quartierteil`, 20 `Ort`, 10 `Quartier`) | Official quarter and locality names as points (Herti, Guthirt, Altstadt, Loreto, …) with a population class. Map labels, radar and discovery names. |
| 6 | `TLM_NAMEN/TLM_FLURNAME` | 21 MB | opened | 12 | Field and local names (Chämistal, Bröchli, St. Karl, …). Discovery names outside the built-up area. |
| 7 | `TLM_AREALE/TLM_NUTZUNGSAREAL` | 22 MB | opened | 51 | Land-use areas: 23 school grounds, 8 orchards, 6 public parks, 4 historic sites (Burg Zug, Zurlaubenhof, …), 3 vineyards, 2 hospitals, a cemetery, allotments, a convent. Ground detail (orchard and vine rows, park lawns) and named POIs. |
| 8 | `TLM_AREALE/TLM_FREIZEITAREAL` | 2.3 MB | opened | 10 | Leisure areas: 5 lake baths (Strandbad Zug, Seeliken, Tellenörtli, Trubikon, Siehbach), Hirschgarten, Voliere, Fasanerie. Lakeside props and POIs. |
| 9 | `TLM_BAUTEN/TLM_SPORTBAUTE_PLY` / `_LIN` | 2.1 MB | opened | 41 `Sportplatz`, 1 `Laufbahn` | Pitch and court outlines, one running track. Painted sports fields on the ground splat. |
| 10 | `TLM_BAUTEN/TLM_STAUBAUTE` | 10 MB | opened | 75 `Wasserbecken` | Water basins (pools, fountain basins, ponds) as polygons with height. Small water surfaces we do not draw today. |
| 11 | `TLM_GEWAESSER/TLM_FLIESSGEWAESSER` | 224 + 31 MB | fields only | not counted | 3D stream axes with name, `VERLAUF` (open / piped) and `STUFE`. Streams could follow their true bed and be carved like the rails; piped sections could be hidden. |
| 12 | `TLM_BB/TLM_EINZELBAUM_OST` / `_WEST` | 222 / 254 MB | fields only | not counted | Single trees nationwide (11.5 million points; only `OBJEKTART`). Could fill trees outside the city Baumkataster (Oberwil, Schönegg, Zugerberg). Which half holds Zug is not checked. |
| 13 | `TLM_AREALE/TLM_VERKEHRSAREAL` | 4.4 MB | opened | 23 (17 public, 5 private car parks) | Car-park outlines: parking bays and props. |
| 14 | `TLM_EO/TLM_EINZELOBJEKT` | 1.2 MB | opened | 10 (6 `Wasserversorgung`, 3 `Bildstock`, 1 `Denkmal`) | Wayside shrines and a monument as props; water-supply objects are probably reservoirs. |
| 15 | `TLM_GEWAESSER/TLM_STEHENDES_GEWAESSER` | 14 MB | opened | 13 `See` outlines | Lake Zug shoreline as a 3D line plus small ponds on the Zugerberg (up to 929 m). Exact shoreline; missing ponds. |
| 16 | `TLM_BAUTEN/TLM_VERBAUUNG` | 12 MB | opened | 10 `Gewaesserverbauung` | Stream bank works at 559–712 m, i.e. on the Zugerberg slope. Only useful together with #11. |
| 17 | `TLM_BAUTEN/TLM_LEITUNG` | 0.9 MB | opened | 2 (`Mettlen-Samstagern`) | One high-voltage line at 456–484 m: pylons and wires on the hillside. |
| 18 | `TLM_BAUTEN/TLM_VERSORGUNGSBAUTE_PKT` | 0.3 MB | opened | 7 `Antenne klein` | Small antenna masts as props. |
| 19 | `TLM_NAMEN/TLM_NAME_PKT` | 1 MB | opened | 1 (`Sätteli`, pass, 975 m) | One named point. Negligible. |
| 20 | `TLM_NAMEN/TLM_GEBIETSNAME` | 12 MB | opened | 3 (`Oberwilerwald` + two macro regions) | One usable area name. |

### Checked and not worth ingesting

| Layer | Finding |
| :--- | :--- |
| `TLM_BAUTEN/TLM_MAUER` | 0 features in the world. The AV walls cover this. |
| `TLM_OEV/TLM_UEBRIGE_BAHN` | 0 features in the world (no cable cars or lifts; the Zugerbergbahn is in `TLM_EISENBAHN`). |
| `TLM_OEV/TLM_SCHIFFFAHRT` | 0 features in the world (27 nationwide: car ferries). |
| `TLM_STRASSEN/TLM_AUS_EINFAHRT` | 0 features in the world (motorway junctions). |
| `TLM_AREALE/TLM_SCHUTZGEBIET` | 0 features in the world. |

### Large layers not opened, probably redundant

| Layer | Size | Note |
| :--- | :--- | :--- |
| `TLM_BAUTEN/TLM_GEBAEUDE_FOOTPRINT_OST` / `_WEST` | 426 / 494 MB | Building footprints with `NUTZUNG` (use) and name. We already have AV footprints, CityGML and GWR; only the use attribute might add something. |
| `TLM_BB/TLM_BODENBEDECKUNG_OST` / `_WEST` | 603 / 431 MB | Land cover. The AV `LCSF` ground classes we bake are more detailed. |
| `TLM_NAMEN/TLM_SIEDLUNGSNAME`, `TLM_GELAENDENAME` | 46 / 29 MB | Name polygons. The point layers in rows 5 and 6 are enough for labels. |
| `TLM_STRASSEN/TLM_STRASSENINFO` | 77 MB | Road points with `TANKSTELLE`, `RESTAURANT`, `SHOP`, `TOILETTEN` flags; mostly motorway services. |

## Other swisstopo products

| Product | Checked | Coverage | How it would improve Zugopia |
| :--- | :--- | :--- | :--- |
| swissBATHY3D | **ingested** | One file, `swissbathy3d_zugersee` (xyz / ASCII grid) | Real lake-bed depth for the water colour gradient and the shoreline shader, in place of the flat lake floor. |
| swissSURFACE3D Raster | **ingested** | Tiles for the area, 2018–2025, GeoTIFF | Surface model with buildings, bridges and vegetation. Tree and canopy heights; a second check on bridge deck heights, including road bridges. |
| swissSURFACE3D (point cloud) | catalogue only | Tiles for the area, 2018–2024, LAZ | Classified lidar. Heavy; only worth it if the raster is not enough. |
| swissIMAGE 10 cm | catalogue only | Tiles for the area, 2019–2025 | We cache only the 2 m version. Sharper ground splat or roof classification. |
| swissALTI3D | catalogue only | Tiles up to 2026 | Which year our cached tiles are from is not checked; a refresh may be due. |
| swissNAMES3D | **ingested** | Nationwide file, 2026, csv / shp | Names as a small standalone download: a lighter route to rows 5, 6, 19 and 20. |
| swissTNE Base | catalogue only | Nationwide, 2026 | Routable transport network. Only relevant if vehicles should route themselves. |
| swissBOUNDARIES3D | **ingested** | Nationwide, 2026 | Municipal boundaries (Zug / Baar / Walchwil) for the map. |
| swissTLMRegio | catalogue only | Nationwide, 2026 | Generalised 1:200 000 model. Too coarse for this world. |
| swissBUILDINGS3D 2.0 | catalogue only | Tiles for the area | Older building model; 3.0 is already ingested. |

## Notes for whoever picks a row

- Fetch any layer with `python data_pipeline\fetch_v4_tlm_layer.py <member>`; draw it from a new
  `app/src/v3/layers/<name>.layer.ts` (auto-loaded) fed by a script in `data_pipeline/tlm_layers/`.
- Cache the Zug extract under `data_pipeline/raw/` so `build_v4_zug.py` stays offline.
- Rerun `bake_ui_map.py` and `verify_colliders.py` after anything that moves roads, buildings or shoreline.
- Add each new raw file to `AGENTS.md` §4.
