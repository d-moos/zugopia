import * as THREE from "three";
import type { GlobalTerrainSampler } from "./types";

/** Near plane for normal play: the camera may stand close to walls and tree crowns. */
export const CLOSE_NEAR = 1.5;
/** Up to this camera distance nothing changes; from FULL_FROM on the near plane follows the zoom. */
const START_FROM = 130;
const FULL_FROM = 220;
/** Share of the camera distance that is always empty in front of a camera looking down on the map. */
const NEAR_SHARE = 0.1;
/** Room kept above the highest ground around the camera for trees and masts, in metres. */
const TALL_THINGS = 45;
/** Room kept above roofs and bridge decks, for flags, crosses and railings. */
const ON_TOP = 10;

/** Highest roof or bridge deck in each 50 m cell of the map: a tower can be far taller than TALL_THINGS. */
export class Skyline {
  private static readonly CELL = 50;
  private readonly cols: number;
  private readonly rows: number;
  private readonly tops: Float32Array;

  constructor(private readonly bounds: { minX: number; maxX: number; minZ: number; maxZ: number }) {
    this.cols = Math.ceil((bounds.maxX - bounds.minX) / Skyline.CELL);
    this.rows = Math.ceil((bounds.maxZ - bounds.minZ) / Skyline.CELL);
    this.tops = new Float32Array(this.cols * this.rows).fill(-Infinity);
  }

  /** Something between these corners reaches up to `y`. */
  raise(x0: number, z0: number, x1: number, z1: number, y: number) {
    this.each(x0, z0, x1, z1, (i) => (this.tops[i] = Math.max(this.tops[i], y)));
  }

  /** The highest thing within `reach` of a point, -Infinity if there is none. */
  around(x: number, z: number, reach: number): number {
    let top = -Infinity;
    this.each(x - reach, z - reach, x + reach, z + reach, (i) => (top = Math.max(top, this.tops[i])));
    return top;
  }

  private each(x0: number, z0: number, x1: number, z1: number, fn: (i: number) => void) {
    const c0 = Math.max(0, Math.floor((x0 - this.bounds.minX) / Skyline.CELL));
    const c1 = Math.min(this.cols - 1, Math.floor((x1 - this.bounds.minX) / Skyline.CELL));
    const r0 = Math.max(0, Math.floor((z0 - this.bounds.minZ) / Skyline.CELL));
    const r1 = Math.min(this.rows - 1, Math.floor((z1 - this.bounds.minZ) / Skyline.CELL));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) fn(r * this.cols + c);
  }
}

/**
 * The depth buffer has 24 bits for everything between the near and the far plane, and nearly all of them go to the
 * first metres. With a fixed near plane of 1.5 m, two surfaces 5 cm apart are the same depth from about 1 km away and
 * flicker. Seen from high up the first metres are empty air, so the near plane moves out with the zoom.
 *
 * It moves in steps and only when it has to: a near plane that changed a little every frame while the player walks
 * would itself make surfaces swap places.
 */
export function updateDepthRange(camera: THREE.PerspectiveCamera, viewDistance: number, sampler: GlobalTerrainSampler, skyline: Skyline) {
  let want = CLOSE_NEAR;
  if (viewDistance > START_FROM) {
    const { x, y, z } = camera.position;
    const reach = viewDistance * NEAR_SHARE * 1.1;
    let ground = -Infinity;
    for (let ix = -1; ix <= 1; ix++)
      for (let iz = -1; iz <= 1; iz++) ground = Math.max(ground, sampler.sample(x + ix * reach, z + iz * reach));
    const top = Math.max(ground + TALL_THINGS, skyline.around(x, z, reach) + ON_TOP);
    const open = Math.min(viewDistance * NEAR_SHARE, (y - top) * 0.7);
    const ease = Math.min(1, (viewDistance - START_FROM) / (FULL_FROM - START_FROM));
    want = Math.max(CLOSE_NEAR, CLOSE_NEAR + (open - CLOSE_NEAR) * ease);
  }
  const near = camera.near;
  if (near <= want && near >= want * 0.75) return;
  const next = want === CLOSE_NEAR ? CLOSE_NEAR : Math.max(CLOSE_NEAR, want * 0.9);
  if (next === near) return;
  camera.near = next;
  camera.updateProjectionMatrix();
}
