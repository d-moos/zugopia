/**
 * Shared data for the radar and the map page: the baked storybook basemap
 * (data_pipeline/bake_ui_map.py -> /data/v4/ui_map.png) and the transit stops from the manifest.
 * Both are loaded once behind module-level promises.
 */
import { useEffect, useState } from "react";
import type { TransitStop, WorldManifest } from "../../v3/types";
import { WORLD_BOUNDS } from "./landmarks";
import { MAP, dataUrl } from "../../maps";

export const MAP_IMAGE_URL = dataUrl("ui_map.png");
const MANIFEST_URL = dataUrl("world_manifest.json");

/** Basemap geometry as baked by bake_ui_map.py (north up; 2.5 m/px, coarser on a large map). */
export const MAP_MPP = MAP.mapMpp ?? 2.5;
export const MAP_W = (WORLD_BOUNDS.maxX - WORLD_BOUNDS.minX) / MAP_MPP;
export const MAP_H = (WORLD_BOUNDS.maxZ - WORLD_BOUNDS.minZ) / MAP_MPP;

/** World metres (x east, z south) -> basemap pixels (origin top-left = north-west corner). */
export function worldToMap(x: number, z: number): { px: number; py: number } {
  return { px: (x - WORLD_BOUNDS.minX) / MAP_MPP, py: (z - WORLD_BOUNDS.minZ) / MAP_MPP };
}

export function mapToWorld(px: number, py: number): { x: number; z: number } {
  return { x: WORLD_BOUNDS.minX + px * MAP_MPP, z: WORLD_BOUNDS.minZ + py * MAP_MPP };
}

export function clampToWorld(x: number, z: number): { x: number; z: number } {
  return {
    x: Math.min(WORLD_BOUNDS.maxX, Math.max(WORLD_BOUNDS.minX, x)),
    z: Math.min(WORLD_BOUNDS.maxZ, Math.max(WORLD_BOUNDS.minZ, z)),
  };
}

let imagePromise: Promise<HTMLImageElement> | null = null;
let imageReady: HTMLImageElement | null = null;

export function loadMapImage(): Promise<HTMLImageElement> {
  if (!imagePromise) {
    imagePromise = new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        imageReady = img;
        resolve(img);
      };
      img.onerror = () => {
        imagePromise = null; // allow a retry on the next mount
        reject(new Error(`Failed to load ${MAP_IMAGE_URL}`));
      };
      img.src = MAP_IMAGE_URL;
    });
  }
  return imagePromise;
}

export function getMapImage(): HTMLImageElement | null {
  return imageReady;
}

export interface MapStop {
  name: string;
  mode: TransitStop["mode"];
  x: number;
  z: number;
}

let stopsPromise: Promise<MapStop[]> | null = null;
let stopsReady: MapStop[] | null = null;

export function loadTransitStops(): Promise<MapStop[]> {
  if (!stopsPromise) {
    stopsPromise = fetch(MANIFEST_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<WorldManifest>;
      })
      .then((m) => {
        const stops = (m.transitStops ?? []).map((s) => ({ name: s.name, mode: s.mode, x: s.x, z: s.z }));
        stopsReady = stops;
        return stops;
      })
      .catch((err) => {
        stopsPromise = null;
        console.warn("[map] transit stops unavailable", err);
        return [];
      });
  }
  return stopsPromise;
}

export function getTransitStops(): MapStop[] | null {
  return stopsReady;
}

export const STOP_MODE_LABEL: Record<MapStop["mode"], string> = {
  bus: "Bus stop",
  train: "Train station",
  funicular: "Funicular station",
  ship: "Boat landing",
};

export function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

/**
 * Screen rotation (radians, clockwise on a y-down screen) for an "up-pointing" glyph.
 * - Player heading uses THREE rotation.y: facing = (sin h, cos h) in (x, z); 0 = south.
 *   Rotating "up" (0, -1) by a gives (sin a, -cos a), so a = PI - h (h = PI -> north -> up).
 * - Camera yaw: the camera looks toward (-sin yaw, -cos yaw), so a = -yaw.
 */
export function headingToScreenAngle(heading: number): number {
  return Math.PI - heading;
}
export function camYawToScreenAngle(camYaw: number): number {
  return -camYaw;
}

/** Player arrow glyph pointing up, centred on its pivot (used by canvas and SVG). */
export const ARROW_PATH = "M0 -8.5L6.8 7L0 3.6L-6.8 7Z";

const NARROW_QUERY = "(max-width: 640px)";

/** True at viewport widths <= 640 px (Studio's live-preview iframe). */
export function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" && window.matchMedia ? window.matchMedia(NARROW_QUERY).matches : false
  );
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return narrow;
}
