/**
 * Engine <-> HUD bridge.
 *
 * main.ts (Three.js engine) writes here; React HUD components read here.
 *  - useHudStore: slow-changing values (updated a few times per second at most). Safe to select in React.
 *  - hudLive: per-frame values. A plain mutable object. NEVER put these in React state;
 *    read them from a requestAnimationFrame loop (e.g. the radar canvas).
 *  - hudActions: imperative engine commands the HUD may call. main.ts registers the real ones.
 */
import { create } from "zustand";
import { MAP } from "../../maps";

export type TravelMode = "walk" | "bike" | "boat" | "heli";
export type QualityPreset = "fast" | "balanced" | "ultra";
export type TextSpeed = "slow" | "normal" | "instant";
export type SoundLevel = "off" | "quiet" | "normal" | "loud";

export interface HudNearestStop {
  name: string;
  mode: string; // "bus" | "train" | "funicular" | "ship"
  dist: number; // metres
}

export interface HudEngineState {
  /** Fine-grained place name: nearest POI within 22 m, else the region name, or "Lake Zug" on the boat. */
  locationName: string;
  /** Coarse district (one of LANDMARKS[].name). Changes rarely; drives the big area title. */
  areaName: string;
  /** Metres above sea level, rounded. */
  altitude: number;
  vehicleMode: TravelMode;
  /** True when the player stands close enough to the lake to launch the boat. */
  canLaunchBoat: boolean;
  nearestStop: HudNearestStop | null;
  perf: { fps: number; trisK: number; calls: number };
  quality: QualityPreset;
  tiltShift: boolean;
  transitMarkers: boolean;
  fullscreen: boolean;
  /** Player preference, persisted in localStorage by this store. */
  textSpeed: TextSpeed;
  /** Player preference, persisted like textSpeed. app/src/audio listens to it. */
  sound: SoundLevel;
  set: (patch: Partial<Omit<HudEngineState, "set">>) => void;
}

const PREFS_KEY = "zugopia_hud_prefs_v1";

interface HudPrefs {
  textSpeed: TextSpeed;
  sound: SoundLevel;
  tiltShift: boolean;
}

function loadPrefs(): HudPrefs {
  let saved: Partial<HudPrefs> | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
  } catch {
    // Ignore: defaults
  }
  const sound = saved?.sound;
  return {
    textSpeed: saved?.textSpeed ?? "normal",
    sound: sound === "off" || sound === "quiet" || sound === "loud" ? sound : "normal",
    tiltShift: saved?.tiltShift === true,
  };
}

const prefs = loadPrefs();

export const useHudStore = create<HudEngineState>((set, get) => ({
  locationName: "Seepromenade",
  areaName: "",
  altitude: 414,
  vehicleMode: "walk",
  canLaunchBoat: false,
  nearestStop: null,
  perf: { fps: 60, trisK: 0, calls: 0 },
  quality: "balanced",
  tiltShift: prefs.tiltShift,
  transitMarkers: true,
  fullscreen: false,
  textSpeed: prefs.textSpeed,
  sound: prefs.sound,
  set: (patch) => {
    set(patch);
    if (patch.textSpeed || patch.sound || patch.tiltShift !== undefined) {
      try {
        const { textSpeed, sound, tiltShift } = get();
        localStorage.setItem(PREFS_KEY, JSON.stringify({ textSpeed, sound, tiltShift } satisfies HudPrefs));
      } catch {
        // Ignore
      }
    }
  },
}));

/** Per-frame values written by the render loop. World metres; +x = east, +z = south (north is -z). */
export const hudLive = {
  x: MAP.spawn[0],
  z: MAP.spawn[1],
  /** Camera orbit yaw in radians. Camera sits at lookAt + (sin(yaw), _, cos(yaw)) * dist, i.e. it LOOKS toward (-sin(yaw), -cos(yaw)) in (x, z). */
  camYaw: -0.62,
  /** Camera zoom distance in metres. */
  camDistance: 82,
  /** Player facing in radians, same convention as THREE Object3D.rotation.y (0 = facing +z / south). */
  heading: 0,
};

export interface HudActions {
  toggleBike: () => void;
  toggleBoat: () => void;
  toggleHeli: () => void;
  hop: () => void;
  setQuality: (q: QualityPreset) => void;
  setTiltShift: (on: boolean) => void;
  setTransitMarkers: (on: boolean) => void;
  toggleFullscreen: () => void;
  /** factor < 1 zooms in, > 1 zooms out */
  zoomBy: (factor: number) => void;
  /** Fast travel in the overworld (leaves any interior first). */
  travelTo: (x: number, z: number) => void;
}

const noop = () => {};
export const hudActions: HudActions = {
  toggleBike: noop,
  toggleBoat: noop,
  toggleHeli: noop,
  hop: noop,
  setQuality: noop,
  setTiltShift: noop,
  setTransitMarkers: noop,
  toggleFullscreen: noop,
  zoomBy: noop,
  travelTo: noop,
};

export function registerHudActions(actions: Partial<HudActions>) {
  Object.assign(hudActions, actions);
}

/** Call from HUD button onClick so Space/Enter don't re-trigger the focused button while playing. */
export function blurAfterClick(e: { currentTarget: EventTarget | null }) {
  if (e.currentTarget instanceof HTMLElement) e.currentTarget.blur();
}
