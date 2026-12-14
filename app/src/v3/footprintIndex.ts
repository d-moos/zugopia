import { NO_BUILDING } from "./occlusionCutout";

const CELL = 25;
const PAD = 100;
/** Roof eaves overhang the wall line by up to ~1.3 m; anything further out belongs to no building. */
const TAG_TOLERANCE = 1.6;
/** Consecutive triangles nearly always belong to the same house: accept the previous one this close. */
const HINT_TOLERANCE = 0.6;

/**
 * Spatial index over one chunk's building footprints (the collider records of `b_{cx}_{cz}.bin`).
 * Used to tell which building a triangle / window belongs to, and which buildings a sight line crosses.
 * Low walls (negative edge count) are ignored.
 */
export class FootprintIndex {
  /** Highest tagged vertex per collider record; -Infinity while no geometry of this chunk uses it. */
  public readonly tops: Float32Array;

  private readonly cells: number[][];
  private readonly dim: number;
  private readonly ox: number;
  private readonly oz: number;

  constructor(
    private readonly col: Float32Array,
    private readonly edges: Float32Array,
    chunkX0: number,
    chunkZ0: number,
    chunkSize: number
  ) {
    const n = col.length / 6;
    this.tops = new Float32Array(n).fill(-Infinity);
    this.ox = chunkX0 - PAD;
    this.oz = chunkZ0 - PAD;
    this.dim = Math.ceil((chunkSize + PAD * 2) / CELL);
    this.cells = Array.from({ length: this.dim * this.dim }, () => []);

    for (let r = 0; r < n; r++) {
      if (!this.isBuilding(r)) continue;
      const i = r * 6;
      const c0 = this.cell(col[i] - col[i + 2] - TAG_TOLERANCE, this.ox);
      const c1 = this.cell(col[i] + col[i + 2] + TAG_TOLERANCE, this.ox);
      const r0 = this.cell(col[i + 1] - col[i + 3] - TAG_TOLERANCE, this.oz);
      const r1 = this.cell(col[i + 1] + col[i + 3] + TAG_TOLERANCE, this.oz);
      for (let cz = r0; cz <= r1; cz++) {
        for (let cx = c0; cx <= c1; cx++) this.cells[cz * this.dim + cx].push(r);
      }
    }
  }

  private cell(v: number, origin: number): number {
    const c = Math.floor((v - origin) / CELL);
    return c < 0 ? 0 : c >= this.dim ? this.dim - 1 : c;
  }

  private isBuilding(r: number): boolean {
    const count = this.col[r * 6 + 5];
    if (count <= 0) return false;
    return (this.col[r * 6 + 4] + count) * 4 <= this.edges.length;
  }

  public centreX(r: number): number {
    return this.col[r * 6];
  }

  public centreZ(r: number): number {
    return this.col[r * 6 + 1];
  }

  /** 0 inside the footprint (courtyard holes count as outside), else the distance to its outline. */
  private distance(r: number, x: number, z: number): number {
    const edges = this.edges;
    const start = this.col[r * 6 + 4] * 4;
    const end = start + this.col[r * 6 + 5] * 4;
    let inside = false;
    let best = Infinity;
    for (let e = start; e < end; e += 4) {
      const x1 = edges[e];
      const z1 = edges[e + 1];
      const x2 = edges[e + 2];
      const z2 = edges[e + 3];
      if (z1 > z !== z2 > z && x < ((x2 - x1) * (z - z1)) / (z2 - z1) + x1) inside = !inside;
      const ex = x2 - x1;
      const ez = z2 - z1;
      const l2 = ex * ex + ez * ez;
      let t = l2 > 1e-9 ? ((x - x1) * ex + (z - z1) * ez) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = x - (x1 + ex * t);
      const dz = z - (z1 + ez * t);
      const d2 = dx * dx + dz * dz;
      if (d2 < best) best = d2;
    }
    return inside ? 0 : Math.sqrt(best);
  }

  /** Collider record of the building at (x, z), or -1. `hint` is tried first (previous result). */
  public find(x: number, z: number, hint = -1): number {
    if (hint >= 0 && this.distance(hint, x, z) <= HINT_TOLERANCE) return hint;
    const col = this.col;
    const list = this.cells[this.cell(z, this.oz) * this.dim + this.cell(x, this.ox)];
    let best = -1;
    let bestD = TAG_TOLERANCE;
    for (const r of list) {
      const i = r * 6;
      if (Math.abs(x - col[i]) > col[i + 2] + bestD || Math.abs(z - col[i + 1]) > col[i + 3] + bestD) continue;
      const d = this.distance(r, x, z);
      if (d < bestD || (d === 0 && best < 0)) {
        best = r;
        bestD = d;
        if (d === 0) break;
      }
    }
    return best;
  }

  /**
   * Tags a non-indexed triangle soup with the footprint centre of the building each triangle
   * belongs to (2 floats per vertex) and records the building heights on the way.
   */
  public tagTriangles(pos: Float32Array): Float32Array {
    const verts = pos.length / 3;
    const tag = new Float32Array(verts * 2);
    let hint = -1;
    for (let v = 0; v + 2 < verts; v += 3) {
      const p = v * 3;
      const x = (pos[p] + pos[p + 3] + pos[p + 6]) / 3;
      const z = (pos[p + 2] + pos[p + 5] + pos[p + 8]) / 3;
      const r = this.find(x, z, hint);
      let tx = NO_BUILDING;
      let tz = NO_BUILDING;
      if (r >= 0) {
        hint = r;
        tx = this.col[r * 6];
        tz = this.col[r * 6 + 1];
        const top = Math.max(pos[p + 1], pos[p + 4], pos[p + 7]);
        if (top > this.tops[r]) this.tops[r] = top;
      }
      for (let k = 0; k < 3; k++) {
        tag[(v + k) * 2] = tx;
        tag[(v + k) * 2 + 1] = tz;
      }
    }
    return tag;
  }

  /**
   * Appends the footprint centre (x, z) of every building of this chunk that blocks the sight line
   * from the eye (ex, ey, ez) down to the target (tx, ty, tz).
   * A building blocks when its top is above the line where the line leaves its footprint
   * (the lowest point of the line over that building, since the eye is above the target).
   */
  public collectOccluders(
    ex: number,
    ey: number,
    ez: number,
    tx: number,
    ty: number,
    tz: number,
    out: number[]
  ) {
    const col = this.col;
    const edges = this.edges;
    const minX = Math.min(ex, tx);
    const maxX = Math.max(ex, tx);
    const minZ = Math.min(ez, tz);
    const maxZ = Math.max(ez, tz);
    const dx = tx - ex;
    const dz = tz - ez;
    const lowY = Math.min(ey, ty);

    for (let r = 0; r < this.tops.length; r++) {
      const top = this.tops[r];
      if (top <= lowY) continue; // also skips records without geometry in this chunk (-Infinity)
      const i = r * 6;
      if (col[i] + col[i + 2] < minX || col[i] - col[i + 2] > maxX) continue;
      if (col[i + 1] + col[i + 3] < minZ || col[i + 1] - col[i + 3] > maxZ) continue;

      // Last point (largest t along eye -> target) where the line is still over the footprint
      let tLast = -1;
      const start = col[i + 4] * 4;
      const end = start + col[i + 5] * 4;
      for (let e = start; e < end; e += 4) {
        const ax = edges[e];
        const az = edges[e + 1];
        const bx = edges[e + 2] - ax;
        const bz = edges[e + 3] - az;
        const den = dx * bz - dz * bx;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((ax - ex) * bz - (az - ez) * bx) / den;
        const u = ((ax - ex) * dz - (az - ez) * dx) / den;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && t > tLast) tLast = t;
      }
      if (this.distance(r, tx, tz) === 0) tLast = 1; // the target stands inside the footprint
      if (tLast < 0) continue;

      const lineY = ey + (ty - ey) * tLast;
      if (lineY < top - 0.25) out.push(col[i], col[i + 1]);
    }
  }
}
