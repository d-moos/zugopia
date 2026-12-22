/**
 * Streams: each `manifest.rivers` run as one smooth, mitred water ribbon with a flowing toy-water
 * shader, an earth-to-grass bank lip and distance-culled pebbles and grass tufts along both edges.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { bridgeHalfWidth, distToPath, PathIndex } from "./bridges";
import { splitMeshByCell } from "./cellSplit";
import { GlobalTerrainSampler, WorldManifest } from "./types";

/** The lake's uniform objects, shared so night colours and time drive the streams too. */
export interface WaterPalette {
  uTime: { value: number };
  uShallow: { value: THREE.Color };
  uMid: { value: THREE.Color };
  uFoam: { value: THREE.Color };
  uBed: { value: THREE.Color };
}

/** Surveyed 1.6 m brooks read as a pipe at toy scale, so nothing is drawn narrower than this (m). */
const MIN_WIDTH = 2.4;
const STEP = 1.5;
const BANK = 0.75;
const WATER_COLS = 5;
const CELL = 250;
const DETAIL_RANGE = 280;

interface Sample {
  x: number;
  z: number;
  /** Surveyed water line, then the drawn water height. */
  y: number;
  /** Unit normal in XZ and the mitre stretch along it. */
  nx: number;
  nz: number;
  miter: number;
  dist: number;
  hw: number;
  fade: number;
}

type Point = [number, number, number];

function hash(a: number, b: number): number {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Centripetal Catmull-Rom in XZ, height linear between the surveyed points (no vertical overshoot). */
function smoothRun(line: Point[]): Point[] {
  const out: Point[] = [];
  const curve = new THREE.CatmullRomCurve3(
    line.map(([x, , z]) => new THREE.Vector3(x, 0, z)),
    false,
    "centripetal"
  );
  const p = new THREE.Vector3();
  const segs = line.length - 1;
  for (let i = 0; i < segs; i++) {
    const [x0, y0, z0] = line[i];
    const [x1, y1, z1] = line[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / STEP));
    for (let k = 0; k < n; k++) {
      const f = k / n;
      curve.getPoint((i + f) / segs, p);
      out.push([p.x, y0 + (y1 - y0) * f, p.z]);
    }
  }
  out.push(line[segs]);
  return out;
}

function distToLine(x: number, z: number, line: Point[]): number {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, , az] = line[i];
    const dx = line[i + 1][0] - ax;
    const dz = line[i + 1][2] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

function buildRun(
  line: Point[],
  width: number,
  openStart: boolean,
  openEnd: boolean,
  ground: (x: number, z: number) => number
): Sample[] {
  const pts = smoothRun(line);
  const total: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    total.push(total[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]));
  }
  const len = total[total.length - 1];
  const baseHw = Math.max(width, MIN_WIDTH) * 0.5;

  const run: Sample[] = pts.map(([x, y, z], i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[i];
    const c = pts[Math.min(pts.length - 1, i + 1)];
    let ix = b[0] - a[0];
    let iz = b[2] - a[2];
    let ox = c[0] - b[0];
    let oz = c[2] - b[2];
    const il = Math.hypot(ix, iz);
    const ol = Math.hypot(ox, oz);
    if (il > 1e-4) (ix /= il), (iz /= il);
    else (ix = ox / (ol || 1)), (iz = oz / (ol || 1));
    if (ol > 1e-4) (ox /= ol), (oz /= ol);
    else (ox = ix), (oz = iz);
    let tx = ix + ox;
    let tz = iz + oz;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;

    const d = total[i];
    // Open ends (springs, pipe mouths) narrow and fade instead of stopping as a square cut.
    let taper = 1;
    if (openStart) taper = Math.min(taper, d / 7);
    if (openEnd) taper = Math.min(taper, (len - d) / 7);
    const wobble = 1 + 0.11 * Math.sin(d * 0.37 + x * 0.1) + 0.07 * Math.sin(d * 0.93 + z * 0.1);
    return {
      x,
      z,
      y: y + 0.2,
      nx: -tz,
      nz: tx,
      miter: Math.min(1.4, 1 / Math.max(0.2, tx * ix + tz * iz)),
      dist: d,
      hw: baseHw * wobble * (0.35 + 0.65 * taper),
      fade: Math.min(1, taper * 1.8),
    };
  });

  // Flat across, never under the drawn terrain mesh, and smoothed along so it does not ripple with it.
  const need = run.map((s) => {
    let h = -Infinity;
    for (const u of [-1, -0.5, 0, 0.5, 1]) {
      h = Math.max(h, ground(s.x + s.nx * u * s.hw, s.z + s.nz * u * s.hw));
    }
    return h + 0.07;
  });
  const raw = run.map((s, i) => Math.max(s.y, need[i]));
  for (let i = 0; i < run.length; i++) {
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, i - 3); k <= Math.min(run.length - 1, i + 3); k++) {
      sum += raw[k];
      n++;
    }
    run[i].y = Math.max(sum / n, need[i]);
  }
  return run;
}

function createWaterMaterial(palette: WaterPalette): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    // Plain object (not UniformsUtils.clone) so the lake's uniform objects stay shared.
    uniforms: {
      uTime: palette.uTime,
      uShallow: palette.uShallow,
      uMid: palette.uMid,
      uFoam: palette.uFoam,
      uBed: palette.uBed,
    },
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    vertexShader: `
      attribute float aFade;
      attribute float aHalf;
      varying vec2 vUv;
      varying float vFade;
      varying float vHalf;
      void main() {
        vUv = uv;
        vFade = aFade;
        vHalf = aHalf;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uShallow;
      uniform vec3 uMid;
      uniform vec3 uFoam;
      uniform vec3 uBed;
      varying vec2 vUv;
      varying float vFade;
      varying float vHalf;

      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), f.x), f.y);
      }

      void main() {
        // across in metres from the centre line, along in metres downstream
        float x = vUv.x * vHalf;
        float s = vUv.y - uTime * 1.3;
        float side = abs(vUv.x);
        float deep = 1.0 - smoothstep(0.15, 0.95, side);

        vec3 col = mix(uShallow, uMid, deep);
        // the night palette darkens the water, so the white has to come down with it
        float day = smoothstep(0.1, 0.6, uShallow.g);
        vec3 white = mix(uShallow * 1.7, uFoam, day);
        // pebbled bed showing through the shallows
        float stones = smoothstep(0.45, 0.75, noise(vec2(x * 3.2, vUv.y * 3.2)));
        col = mix(col, uBed * (0.8 + 0.3 * stones), (1.0 - deep) * 0.42);

        // long current lines drifting downstream, two speeds
        float a = noise(vec2(x * 2.6 + noise(vec2(s * 0.25, 3.0)) * 1.5, s * 0.55));
        float b = noise(vec2(x * 4.1 + 17.0, (vUv.y - uTime * 2.1) * 0.8));
        col = mix(col, white, smoothstep(0.66, 0.84, a) * 0.36);
        col = mix(col, white, smoothstep(0.76, 0.9, b) * 0.26);

        // wobbling foam lip along both banks
        float edge = (1.0 - side) * vHalf + (noise(vec2(s * 1.4, vUv.x * 3.0)) - 0.5) * 0.36;
        float foam = 1.0 - smoothstep(0.1, 0.34, edge);
        col = mix(col, white, foam * 0.85);

        float alpha = mix(0.9, 0.97, deep) * (1.0 - smoothstep(0.94, 1.0, side)) * vFade;
        gl_FragColor = vec4(col, alpha);
        // Does the output conversion when drawn straight to the screen; nothing when the post passes do it
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function mesh(
  pos: number[],
  idx: number[],
  attrs: Record<string, [number[], number]>,
  mat: THREE.Material
): THREE.Mesh {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  for (const [name, [data, size]] of Object.entries(attrs)) {
    geo.setAttribute(name, new THREE.Float32BufferAttribute(data, size));
  }
  geo.setIndex(idx);
  if (!attrs.normal) geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return new THREE.Mesh(geo, mat);
}

/** Joins two rows of `cols` vertices starting at `a` and `b` into quads facing up. */
function stitch(idx: number[], a: number, b: number, cols: number): void {
  for (let k = 0; k < cols - 1; k++) {
    idx.push(a + k, a + k + 1, b + k, a + k + 1, b + k + 1, b + k);
  }
}

interface Scatter {
  x: number;
  y: number;
  z: number;
  s: number;
  r: number;
  c: number;
}

function addScatter(
  group: THREE.Group,
  name: string,
  items: Scatter[],
  geo: THREE.BufferGeometry,
  colors: string[]
): void {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.8, flatShading: true });
  const palette = colors.map((c) => new THREE.Color(c));
  const cells = new Map<string, Scatter[]>();
  for (const it of items) {
    const key = `${Math.floor(it.x / CELL)},${Math.floor(it.z / CELL)}`;
    let list = cells.get(key);
    if (!list) cells.set(key, (list = []));
    list.push(it);
  }
  const dummy = new THREE.Object3D();
  for (const [key, list] of cells) {
    const [cx, cz] = key.split(",").map(Number);
    const ox = (cx + 0.5) * CELL;
    const oz = (cz + 0.5) * CELL;
    const oy = list[0].y;
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((it, i) => {
      dummy.position.set(it.x - ox, it.y - oy, it.z - oz);
      dummy.rotation.set(0, it.r, 0);
      dummy.scale.setScalar(it.s);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      inst.setColorAt(i, palette[it.c % palette.length]);
    });
    inst.computeBoundingSphere();
    inst.receiveShadow = true;
    inst.name = name;
    const lod = new THREE.LOD();
    lod.position.set(ox, oy, oz);
    lod.addLevel(inst, 0);
    lod.addLevel(new THREE.Object3D(), DETAIL_RANGE);
    group.add(lod);
  }
}

export function buildStreams(manifest: WorldManifest, sampler: GlobalTerrainSampler, palette: WaterPalette): THREE.Group {
  const group = new THREE.Group();
  group.name = "streams";
  const cs = manifest.meta.chunkSize;
  const ground = (x: number, z: number) => sampler.sampleRenderedMesh(x, z, cs);
  const inLake = (p: Point) => sampler.isLakeAt(p[0], p[2]);

  const waterPos: number[] = [];
  const waterUv: number[] = [];
  const waterFade: number[] = [];
  const waterHalf: number[] = [];
  const waterIdx: number[] = [];
  const bankPos: number[] = [];
  const bankCol: number[] = [];
  const bankIdx: number[] = [];
  const pebbles: Scatter[] = [];
  const tufts: Scatter[] = [];

  const earth = new THREE.Color("#8d7a55");
  const sand = new THREE.Color("#cdbd8c");
  const grass = new THREE.Color("#7fc04c");

  const riverIndex = new PathIndex(manifest.rivers);
  const decks = manifest.roadBridges || [];
  const deckIndex = new PathIndex(decks.map((b) => b.pts));
  const widestDeck = Math.max(3.4, ...decks.map(bridgeHalfWidth));

  manifest.rivers.forEach((source, li) => {
    if (source.length < 2) return;
    let line = source as Point[];
    // Downstream = falling height, so the current flows the right way.
    if (line[0][1] < line[line.length - 1][1]) line = [...line].reverse();
    // Stop at the first point inside the lake: the lake surface takes over from there.
    const mouth = line.findIndex((p, i) => i > 0 && inLake(p) && inLake(line[i - 1]));
    if (mouth > 0) line = line.slice(0, mouth + 1);
    if (line.length < 2) return;

    const joins = (p: Point) =>
      inLake(p) ||
      riverIndex.near(p[0], p[2], 2.5).some((oi) => oi !== li && distToLine(p[0], p[2], manifest.rivers[oi] as Point[]) < 2.5);
    const run = buildRun(
      line,
      manifest.riverWidths?.[li] ?? 11,
      !joins(line[0]),
      !joins(line[line.length - 1]),
      ground
    );

    run.forEach((s, i) => {
      const reach = s.hw * s.miter;
      const base = waterPos.length / 3;
      for (let k = 0; k < WATER_COLS; k++) {
        const u = (k / (WATER_COLS - 1)) * 2 - 1;
        waterPos.push(s.x + s.nx * u * reach, s.y, s.z + s.nz * u * reach);
        waterUv.push(u, s.dist);
        waterFade.push(s.fade);
        waterHalf.push(s.hw);
      }
      if (i > 0) stitch(waterIdx, base - WATER_COLS, base, WATER_COLS);

      // Bank lip on each side: wet sand under the water edge -> earth crest -> grass down to the ground.
      for (const side of [-1, 1]) {
        const at = (off: number): [number, number] => [s.x + s.nx * side * off, s.z + s.nz * side * off];
        const outer = (s.hw + BANK * s.fade) * s.miter;
        const [ix, iz] = at((s.hw - 0.3) * s.miter);
        const [mx, mz] = at((s.hw + 0.12) * s.miter);
        const [ox, oz] = at(outer);
        const oy = Math.max(s.y - 1.2, Math.min(s.y + 0.2, ground(ox, oz) + 0.02));
        const rows: [number, number, number, THREE.Color][] = [
          [ix, s.y - 0.08, iz, sand],
          [mx, s.y + 0.09 * s.fade, mz, earth],
          [ox, oy, oz, grass],
        ];
        // Keep the winding facing up on both sides of the stream.
        if (side < 0) rows.reverse();
        const bankBase = bankPos.length / 3;
        const tone = 0.93 + 0.14 * hash(i, li);
        for (const [x, y, z, c] of rows) {
          bankPos.push(x, y, z);
          bankCol.push(c.r * tone, c.g * tone, c.b * tone);
        }
        if (i > 0) stitch(bankIdx, bankBase - 6, bankBase, 3);

        const seed = li * 1000 + i + (side > 0 ? 0.5 : 0);
        const [bx, bz] = at(s.hw + 0.4);
        const underDeck = deckIndex
          .near(bx, bz, widestDeck + 0.6)
          .some((bi) => distToPath(bx, bz, decks[bi].pts).d < bridgeHalfWidth(decks[bi]) + 0.6);
        if (s.fade < 0.9 || underDeck) continue;
        if (hash(seed, 1) < 0.55) {
          const [px, pz] = at(s.hw + 0.05 + hash(seed, 2) * 0.4);
          pebbles.push({
            x: px,
            y: s.y + 0.04,
            z: pz,
            s: 0.1 + hash(seed, 3) ** 2 * 0.28,
            r: hash(seed, 4) * Math.PI * 2,
            c: Math.floor(hash(seed, 5) * 4),
          });
        }
        if (hash(seed, 6) < 0.3) {
          const [px, pz] = at(s.hw + 0.45 + hash(seed, 7) * 0.45);
          tufts.push({
            x: px,
            y: Math.max(ground(px, pz), s.y - 0.5),
            z: pz,
            s: 0.55 + hash(seed, 8) * 0.6,
            r: hash(seed, 9) * Math.PI * 2,
            c: Math.floor(hash(seed, 10) * 3),
          });
        }
      }
    });
  });

  if (waterPos.length === 0) return group;

  const bank = mesh(
    bankPos,
    bankIdx,
    { color: [bankCol, 3] },
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide })
  );
  bank.name = "river-bank";
  bank.receiveShadow = true;

  const water = mesh(
    waterPos,
    waterIdx,
    { uv: [waterUv, 2], aFade: [waterFade, 1], aHalf: [waterHalf, 1] },
    createWaterMaterial(palette)
  );
  water.name = "river";
  water.renderOrder = 1;
  group.add(splitMeshByCell(bank), splitMeshByCell(water));

  const pebbleGeo = new THREE.DodecahedronGeometry(1, 0);
  pebbleGeo.scale(1, 0.55, 0.85);
  addScatter(group, "river-pebbles", pebbles, pebbleGeo, ["#d8d2c4", "#b9b3a6", "#c9b99a", "#9aa0a3"]);

  // Three leaning blades
  const blade = (lean: number, turn: number, h: number) => {
    const g = new THREE.ConeGeometry(0.09, h, 4);
    g.translate(0, h * 0.5, 0);
    g.rotateZ(lean);
    g.rotateY(turn);
    return g;
  };
  const tuftGeo = mergeGeometries([blade(0.05, 0, 0.75), blade(0.4, 1.9, 0.55), blade(0.35, 4.1, 0.6)])!;
  addScatter(group, "river-tufts", tufts, tuftGeo, ["#6fb83f", "#8fce4e", "#5aa844"]);

  return group;
}
