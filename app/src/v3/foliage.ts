import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GlobalTerrainSampler } from "./types";
import { ChunkManager } from "./chunkManager";
import { applyOcclusionCutout } from "./occlusionCutout";
import { MAP } from "../maps";

/*
 * Trees: seven crown shapes + one trunk, instanced per 500 m chunk. Which shape, size and shade a
 * tree gets follows general rules only: the species / habitat code in the chunk data (see TREE CODES
 * in data_pipeline/tlm_layers/extra_trees.py), ground height and a hash of the position.
 */

type CrownShape = "round" | "spread" | "oval" | "weeping" | "spruce" | "fir" | "pine";

/** Unit-scale tree heights: extra_trees.py sizes measured trees against these (RENDER_H_PER_S). */
const BROAD_HEIGHT = 5.35;
const CONIFER_HEIGHT = 7.31;

interface Lobe { x: number; y: number; z: number; rx: number; ry: number; rz: number }

function lobeGeometry(l: Lobe, detail = 1): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1.0, detail);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const bump = 1.0 + 0.1 * Math.sin(vx * 4.8 + vy * 3.9) * Math.cos(vz * 4.5);
    pos.setXYZ(i, vx * l.rx * bump + l.x, vy * l.ry * bump + l.y, vz * l.rz * bump + l.z);
  }
  g.computeVertexNormals();
  return g;
}

/** Scalloped cone tier, flat shaded like the rest of the toy look. */
function tierGeometry(y: number, r: number, h: number, phase: number, far = false): THREE.BufferGeometry {
  const g = far ? new THREE.ConeGeometry(r * 1.04, h, 6, 1, true) : new THREE.ConeGeometry(r, h, 10, 1);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    let k = 1.0;
    if (!far && Math.hypot(vx, vz) > 0.05) {
      const normH = (vy + h * 0.5) / h;
      k += (1.0 - normH) * 0.14 * Math.sin(Math.atan2(vz, vx) * 6 + phase);
    }
    pos.setXYZ(i, vx * k, vy + y, vz * k);
  }
  g.computeVertexNormals();
  // IcosahedronGeometry is non-indexed; keep every part alike so they can be merged
  const flat = g.toNonIndexed();
  g.dispose();
  return flat;
}

/**
 * Merges the parts, stretches the result to the family height and bakes the vertex AO
 * (`bottom` -> `top` by height and by how much a face looks up). The hue comes per instance.
 */
function crownGeometry(
  parts: THREE.BufferGeometry[],
  height: number,
  bottom: THREE.Color,
  top: THREE.Color
): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  merged.computeBoundingBox();
  const k = height / merged.boundingBox!.max.y;
  merged.scale(1, k, 1);

  const pos = merged.attributes.position;
  const norm = merged.attributes.normal;
  const y0 = merged.boundingBox!.min.y * k;
  const colors = new Float32Array(pos.count * 3);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const heightT = Math.max(0, Math.min(1, (pos.getY(i) - y0) / (height - y0)));
    const upT = Math.max(0, Math.min(1, norm.getY(i) * 0.5 + 0.5));
    tmp.copy(bottom).lerp(top, Math.pow(heightT * 0.65 + upT * 0.35, 0.9));
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return merged;
}

/**
 * The crown shapes. `far`: the same outlines with about a quarter of the triangles, for trees that are
 * only a few pixels high (ChunkManager swaps them in; the instances stay the same).
 */
function createCrownGeometries(far = false): Record<CrownShape, THREE.BufferGeometry> {
  const leafTop = new THREE.Color("#ffffdc");
  const leafBot = new THREE.Color("#4d8260");
  const needleTop = new THREE.Color("#ffffff");
  const needleBot = new THREE.Color().setRGB(0.14, 0.22, 0.32);
  // A plain icosahedron lies inside the rounder shape: a little larger, it covers the same area
  const lobe = (l: Lobe) =>
    far ? lobeGeometry({ ...l, rx: l.rx * 1.07, ry: l.ry * 1.07, rz: l.rz * 1.07 }, 0) : lobeGeometry(l);
  const broad = (lobes: Lobe[], extra: THREE.BufferGeometry[] = []) =>
    crownGeometry([...lobes.map(lobe), ...extra], BROAD_HEIGHT, leafBot, leafTop);
  const tiers = (list: [number, number, number][]) =>
    crownGeometry(
      list.map(([y, r, h], i) => tierGeometry(y, r, h, i * 1.1, far)),
      CONIFER_HEIGHT,
      needleBot,
      needleTop
    );

  // Hanging curtain of the weeping shape: an open flared tube under the dome
  const skirt = new THREE.CylinderGeometry(1.5, 1.85, 2.3, 11, 1, true);
  const sp = skirt.attributes.position;
  for (let i = 0; i < sp.count; i++) {
    if (sp.getY(i) < 0) sp.setY(i, sp.getY(i) + 0.45 * Math.sin(Math.atan2(sp.getZ(i), sp.getX(i)) * 4));
  }
  skirt.translate(0, 2.75, 0);
  skirt.computeVertexNormals();
  const curtain = skirt.toNonIndexed();
  skirt.dispose();

  return {
    round: broad([
      { x: 0.0, y: 3.35, z: 0.0, rx: 1.55, ry: 1.2, rz: 1.55 },
      { x: 0.1, y: 4.15, z: 0.05, rx: 1.08, ry: 0.88, rz: 1.08 },
      { x: -0.75, y: 3.1, z: 0.35, rx: 1.0, ry: 0.86, rz: 1.0 },
    ]),
    spread: broad([
      { x: 0.0, y: 3.55, z: 0.0, rx: 1.65, ry: 1.15, rz: 1.65 },
      { x: 1.15, y: 3.0, z: 0.4, rx: 1.2, ry: 0.85, rz: 1.2 },
      { x: -1.1, y: 3.15, z: -0.45, rx: 1.25, ry: 0.9, rz: 1.25 },
    ]),
    oval: broad([
      { x: 0.0, y: 3.15, z: 0.0, rx: 1.3, ry: 1.55, rz: 1.3 },
      { x: 0.08, y: 4.4, z: 0.0, rx: 0.88, ry: 1.0, rz: 0.88 },
    ]),
    weeping: broad([{ x: 0.0, y: 3.85, z: 0.0, rx: 1.65, ry: 1.15, rz: 1.65 }], [curtain]),
    spruce: tiers([
      [2.2, 1.6, 2.1],
      [3.5, 1.3, 2.0],
      [4.7, 1.0, 1.9],
      [5.9, 0.68, 1.8],
    ]),
    fir: tiers([
      [2.35, 1.98, 2.35],
      [4.05, 1.54, 2.15],
      [5.55, 1.06, 1.95],
    ]),
    pine: crownGeometry(
      [
        lobe({ x: 0.0, y: 5.5, z: 0.0, rx: 1.95, ry: 0.85, rz: 1.95 }),
        lobe({ x: 0.55, y: 6.3, z: 0.2, rx: 1.15, ry: 0.6, rz: 1.15 }),
        lobe({ x: -0.95, y: 4.55, z: -0.3, rx: 1.0, ry: 0.48, rz: 1.0 }),
      ],
      CONIFER_HEIGHT,
      needleBot,
      needleTop
    ),
  };
}

/** Flared tree trunk (~24 tris); grey root-to-canopy AO, the bark hue comes per instance. */
function createTrunkGeometry(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.28, 0.52, 2.7, 6, 1);
  g.translate(0, 1.35, 0);
  const pos = g.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const v = 0.55 + 0.45 * Math.min(1, pos.getY(i) / 2.7);
    colors[i * 3] = v;
    colors[i * 3 + 1] = v;
    colors[i * 3 + 2] = v;
  }
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

/** Subtle organic breeze sway injected into fast MeshStandardMaterial */
export function injectWindSway(
  mat: THREE.Material,
  uTime: { value: number },
  amplitude = 0.14,
  heightStart = 1.6
) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = uTime;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nuniform float uWindTime;`)
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        float swayMask = clamp((transformed.y - ${heightStart.toFixed(2)}) * 0.35, 0.0, 1.3);
        #ifdef USE_INSTANCING
          vec3 wOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #else
          vec3 wOrigin = vec3(0.0);
        #endif
        float phase = wOrigin.x * 0.07 + wOrigin.z * 0.06 + uWindTime * 1.65;
        transformed.x += sin(phase) * ${amplitude.toFixed(3)} * swayMask;
        transformed.z += cos(phase * 0.82) * ${(amplitude * 0.7).toFixed(3)} * swayMask;
        `
      );
  };
}

/** One kind of tree: crown shape, shades, width / height factors and trunk. */
interface TreeLook {
  shape: CrownShape;
  colors: THREE.Color[];
  w: number;
  h: number;
  bark: THREE.Color;
  trunkW: number;
  trunkH: number;
}

const BARK = new THREE.Color("#8f5c3b");

function look(shape: CrownShape, colors: string[], o: Partial<Omit<TreeLook, "shape" | "colors">> = {}): TreeLook {
  return { shape, colors: colors.map((c) => new THREE.Color(c)), w: 1, h: 1, bark: BARK, trunkW: 1, trunkH: 1, ...o };
}

const LOOKS = {
  maple: look("round", ["#63c752", "#79d959", "#52b349", "#8de063"], { w: 1.08 }),
  broad: look("spread", ["#4fae46", "#68bd48", "#449b45", "#7cc44c"], { w: 1.08, trunkW: 1.2 }),
  linden: look("oval", ["#9bdc55", "#83cf52", "#b0e05e"], { w: 1.05 }),
  beech: look("oval", ["#4a9e48", "#5cac42", "#3f8f4c", "#6fb248"], { w: 1.2 }),
  woodRound: look("round", ["#55aa46", "#469a4a", "#6cb847"], { w: 1.1 }),
  birch: look("oval", ["#bfe766", "#a9df6a", "#cdea72"], {
    w: 0.74, h: 1.08, bark: new THREE.Color("#ece7da"), trunkW: 0.6, trunkH: 1.15,
  }),
  willow: look("weeping", ["#a9d878", "#bcdd80", "#96cf74"], { w: 1.05, trunkW: 1.15 }),
  poplar: look("oval", ["#6bbd4a", "#58ac48"], { w: 0.55, h: 1.18, trunkH: 0.8 }),
  fruit: look("round", ["#8fd455", "#a3dc5a", "#78c94f"], { w: 0.82, h: 0.8, trunkH: 0.86, trunkW: 0.8 }),
  blossom: look("round", ["#ffbad0", "#ffd3e0", "#fff0ea", "#f8a9c6"], { w: 0.92, h: 0.9, trunkH: 0.9 }),
  purple: look("spread", ["#a5566a", "#8f4a66", "#b46a68"], { w: 0.95 }),
  spruce: look("spruce", ["#4d9a64", "#3f8a60", "#5aa765", "#377b5c"]),
  fir: look("fir", ["#68bf6e", "#55a866", "#479a6c", "#7cc56a"]),
  pine: look("pine", ["#6f9e55", "#7fa858", "#5e9058"], {
    bark: new THREE.Color("#b06a40"), trunkW: 0.85, trunkH: 1.8,
  }),
  larch: look("spruce", ["#a6d262", "#bcd65e", "#93c964"], { w: 0.95 }),
  yew: look("oval", ["#3c7d4c", "#46875a", "#34704a"], { w: 0.62, h: 1.25, trunkH: 0.7 }),
} satisfies Record<string, TreeLook>;

type LookName = keyof typeof LOOKS;
type Mix = [LookName, number][];

function fract(v: number): number {
  return v - Math.floor(v);
}

/** Stable 0..1 from a position, so a tree keeps its look when the data around it changes. */
function hashAt(x: number, z: number, salt: number): number {
  return fract(Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453);
}

/** Smooth 0..1 noise: neighbouring trees share it, which makes stands instead of confetti. */
function standNoise(x: number, z: number, cell: number, salt: number): number {
  const gx = x / cell;
  const gz = z / cell;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = THREE.MathUtils.smoothstep(gx - ix, 0, 1);
  const fz = THREE.MathUtils.smoothstep(gz - iz, 0, 1);
  const a = hashAt(ix, iz, salt);
  const b = hashAt(ix + 1, iz, salt);
  const c = hashAt(ix, iz + 1, salt);
  const d = hashAt(ix + 1, iz + 1, salt);
  return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
}

function pickFrom(mix: Mix, r: number): LookName {
  let total = 0;
  for (const [, w] of mix) total += w;
  let acc = r * total;
  for (const [name, w] of mix) {
    acc -= w;
    if (acc <= 0) return name;
  }
  return mix[0][0];
}

/** Sub-alpine ground: the map's mountain line (regions.json mountainY), same line as in extra_trees.py. */
const HIGH_Y = MAP.mountainY ?? Infinity;
/** Ground this close above the lake counts as lakeside. */
const SHORE_Y = 1.6;

/** TREE CODES -> look. `y` is the ground height above the lake. */
function chooseLook(code: number, x: number, y: number, z: number): LookName {
  const r = hashAt(x, z, 1);
  switch (code) {
    case 2: return "blossom";
    case 3: return "broad";
    case 4: return "linden";
    case 5: return r < 0.7 ? "maple" : "linden";
    case 6: return "birch";
    case 7: return "willow";
    case 8: return "poplar";
    case 9: return "fruit";
    case 10: return "purple";
    case 11: return "spruce";
    case 12: return "fir";
    case 13: return "pine";
    case 14: return "larch";
    case 15: return "yew";
    case 16: // forest broadleaf: beech patches, a few birches at the light edges
      return pickFrom(
        standNoise(x, z, 55, 2) < 0.55
          ? [["beech", 8], ["woodRound", 2]]
          : [["woodRound", 5], ["beech", 3], ["linden", 1], ["birch", 0.6]],
        r
      );
    case 1:
    case 17: {
      // conifers grow in stands: mostly one species per patch
      const stand = standNoise(x, z, 75, 3);
      if (y > HIGH_Y) {
        if (stand > 0.72) return pickFrom([["larch", 6], ["spruce", 3], ["pine", 1]], r);
        return pickFrom(stand < 0.45 ? [["spruce", 9], ["fir", 1]] : [["fir", 6], ["spruce", 4]], r);
      }
      if (code === 1) return pickFrom([["spruce", 3], ["fir", 4], ["pine", 2], ["yew", 2]], r);
      if (stand > 0.7) return pickFrom([["pine", 6], ["fir", 2], ["larch", 1]], r);
      return pickFrom(stand < 0.45 ? [["spruce", 8], ["fir", 2]] : [["fir", 8], ["spruce", 2]], r);
    }
    default: {
      // code 0: a broadleaf of unknown species (streets, gardens, parks)
      if (y < SHORE_Y && r < 0.3) return "willow";
      if (y > HIGH_Y) return pickFrom([["beech", 4], ["maple", 3], ["birch", 1]], hashAt(x, z, 4));
      return pickFrom(
        [["maple", 30], ["linden", 20], ["broad", 17], ["beech", 9], ["fruit", 9], ["birch", 7], ["blossom", 5], ["poplar", 2], ["purple", 2]],
        hashAt(x, z, 4)
      );
    }
  }
}

export interface TreeLibrary {
  trunkGeo: THREE.BufferGeometry;
  crownGeos: Record<CrownShape, THREE.BufferGeometry>;
  farCrownGeos: Record<CrownShape, THREE.BufferGeometry>;
  trunkMat: THREE.MeshStandardMaterial;
  crownMat: THREE.MeshStandardMaterial;
}

/** One low bush, 1 x 1 x 1 m on the ground (hedges.layer.ts scales it); same baked shading as the crowns. */
export function createBushGeometry(): THREE.BufferGeometry {
  const lobe = lobeGeometry({ x: 0, y: 0.38, z: 0, rx: 0.5, ry: 0.6, rz: 0.5 });
  // Drop the triangles that would be under the ground
  const p = lobe.attributes.position.array;
  const keep: number[] = [];
  for (let i = 0; i < p.length; i += 9) {
    if (Math.max(p[i + 1], p[i + 4], p[i + 7]) > 0) for (let k = 0; k < 9; k++) keep.push(p[i + k]);
  }
  lobe.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(keep, 3));
  g.computeVertexNormals();
  return crownGeometry([g], 1, new THREE.Color("#4d8260"), new THREE.Color("#ffffdc"));
}

/** Shared by all chunks: never dispose these with a chunk. */
export function createTreeLibrary(uTime: { value: number }): TreeLibrary {
  const trunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78 });
  const crownMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.46, metalness: 0.04 });
  injectWindSway(crownMat, uTime, 0.13, 1.7);
  // Trees have no footprint: they get the soft hole around the character instead
  applyOcclusionCutout(trunkMat, "hole");
  applyOcclusionCutout(crownMat, "hole");
  return { trunkGeo: createTrunkGeometry(), crownGeos: createCrownGeometries(), farCrownGeos: createCrownGeometries(true), trunkMat, crownMat };
}

/** The crowns of one shape in a chunk, with both versions of that shape. */
export interface ChunkCrown {
  mesh: THREE.InstancedMesh;
  near: THREE.BufferGeometry;
  far: THREE.BufferGeometry;
}

interface PlacedTree {
  x: number;
  y: number;
  z: number;
  s: number;
  /** Natural height spread, shared by trunk and crown so they stay joined */
  tall: number;
  look: TreeLook;
}

/**
 * Instanced meshes and trunk colliders (x, z, radius) for one chunk's tree records
 * (5 floats: x, y, z, crown diameter, tree code).
 */
export function buildChunkTrees(
  data: Float32Array,
  sampler: GlobalTerrainSampler,
  lib: TreeLibrary
): { trunks: THREE.InstancedMesh | null; crowns: ChunkCrown[]; colliders: Float32Array } {
  const trees: PlacedTree[] = [];
  const perShape = new Map<CrownShape, PlacedTree[]>();
  for (let i = 0; i + 4 < data.length; i += 5) {
    const x = data[i];
    const z = data[i + 2];
    const y = sampler.sample(x, z);
    if (sampler.isLakeAt(x, z, 0.4499)) continue;
    const code = Math.round(data[i + 4]);
    const name = chooseLook(code, x, y, z);

    // Size: the surveyed / measured crown, plus natural spread; woods also get young trees
    let s = Math.max(0.75, Math.min(1.8, data[i + 3] / 5.5));
    const r = hashAt(x, z, 5);
    s *= 0.9 + 0.2 * r;
    const inWood = code === 16 || code === 17 || (code === 1 && y > HIGH_Y);
    if (inWood && hashAt(x, z, 6) < 0.14) s *= 0.62;
    // MAX_TRUNK_RADIUS in chunkManager.ts relies on this upper bound
    s = Math.min(1.85, s);

    const t: PlacedTree = { x, y, z, s, tall: 0.9 + 0.2 * hashAt(x, z, 8), look: LOOKS[name] };
    trees.push(t);
    let list = perShape.get(t.look.shape);
    if (!list) perShape.set(t.look.shape, (list = []));
    list.push(t);
  }

  const colliders = new Float32Array(trees.length * 3);
  if (trees.length === 0) return { trunks: null, crowns: [], colliders };

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  const trunks = new THREE.InstancedMesh(lib.trunkGeo, lib.trunkMat, trees.length);
  trees.forEach((t, i) => {
    const width = Math.min(1.85, t.s * t.look.trunkW);
    dummy.position.set(t.x, t.y - 0.18, t.z);
    dummy.rotation.set(0, hashAt(t.x, t.z, 7) * Math.PI * 2, 0);
    dummy.scale.set(width * 0.95, t.s * 1.05 * t.look.trunkH * t.look.h * t.tall, width * 0.95);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    trunks.setColorAt(i, t.look.bark);
    // Trunk collision circle at knee height (trunk tapers 0.52 -> 0.28 before scaling)
    colliders[i * 3] = t.x;
    colliders[i * 3 + 1] = t.z;
    colliders[i * 3 + 2] = 0.44 * width;
  });
  trunks.name = "tree-trunk";
  trunks.computeBoundingSphere();

  const crowns: ChunkCrown[] = [];
  for (const [shape, list] of perShape) {
    const mesh = new THREE.InstancedMesh(lib.crownGeos[shape], lib.crownMat, list.length);
    list.forEach((t, i) => {
      dummy.position.set(t.x, t.y - 0.18, t.z);
      // A slight lean keeps rows of equal shapes from looking stamped
      dummy.rotation.set(
        (hashAt(t.x, t.z, 9) - 0.5) * 0.1,
        hashAt(t.x, t.z, 7) * Math.PI * 2,
        (hashAt(t.x, t.z, 10) - 0.5) * 0.1
      );
      dummy.scale.set(t.s * t.look.w, t.s * t.look.h * t.tall, t.s * t.look.w);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      const shade = Math.floor(hashAt(t.x, t.z, 11) * t.look.colors.length);
      // Whole stands drift lighter or darker; each tree a little on top
      const light = 0.84 + 0.24 * standNoise(t.x, t.z, 38, 12) + 0.08 * hashAt(t.x, t.z, 13);
      mesh.setColorAt(i, color.copy(t.look.colors[shade]).multiplyScalar(light));
    });
    mesh.name = `tree-crown-${shape}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    crowns.push({ mesh, near: lib.crownGeos[shape], far: lib.farCrownGeos[shape] });
  }

  return { trunks, crowns, colliders };
}

/** Look of the tufts on a field: colours, width, height, how many of the places grow one, share with a flower. */
interface TuftLook {
  colors: THREE.Color[];
  w: number;
  h: number;
  fill: number;
  flowers: number;
}

const tuft = (colors: string[], w: number, h: number, fill: number, flowers: number): TuftLook => ({
  colors: colors.map((c) => new THREE.Color(c)), w, h, fill, flowers,
});

// The lawn greens were picked as tints of a green blade: keep that exact look on a white one
const BLADE = new THREE.Color("#7cd14d");
const LAWN = tuft(["#7dd44e", "#93e05c", "#68bf43", "#a8ea6a"], 1, 1, 1, 0.24);
LAWN.colors.forEach((c) => c.multiply(BLADE));

/** By field kind (bake_fields.py): what grows is what the ground shader paints underneath. */
const FIELD_TUFTS: TuftLook[] = [
  tuft(["#3f8a34", "#4f9a3a", "#5fa845"], 1.25, 2.3, 1, 0), // maize
  tuft(["#3f8a3c", "#57a048"], 1.6, 0.7, 1, 0), // potatoes, beet
  tuft(["#e0b552", "#edc968", "#d3a548"], 1.15, 1.45, 1, 0), // ripe cereal
  tuft(["#8a6a48"], 1, 1, 0, 0), // ploughed: bare
  tuft(["#efdc3c", "#e2cf34", "#a9bd3e"], 1.2, 1.4, 1, 0), // rape
  tuft(["#5fae46", "#74bd52"], 1, 0.9, 1, 0), // young cereal
  { ...LAWN, h: 0.55, fill: 0.35, flowers: 0 }, // ley
  { ...LAWN, h: 1.35, fill: 1, flowers: 0.6 }, // hay meadow
  { ...LAWN, h: 0.7, fill: 0.7, flowers: 0.1 }, // pasture
  tuft(["#9cab4e", "#b9aa5c", "#7f9c48"], 1.1, 2.0, 1, 0.05), // wet meadow, reed
];

/**
 * Cadastral-Masked Living 3D Grass & Wildflower Ring around the player (~72m radius):
 * Uses ChunkManager.isGrassAt(wx, wz) so grass tufts & daisies ONLY sprout on real surveyed
 * gardens, parks, lawns & Zugerberg meadows — NEVER on asphalt, cobblestones, or sidewalks!
 */
export class LivingGroundCover {
  public readonly group = new THREE.Group();
  private readonly grassInst: THREE.InstancedMesh;
  private readonly flowerInst: THREE.InstancedMesh;
  private readonly sampler: GlobalTerrainSampler;
  private readonly chunks: ChunkManager;
  private lastCellX = 999999;
  private lastCellZ = 999999;

  constructor(
    sampler: GlobalTerrainSampler,
    chunks: ChunkManager,
    uTime: { value: number }
  ) {
    this.sampler = sampler;
    this.chunks = chunks;

    const blades: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const b = new THREE.ConeGeometry(0.14, 0.62, 3);
      b.translate(0, 0.31, 0);
      const ang = (i / 3) * Math.PI * 2;
      b.rotateZ(0.24);
      b.rotateY(ang);
      b.translate(Math.cos(ang) * 0.14, 0, Math.sin(ang) * 0.14);
      blades.push(b);
    }
    const tuftGeo = mergeGeometries(blades, false);
    blades.forEach((b) => b.dispose());

    const grassMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.52 });
    injectWindSway(grassMat, uTime, 0.1, 0.05);

    this.grassInst = new THREE.InstancedMesh(tuftGeo, grassMat, 900);
    this.grassInst.receiveShadow = true;
    this.grassInst.frustumCulled = false;

    const flGeo = new THREE.OctahedronGeometry(0.18, 0);
    flGeo.scale(1.15, 0.65, 1.15);
    flGeo.translate(0, 0.24, 0);
    const flMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.42 });
    injectWindSway(flMat, uTime, 0.08, 0.02);

    this.flowerInst = new THREE.InstancedMesh(flGeo, flMat, 280);
    this.flowerInst.frustumCulled = false;

    this.group.add(this.grassInst, this.flowerInst);
  }

  private hash(ix: number, iz: number): number {
    const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453;
    return n - Math.floor(n);
  }

  public forceRefresh() {
    this.lastCellX = 999999;
  }

  public update(px: number, pz: number) {
    const STEP = 3.5;
    const cx = Math.floor(px / STEP);
    const cz = Math.floor(pz / STEP);
    if (Math.abs(cx - this.lastCellX) < 3 && Math.abs(cz - this.lastCellZ) < 3) return;
    this.lastCellX = cx;
    this.lastCellZ = cz;

    const dummy = new THREE.Object3D();
    const fColors = [
      new THREE.Color("#fff4a3"),
      new THREE.Color("#ffacc4"),
      new THREE.Color("#ffffff"),
      new THREE.Color("#ffd099"),
      new THREE.Color("#d9bdff"),
    ];

    let gi = 0;
    let fi = 0;
    const R = 19; // +/- 66m ring

    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        if (dx * dx + dz * dz > R * R) continue;
        const gx = cx + dx;
        const gz = cz + dz;
        const h1 = this.hash(gx, gz);
        if (h1 < 0.28) continue;

        const wx = (gx + (h1 - 0.5) * 0.82) * STEP;
        const wz = (gz + (this.hash(gx + 19, gz - 7) - 0.5) * 0.82) * STEP;

        const wy = this.sampler.sample(wx, wz);
        if (this.sampler.isLakeAt(wx, wz, 0.4999)) continue;
        // STRICT cadastral grass check — never sprouts on asphalt, cobblestones, or sidewalks!
        const field = this.chunks.grassFieldAt(wx, wz);
        if (field < 0) continue;
        const look = field === 0 ? LAWN : (FIELD_TUFTS[Math.floor((field - 1) / 12)] ?? LAWN);
        const h2 = this.hash(gx + 5, gz + 3);
        if (h2 >= look.fill) continue;
        if (this.chunks.hitsBuilding(wx, wz)) continue;

        const scale = 0.78 + h2 * 0.75;
        dummy.position.set(wx, wy - 0.04, wz);
        dummy.rotation.set(0, h1 * Math.PI * 2, 0);
        dummy.scale.set(scale * look.w, scale * look.h * (0.85 + h1 * 0.4), scale * look.w);
        dummy.updateMatrix();

        if (gi < this.grassInst.count) {
          this.grassInst.setMatrixAt(gi, dummy.matrix);
          this.grassInst.setColorAt(gi, look.colors[Math.floor(h1 * 40) % look.colors.length]);
          gi++;
        }

        if (h1 > 1 - look.flowers && fi < this.flowerInst.count) {
          const fx = wx + 0.35;
          const fz = wz - 0.25;
          if (this.chunks.isGrassAt(fx, fz) && !this.chunks.hitsBuilding(fx, fz)) {
            dummy.position.set(fx, wy, fz);
            dummy.scale.setScalar(0.85 + this.hash(gx - 3, gz + 11) * 0.67);
            dummy.updateMatrix();
            this.flowerInst.setMatrixAt(fi, dummy.matrix);
            this.flowerInst.setColorAt(fi, fColors[Math.floor(h1 * 100) % fColors.length]);
            fi++;
          }
        }
      }
    }

    dummy.position.set(0, -999, 0);
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();
    for (let i = gi; i < this.grassInst.count; i++) this.grassInst.setMatrixAt(i, dummy.matrix);
    for (let i = fi; i < this.flowerInst.count; i++) this.flowerInst.setMatrixAt(i, dummy.matrix);

    this.grassInst.instanceMatrix.needsUpdate = true;
    if (this.grassInst.instanceColor) this.grassInst.instanceColor.needsUpdate = true;
    this.flowerInst.instanceMatrix.needsUpdate = true;
    if (this.flowerInst.instanceColor) this.flowerInst.instanceColor.needsUpdate = true;
  }
}
