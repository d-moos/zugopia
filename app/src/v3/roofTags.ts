import { type FootprintIndex, insideOf } from "./footprintIndex";
import type { TaggedSlice } from "./heroLook";

/**
 * Which building every roof triangle belongs to.
 *
 * A footprint follows the walls, so the triangles of a deep eave, a porch or a roof next to a neighbour lie outside
 * their own footprint, sometimes nearest to (or over) the wrong one. One roof would then carry several tags: boards
 * across its tiles, two tints, and a piece that stays behind when the house fades. Two facts settle these triangles:
 * - the pipeline writes building after building, so inside a bucket the triangles of one building lie together;
 * - pieces of one roof share edges.
 * Row houses also share edges, but each of them has triangles over its own footprint, and those keep their tag.
 */

/** Triangles sharing an edge (both corners within 5 cm). A half-edge is `3 * triangle + corner`. */
export class EdgeTable {
  /** Next half-edge on the same edge, in a ring; alone on its edge it points to itself. */
  readonly twin: Int32Array;

  constructor(pos: Float32Array, count: number) {
    const n = count * 3;
    const twin = (this.twin = new Int32Array(n));
    // Plain open hash tables: this runs over every roof corner while a chunk loads
    let size = 16;
    while (size < n * 2) size *= 2;
    const mask = size - 1;
    const grid = new Int32Array(n * 3); // corners in 5 cm steps
    for (let i = 0; i < n * 3; i++) grid[i] = Math.round(pos[i] * 20);
    const table = new Int32Array(size).fill(-1);
    const id = new Int32Array(n); // first corner at the same place
    for (let v = 0; v < n; v++) {
      const x = grid[v * 3], y = grid[v * 3 + 1], z = grid[v * 3 + 2];
      let s = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
      for (; table[s] >= 0; s = (s + 1) & mask) {
        const o = table[s] * 3;
        if (grid[o] === x && grid[o + 1] === y && grid[o + 2] === z) break;
      }
      if (table[s] < 0) table[s] = v;
      id[v] = table[s];
    }
    table.fill(-1);
    for (let h = 0; h < n; h++) {
      twin[h] = h;
      const t = h - (h % 3);
      // A sliver with two corners in one place would lie twice on the edge beside it
      if (id[t] === id[t + 1] || id[t + 1] === id[t + 2] || id[t] === id[t + 2]) continue;
      const a = id[h];
      const b = id[h === t + 2 ? t : h + 1];
      let s = (Math.imul(Math.min(a, b), 73856093) ^ Math.imul(Math.max(a, b), 19349663)) & mask;
      for (; table[s] >= 0; s = (s + 1) & mask) {
        const f = table[s];
        const c = id[f];
        const d = id[f % 3 === 2 ? f - 2 : f + 1];
        if ((a === c && b === d) || (a === d && b === c)) break;
      }
      const f = table[s];
      if (f < 0) table[s] = h;
      else {
        twin[h] = twin[f];
        twin[f] = h;
      }
    }
  }
}

/** Faces within about 1 degree of each other are one surface. */
const SAME_PLANE = 0.99985;
/** Triangles this close together in the file, joined and in one plane, are pieces of one survey face. */
const IN_A_ROW = 3;

class Bucket {
  readonly count: number;
  /** Collider record of the building each triangle belongs to, -1 = none */
  readonly own: Int32Array;
  /** 1 = its centre lies inside that footprint */
  readonly sure: Uint8Array;
  private readonly area: Float32Array;
  private readonly normal: Float32Array;
  private readonly twin: Int32Array;

  constructor(pos: Float32Array, footprints: FootprintIndex) {
    const n = (this.count = Math.floor(pos.length / 9));
    this.own = new Int32Array(n);
    this.sure = new Uint8Array(n);
    this.area = new Float32Array(n);
    this.normal = new Float32Array(n * 3);
    this.twin = new EdgeTable(pos, n).twin;
    let hint = -1;
    for (let t = 0; t < n; t++) {
      const p = t * 9;
      const x = (pos[p] + pos[p + 3] + pos[p + 6]) / 3;
      const z = (pos[p + 2] + pos[p + 5] + pos[p + 8]) / 3;
      const r = (this.own[t] = footprints.find(x, z, hint));
      if (r >= 0) {
        hint = r;
        if (footprints.contains(r, x, z)) this.sure[t] = 1;
      }
      const ux = pos[p + 3] - pos[p], uy = pos[p + 4] - pos[p + 1], uz = pos[p + 5] - pos[p + 2];
      const vx = pos[p + 6] - pos[p], vy = pos[p + 7] - pos[p + 1], vz = pos[p + 8] - pos[p + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      this.area[t] = l / 2;
      this.normal[t * 3] = nx / l;
      this.normal[t * 3 + 1] = ny / l;
      this.normal[t * 3 + 2] = nz / l;
    }
  }

  /** Adds the roof area over each footprint to `sum`. */
  addAreas(sum: Float32Array) {
    for (let t = 0; t < this.count; t++) if (this.sure[t]) sum[this.own[t]] += this.area[t];
  }

  /**
   * A few triangles over footprint B in the middle of the triangles of A are a roof of A reaching over its neighbour,
   * unless they are all the roof B has (a building with two footprints).
   */
  settleStrays(roofOver: Float32Array) {
    const runs: { own: number; from: number[]; area: number }[] = [];
    for (let t = 0; t < this.count; t++) {
      if (!this.sure[t]) continue;
      const last = runs[runs.length - 1];
      if (last?.own === this.own[t]) {
        last.from.push(t);
        last.area += this.area[t];
      } else runs.push({ own: this.own[t], from: [t], area: this.area[t] });
    }
    for (let k = 1; k + 1 < runs.length; ) {
      const [a, b, c] = [runs[k - 1], runs[k], runs[k + 1]];
      if (a.own !== c.own || b.area >= a.area + c.area || roofOver[b.own] <= 2 * b.area) {
        k++;
        continue;
      }
      for (const t of b.from) this.own[t] = a.own;
      a.from.push(...b.from, ...c.from);
      a.area += b.area + c.area;
      runs.splice(k, 2);
      k = Math.max(1, k - 1);
    }
  }

  /**
   * One survey face belongs to one building: triangles that share an edge, lie in one plane and follow each other in
   * the file go to the footprint that most of the face stands on.
   */
  settleFaces() {
    const { count, own, sure, area, twin } = this;
    const face = new Int32Array(count);
    for (let t = 0; t < count; t++) face[t] = t;
    const rootOf = (t: number) => {
      while (face[t] !== t) t = face[t] = face[face[t]];
      return t;
    };
    for (let h = 0; h < count * 3; h++) {
      const t = (h / 3) | 0;
      for (let k = twin[h]; k !== h; k = twin[k]) {
        const o = (k / 3) | 0;
        if (o > t && o - t <= IN_A_ROW && this.samePlane(t, o)) face[rootOf(o)] = rootOf(t);
      }
    }
    // Triangles beside a footprint decide only where none of the face stands on one
    const stands = new Uint8Array(count);
    const mixed = new Uint8Array(count);
    for (let t = 0; t < count; t++) {
      const f = rootOf(t);
      if (sure[t]) stands[f] = 1;
      if (own[t] !== own[f] || sure[t] !== sure[f]) mixed[f] = 1;
    }
    const votes = new Map<number, Map<number, number>>();
    for (let t = 0; t < count; t++) {
      const f = rootOf(t);
      if (!mixed[f] || own[t] < 0 || sure[t] !== stands[f]) continue;
      let v = votes.get(f);
      if (!v) votes.set(f, (v = new Map()));
      v.set(own[t], (v.get(own[t]) ?? 0) + area[t]);
    }
    for (let t = 0; t < count; t++) {
      const f = rootOf(t);
      if (!mixed[f]) continue;
      let most = 0;
      for (const [r, m] of votes.get(f)!) if (m > most) [own[t], most] = [r, m];
      sure[t] = stands[f];
    }
  }

  /**
   * Gives every other triangle the building it lies between in the file, or the building before or after it whose roof
   * goes on in it. The first pass trusts only what stands on its footprint, the second every triangle that has a
   * building; the third lets the last pieces without one join any roof they touch.
   */
  settle() {
    const { count, own, twin } = this;
    const before = new Int32Array(count);
    const after = new Int32Array(count);
    const guess = own.slice();
    const elsewhere = new Set<number>();
    for (let t = 0; t < count; t++) if (this.sure[t]) elsewhere.add(own[t]);
    const surface: number[] = [];
    const bends: number[] = [];
    for (let pass = 0; pass < 3; pass++) {
      const settled = this.sure.slice();
      if (pass > 0) for (let t = 0; t < count; t++) settled[t] = own[t] >= 0 ? 1 : 0;
      for (let t = 0, r = -1; t < count; t++) before[t] = r = settled[t] ? own[t] : r;
      for (let t = count - 1, r = -1; t >= 0; t--) after[t] = r = settled[t] ? own[t] : r;
      for (let t = 0; t < count; t++) {
        if (!settled[t] && before[t] >= 0 && before[t] === after[t]) {
          own[t] = before[t];
          settled[t] = 1;
        }
        if (settled[t]) surface.push(t);
      }
      // Along the surface as far as it goes, then round one bend, and on
      while (surface.length || bends.length) {
        const bent = surface.length === 0;
        const t = (bent ? bends : surface).pop()!;
        let bend = false;
        for (let h = t * 3; h < t * 3 + 3; h++) {
          for (let k = twin[h]; k !== h; k = twin[k]) {
            const o = (k / 3) | 0;
            if (settled[o] || (pass < 2 && own[t] !== before[o] && own[t] !== after[o])) continue;
            if (bent || this.samePlane(t, o)) {
              own[o] = own[t];
              settled[o] = 1;
              surface.push(o);
            } else bend = true;
          }
        }
        if (bend) bends.push(t);
      }
      if (pass > 0) continue;
      // The roof of a building lies in one place of the file: a guess that points to a building elsewhere is wrong
      for (let t = 0; t < count; t++) {
        if (!settled[t] && elsewhere.has(own[t]) && own[t] !== before[t] && own[t] !== after[t]) own[t] = -1;
      }
    }
    for (let t = 0; t < count; t++) if (own[t] < 0) own[t] = guess[t];
  }

  private samePlane(a: number, b: number): boolean {
    const n = this.normal;
    return Math.abs(n[a * 3] * n[b * 3] + n[a * 3 + 1] * n[b * 3 + 1] + n[a * 3 + 2] * n[b * 3 + 2]) > SAME_PLANE;
  }
}

/** Building tags (2 floats per vertex) of the roof buckets of one chunk, as they come from its file; records the building heights. */
export function tagRoofs(raw: Float32Array[], footprints: FootprintIndex): Float32Array[] {
  const buckets = raw.map((pos) => new Bucket(pos, footprints));
  const roofOver = new Float32Array(footprints.tops.length);
  for (const b of buckets) b.addAreas(roofOver);
  return buckets.map((b, i) => {
    b.settleFaces();
    b.settleStrays(roofOver);
    b.settle();
    return footprints.tagsFor(b.own, raw[i]);
  });
}

/** Walls of one building part stand along its whole outline: at least this many m2 per metre. */
const LINED = 2;
/** The parts of one building follow each other among the footprints. */
const PARTS_APART = 3;

/**
 * Building tags of the wall buckets of one chunk, as they come from its file; records the building heights.
 *
 * A wall belongs to the house on its inner side. Some walls stand over a neighbour's footprint, over two footprints or
 * beside all of them. There the order of the file helps: footprints and walls are both written building after
 * building, so along a bucket the numbers of the footprints only rise.
 */
export function tagWalls(raw: Float32Array[], footprints: FootprintIndex): Float32Array[] {
  return raw.map((pos) => footprints.tagsFor(wallOwners(pos, footprints), pos));
}

function wallOwners(pos: Float32Array, footprints: FootprintIndex): Int32Array {
  const count = Math.floor(pos.length / 9);
  const records = footprints.tops.length;
  const own = new Int32Array(count).fill(-1);
  const spots: { x: number; z: number; area: number; under: number[] }[] = [];
  /** Walls in a row that stand over one footprint only, the same one */
  const runs: { own: number; tris: number[]; area: number; before: number }[] = [];
  for (let t = 0; t < count; t++) {
    const spot = { x: 0, z: 0, area: 0, under: [] as number[] };
    insideOf(pos, t, spot);
    spot.under = footprints.under(spot.x, spot.z);
    spots.push(spot);
    if (spot.under.length !== 1) continue;
    const last = runs[runs.length - 1];
    if (last?.own === spot.under[0]) {
      last.tris.push(t);
      last.area += spot.area;
    } else runs.push({ own: spot.under[0], tris: [t], area: spot.area, before: -1 });
  }

  // The rising chain of runs with the most wall in it is right, what breaks it stands over a neighbour's footprint
  const most = new Float64Array(records);
  const end = new Int32Array(records).fill(-1);
  runs.forEach((run, i) => {
    let area = 0;
    for (let r = 0; r <= run.own; r++) {
      if (most[r] > area) [area, run.before] = [most[r], end[r]];
    }
    most[run.own] = area + run.area;
    end[run.own] = i;
  });
  const chained = new Uint8Array(runs.length);
  for (let i = most.length ? end[most.indexOf(Math.max(...most))] : -1; i >= 0; i = runs[i].before) chained[i] = 1;

  // ... unless it is a part of the same building with a footprint of its own, whose parts come in any order
  const left = new Float64Array(records);
  runs.forEach((run, i) => (left[run.own] += chained[i] ? 0 : run.area));
  const loose = new Uint8Array(count);
  runs.forEach((run, i) => {
    if (!chained[i]) {
      let a = i;
      let b = i;
      while (a >= 0 && !chained[a]) a--;
      while (b < runs.length && !chained[b]) b++;
      const apart = Math.min(Math.abs(run.own - (runs[a]?.own ?? Infinity)), Math.abs(run.own - (runs[b]?.own ?? Infinity)));
      if (apart > PARTS_APART || left[run.own] < LINED * footprints.outline(run.own)) return;
      for (const t of run.tris) loose[t] = 1;
    }
    for (const t of run.tris) own[t] = run.own;
  });

  // The rest lies between its neighbours in the file: the house before it if it can be, else the nearest
  const upTo = new Int32Array(count);
  for (let t = count - 1, r = records - 1; t >= 0; t--) upTo[t] = r = own[t] >= 0 && !loose[t] ? own[t] : r;
  for (let t = 0, from = 0, last = -1; t < count; t++) {
    if (own[t] < 0) {
      const { x, z, under } = spots[t];
      const to = upTo[t];
      let r = under.includes(last) ? last : (under.find((u) => u >= from && u <= to) ?? footprints.nearest(x, z, from, to));
      if (r < 0) r = last >= 0 ? last : footprints.find(x, z);
      own[t] = r;
      if (r < from || r > to) loose[t] = 1;
    }
    last = own[t];
    if (last >= 0 && !loose[t]) from = last;
  }
  return own;
}

/** Finds the drawn wall an opening hangs on: when that wall fades, its windows and doors have to go with it. */
export class WallFinder {
  private static readonly CELL = 4;
  /** Triangles near a place: cell -> [slice, first float] pairs */
  private readonly cells = new Map<number, number[]>();

  constructor(private readonly walls: TaggedSlice[], private readonly footprints: FootprintIndex) {
    walls.forEach(({ pos }, s) => {
      for (let p = 0; p + 8 < pos.length; p += 9) {
        // An upright triangle is a line in plan, between its two corners furthest apart
        let a = p, b = p + 3, d = -1;
        for (let i = p, j = p + 6; i < p + 9; j = i, i += 3) {
          const l = Math.hypot(pos[i] - pos[j], pos[i + 2] - pos[j + 2]);
          if (l > d) (a = i), (b = j), (d = l);
        }
        const steps = Math.ceil(d / (WallFinder.CELL / 2)) || 1;
        for (let k = 0, before = NaN; k <= steps; k++) {
          const cell = this.cell(pos[a] + ((pos[b] - pos[a]) * k) / steps, pos[a + 2] + ((pos[b + 2] - pos[a + 2]) * k) / steps);
          if (cell === before) continue;
          before = cell;
          const list = this.cells.get(cell);
          if (list) list.push(s, p);
          else this.cells.set(cell, [s, p]);
        }
      }
    });
  }

  private cell(x: number, z: number): number {
    return Math.floor(x / WallFinder.CELL) * 65536 + Math.floor(z / WallFinder.CELL);
  }

  /**
   * Footprint record of the house an opening at (x, y, z) belongs to, -1 = none; `yaw` is the way it looks. That is the
   * first wall within 60 cm behind it. Of two walls in one plane it is the one with its own house behind it.
   */
  houseOf(x: number, y: number, z: number, yaw: number): number {
    const dx = -Math.sin(yaw);
    const dz = -Math.cos(yaw);
    const guess = this.footprints.find(x + dx * 0.45, z + dz * 0.45);
    const guessX = guess < 0 ? NaN : this.footprints.centreX(guess);
    const guessZ = guess < 0 ? NaN : this.footprints.centreZ(guess);
    let reach = 0.6;
    let tagX = guessX;
    let tagZ = guessZ;
    // The way back may touch the next cell, and a long wall may skip the corner of one
    const near: number[] = [];
    for (let k = 0; k < 4; k++) {
      const cell = this.cell(x + (k & 1 ? 1 : -1), z + (k & 2 ? 1 : -1));
      if (!near.includes(cell)) near.push(cell);
    }
    for (const cell of near) {
      const list = this.cells.get(cell);
      for (let k = 0; list && k < list.length; k += 2) {
        const { pos, tags } = this.walls[list[k]];
        const p = list[k + 1];
        const y0 = pos[p + 1], y1 = pos[p + 4], y2 = pos[p + 7];
        if ((y0 < y && y1 < y && y2 < y) || (y0 > y && y1 > y && y2 > y)) continue;
        const ux = pos[p + 3] - pos[p], uy = pos[p + 4] - pos[p + 1], uz = pos[p + 5] - pos[p + 2];
        const vx = pos[p + 6] - pos[p], vy = pos[p + 7] - pos[p + 1], vz = pos[p + 8] - pos[p + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const along = dx * nx + dz * nz;
        const n2 = nx * nx + ny * ny + nz * nz;
        if (along * along < 0.5 * n2) continue;
        const wx = pos[p] - x, wy = pos[p + 1] - y, wz = pos[p + 2] - z;
        const d = (wx * nx + wy * ny + wz * nz) / along;
        const q = (p / 3) * 2;
        const rank = tags[q] === guessX && tags[q + 1] === guessZ ? d - 0.02 : d;
        if (d < -0.05 || rank >= reach) continue;
        const qx = dx * d - wx, qy = -wy, qz = dz * d - wz;
        const s = ((qy * vz - qz * vy) * nx + (qz * vx - qx * vz) * ny + (qx * vy - qy * vx) * nz) / n2;
        const t = ((uy * qz - uz * qy) * nx + (uz * qx - ux * qz) * ny + (ux * qy - uy * qx) * nz) / n2;
        if (s < -0.01 || t < -0.01 || s + t > 1.01) continue;
        reach = rank;
        tagX = tags[q];
        tagZ = tags[q + 1];
      }
    }
    return tagX === guessX && tagZ === guessZ ? guess : this.footprints.byCentre(tagX, tagZ);
  }
}
