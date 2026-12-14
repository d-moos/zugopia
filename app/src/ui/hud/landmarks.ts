import { municipalityAt, placeAt, type PlaceName } from "./placeNames";
import { MAP } from "../../maps";

/**
 * Named districts / landmarks of the selected map.
 * `name` is the key stored in RpgState.discoveredLandmarks (kept identical to the old region names
 * so existing saves stay valid).
 */
export interface Landmark {
  id: string;
  /** Full region name; also the discovery key. */
  name: string;
  /** Short label for chips, map pins and the area title. */
  short: string;
  /** One-line player-facing description for the map side panel. */
  blurb: string;
  /** Region centre in world metres (x east, z south). */
  x: number;
  z: number;
  /** Safe arrival point for fast travel; undefined = no fast travel to this landmark. */
  travel?: { x: number; z: number };
  kind: "town" | "station" | "castle" | "lake" | "mountain";
  /** Official swisstopo place names (placeNames.ts) this landmark stands for: their area shows this landmark. */
  aliases?: string[];
}

/** Landmarks of the selected map (regions.json + heroes.json, via maps.json). */
export const LANDMARKS: Landmark[] = MAP.landmarks;

export const WORLD_BOUNDS = MAP.bounds;

/** Nearest hand-placed landmark (always one of LANDMARKS). */
export function nearestHandLandmark(x: number, z: number): Landmark {
  let best = LANDMARKS[0];
  let bestD = Infinity;
  for (const l of LANDMARKS) {
    const d = Math.hypot(x - l.x, z - l.z);
    if (d < bestD) {
      bestD = d;
      best = l;
    }
  }
  return best;
}

/** Within this distance of a hand landmark its name wins over the official place names. */
export const LANDMARK_CORE_RADIUS = 230;

/** The hand landmark an official place name stands for, if any. */
export function landmarkForPlace(name: string): Landmark | undefined {
  return LANDMARKS.find((l) => l.aliases?.includes(name));
}

/**
 * True if landmarks.ts already covers this place: it is an alias, its name is part of a landmark's
 * name, or a hand landmark lies within `within` metres.
 */
export function placeCoveredByLandmark(p: PlaceName, within = 300): boolean {
  if (landmarkForPlace(p.name)) return true;
  return LANDMARKS.some((l) => l.name.includes(p.name) || Math.hypot(p.x - l.x, p.z - l.z) < within);
}

const placeLandmarks = new Map<string, Landmark>();

function placeKindToLandmarkKind(p: PlaceName): Landmark["kind"] {
  if (p.kind === "forest" || p.kind === "summit" || p.kind === "pass" || p.kind === "terrain") return "mountain";
  if (p.kind === "lake" || p.kind === "stream" || p.cat === "bath") return "lake";
  if (p.cat === "historic") return "castle";
  return "town";
}

/** Landmark-shaped wrapper around an official place name (stable object per name). */
export function landmarkFromPlace(p: { name: string; x: number; z: number } & Partial<PlaceName>): Landmark {
  let l = placeLandmarks.get(p.name);
  if (!l) {
    l = {
      id: `place:${p.name}`,
      name: p.name,
      short: p.name,
      blurb: "Official swisstopo place name.",
      x: p.x,
      z: p.z,
      kind: p.kind ? placeKindToLandmarkKind(p as PlaceName) : "town",
    };
    placeLandmarks.set(p.name, l);
  }
  return l;
}

/**
 * The named area at a point; drives the HUD area title and the location chip (main.ts).
 * 1. Close to a hand landmark: that landmark.
 * 2. Else the official swisstopo area (quarter, locality, field name, forest), shown as its landmark
 *    when it is one of a landmark's aliases.
 * 3. Else the municipality (e.g. Baar), else the nearest hand landmark.
 * Before names.json has loaded this is the nearest hand landmark, as before.
 */
export function nearestLandmark(x: number, z: number): Landmark {
  const hand = nearestHandLandmark(x, z);
  if (Math.hypot(x - hand.x, z - hand.z) < LANDMARK_CORE_RADIUS) return hand;
  const place = placeAt(x, z);
  if (place) return landmarkForPlace(place.name) ?? landmarkFromPlace(place);
  const muni = municipalityAt(x, z);
  if (muni && muni !== MAP.homeMuni) return landmarkFromPlace({ name: muni, x, z, kind: "municipality" });
  return hand;
}

/** A landmark counts as discovered once the player has been within this many metres of its centre. */
export const DISCOVER_RADIUS = 140;
