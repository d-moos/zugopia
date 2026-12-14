import { municipalityAt, placeAt, type PlaceName } from "./placeNames";

/**
 * Single source of truth for named districts / landmarks.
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

export const LANDMARKS: Landmark[] = [
  { id: "seepromenade", name: "Landsgemeindeplatz & Seepromenade", short: "Seepromenade", blurb: "Lakefront square with wooden piers and the MS Zug steamer.", x: -485, z: -580, travel: { x: -496, z: -592 }, kind: "lake" },
  { id: "zytturm", name: "Zug Altstadt & Zytturm", short: "Zytturm", blurb: "The old town clocktower at Kolinplatz.", x: -380, z: -465, travel: { x: -392, z: -447 }, kind: "town", aliases: ["Altstadt"] },
  { id: "burg", name: "Burg Zug & St. Oswald", short: "Burg Zug", blurb: "Half-timbered keep inside its ring wall, next to St. Oswald.", x: -270, z: -360, travel: { x: -271, z: -342 }, kind: "castle", aliases: ["Burg Zug"] },
  { id: "zug_bhf", name: "Zug Bahnhof & Metalli", short: "Bahnhof", blurb: "Glass-and-steel station hall where trains and buses meet.", x: -358, z: -1310, travel: { x: -354, z: -1324 }, kind: "station" },
  { id: "herti", name: "Herti & Schutzengel", short: "Herti", blurb: "Quiet western quarter between the tracks and the lake.", x: -990, z: -1303, kind: "town", aliases: ["Herti"] },
  { id: "guthirt", name: "Guthirt & Neustadt", short: "Guthirt", blurb: "The newer town north-east of the station.", x: -160, z: -1580, kind: "town", aliases: ["Guthirt"] },
  { id: "oberwil", name: "Oberwil bei Zug (See)", short: "Oberwil", blurb: "Lakeside village south of the city.", x: -987, z: 1445, kind: "lake", aliases: ["Oberwil b. Zug", "Oberwil"] },
  { id: "schoenegg", name: "Schönegg (Zugerbergbahn)", short: "Schönegg", blurb: "Lower station of the Zugerberg funicular.", x: 101, z: 1176, travel: { x: 88, z: 1184 }, kind: "station", aliases: ["Schönegg"] },
  { id: "zugerberg", name: "Zugerberg Summit & Hochwacht", short: "Zugerberg", blurb: "The summit, 1,038 m, with alpine trails and wide views.", x: 1025, z: 1945, travel: { x: 1008, z: 1938 }, kind: "mountain", aliases: ["Zugerberg"] },
];

export const WORLD_BOUNDS = { minX: -1500, maxX: 1500, minZ: -2000, maxZ: 2500 };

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
  if (muni && muni !== "Zug") return landmarkFromPlace({ name: muni, x, z, kind: "municipality" });
  return hand;
}

/** A landmark counts as discovered once the player has been within this many metres of its centre. */
export const DISCOVER_RADIUS = 140;
