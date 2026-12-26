/**
 * Shared helpers for the swissTLM3D plug-in layers (tlmAreas / tlmSports / tlmWater / tlmObjects).
 * Not a layer itself (no `.layer.ts` suffix), so the layer glob ignores it.
 *
 * - Everything is merged into ONE mesh per (500 m world cell × material). A cell is only a list of what
 *   stands in it until the player comes within `viewDist`; then its mesh is built (one per frame at most),
 *   and thrown away again once the player is far off. It casts shadows only within `shadowDist`.
 * - Props are low-poly prototypes with baked vertex colours, so one MeshStandardMaterial draws them all.
 * - Ground decals are draped on the terrain AS DRAWN (`sampleRenderedMesh`, ~8 m quads), tessellated
 *   finely, lifted a few cm and drawn with polygonOffset so they never z-fight.
 * - Add `?tlmoff=1` to the URL to switch all TLM layers off (or `?tlmoff=sports,water` for some), for
 *   frame-rate comparisons.
 */
import * as THREE from "three";
import { TERRAIN_CHUNK_SEGS, type GlobalTerrainSampler } from "../types";
import { hudLive } from "../../ui/hud/hudBridge";
import { dataUrl } from "../../maps";
import { releaseAfterUpload } from "../releaseGeometry";

export const CELL = 500;

export function tlmLayerDisabled(name: string): boolean {
  if (typeof location === "undefined") return false;
  const v = new URLSearchParams(location.search).get("tlmoff");
  if (v === null) return false;
  if (v === "" || v === "1" || v === "all" || v === "true") return true;
  return v.split(",").map((s) => s.trim()).includes(name);
}

export async function loadTlmJson<T>(file: string): Promise<T | null> {
  try {
    const resp = await fetch(dataUrl(`tlm/${file}`));
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

/** A prototype: non-indexed triangles with per-vertex colours. */
export interface Proto {
  pos: Float32Array;
  nrm: Float32Array;
  col: Float32Array;
}

/** Bake geometry parts (each with one colour) into a prototype. */
export function makeProto(parts: [THREE.BufferGeometry, THREE.ColorRepresentation][]): Proto {
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const c = new THREE.Color();
  for (const [g0, color] of parts) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    const p = g.getAttribute("position");
    const n = g.getAttribute("normal");
    c.set(color);
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nrm.push(n.getX(i), n.getY(i), n.getZ(i));
      col.push(c.r, c.g, c.b);
    }
    if (g !== g0) g.dispose();
    g0.dispose();
  }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), col: new Float32Array(col) };
}

/** Box with its base at y = 0 (centre x/z) unless `y0` is given. */
export function boxAt(w: number, h: number, d: number, x = 0, y0 = 0, z = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y0 + h / 2, z);
  return g;
}

/** Triangular prism roof along X: width w (x), depth d (z), ridge height h, base at y0. */
export function gableAt(w: number, d: number, h: number, y0: number, x = 0, z = 0): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-d / 2, 0);
  s.lineTo(d / 2, 0);
  s.lineTo(0, h);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false });
  g.translate(0, 0, -w / 2);
  g.rotateY(Math.PI / 2);
  g.translate(x, y0, z);
  return g;
}

/** Floats per loose triangle: 9 position, 3 normal, 3 colour. */
const TRI = 15;

/** What stands in one cell, for one material. */
class Bucket {
  protos: { proto: Proto; matrix: THREE.Matrix4; tint: [number, number, number] }[] = [];
  tris: number[] | Float32Array = [];

  get vertexCount(): number {
    let n = (this.tris.length / TRI) * 3;
    for (const p of this.protos) n += p.proto.pos.length / 3;
    return n;
  }

  geometry(): THREE.BufferGeometry {
    const size = this.vertexCount * 3;
    const pos = new Float32Array(size);
    const nrm = new Float32Array(size);
    const col = new Float32Array(size);
    const nm = new THREE.Matrix3();
    const v = new THREE.Vector3();
    let o = 0;
    for (const { proto, matrix, tint } of this.protos) {
      nm.getNormalMatrix(matrix);
      for (let i = 0; i < proto.pos.length; i += 3, o += 3) {
        v.set(proto.pos[i], proto.pos[i + 1], proto.pos[i + 2]).applyMatrix4(matrix).toArray(pos, o);
        v.set(proto.nrm[i], proto.nrm[i + 1], proto.nrm[i + 2]).applyMatrix3(nm).normalize().toArray(nrm, o);
        for (let k = 0; k < 3; k++) col[o + k] = proto.col[i + k] * tint[k];
      }
    }
    const t = this.tris;
    for (let i = 0; i < t.length; i += TRI) {
      for (let k = 0; k < 9; k++, o++) {
        pos[o] = t[i + k];
        nrm[o] = t[i + 9 + (k % 3)];
        col[o] = t[i + 12 + (k % 3)];
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/**
 * Collects props and triangles per (cell, material slot); the cells turn into meshes near the player.
 */
export class SectorBuilder {
  private buckets = new Map<string, Bucket>();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly s = new THREE.Vector3();
  private readonly t = new THREE.Vector3();
  private readonly tint = new THREE.Color();

  private bucket(slot: string, x: number, z: number): Bucket {
    const key = `${slot}|${Math.floor(x / CELL)}|${Math.floor(z / CELL)}`;
    let b = this.buckets.get(key);
    if (!b) {
      b = new Bucket();
      this.buckets.set(key, b);
    }
    return b;
  }

  /** Place a prototype at (x, y, z) with rotation.y = yaw, optional scale and colour multiplier. */
  addProto(slot: string, proto: Proto, x: number, y: number, z: number, yaw = 0, scale: number | [number, number, number] = 1, tint?: THREE.ColorRepresentation, tilt = 0): void {
    const b = this.bucket(slot, x, z);
    this.t.set(x, y, z);
    this.e.set(tilt, yaw, 0, "YXZ");
    this.q.setFromEuler(this.e);
    if (typeof scale === "number") this.s.set(scale, scale, scale);
    else this.s.set(scale[0], scale[1], scale[2]);
    let tr = 1, tg = 1, tb = 1;
    if (tint !== undefined) {
      this.tint.set(tint);
      tr = this.tint.r; tg = this.tint.g; tb = this.tint.b;
    }
    b.protos.push({ proto, matrix: new THREE.Matrix4().compose(this.t, this.q, this.s), tint: [tr, tg, tb] });
  }

  /** Raw triangle (world space), flat-shaded with the given normal or an up normal. */
  addTri(slot: string, a: number[], bb: number[], c: number[], color: THREE.Color, normal?: number[]): void {
    const cx = (a[0] + bb[0] + c[0]) / 3;
    const cz = (a[2] + bb[2] + c[2]) / 3;
    const b = this.bucket(slot, cx, cz);
    let nx = 0, ny = 1, nz = 0;
    if (normal) {
      [nx, ny, nz] = normal;
    } else {
      const ux = bb[0] - a[0], uy = bb[1] - a[1], uz = bb[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      nx = uy * vz - uz * vy;
      ny = uz * vx - ux * vz;
      nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
    }
    (b.tris as number[]).push(a[0], a[1], a[2], bb[0], bb[1], bb[2], c[0], c[1], c[2], nx, ny, nz, color.r, color.g, color.b);
  }

  /** Quad a-b-c-d (counter-clockwise seen from the front). */
  addQuad(slot: string, a: number[], b: number[], c: number[], d: number[], color: THREE.Color): void {
    this.addTri(slot, a, b, c, color);
    this.addTri(slot, a, c, d, color);
  }

  get triangleCount(): number {
    let n = 0;
    for (const b of this.buckets.values()) n += b.vertexCount / 3;
    return n;
  }

  /** Returns the group plus the streamer to call every frame. */
  build(name: string, materials: Record<string, { mat: THREE.Material; castShadow?: boolean; viewDist?: number }>, shadowDist = 260): SectorGroup {
    const group = new THREE.Group();
    group.name = `layer:${name}`;
    const cells: SectorCell[] = [];
    for (const [key, bucket] of this.buckets) {
      if (bucket.vertexCount === 0) continue;
      bucket.tris = Float32Array.from(bucket.tris); // half the size of the list
      const [slot, cxs, czs] = key.split("|");
      const spec = materials[slot];
      if (!spec) continue;
      cells.push({
        name: `${name}:${slot}:${cxs}_${czs}`,
        bucket,
        mat: spec.mat,
        mesh: null,
        cx: (Number(cxs) + 0.5) * CELL,
        cz: (Number(czs) + 0.5) * CELL,
        viewDist: spec.viewDist ?? 720,
        shadow: !!spec.castShadow,
      });
    }
    this.buckets.clear();
    return new SectorGroup(group, cells, shadowDist);
  }
}

interface SectorCell {
  name: string;
  bucket: Bucket;
  mat: THREE.Material;
  mesh: THREE.Mesh | null;
  cx: number;
  cz: number;
  viewDist: number;
  shadow: boolean;
}

/** A cell is kept this much farther (m) than it is seen, so that turning round does not rebuild it. */
const KEEP = 300;

export class SectorGroup {
  private lastX = Number.NaN;
  private lastZ = Number.NaN;
  /** Cells in view are still waiting for their mesh. */
  private pending = false;
  constructor(public readonly group: THREE.Group, private readonly cells: SectorCell[], private readonly shadowDist: number) {}

  /** Number of cells (each is one mesh while it is near). */
  get meshCount(): number {
    return this.cells.length;
  }

  /** Distance from the player to the nearest point of each 500 m cell decides what exists and is shown. */
  update(): void {
    const px = hudLive.x;
    const pz = hudLive.z;
    if (!this.pending && Math.abs(px - this.lastX) < 4 && Math.abs(pz - this.lastZ) < 4) return;
    this.lastX = px;
    this.lastZ = pz;
    this.pending = false;
    const h = CELL / 2;
    let next: SectorCell | null = null;
    let nextDist = Infinity;
    for (const c of this.cells) {
      const dx = Math.max(0, Math.abs(px - c.cx) - h);
      const dz = Math.max(0, Math.abs(pz - c.cz) - h);
      const d = Math.hypot(dx, dz);
      if (!c.mesh) {
        if (d >= c.viewDist) continue;
        this.pending = true;
        if (d < nextDist) {
          next = c;
          nextDist = d;
        }
        continue;
      }
      if (d > c.viewDist + KEEP) {
        this.group.remove(c.mesh);
        c.mesh.geometry.dispose();
        c.mesh = null;
        continue;
      }
      c.mesh.visible = d < c.viewDist;
      c.mesh.castShadow = c.shadow && d < this.shadowDist;
    }
    if (next) {
      const mesh = new THREE.Mesh(next.bucket.geometry(), next.mat);
      mesh.name = next.name;
      mesh.receiveShadow = true;
      mesh.castShadow = next.shadow && nextDist < this.shadowDist;
      mesh.matrixAutoUpdate = false;
      releaseAfterUpload(mesh);
      this.group.add(mesh);
      next.mesh = mesh;
    }
  }
}

/** Vertex-coloured standard material for props. */
export function propMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.0 });
}

/** Vertex-coloured decal material: drawn on top of the terrain without z-fighting. */
export function decalMaterial(offsetUnits = -4): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: offsetUnits,
  });
}

/** Water of small basins and ponds: level, with a gentle sparkle (`rippleWater` keeps it moving). */
export function makeWaterMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.12, metalness: 0.05 });
  // gentle animated sparkle so the small pools read as water, not paint
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = { value: 0 };
    m.userData.shader = shader;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vTlmW;")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvTlmW = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;\nvarying vec3 vTlmW;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float rip = sin(vTlmW.x * 1.7 + uTime * 1.6) * sin(vTlmW.z * 1.9 - uTime * 1.3);
        diffuseColor.rgb *= 0.94 + 0.1 * rip;
        diffuseColor.rgb += vec3(0.08) * smoothstep(0.82, 0.98, rip);`,
      );
  };
  return m;
}

export function pointInRing(ring: [number, number][], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function rippleWater(mat: THREE.Material, elapsed: number): void {
  const sh = mat.userData.shader as { uniforms: { uTime: { value: number } } } | undefined;
  if (sh) sh.uniforms.uTime.value = elapsed;
}

/** Ground height as drawn by the chunk terrain mesh. */
export function groundY(sampler: GlobalTerrainSampler, x: number, z: number): number {
  return sampler.sampleRenderedMesh(x, z, CELL);
}

/**
 * Drapes a rectangle in rect space (u along `yaw` axis, v across) onto the drawn terrain.
 * colorAt(u, v) colours each cell (for mowing stripes).
 */
export function drapeRect(
  sb: SectorBuilder, slot: string, sampler: GlobalTerrainSampler,
  cx: number, cz: number, yaw: number,
  u0: number, u1: number, v0: number, v1: number,
  lift: number, step: number, colorAt: (u: number, v: number) => THREE.Color,
): void {
  const ux = Math.cos(yaw), uz = -Math.sin(yaw);
  const vx = -uz, vz = ux;
  const nu = Math.max(1, Math.ceil((u1 - u0) / step));
  const nv = Math.max(1, Math.ceil((v1 - v0) / step));
  const P = (u: number, v: number) => {
    const x = cx + u * ux + v * vx;
    const z = cz + u * uz + v * vz;
    return [x, groundY(sampler, x, z) + lift, z];
  };
  const grid: number[][][] = [];
  for (let i = 0; i <= nu; i++) {
    const row: number[][] = [];
    for (let j = 0; j <= nv; j++) row.push(P(u0 + ((u1 - u0) * i) / nu, v0 + ((v1 - v0) * j) / nv));
    grid.push(row);
  }
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const col = colorAt(u0 + ((u1 - u0) * (i + 0.5)) / nu, v0 + ((v1 - v0) * (j + 0.5)) / nv);
      const a = grid[i][j], b = grid[i + 1][j], c = grid[i + 1][j + 1], d = grid[i][j + 1];
      upTri(sb, slot, a, b, c, col);
      upTri(sb, slot, a, c, d, col);
    }
  }
}

/** Fixes winding so every decal triangle faces up (addTri computes the normal from winding). */
export function upTri(sb: SectorBuilder, slot: string, a: number[], b: number[], c: number[], col: THREE.Color): void {
  const ux = b[0] - a[0], uz = b[2] - a[2];
  const vx = c[0] - a[0], vz = c[2] - a[2];
  // y component of (b-a)x(c-a) = uz*vx - ux*vz
  if (uz * vx - ux * vz >= 0) sb.addTri(slot, a, b, c, col);
  else sb.addTri(slot, a, c, b, col);
}

/**
 * Drapes a stripe of `width` along a polyline given in WORLD (x, z), subdivided so no piece is longer
 * than `step` metres. A wide stripe is split across as well: the drawn ground bends under it.
 */
export function drapeLine(
  sb: SectorBuilder, slot: string, sampler: GlobalTerrainSampler,
  pts: [number, number][], width: number, lift: number, step: number, col: THREE.Color,
): void {
  const dense: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / step));
    for (let k = 0; k < n; k++) dense.push([x0 + ((x1 - x0) * k) / n, z0 + ((z1 - z0) * k) / n]);
  }
  dense.push(pts[pts.length - 1]);
  if (dense.length < 2) return;
  const lanes = Math.max(1, Math.ceil(width / Math.max(1, step) - 0.25));
  const rows: number[][][] = [];
  for (let i = 0; i < dense.length; i++) {
    const a = dense[Math.max(0, i - 1)];
    const b = dense[Math.min(dense.length - 1, i + 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1];
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    const nx = -dz, nz = dx;
    const [x, z] = dense[i];
    const row: number[][] = [];
    for (let k = 0; k <= lanes; k++) {
      const o = width * (0.5 - k / lanes);
      const px = x + nx * o, pz = z + nz * o;
      row.push([px, groundY(sampler, px, pz) + lift, pz]);
    }
    rows.push(row);
  }
  for (let i = 0; i < dense.length - 1; i++) {
    for (let k = 0; k < lanes; k++) {
      upTri(sb, slot, rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], col);
      upTri(sb, slot, rows[i][k], rows[i + 1][k + 1], rows[i + 1][k], col);
    }
  }
}

/** Rect-space polyline (u, v) -> world (x, z). */
export function rectToWorld(cx: number, cz: number, yaw: number, pts: [number, number][]): [number, number][] {
  const ux = Math.cos(yaw), uz = -Math.sin(yaw);
  const vx = -uz, vz = ux;
  return pts.map(([u, v]) => [cx + u * ux + v * vx, cz + u * uz + v * vz]);
}

export function circlePts(cu: number, cv: number, r: number, a0 = 0, a1 = Math.PI * 2, seg = 28): [number, number][] {
  const out: [number, number][] = [];
  const n = Math.max(4, Math.ceil((seg * Math.abs(a1 - a0)) / (Math.PI * 2)));
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push([cu + Math.cos(a) * r, cv + Math.sin(a) * r]);
  }
  return out;
}

/** Deterministic pseudo-random in [0, 1) from a number seed. */
export function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

// ---------- decals that fit the drawn ground exactly ----------

export function shapeTris(ring: [number, number][], holes: [number, number][][] = []): number[][] {
  const v2 = ([x, z]: [number, number]) => new THREE.Vector2(x, z);
  return THREE.ShapeUtils.triangulateShape(ring.map(v2), holes.map((h) => h.map(v2)));
}

const QUAD = CELL / TERRAIN_CHUNK_SEGS;
/** The edges of the drawn ground's triangles are the lines where one of these is a whole number. */
const MESH_LINES: ((p: [number, number]) => number)[] = [([x]) => x / QUAD, ([, z]) => z / QUAD, ([x, z]) => (x + z) / QUAD];

/** The part of a convex polygon where k <= f <= k + 1. */
function clipBand(poly: [number, number][], f: (p: [number, number]) => number, k: number): [number, number][] {
  let out = poly;
  for (const inside of [(v: number) => v - k, (v: number) => k + 1 - v]) {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const p = src[i], q = src[(i + 1) % src.length];
      const a = inside(f(p)), b = inside(f(q));
      if (a >= 0) out.push(p);
      if (a >= 0 !== b >= 0) {
        const t = a / (a - b);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
  }
  return out;
}

/** Cuts a triangle along the ground mesh, so that each piece lies over one flat triangle of it. */
export function cutToMesh(tri: [number, number][]): [number, number][][] {
  let parts = [tri];
  for (const f of MESH_LINES) {
    parts = parts.flatMap((part) => {
      const v = part.map(f);
      const out: [number, number][][] = [];
      for (let k = Math.floor(Math.min(...v)); k < Math.max(...v); k++) out.push(clipBand(part, f, k));
      return out.filter((p) => p.length >= 3);
    });
  }
  return parts;
}

/** The points of a segment a-b where it crosses the edges of the ground mesh, with both ends. */
export function splitAtMesh(a: [number, number], b: [number, number]): [number, number][] {
  const ts = [0, 1];
  for (const f of MESH_LINES) {
    const fa = f(a), fb = f(b);
    for (let k = Math.ceil(Math.min(fa, fb)); k < Math.max(fa, fb); k++) ts.push((k - fa) / (fb - fa));
  }
  return ts.sort((p, q) => p - q).map((t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
}

/** Paints a polygon on the drawn ground: cut along its mesh, so it needs few triangles and never dips under it. */
export function paintArea(
  sb: SectorBuilder, slot: string, sampler: GlobalTerrainSampler,
  ring: [number, number][], holes: [number, number][][], lift: number, col: THREE.Color,
): void {
  const pts = [ring, ...holes].flat();
  for (const [a, b, c] of shapeTris(ring, holes)) {
    for (const part of cutToMesh([pts[a], pts[b], pts[c]])) {
      if (Math.abs(THREE.ShapeUtils.area(part.map(([x, z]) => new THREE.Vector2(x, z)))) < 1e-4) continue;
      const p = part.map(([x, z]) => [x, groundY(sampler, x, z) + lift, z]);
      for (let i = 2; i < p.length; i++) upTri(sb, slot, p[0], p[i - 1], p[i], col);
    }
  }
}

/** Paints a line of `width` along WORLD (x, z) points, fitted to the drawn ground like `paintArea`. */
export function paintLine(
  sb: SectorBuilder, slot: string, sampler: GlobalTerrainSampler,
  pts: [number, number][], width: number, lift: number, col: THREE.Color,
): void {
  const h = width / 2;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
    const l = Math.hypot(x1 - x0, z1 - z0);
    if (l < 1e-3) continue;
    const dx = ((x1 - x0) / l) * h, dz = ((z1 - z0) / l) * h;
    // (each piece reaches half a width past its ends, so corners close)
    paintArea(sb, slot, sampler, [
      [x0 - dx - dz, z0 - dz + dx], [x1 + dx - dz, z1 + dz + dx], [x1 + dx + dz, z1 + dz - dx], [x0 - dx + dz, z0 - dz - dx],
    ], [], lift, col);
  }
}
