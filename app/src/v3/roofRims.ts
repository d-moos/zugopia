import * as THREE from "three";
import { EdgeTable } from "./roofTags";

/**
 * Which stretches of the roof edges of a chunk get a parapet or an eave board. Looks at all roofs together, whatever
 * building they belong to, and at the walls: a board goes where a roof really ends, once.
 * - The roof goes on (same building, level within 35 cm): no board.
 * - Another building's roof goes on: one board as the dividing line. The higher roof draws it, at one level the
 *   building that comes first (`rank`), and each building owns the half on its side: when one of them fades, the
 *   other keeps its edge.
 * - The facade goes on above the edge, or a ledge at the foot of a wall is narrower than the board: no board, it would
 *   run across the facade like a shelf.
 */
export interface RoofFace {
  p: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  n: THREE.Vector3;
  area: number;
  bucket: number;
  /** Index of its building, -1 = belongs to none */
  house: number;
}

export interface RoofHouse {
  /** Buildings with the same number count as one (a hero on several footprints) */
  group: number;
  /** At one roof level the building with the lower rank draws the dividing board */
  rank: number;
}

export interface Rim {
  face: RoofFace;
  a: THREE.Vector3;
  c: THREE.Vector3;
  /** Horizontal direction pointing off the roof */
  side: THREE.Vector3;
  flat: boolean;
  /** Building whose roof goes on at the same level beyond the board, -1 = none: half of the board is its own */
  beside: number;
}

/** Normal `y` above which a roof face counts as flat (< ~13 degrees). */
export const FLAT_NY = 0.975;
/** Below this a roof face stands upright (the rim of a slab): nothing lies on it. */
const UPRIGHT_NY = 0.02;
/** Shorter boards are not worth drawing (m). */
const MIN_BOARD = 0.7;
/** How far beyond an edge the next roof is looked for (m). */
const BEYOND = 0.15;
/** Roofs this close in height are one roof (same building) or need one board (two buildings). */
const STEP = 0.35;
/** Two roofs closer than this in height are at one level: `rank` decides who draws the board. */
const LEVEL = 0.08;
/** A roof covering less of an edge than this does not interrupt the board (m). */
const MIN_CUT = 0.3;
/** Survey slivers narrower than `BEYOND` lie between the roof and its board. */
const SLIVER = BEYOND;
/** A wall stands on a roof edge when it is this close to it (m) and goes on above it for at least WALL_ABOVE (m). */
const FLUSH = 0.12;
const WALL_ABOVE = 0.5;
/** A parapet needs this much roof behind the edge (m): on a narrower ledge it would hang on the facade like a shelf. */
const ROOM = 0.26;
/** No parapet where another roof lies less than this above the edge (m): it is the underside of an open flat roof. */
const SLAB = 0.5;
/** Where that is tested, back from the edge (m). */
const INSIDE = 0.1;

const CELL = 6;
/** Triangles this close to a line are found with it (m). */
const NEAR = 0.35;

/** Triangles by their plan box; every triangle is returned once per query. */
class PlanGrid {
  private readonly cells: (number[] | undefined)[];
  private readonly w: number;
  private readonly h: number;
  private readonly seen: Int32Array;
  private query = 0;

  constructor(private readonly minX: number, private readonly minZ: number, maxX: number, maxZ: number, count: number) {
    this.w = Math.floor((maxX - minX) / CELL) + 1;
    this.h = Math.floor((maxZ - minZ) / CELL) + 1;
    this.cells = new Array(this.w * this.h);
    this.seen = new Int32Array(count);
  }

  private col(x: number): number {
    return Math.max(0, Math.min(this.w - 1, Math.floor((x - this.minX) / CELL)));
  }

  private row(z: number): number {
    return Math.max(0, Math.min(this.h - 1, Math.floor((z - this.minZ) / CELL)));
  }

  add(id: number, x0: number, z0: number, x1: number, z1: number) {
    for (let r = this.row(z0); r <= this.row(z1); r++) {
      for (let c = this.col(x0); c <= this.col(x1); c++) (this.cells[r * this.w + c] ??= []).push(id);
    }
  }

  /** Collects the triangles near the line from (ax, az) to (bx, bz) into `out`. */
  along(ax: number, az: number, bx: number, bz: number, out: number[]) {
    out.length = 0;
    this.query++;
    const dx = bx - ax;
    const dz = bz - az;
    const reach = (CELL * Math.SQRT1_2 + NEAR) * Math.hypot(dx, dz);
    const c1 = this.col(Math.max(ax, bx) + NEAR);
    const r1 = this.row(Math.max(az, bz) + NEAR);
    for (let r = this.row(Math.min(az, bz) - NEAR); r <= r1; r++) {
      for (let c = this.col(Math.min(ax, bx) - NEAR); c <= c1; c++) {
        const list = this.cells[r * this.w + c];
        if (!list) continue;
        const mx = this.minX + (c + 0.5) * CELL - ax;
        const mz = this.minZ + (r + 0.5) * CELL - az;
        if (Math.abs(mx * dz - mz * dx) > reach) continue;
        for (const id of list) {
          if (this.seen[id] === this.query) continue;
          this.seen[id] = this.query;
          out.push(id);
        }
      }
    }
  }
}

/** Part of a roof edge, as fractions of its length */
type Stretch = [from: number, to: number];
/** ... and the building it belongs to */
type HouseStretch = [from: number, to: number, house: number];

/** Part [from, to] of a line (0 .. 1) that is left after `k0 + (k1 - k0) * f >= 0`. */
function clip(range: Stretch, k0: number, k1: number) {
  if (k0 < 0 && k1 < 0) range[1] = -1;
  else if (k0 < 0) range[0] = Math.max(range[0], k0 / (k0 - k1));
  else if (k1 < 0) range[1] = Math.min(range[1], k0 / (k0 - k1));
}

/**
 * Clips `range` of the line (u0, v0) - (u1, v1) to the triangle (corners as u, v pairs); returns the triangle's `y`
 * at both ends of the whole line, or null when nothing is left.
 */
function crossTriangle(range: Stretch, u0: number, v0: number, u1: number, v1: number, t: ArrayLike<number>, ya: number, yb: number, yc: number): [number, number] | null {
  const au = t[0], av = t[1], bu = t[2], bv = t[3], cu = t[4], cv = t[5];
  const d = (bv - cv) * (au - cu) + (cu - bu) * (av - cv);
  if (Math.abs(d) < 1e-6) return null;
  const p0 = ((bv - cv) * (u0 - cu) + (cu - bu) * (v0 - cv)) / d;
  const p1 = ((bv - cv) * (u1 - cu) + (cu - bu) * (v1 - cv)) / d;
  const q0 = ((cv - av) * (u0 - cu) + (au - cu) * (v0 - cv)) / d;
  const q1 = ((cv - av) * (u1 - cu) + (au - cu) * (v1 - cv)) / d;
  clip(range, p0 + 0.001, p1 + 0.001);
  clip(range, q0 + 0.001, q1 + 0.001);
  clip(range, 1.001 - p0 - q0, 1.001 - p1 - q1);
  if (range[0] >= range[1]) return null;
  return [p0 * ya + q0 * yb + (1 - p0 - q0) * yc, p1 * ya + q1 * yb + (1 - p1 - q1) * yc];
}

/** Sorts the stretches and joins those of one building that follow each other. */
function joinStretches(list: HouseStretch[], gap: number) {
  if (list.length < 2) return;
  list.sort((p, q) => p[0] - q[0]);
  let n = 0;
  for (const s of list) {
    const last = list[n - 1];
    if (n > 0 && last[2] === s[2] && s[0] <= last[1] + gap) last[1] = Math.max(last[1], s[1]);
    else list[n++] = s;
  }
  list.length = n;
}

interface WallGrid {
  grid: PlanGrid;
  faces: WallFace[];
}

interface WallFace {
  /** Corner, outward normal (plan) and its triangle as (distance along the wall, height) pairs */
  x: number;
  z: number;
  nx: number;
  nz: number;
  uv: number[];
  top: number;
}

export function roofRims(faces: RoofFace[], houses: RoofHouse[], walls: Float32Array[]): Rim[] {
  const out: Rim[] = [];
  if (!faces.length) return out;
  const n = faces.length;
  const pos = new Float32Array(n * 9);
  const plan: number[][] = []; // corners seen from above
  const box = new Float64Array(n * 4); // min x, min z, max x, max z
  const sliver = new Uint8Array(n);
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let t = 0; t < n; t++) {
    const [a, b, c] = faces[t].p;
    a.toArray(pos, t * 9);
    b.toArray(pos, t * 9 + 3);
    c.toArray(pos, t * 9 + 6);
    plan.push([a.x, a.z, b.x, b.z, c.x, c.z]);
    minX = Math.min(minX, (box[t * 4] = Math.min(a.x, b.x, c.x)));
    minZ = Math.min(minZ, (box[t * 4 + 1] = Math.min(a.z, b.z, c.z)));
    maxX = Math.max(maxX, (box[t * 4 + 2] = Math.max(a.x, b.x, c.x)));
    maxZ = Math.max(maxZ, (box[t * 4 + 3] = Math.max(a.z, b.z, c.z)));
    // Width: twice the area over the longest edge
    if (2 * faces[t].area < SLIVER * Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a))) sliver[t] = 1;
  }
  const twin = new EdgeTable(pos, n).twin;
  const roofs = new PlanGrid(minX, minZ, maxX, maxZ, n);
  for (let t = 0; t < n; t++) {
    if (faces[t].n.y >= UPRIGHT_NY) roofs.add(t, box[t * 4], box[t * 4 + 1], box[t * 4 + 2], box[t * 4 + 3]);
  }
  const facades = wallGrid(walls, minX, minZ, maxX, maxZ);

  const near: number[] = [];
  const cuts: Stretch[] = [];
  const beside: HouseStretch[] = []; // stretches along another building's roof
  const floor: HouseStretch[] = [];
  const wallsNear: number[] = [];

  /** Cuts out the stretches of the edge a-c where a facade goes on above it and the roof has no `room` for a board. */
  function cutAtWalls(walls: WallGrid, a: THREE.Vector3, c: THREE.Vector3, side: THREE.Vector3, room: number, gap: number, house: number) {
    let floorKnown = false;
    walls.grid.along(a.x, a.z, c.x, c.z, wallsNear);
    for (const o of wallsNear) {
      const w = walls.faces[o];
      const facing = w.nx * side.x + w.nz * side.z;
      if (Math.abs(facing) < 0.97 || w.top < Math.min(a.y, c.y) + WALL_ABOVE) continue;
      const ax = a.x - w.x, az = a.z - w.z, cx = c.x - w.x, cz = c.z - w.z;
      const before = ((ax + cx) * w.nx + (az + cz) * w.nz) / 2; // how far the edge lies in front of the wall
      if (before < -FLUSH || before > (facing > 0 ? room : FLUSH)) continue;
      const range: Stretch = [0, 1];
      if (!crossTriangle(range, ax * w.nz - az * w.nx, a.y + WALL_ABOVE, cx * w.nz - cz * w.nx, c.y + WALL_ABOVE, w.uv, 0, 0, 0)) continue;
      if (facing > 0) {
        cuts.push(range);
        continue;
      }
      // The roof lies at the foot of this wall: the board stays where the roof is wide enough
      if (!floorKnown) {
        floorKnown = true;
        findFloor(a, c, side, room, house);
        joinStretches(floor, gap);
      }
      let from = range[0];
      for (const [s, e] of floor) {
        if (from >= range[1]) break;
        if (e <= from) continue;
        if (s > from) cuts.push([from, Math.min(s, range[1])]);
        from = e;
      }
      if (from < range[1]) cuts.push([from, range[1]]);
    }
  }

  /** Where the building's roof reaches at least `room` back from the edge, into `floor` (`near` holds the roofs there). */
  function findFloor(a: THREE.Vector3, c: THREE.Vector3, side: THREE.Vector3, room: number, house: number) {
    floor.length = 0;
    for (const o of near) {
      const { p, house: h } = faces[o];
      if (h !== house) continue;
      const range: Stretch = [0, 1];
      const y = crossTriangle(range, a.x - side.x * room, a.z - side.z * room, c.x - side.x * room, c.z - side.z * room, plan[o], p[0].y, p[1].y, p[2].y);
      if (y && Math.abs(y[0] - a.y) < STEP && Math.abs(y[1] - c.y) < STEP) floor.push([range[0], range[1], house]);
    }
  }

  for (let t = 0; t < n; t++) {
    const face = faces[t];
    if (face.house < 0 || face.n.y < UPRIGHT_NY) continue;
    const mine = houses[face.house];
    for (let i = 0; i < 3; i++) {
      const a = face.p[i];
      const c = face.p[(i + 1) % 3];

      // Roofs that share this very edge
      const h = t * 3 + i;
      let closed = false;
      beside.length = 0;
      for (let k = twin[h]; k !== h && !closed; k = twin[k]) {
        const f = faces[(k / 3) | 0];
        if (f.house < 0) continue;
        const other = houses[f.house];
        const upright = f.n.y < UPRIGHT_NY;
        // An upright face that hangs down from the edge is the rim of a slab: the roof still ends here
        if (upright && Math.min(f.p[0].y, f.p[1].y, f.p[2].y) < Math.min(a.y, c.y) - 0.01) continue;
        closed = other.group === mine.group || (other.rank < mine.rank && !upright);
        if (!upright) beside.push([0, 1, f.house]);
      }
      if (closed) continue;
      const len = a.distanceTo(c);
      if (len < MIN_BOARD) continue;
      const third = face.p[(i + 2) % 3];
      const side = new THREE.Vector3(c.z - a.z, 0, a.x - c.x);
      if (side.lengthSq() < 1e-4) continue;
      side.normalize();
      if (side.x * (third.x - a.x) + side.z * (third.z - a.z) > 0) side.negate();
      let roof = face; // what the board belongs to: the slope of a sliver means nothing
      if (sliver[t]) {
        for (let j = t * 3; j < t * 3 + 3; j++) {
          for (let k = twin[j]; k !== j; k = twin[k]) {
            const o = (k / 3) | 0;
            if (faces[o].house === face.house && (roof === face || !sliver[o])) roof = faces[o];
          }
        }
        // Not joined to anything: the roof beside it does not see the sliver and draws the board itself
        if (roof === face) continue;
      }

      // Roofs just beyond the edge
      const x0 = a.x + side.x * BEYOND;
      const z0 = a.z + side.z * BEYOND;
      const x1 = c.x + side.x * BEYOND;
      const z1 = c.z + side.z * BEYOND;
      cuts.length = 0;
      const west = Math.min(x0, x1) - NEAR, east = Math.max(x0, x1) + NEAR;
      const north = Math.min(z0, z1) - NEAR, south = Math.max(z0, z1) + NEAR;
      const apart = (o: number) => box[o * 4] > east || box[o * 4 + 1] > south || box[o * 4 + 2] < west || box[o * 4 + 3] < north;
      roofs.along(x0, z0, x1, z1, near);
      for (const o of near) {
        if (o === t || apart(o)) continue;
        const f = faces[o];
        const range: Stretch = [0, 1];
        const y = crossTriangle(range, x0, z0, x1, z1, plan[o], f.p[0].y, f.p[1].y, f.p[2].y);
        if (!y) continue;
        const same = f.house >= 0 && houses[f.house].group === mine.group;
        // Another building's roof is measured at the edge itself, so that both sides see the same step
        const back = same ? 0 : (BEYOND * (f.n.x * side.x + f.n.z * side.z)) / f.n.y;
        const d0 = y[0] + back - a.y;
        const d1 = y[1] + back - c.y;
        const first = f.house >= 0 && !same && houses[f.house].rank < mine.rank;
        if (f.house >= 0 && !same && !first) {
          const level: Stretch = [range[0], range[1]];
          clip(level, d0 + LEVEL, d1 + LEVEL);
          clip(level, LEVEL - d0, LEVEL - d1);
          if (level[0] < level[1]) beside.push([level[0], level[1], f.house]);
        }
        const lower = same ? -STEP : first ? -LEVEL : LEVEL;
        clip(range, d0 - lower, d1 - lower);
        clip(range, STEP - d0, STEP - d1);
        if (range[0] < range[1]) cuts.push(range);
      }
      const flat = roof.n.y >= FLAT_NY;
      if (flat) {
        // Another roof close above: this is the lower face of a slab, or the foot of a low step
        const bx = a.x - side.x * INSIDE, bz = a.z - side.z * INSIDE, dx = c.x - side.x * INSIDE, dz = c.z - side.z * INSIDE;
        for (const o of near) {
          if (o === t || apart(o)) continue;
          const { p } = faces[o];
          const range: Stretch = [0, 1];
          const y = crossTriangle(range, bx, bz, dx, dz, plan[o], p[0].y, p[1].y, p[2].y);
          if (!y) continue;
          clip(range, y[0] - a.y - 0.05, y[1] - c.y - 0.05);
          clip(range, SLAB + a.y - y[0], SLAB + c.y - y[1]);
          if (range[0] < range[1]) cuts.push(range);
        }
      }
      if (facades) cutAtWalls(facades, a, c, side, flat ? ROOM : FLUSH, 0.02 / len, face.house);

      const add = (from: number, to: number, house: number) =>
        out.push({ face: roof, a: from > 0 ? a.clone().lerp(c, from) : a, c: to < 1 ? a.clone().lerp(c, to) : c, side, flat, beside: house });
      const least = MIN_CUT / len;
      const board = (from: number, to: number) => {
        if ((to - from) * len < MIN_BOARD) return;
        for (const [s, e, house] of beside) {
          let p = Math.max(s, from);
          let q = Math.min(e, to);
          if (q - p < least) continue;
          if (p - from < least) p = from;
          if (to - q < least) q = to;
          if (p > from) add(from, p, -1);
          add(p, q, house);
          from = q;
        }
        if (from < to) add(from, to, -1);
      };
      joinStretches(beside, 0.02 / len);
      if (!cuts.length) {
        board(0, 1);
        continue;
      }
      cuts.sort((p, q) => p[0] - q[0]);
      let from = 0; // end of what is dealt with
      let [s, e] = cuts[0];
      const gap = 0.02 / len;
      for (let k = 1; k <= cuts.length; k++) {
        if (k < cuts.length && cuts[k][0] <= e + gap) {
          e = Math.max(e, cuts[k][1]);
          continue;
        }
        if ((e - s) * len >= MIN_CUT) {
          board(from, s);
          from = e;
        }
        if (k < cuts.length) [s, e] = cuts[k];
      }
      board(from, 1);
    }
  }

  return out;
}

/** The upright wall triangles that could stand on a roof edge. */
function wallGrid(walls: Float32Array[], minX: number, minZ: number, maxX: number, maxZ: number): WallGrid | null {
  const faces: WallFace[] = [];
  const boxes: number[][] = [];
  for (const p of walls) {
    for (let i = 0; i + 8 < p.length; i += 9) {
      const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
      const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, nz);
      if (l < 0.02 || Math.abs(ny) > 0.1 * l) continue;
      const kx = nx / l, kz = nz / l;
      faces.push({
        x: p[i], z: p[i + 2], nx: kx, nz: kz, top: Math.max(p[i + 1], p[i + 4], p[i + 7]),
        uv: [0, p[i + 1], ux * kz - uz * kx, p[i + 4], vx * kz - vz * kx, p[i + 7]],
      });
      boxes.push([Math.min(0, ux, vx) + p[i], Math.min(0, uz, vz) + p[i + 2], Math.max(0, ux, vx) + p[i], Math.max(0, uz, vz) + p[i + 2]]);
    }
  }
  if (!faces.length) return null;
  const grid = new PlanGrid(minX, minZ, maxX, maxZ, faces.length);
  boxes.forEach((b, k) => grid.add(k, b[0] - FLUSH, b[1] - FLUSH, b[2] + FLUSH, b[3] + FLUSH));
  return { grid, faces };
}
