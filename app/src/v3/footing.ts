/**
 * Things that are not ground but that one stands on: the treads of the surveyed stairs, the paving of the quay
 * the station platforms, and the shore end of the piers (their other end is out of reach over the lake). All of them are solid down to
 * the ground. Only their triangles and a list of the 4 m cells they touch are kept (0.8 MB on the Zug map).
 */
const CELL = 4;
/** An entry of `cells` is cell * MAX_TRIS + triangle, so the sorted list keeps the triangles of a cell together. */
const MAX_TRIS = 2 ** 20;

const cellKey = (ix: number, iz: number) => ((ix + 32768) * 65536 + (iz + 32768)) * MAX_TRIS;

export class Footing {
  private readonly tris: Float32Array;
  private readonly cells: Float64Array;

  /** `all`: 9 floats per triangle; upright ones are left out. The rest is copied: a view would keep its whole file in memory. */
  constructor(all: ArrayLike<number>) {
    const flat: number[] = [];
    for (let i = 0; i + 8 < all.length; i += 9) {
      const d = (all[i + 3] - all[i]) * (all[i + 8] - all[i + 2]) - (all[i + 6] - all[i]) * (all[i + 5] - all[i + 2]);
      if (Math.abs(d) > 1e-4) for (let k = 0; k < 9; k++) flat.push(all[i + k]);
    }
    const t = (this.tris = Float32Array.from(flat));
    const cells: number[] = [];
    for (let i = 0; i + 8 < t.length; i += 9) {
      const x0 = Math.floor(Math.min(t[i], t[i + 3], t[i + 6]) / CELL);
      const x1 = Math.floor(Math.max(t[i], t[i + 3], t[i + 6]) / CELL);
      const z0 = Math.floor(Math.min(t[i + 2], t[i + 5], t[i + 8]) / CELL);
      const z1 = Math.floor(Math.max(t[i + 2], t[i + 5], t[i + 8]) / CELL);
      for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) cells.push(cellKey(ix, iz) + i / 9);
    }
    this.cells = Float64Array.from(cells).sort();
  }

  /** The highest top at (x, z) that is not above `max`, or -Infinity. */
  public top(x: number, z: number, max: number): number {
    const { tris: t, cells } = this;
    const from = cellKey(Math.floor(x / CELL), Math.floor(z / CELL));
    let lo = 0;
    let hi = cells.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cells[mid] < from) lo = mid + 1;
      else hi = mid;
    }
    let best = -Infinity;
    for (; lo < cells.length && cells[lo] < from + MAX_TRIS; lo++) {
      const i = (cells[lo] - from) * 9;
      const ax = t[i + 3] - t[i];
      const az = t[i + 5] - t[i + 2];
      const bx = t[i + 6] - t[i];
      const bz = t[i + 8] - t[i + 2];
      const d = ax * bz - bx * az;
      const u = ((x - t[i]) * bz - bx * (z - t[i + 2])) / d;
      const v = (ax * (z - t[i + 2]) - (x - t[i]) * az) / d;
      if (u < -1e-4 || v < -1e-4 || u + v > 1.0001) continue;
      const y = t[i + 1] + (t[i + 4] - t[i + 1]) * u + (t[i + 7] - t[i + 1]) * v;
      if (y <= max && y > best) best = y;
    }
    return best;
  }
}
