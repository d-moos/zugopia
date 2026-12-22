/// <reference types="vite/client" />
import * as THREE from "three";
import type { ChunkManager } from "../chunkManager";
import { releaseAfterUpload } from "../releaseGeometry";
import type { GlobalTerrainSampler, WorldManifest } from "../types";

/**
 * Plug-in point for extra world layers (swissTLM3D areas, platforms, names, lake bed, ...).
 *
 * To add a layer, drop a file named `<something>.layer.ts` into this folder that default-exports a
 * `WorldLayer`. It is picked up automatically: no other file needs to change. A layer loads its own
 * runtime asset (convention: `/data/v4/tlm/<name>.json|bin`, written by its own script under
 * `data_pipeline/tlm_layers/`) and returns the object to add to the scene.
 *
 * Layers install after the core world is built and never block start-up: a missing asset or an
 * error only disables that one layer.
 */
export interface WorldLayerContext {
  scene: THREE.Scene;
  manifest: WorldManifest;
  sampler: GlobalTerrainSampler;
  chunkManager: ChunkManager;
}

export interface WorldLayer {
  name: string;
  /** Return the object to add to the scene (or nothing, if the layer adds things itself). */
  install: (ctx: WorldLayerContext) => Promise<THREE.Object3D | void> | THREE.Object3D | void;
  /** Optional per-frame hook (seconds since start, seconds since last frame). */
  update?: (elapsed: number, dt: number) => void;
}

const modules = import.meta.glob<{ default: WorldLayer }>("./*.layer.ts", { eager: true });
const installed: WorldLayer[] = [];

export async function installWorldLayers(ctx: WorldLayerContext): Promise<void> {
  for (const [path, mod] of Object.entries(modules)) {
    const layer = mod.default;
    if (!layer || typeof layer.install !== "function") continue;
    try {
      const obj = await layer.install(ctx);
      if (obj) {
        obj.name = obj.name || `layer:${layer.name}`;
        ctx.scene.add(obj);
        releaseAfterUpload(obj);
      }
      installed.push(layer);
    } catch (err) {
      console.warn(`[layers] ${layer.name ?? path} failed to install`, err);
    }
  }
}

export function updateWorldLayers(elapsed: number, dt: number): void {
  for (const layer of installed) layer.update?.(elapsed, dt);
}
