import { dataUrl } from "../../maps";
/**
 * Official swisstopo place names (data_pipeline/tlm_layers/build_names.py -> /data/v4/tlm/names.json):
 * quarters and localities (swissTLM3D TLM_SIEDLUNGSNAME_ZENTRUM), field names, summits and passes,
 * forest areas, named land-use and leisure areas, and the swissNAMES3D extras (schools, streams,
 * named buildings, chapels), plus the municipal boundary from swissBOUNDARIES3D.
 *
 * Used for the map labels, the radar, the area name (via landmarks.ts nearestLandmark) and discoveries.
 * Loaded once behind a module-level promise; everything here works (returns null / []) before it lands.
 * This module must not import landmarks.ts (landmarks.ts imports it).
 */

export type PlaceKind =
  | "town"
  | "quarter"
  | "district"
  | "hamlet"
  | "municipality"
  | "field"
  | "summit"
  | "pass"
  | "forest"
  | "terrain"
  | "lake"
  | "stream"
  | "street"
  | "poi";

export interface PlaceName {
  name: string;
  /** Full official name when `name` was shortened at the first comma. */
  full?: string;
  kind: PlaceKind;
  /** POI category (school, park, bath, zoo, historic, ...). */
  cat?: string;
  /** Label importance 1 (minor) .. 5 (town, lake). */
  imp: number;
  x: number;
  z: number;
  y: number;
  /** > 0: the place names the area around it (weighted Voronoi, score = distance / r). */
  r: number;
  /** > 0: walking this close discovers the name. */
  dr: number;
  /** Outline in world metres (forest areas). */
  poly?: [number, number][];
  src: string;
}

export interface NamesData {
  places: PlaceName[];
  boundaries: { kind: string; len: number; pts: [number, number][] }[];
  municipalities: { name: string; bfs: number; poly: [number, number][][] }[];
}

const NAMES_URL = dataUrl("tlm/names.json");

let promise: Promise<NamesData | null> | null = null;
let ready: NamesData | null = null;
const listeners = new Set<() => void>();

export function loadPlaceNames(): Promise<NamesData | null> {
  if (!promise) {
    promise = fetch(NAMES_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<NamesData>;
      })
      .then((d) => {
        ready = { places: d.places ?? [], boundaries: d.boundaries ?? [], municipalities: d.municipalities ?? [] };
        listeners.forEach((fn) => fn());
        return ready;
      })
      .catch((err) => {
        promise = null;
        console.warn("[names] place names unavailable", err);
        return null;
      });
  }
  return promise;
}

export function getPlaceNames(): NamesData | null {
  return ready;
}

/** Called once when the names arrive. Returns an unsubscribe function. */
export function onPlaceNamesLoaded(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Start loading as soon as any HUD module imports this one.
if (typeof window !== "undefined") void loadPlaceNames();

export function pointInPolygon(x: number, z: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Being inside a named forest counts as this score (lower wins; settlements score distance / r). */
const FOREST_SCORE = 0.72;

/**
 * The official area the point lies in: the place with the lowest distance / r below 1 (quarters,
 * localities, field names, summits), or a forest outline the point is inside. Null when none applies.
 */
export function placeAt(x: number, z: number): PlaceName | null {
  const d = ready;
  if (!d) return null;
  let best: PlaceName | null = null;
  let bestScore = 1;
  for (const p of d.places) {
    let score: number;
    if (p.poly && p.poly.length > 2) {
      if (!pointInPolygon(x, z, p.poly)) continue;
      score = FOREST_SCORE;
    } else if (p.r > 0) {
      score = Math.hypot(x - p.x, z - p.z) / p.r;
    } else continue;
    if (score < bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return best;
}

/** Municipality whose outline contains the point (world-clipped outlines). */
export function municipalityAt(x: number, z: number): string | null {
  const d = ready;
  if (!d) return null;
  for (const m of d.municipalities) {
    if (m.poly.some((ring) => pointInPolygon(x, z, ring))) return m.name;
  }
  return null;
}

/** Places that can be discovered by walking past them. */
export function discoverablePlaces(): PlaceName[] {
  return ready ? ready.places.filter((p) => p.dr > 0 || (p.poly && p.poly.length > 2)) : [];
}

export function isNearPlace(p: PlaceName, x: number, z: number): boolean {
  if (p.poly && p.poly.length > 2) return pointInPolygon(x, z, p.poly);
  return Math.hypot(x - p.x, z - p.z) < p.dr;
}

/** Player-facing category word for the map side panel. */
export function placeKindLabel(p: PlaceName): string {
  switch (p.kind) {
    case "town":
      return "Town";
    case "quarter":
      return "Quarter";
    case "district":
      return "Neighbourhood";
    case "hamlet":
      return "Locality";
    case "municipality":
      return "Municipality";
    case "field":
      return "Field name";
    case "summit":
      return "Summit";
    case "pass":
      return "Pass";
    case "forest":
      return "Forest";
    case "terrain":
      return "Terrain";
    case "lake":
      return "Lake";
    case "stream":
      return "Stream";
    case "street":
      return "Street";
    default:
      return (
        {
          school: "School",
          park: "Park",
          bath: "Lake bath",
          zoo: "Animal park",
          historic: "Historic site",
          museum: "Museum",
          market: "Market ground",
          convent: "Convent",
          hospital: "Clinic",
          prison: "Prison",
          chapel: "Chapel",
          building: "Building",
          parking: "Car park",
        } as Record<string, string>
      )[p.cat ?? ""] ?? "Place";
  }
}
