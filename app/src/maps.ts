import index from "./maps.json";

/**
 * The maps the game can switch between, and the one this page shows.
 *
 * `maps.json` is written by data_pipeline/write_maps_index.py (regions.json + heroes.json + each map's
 * manifest): do not edit it by hand. A map is chosen with `?map=<id>` (the HUD switcher, top left,
 * reloads the page with it); without the parameter the last map played is shown, else the first.
 * Everything per map that the app needs before the map's own data has loaded comes from `MAP`;
 * all runtime assets of the map are under `dataUrl()`.
 */
export interface MapLandmark {
  id: string;
  name: string;
  short: string;
  blurb: string;
  x: number;
  z: number;
  travel?: { x: number; z: number };
  kind: "town" | "station" | "castle" | "lake" | "mountain";
  aliases?: string[];
}

export interface MapOrbit {
  cx: number;
  cz: number;
  r: number;
  speed: number;
  /** Flight height in world y (birds only). */
  alt?: number;
}

export interface MapInfo {
  id: string;
  /** Short name on the switcher, e.g. "Zug". */
  label: string;
  /** Full name, e.g. "City of Zug & Zugerberg". */
  title: string;
  /** Folder under /data holding the map's runtime assets. */
  dir: string;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  spawn: [number, number];
  /** Metres per pixel of the baked map image (ui_map.png) when it is not 2.5: large maps are baked coarser. */
  mapMpp?: number;
  /** Camera yaw at the start of a new game (faces the spawn hero); the default view when absent. */
  spawnYaw?: number;
  /** HUD name of the lake whose surface is y = 0; null on a map without a lake. */
  lake: string | null;
  /** World y of the mountain line (sub-alpine trees and ground above it); null on lowland maps. */
  mountainY: number | null;
  /** True if the RPG content (NPCs, quests, interiors) is set on this map. */
  story: boolean;
  attribution: string;
  landmarks: MapLandmark[];
  /** Municipality whose name the HUD leaves to the landmarks. */
  homeMuni?: string;
  /** Hand-built lakeside pavilion. */
  pavilion?: [number, number];
  /** Hand-placed living details; without it they are derived from the manifest (heroZone.ts). */
  ambience?: {
    quay?: { x: [number, number]; z: [number, number] };
    /** Short run of a second steamer just off the quay. */
    harborShip?: [number, number][];
    smoke?: [number, number, number][];
    birds?: MapOrbit[];
    swans?: MapOrbit[];
  };
}

export const MAPS: MapInfo[] = (index as unknown as { maps: MapInfo[] }).maps;

const LAST_MAP_KEY = "zugopia_map";

function pickMap(): MapInfo {
  let wanted: string | null = null;
  try {
    const params = new URLSearchParams(window.location.search);
    wanted = params.get("map");
    // A link to a spot or a scene (?x&z, feedback pins, Studio previews) without a map is from before
    // there were several, or about the story: the first map
    const deepLink = ["x", "scenario", "interior", "dialog", "quest"].some((k) => params.has(k));
    if (!wanted && !deepLink) wanted = window.localStorage.getItem(LAST_MAP_KEY);
  } catch {
    // no window / storage: first map
  }
  return MAPS.find((m) => m.id === wanted) ?? MAPS[0];
}

/** The map this page shows. */
export const MAP: MapInfo = pickMap();

try {
  window.localStorage.setItem(LAST_MAP_KEY, MAP.id);
} catch {
  // private mode: the URL parameter still works
}

/** URL of a runtime asset of the current map, e.g. dataUrl("tlm/names.json"). */
export function dataUrl(path: string): string {
  return `/data/${MAP.dir}/${path}`;
}

/** Suffix that keeps per-map browser storage apart ("" for the first map, so old saves stay valid). */
export const MAP_STORAGE_SUFFIX = MAP.id === MAPS[0].id ? "" : `_${MAP.id}`;

/** Loads another map: a full page load, so every module starts clean on the new map's data. */
export function switchMap(id: string): void {
  if (id === MAP.id || !MAPS.some((m) => m.id === id)) return;
  const url = new URL(window.location.href);
  url.search = "";
  url.searchParams.set("map", id);
  window.location.assign(url.toString());
}
