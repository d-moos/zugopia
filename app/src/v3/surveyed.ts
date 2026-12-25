/**
 * Plan view of what `av_structures.bin` draws (surveyed walls and piers), for the builders that must keep
 * clear of it: streams between walls, the quay, the ship docks.
 * worldProps.ts is the one that gets the file; builders that run before it wait with `whenSurveyed`.
 */

/** Floats per wall face: x0, z0, x1, z1, lowest and highest y. */
const FACE = 6;
const CELL = 8;
/** A footbridge plate is 0.48 m thick; a wall goes at least 0.65 m into the ground. */
const MIN_WALL_DEPTH = 0.6;

const key = (ix: number, iz: number) => (ix + 32768) * 65536 + (iz + 32768);

export class SurveyedWalls {
  private faces: number[] = [];
  private cells = new Map<number, number[]>();

  /** `piers`: triangles of the pier decks. */
  constructor(wallSides: Float32Array, private piers: Float32Array) {
    for (let i = 0; i + 8 < wallSides.length; i += 9) this.addSide(wallSides, i);
    for (let f = 0; f < this.faces.length; f += FACE) {
      const [x0, z0, x1, z1] = this.faces.slice(f, f + 4);
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / (CELL * 0.5)));
      let last = -1;
      for (let k = 0; k <= n; k++) {
        const c = key(Math.floor((x0 + ((x1 - x0) * k) / n) / CELL), Math.floor((z0 + ((z1 - z0) * k) / n) / CELL));
        if (c === last) continue;
        last = c;
        const list = this.cells.get(c);
        if (list) list.push(f);
        else this.cells.set(c, [f]);
      }
    }
  }

  /** One triangle of an upright side: two of its corners share a spot. Its twin only repeats the face. */
  private addSide(p: Float32Array, i: number): void {
    for (let a = 0; a < 3; a++) {
      const u = i + a * 3;
      const v = i + ((a + 1) % 3) * 3;
      const w = i + ((a + 2) % 3) * 3;
      if (Math.abs(p[u] - p[v]) > 1e-3 || Math.abs(p[u + 2] - p[v + 2]) > 1e-3) continue;
      if (Math.abs(p[u + 1] - p[v + 1]) < MIN_WALL_DEPTH) return;
      if (Math.hypot(p[w] - p[u], p[w + 2] - p[u + 2]) < 0.05) return;
      const f = this.faces;
      const n = f.length - FACE;
      const same = (k: number, q: number) => Math.abs(f[n + k] - p[q]) < 1e-3 && Math.abs(f[n + k + 1] - p[q + 2]) < 1e-3;
      if (n >= 0 && ((same(0, u) && same(2, w)) || (same(0, w) && same(2, u)))) return;
      f.push(p[u], p[u + 2], p[w], p[w + 2], Math.min(p[u + 1], p[v + 1], p[w + 1]), Math.max(p[u + 1], p[v + 1], p[w + 1]));
      return;
    }
  }

  /**
   * Distance from (x, z) along the unit vector (dx, dz) to the wall faces within `reach` that run across it
   * (within about 40 degrees of a right angle), nearest first: [distance, highest y of the face].
   */
  hits(x: number, z: number, dx: number, dz: number, reach: number): [number, number][] {
    const out: [number, number][] = [];
    const seen: number[] = [];
    const n = Math.ceil(reach / (CELL * 0.5));
    for (let k = 0; k <= n; k++) {
      const r = (reach * k) / n;
      const list = this.cells.get(key(Math.floor((x + dx * r) / CELL), Math.floor((z + dz * r) / CELL)));
      if (!list) continue;
      for (const f of list) {
        if (seen.includes(f)) continue;
        seen.push(f);
        const [x0, z0, x1, z1] = [this.faces[f], this.faces[f + 1], this.faces[f + 2], this.faces[f + 3]];
        const ex = x1 - x0;
        const ez = z1 - z0;
        const cross = dx * ez - dz * ex;
        if (Math.abs(cross) < 0.77 * Math.hypot(ex, ez)) continue;
        const d = ((x0 - x) * ez - (z0 - z) * ex) / cross;
        const t = ((x0 - x) * dz - (z0 - z) * dx) / cross;
        if (d >= 0 && d <= reach && t >= -1e-6 && t <= 1 + 1e-6) out.push([d, this.faces[f + 5]]);
      }
    }
    return out.sort((a, b) => a[0] - b[0]);
  }

  /** Is (x, z) on a surveyed pier deck? */
  onPier(x: number, z: number): boolean {
    const p = this.piers;
    for (let i = 0; i + 8 < p.length; i += 9) {
      const side = (a: number, b: number) => (p[i + b] - p[i + a]) * (z - p[i + a + 2]) - (p[i + b + 2] - p[i + a + 2]) * (x - p[i + a]);
      const u = side(0, 3);
      const v = side(3, 6);
      const w = side(6, 0);
      if ((u >= 0 && v >= 0 && w >= 0) || (u <= 0 && v <= 0 && w <= 0)) return true;
    }
    return false;
  }

  /**
   * The lake end of the surveyed pier next to (x, z). `offshore` tells how far a spot is from the shore; a
   * metre more of that is worth four metres of way, or the search would go on over the piers that join this
   * one. Null if there is no pier within `reach`.
   */
  pierEnd(x: number, z: number, reach: number, offshore: (x: number, z: number) => number): [number, number] | null {
    const deck: [number, number][] = [];
    for (let r = 0; r <= reach && deck.length === 0; r += 0.5) {
      for (let a = 0; a < 24 && deck.length === 0; a++) {
        const px = x + Math.cos((a / 12) * Math.PI) * r;
        const pz = z + Math.sin((a / 12) * Math.PI) * r;
        if (this.onPier(px, pz)) deck.push([px, pz]);
      }
    }
    if (deck.length === 0) return null;
    // Over the deck in steps of 0.5 m, `seen` counted from the first spot
    const [x0, z0] = deck[0];
    const seen = new Set([0]);
    let end = deck[0];
    let best = -Infinity;
    for (let k = 0; k < deck.length; k++) {
      const [cx, cz] = deck[k];
      const d = offshore(cx, cz) - Math.hypot(cx - x0, cz - z0) / 4;
      if (d > best) {
        best = d;
        end = deck[k];
      }
      for (const [dx, dz] of [[0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]]) {
        const id = Math.round((cx + dx - x0) * 2) * 1000 + Math.round((cz + dz - z0) * 2);
        if (seen.has(id) || Math.hypot(cx + dx - x0, cz + dz - z0) > 30) continue;
        seen.add(id);
        if (this.onPier(cx + dx, cz + dz)) deck.push([cx + dx, cz + dz]);
      }
    }
    return end;
  }
}

let known: SurveyedWalls | null = null;
let released = false;
const waiting: ((walls: SurveyedWalls) => void)[] = [];

/** Calls back with the surveyed walls, at once or as soon as they are read. */
export function whenSurveyed(build: (walls: SurveyedWalls) => void): void {
  if (released) throw new Error("The surveyed walls are gone once the map is built (releaseSurveyed)");
  if (known) build(known);
  else waiting.push(build);
}

export function setSurveyed(walls: SurveyedWalls): void {
  known = walls;
  for (const build of waiting.splice(0)) build(walls);
}

/** Drops the walls when every builder has run: nobody reads them during the game (9 MB on the Zug map). */
export function releaseSurveyed(): void {
  known = null;
  released = true;
}
