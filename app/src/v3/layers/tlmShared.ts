/**
 * Shared helpers for the swissTLM3D plug-in layers (tlmAreas / tlmSports / tlmWater / tlmObjects).
 * Not a layer itself (no `.layer.ts` suffix), so the layer glob ignores it.
 *
 * - Everything is merged into ONE mesh per (500 m world cell × material); a cell is shown only while the
 *   player is within `viewDist` of it, and casts shadows only within `shadowDist`.
 * - Props are low-poly prototypes with baked vertex colours, so one MeshStandardMaterial draws them all.
 * - Ground decals are draped on the terrain AS DRAWN (`sampleRenderedMesh`, ~8 m quads), tessellated
 *   finely, lifted a few cm and drawn with polygonOffset so they never z-fight.
 * - Add `?tlmoff=1` to the URL to switch all TLM layers off (or `?tlmoff=sports,water` for some), for
 *   frame-rate comparisons.
 */
import * as THREE from "three";
import type { GlobalTerrainSampler } from "../types";
import { hudLive } from "../../ui/hud/hudBridge";
import { dataUrl } from "../../maps";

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

class Bucket {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
}

/**
 * Collects triangles per (cell, material slot) and turns them into culled meshes.
 */
export class SectorBuilder {
  private buckets = new Map<string, Bucket>();
  private readonly m = new THREE.Matrix4();
  private readonly nm = new THREE.Matrix3();
  private readonly v = new THREE.Vector3();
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
    this.m.compose(this.t, this.q, this.s);
    this.nm.getNormalMatrix(this.m);
    let tr = 1, tg = 1, tb = 1;
    if (tint !== undefined) {
      this.tint.set(tint);
      tr = this.tint.r; tg = this.tint.g; tb = this.tint.b;
    }
    const { pos, nrm, col } = proto;
    for (let i = 0; i < pos.length; i += 3) {
      this.v.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(this.m);
      b.pos.push(this.v.x, this.v.y, this.v.z);
      this.v.set(nrm[i], nrm[i + 1], nrm[i + 2]).applyMatrix3(this.nm).normalize();
      b.nrm.push(this.v.x, this.v.y, this.v.z);
      b.col.push(col[i] * tr, col[i + 1] * tg, col[i + 2] * tb);
    }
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
    b.pos.push(...a, ...bb, ...c);
    for (let i = 0; i < 3; i++) {
      b.nrm.push(nx, ny, nz);
      b.col.push(color.r, color.g, color.b);
    }
  }

  /** Quad a-b-c-d (counter-clockwise seen from the front). */
  addQuad(slot: string, a: number[], b: number[], c: number[], d: number[], color: THREE.Color): void {
    this.addTri(slot, a, b, c, color);
    this.addTri(slot, a, c, d, color);
  }

  get triangleCount(): number {
    let n = 0;
    for (const b of this.buckets.values()) n += b.pos.length / 9;
    return n;
  }

  /** Build meshes; returns the group plus a culler to call every frame. */
  build(name: string, materials: Record<string, { mat: THREE.Material; castShadow?: boolean; viewDist?: number }>, shadowDist = 260): SectorGroup {
    const group = new THREE.Group();
    group.name = `layer:${name}`;
    const cells: SectorMesh[] = [];
    for (const [key, b] of this.buckets) {
      if (b.pos.length === 0) continue;
      const [slot, cxs, czs] = key.split("|");
      const spec = materials[slot];
      if (!spec) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(b.nrm, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(b.col, 3));
      g.computeBoundingSphere();
      g.computeBoundingBox();
      const mesh = new THREE.Mesh(g, spec.mat);
      mesh.name = `${name}:${slot}:${cxs}_${czs}`;
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      group.add(mesh);
      cells.push({
        mesh,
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

interface SectorMesh {
  mesh: THREE.Mesh;
  cx: number;
  cz: number;
  viewDist: number;
  shadow: boolean;
}

export class SectorGroup {
  private lastX = Number.NaN;
  private lastZ = Number.NaN;
  constructor(public readonly group: THREE.Group, private readonly cells: SectorMesh[], private readonly shadowDist: number) {}

  get meshCount(): number {
    return this.cells.length;
  }

  /** Distance from the player to the nearest point of each 500 m cell decides visibility. */
  update(): void {
    const px = hudLive.x;
    const pz = hudLive.z;
    if (Math.abs(px - this.lastX) < 4 && Math.abs(pz - this.lastZ) < 4) return;
    this.lastX = px;
    this.lastZ = pz;
    const h = CELL / 2;
    for (const c of this.cells) {
      const dx = Math.max(0, Math.abs(px - c.cx) - h);
      const dz = Math.max(0, Math.abs(pz - c.cz) - h);
      const d = Math.hypot(dx, dz);
      c.mesh.visible = d < c.viewDist;
      c.mesh.castShadow = c.shadow && d < this.shadowDist;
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
 * than `step` metres.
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
  const hw = width / 2;
  const L: number[][] = [];
  const R: number[][] = [];
  for (let i = 0; i < dense.length; i++) {
    const a = dense[Math.max(0, i - 1)];
    const b = dense[Math.min(dense.length - 1, i + 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1];
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    const nx = -dz, nz = dx;
    const [x, z] = dense[i];
    const lx = x + nx * hw, lz = z + nz * hw;
    const rx = x - nx * hw, rz = z - nz * hw;
    L.push([lx, groundY(sampler, lx, lz) + lift, lz]);
    R.push([rx, groundY(sampler, rx, rz) + lift, rz]);
  }
  for (let i = 0; i < dense.length - 1; i++) {
    upTri(sb, slot, L[i], R[i], R[i + 1], col);
    upTri(sb, slot, L[i], R[i + 1], L[i + 1], col);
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
