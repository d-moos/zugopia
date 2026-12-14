import * as THREE from "three";

/**
 * Keeps the character visible behind scenery, in two flavours that share one dithered `discard`:
 *
 * - "building": a whole building that stands between camera and player fades to a ghost.
 *   Chunk geometry is tagged per vertex / per instance with its footprint centre (`aBldg`), and the
 *   shader fades whatever matches one of the few buildings listed in `uOccBldg`.
 * - "hole": a soft screen-space hole around the character, for things without a footprint
 *   (tree crowns, hero landmarks).
 *
 * It is a screen-door discard, not real alpha: the merged chunk meshes keep writing depth, so
 * shadows, N8AO and the tilt-shift pass are untouched and nothing needs sorting.
 */
export type OcclusionMode = "hole" | "building";

/** Footprint-centre tag for geometry that belongs to no building (never fades). */
export const NO_BUILDING = -1e9;

const MAX_FADED = 8;
/** How much of a fully faded building is removed (the rest stays as a ghost). */
const FADE_DENSITY = 0.82;
const FADE_IN_PER_S = 7;
const FADE_OUT_PER_S = 4;

const uOccPlayer = { value: new THREE.Vector4(0, 0, -1, 0) }; // xyz: player in view space, w: strength 0..1
const uOccParams = { value: new THREE.Vector2(0.08, 0.9) }; // x: hole radius (tan of view angle), y: max hole density
const uOccBldg = {
  // xy: footprint centre (world x, z), z: fade 0..1
  value: Array.from({ length: MAX_FADED }, () => new THREE.Vector3(1e9, 1e9, 0)),
};

const wrapped = new WeakSet<THREE.Material>();
const tmp = new THREE.Vector3();

/** Hole radius in metres at the player, clamped so it stays sensible at every zoom level. */
const HOLE_RADIUS_M = 3.4;
const HOLE_MIN_TAN = 0.034;
const HOLE_MAX_TAN = 0.125;
/** Beyond this camera distance the character is a speck and seeing through things is meaningless. */
const FADE_START_M = 170;
const FADE_END_M = 260;

const DITHER = "fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))";

/** Adds the see-through effect to a material, keeping any `onBeforeCompile` it already has. */
export function applyOcclusionCutout<T extends THREE.Material>(mat: T, mode: OcclusionMode = "hole"): T {
  if (wrapped.has(mat)) return mat;
  wrapped.add(mat);

  const prev = mat.onBeforeCompile;
  // Three keys shader programs on the hook's source text; keep wrapped materials apart by their inner hook.
  const prevKey = mat.customProgramCacheKey();

  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);

    if (mode === "building") {
      shader.uniforms.uOccBldg = uOccBldg;
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
          attribute vec2 aBldg;
          uniform vec3 uOccBldg[${MAX_FADED}];
          varying float vOccFade;`
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          vOccFade = 0.0;
          for (int occI = 0; occI < ${MAX_FADED}; occI++) {
            vec2 occD = abs(aBldg - uOccBldg[occI].xy);
            if (occD.x + occD.y < 0.08) vOccFade = uOccBldg[occI].z;
          }`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          varying float vOccFade;`
        )
        .replace(
          "#include <clipping_planes_fragment>",
          `#include <clipping_planes_fragment>
          if (vOccFade > 0.001) {
            float occDither = ${DITHER};
            if (occDither < vOccFade * ${FADE_DENSITY.toFixed(2)}) discard;
          }`
        );
      return;
    }

    shader.uniforms.uOccPlayer = uOccPlayer;
    shader.uniforms.uOccParams = uOccParams;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform vec4 uOccPlayer;
        uniform vec2 uOccParams;`
      )
      .replace(
        "#include <clipping_planes_fragment>",
        `#include <clipping_planes_fragment>
        if (uOccPlayer.w > 0.001) {
          float occFragDepth = vViewPosition.z;
          float occPlayerDepth = -uOccPlayer.z;
          // Only what stands clearly in front of the character is cut
          float occFront = smoothstep(0.9, 2.6, occPlayerDepth - occFragDepth);
          if (occFront > 0.0) {
            vec2 occOff = -vViewPosition.xy / max(occFragDepth, 0.01) - uOccPlayer.xy / max(occPlayerDepth, 0.01);
            float occHole = 1.0 - smoothstep(uOccParams.x * 0.5, uOccParams.x, length(occOff));
            occHole *= occFront * uOccPlayer.w * uOccParams.y;
            float occDither = ${DITHER};
            if (occDither < occHole) discard;
          }
        }`
      );
  };
  mat.customProgramCacheKey = () => `occlusion:${mode}|${prevKey}`;
  mat.needsUpdate = true;
  return mat;
}

/** Adds the "hole" effect to every mesh material under `root`. */
export function applyOcclusionCutoutToObject(root: THREE.Object3D) {
  root.traverse((obj) => {
    const mat = (obj as THREE.Mesh).material;
    if (!mat) return;
    if (Array.isArray(mat)) mat.forEach((m) => applyOcclusionCutout(m));
    else applyOcclusionCutout(mat);
  });
}

function distanceFade(distance: number): number {
  return 1 - THREE.MathUtils.smoothstep(distance, FADE_START_M, FADE_END_M);
}

/**
 * Call once per frame after the camera has been placed.
 * `target` is the point to keep visible (the character's torso); `strength` 0 switches the effect off.
 */
export function updateOcclusionCutout(camera: THREE.PerspectiveCamera, target: THREE.Vector3, strength = 1) {
  camera.updateMatrixWorld();
  tmp.copy(target).applyMatrix4(camera.matrixWorldInverse);
  const depth = Math.max(0.01, -tmp.z);
  uOccPlayer.value.set(tmp.x, tmp.y, tmp.z, Math.max(0, Math.min(1, strength)) * distanceFade(depth));
  uOccParams.value.x = Math.max(HOLE_MIN_TAN, Math.min(HOLE_MAX_TAN, HOLE_RADIUS_M / depth));
}

interface FadedBuilding {
  x: number;
  z: number;
  fade: number;
  target: number;
  slot: number;
}
const faded = new Map<string, FadedBuilding>();
const freeSlots: number[] = Array.from({ length: MAX_FADED }, (_, i) => MAX_FADED - 1 - i);

/**
 * Call once per frame with the buildings currently hiding the character.
 * `occluders` holds footprint centres as flat (x, z) pairs; `cameraDistance` is camera → character.
 * Buildings ease in and out, and each keeps its uniform slot for as long as it is visible as a ghost.
 */
export function updateBuildingFade(dt: number, occluders: readonly number[], cameraDistance: number) {
  const strength = distanceFade(cameraDistance);
  for (const b of faded.values()) b.target = 0;

  for (let i = 0; i + 1 < occluders.length; i += 2) {
    const key = `${occluders[i]}_${occluders[i + 1]}`;
    let b = faded.get(key);
    if (!b) {
      const slot = freeSlots.pop();
      if (slot === undefined) continue; // more occluders than slots: the rest stay solid
      b = { x: occluders[i], z: occluders[i + 1], fade: 0, target: 0, slot };
      faded.set(key, b);
    }
    b.target = strength;
  }

  for (const [key, b] of faded) {
    const rate = b.target > b.fade ? FADE_IN_PER_S : FADE_OUT_PER_S;
    const step = rate * dt;
    b.fade = b.target > b.fade ? Math.min(b.target, b.fade + step) : Math.max(b.target, b.fade - step);
    if (b.fade <= 0 && b.target <= 0) {
      uOccBldg.value[b.slot].set(1e9, 1e9, 0);
      freeSlots.push(b.slot);
      faded.delete(key);
    } else {
      uOccBldg.value[b.slot].set(b.x, b.z, b.fade);
    }
  }
}
