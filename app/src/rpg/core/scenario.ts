import {
  LocaleCodeSchema,
  TimeSliceSchema,
  WeatherKindSchema,
  type ContentBundle,
  type LocaleCode,
  type ScenarioDef,
  type TimeSlice,
  type WeatherKind,
} from "../schema";
import { rpgEvents } from "./events";
import { useRpgStore } from "./store";
import { MAP, MAP_STORAGE_SUFFIX } from "../../maps";

export interface DeepLinkOptions {
  scenario?: string;
  interior?: string;
  x?: number;
  z?: number;
  camDistance?: number;
  camYaw?: number;
  /** Feedback pin to show in the world. */
  pin?: { x: number; y: number; z: number };
  time?: TimeSlice;
  weather?: WeatherKind;
  locale?: LocaleCode;
  dialog?: string;
  node?: string;
  quest?: string; // "questId:stageId"
  dev?: boolean;
}

/**
 * Builds a deterministic deep-link URL to launch the Game directly into a specific scene/state.
 * Used by Zugopia Studio's Live Preview & Quick Scene Bar AND by automated browser testing.
 */
export function buildDeepLinkUrl(opts: DeepLinkOptions, basePath = "/"): string {
  const params = new URLSearchParams();
  // A spot (pin, view link) is on the map it was taken on; scenes belong to the story's map
  if (opts.x !== undefined && MAP_STORAGE_SUFFIX) params.set("map", MAP.id);
  if (opts.scenario) params.set("scenario", opts.scenario);
  if (opts.interior) params.set("interior", opts.interior);
  if (opts.x !== undefined) params.set("x", String(Math.round(opts.x)));
  if (opts.z !== undefined) params.set("z", String(Math.round(opts.z)));
  if (opts.camDistance !== undefined) params.set("camDistance", String(Math.round(opts.camDistance)));
  if (opts.camYaw !== undefined) params.set("camYaw", opts.camYaw.toFixed(2));
  if (opts.pin) params.set("pin", [opts.pin.x, opts.pin.y, opts.pin.z].map((v) => v.toFixed(1)).join(","));
  if (opts.time) params.set("time", opts.time);
  if (opts.weather) params.set("weather", opts.weather);
  if (opts.locale) params.set("locale", opts.locale);
  if (opts.dialog) params.set("dialog", opts.dialog);
  if (opts.node) params.set("node", opts.node);
  if (opts.quest) params.set("quest", opts.quest);
  if (opts.dev) params.set("dev", "1");
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/**
 * Hydrates initial RPG state from URL search params (if any), falling back to saved game or default spawn.
 * Returns true if a deep link / scenario override was applied.
 */
export function applyUrlDeepLink(bundle: ContentBundle, search: string): boolean {
  const params = new URLSearchParams(search);
  const store = useRpgStore.getState();

  if (params.get("dev") === "1") {
    store.setDevBarOpen(true);
  }

  let overridden = false;

  const scenarioId = params.get("scenario");
  if (scenarioId) {
    const scenario: ScenarioDef | undefined = bundle.scenarios.find((s) => s.id === scenarioId);
    if (scenario) {
      store.hydrateScenario(scenario);
      overridden = true;
    }
  }

  const localeParam = params.get("locale");
  if (localeParam) {
    const parsed = LocaleCodeSchema.safeParse(localeParam);
    if (parsed.success) {
      store.setLocale(parsed.data);
    }
  }

  const timeParam = params.get("time");
  if (timeParam) {
    const parsed = TimeSliceSchema.safeParse(timeParam);
    if (parsed.success) {
      store.setTimeSlice(parsed.data);
      overridden = true;
    }
  }

  const weatherParam = params.get("weather");
  if (weatherParam) {
    const parsed = WeatherKindSchema.safeParse(weatherParam);
    if (parsed.success) {
      store.setWeather(parsed.data);
      overridden = true;
    }
  }

  const questParam = params.get("quest");
  if (questParam) {
    const [qId, stageId] = questParam.split(":");
    if (qId) {
      store.startQuest(qId, stageId || undefined, true);
      overridden = true;
    }
  }

  const interiorParam = params.get("interior");
  if (interiorParam) {
    store.enterInterior(interiorParam);
    overridden = true;
  } else {
    const xStr = params.get("x");
    const zStr = params.get("z");
    if (xStr !== null && zStr !== null) {
      const x = Number(xStr);
      const z = Number(zStr);
      const camDist = params.get("camDistance") ? Number(params.get("camDistance")) : undefined;
      const camYaw = params.get("camYaw") ? Number(params.get("camYaw")) : undefined;
      if (Number.isFinite(x) && Number.isFinite(z)) {
        rpgEvents.emit("teleport_requested", {
          x,
          z,
          camDistance: camDist && Number.isFinite(camDist) ? camDist : undefined,
          camYaw: camYaw !== undefined && Number.isFinite(camYaw) ? camYaw : undefined,
        });
        overridden = true;
      }
    }
  }

  const dialogParam = params.get("dialog");
  if (dialogParam) {
    store.openDialogue(dialogParam, params.get("node") || undefined);
    overridden = true;
  }

  return overridden;
}
