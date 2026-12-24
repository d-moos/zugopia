/**
 * What the player would hear from here: distance to water and roads, how green and open the place is.
 *
 * Derived from the map's own data (manifest, heightmap, chunk masks) by general rules, so it works on
 * every map. Read about four times a second into one reused object; lines are looked up in a grid.
 */
import type { ChunkManager } from "../v3/chunkManager";
import type { GlobalTerrainSampler, WorldManifest } from "../v3/types";

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Points of many polylines in square cells: finds the loudest one around a spot without visiting the rest. */
class PointGrid {
  private readonly cols: number;
  private readonly rows: number;
  /** Points of cell c are order[start[c] .. start[c + 1]]. */
  private readonly start: Uint32Array;
  private readonly pts: Float32Array;
  bestX = 0;
  bestZ = 0;

  /** `raw`: x, z, reach (metres at which the point falls silent, at most `cell`), three numbers per point. */
  constructor(raw: number[], private readonly minX: number, private readonly minZ: number, maxX: number, maxZ: number, private readonly cell: number) {
    this.cols = Math.max(1, Math.ceil((maxX - minX) / cell));
    this.rows = Math.max(1, Math.ceil((maxZ - minZ) / cell));
    const n = raw.length / 3;
    this.start = new Uint32Array(this.cols * this.rows + 1);
    const cellOf = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      cellOf[i] = this.row(raw[i * 3 + 1]) * this.cols + this.col(raw[i * 3]);
      this.start[cellOf[i] + 1]++;
    }
    for (let c = 1; c < this.start.length; c++) this.start[c] += this.start[c - 1];
    const next = this.start.slice();
    this.pts = new Float32Array(raw.length);
    for (let i = 0; i < n; i++) {
      const o = next[cellOf[i]]++ * 3;
      this.pts[o] = raw[i * 3];
      this.pts[o + 1] = raw[i * 3 + 1];
      this.pts[o + 2] = raw[i * 3 + 2];
    }
  }

  private col(x: number) {
    return Math.max(0, Math.min(this.cols - 1, Math.floor((x - this.minX) / this.cell)));
  }
  private row(z: number) {
    return Math.max(0, Math.min(this.rows - 1, Math.floor((z - this.minZ) / this.cell)));
  }

  /** 1 on the line, falling to 0 at its reach. The nearest point is left in bestX / bestZ. */
  nearness(x: number, z: number): number {
    const c0 = this.col(x - this.cell);
    const c1 = this.col(x + this.cell);
    const r0 = this.row(z - this.cell);
    const r1 = this.row(z + this.cell);
    let best = 0;
    for (let r = r0; r <= r1; r++) {
      const end = this.start[r * this.cols + c1 + 1] * 3;
      for (let o = this.start[r * this.cols + c0] * 3; o < end; o += 3) {
        const dx = this.pts[o] - x;
        const dz = this.pts[o + 1] - z;
        const reach = this.pts[o + 2];
        const d2 = dx * dx + dz * dz;
        if (d2 >= reach * reach) continue;
        // A wide river is louder than a ditch even right beside it
        const near = (1 - Math.sqrt(d2) / reach) * Math.min(1, 0.45 + reach / 110);
        if (near > best) {
          best = near;
          this.bestX = this.pts[o];
          this.bestZ = this.pts[o + 1];
        }
      }
    }
    return best;
  }
}

/** Unit circle in ten steps, for looking around without trigonometry. */
const RING = Array.from({ length: 10 }, (_, i) => [Math.cos((i / 10) * Math.PI * 2), Math.sin((i / 10) * Math.PI * 2)]);
const LAKE_RINGS = [0, 10, 24, 42, 64, 90];
const TREE_CELL = 50;

export class Surroundings {
  /** 0..1 each. */
  lake = 0;
  stream = 0;
  traffic = 0;
  /** Grass and trees close by. */
  green = 0;
  trees = 0;
  /** Meadow all around, not just a lawn. */
  open = 0;
  /** Standing in a wood: soft ground although it is not a lawn. */
  forest = false;
  /** Where the water is, for left / right. */
  lakeX = 0;
  lakeZ = 0;
  streamX = 0;
  streamZ = 0;

  private readonly streams: PointGrid | null;
  private roads: PointGrid | null = null;
  private readonly hasLake: boolean;
  private readonly chunkSize: number;
  /** Trees per 50 m cell of a chunk, counted once when the player first comes near. */
  private readonly treeCounts = new WeakMap<Float32Array, Uint16Array>();

  constructor(
    private readonly manifest: WorldManifest,
    private readonly sampler: GlobalTerrainSampler,
    private readonly chunks: ChunkManager
  ) {
    this.chunkSize = manifest.meta.chunkSize;
    this.hasLake = manifest.meta.lake !== null;
    const raw: number[] = [];
    manifest.rivers.forEach((line, i) => {
      const reach = Math.min(60, 24 + (manifest.riverWidths?.[i] ?? 1.6) * 4);
      for (const p of line) raw.push(p[0], p[2], reach);
    });
    this.streams = this.grid(raw);
  }

  private grid(raw: number[]): PointGrid | null {
    const b = this.manifest.meta.bounds;
    return raw.length ? new PointGrid(raw, b.minX, b.minZ, b.maxX, b.maxZ, 60) : null;
  }

  /** Roads with a centre line are the busy ones (tlm/roadmarks.json); bus routes stand in without it. */
  setRoads(dashes: [number, number, number, number][] | null) {
    const raw: number[] = [];
    if (dashes) for (const d of dashes) raw.push(d[0], d[1], 55);
    else for (const line of this.manifest.busRoutes ?? []) for (const p of line) raw.push(p[0], p[2], 55);
    this.roads = this.grid(raw);
  }

  update(x: number, z: number) {
    this.stream = this.streams?.nearness(x, z) ?? 0;
    if (this.streams && this.stream > 0) {
      this.streamX = this.streams.bestX;
      this.streamZ = this.streams.bestZ;
    }
    this.traffic = smooth(0.1, 0.8, this.roads?.nearness(x, z) ?? 0);
    this.lookForLake(x, z);

    let near = 0;
    let far = 0;
    for (let i = 0; i < 10; i += 2) {
      const [cx, cz] = RING[i];
      if (this.chunks.isGrassAt(x + cx * 14, z + cz * 14)) near++;
      if (this.chunks.isGrassAt(x + cx * 38, z + cz * 38)) near++;
      if (this.chunks.isGrassAt(x + cx * 75, z + cz * 75)) far++;
      if (this.chunks.isGrassAt(x + cx * 120, z + cz * 120)) far++;
    }
    // Trees on the hectare around: 5-40 in a leafy quarter, 60-90 in a wood
    const trees = this.treesAround(x, z);
    this.trees = smooth(0, 40, trees);
    this.forest = trees > 55 && this.traffic < 0.2 && !this.chunks.hitsBuilding(x, z, 18);
    this.green = Math.min(1, near * 0.06 + this.trees * 0.75);
    this.open = smooth(0.62, 0.95, (near + far) / 20);
  }

  /** The nearest ring of points that meets water says how far the shore is; its hits say in which direction. */
  private lookForLake(x: number, z: number) {
    this.lake = 0;
    if (!this.hasLake) return;
    for (let r = 0; r < LAKE_RINGS.length; r++) {
      const d = LAKE_RINGS[r];
      let hits = 0;
      let sx = 0;
      let sz = 0;
      for (const [cx, cz] of RING) {
        if (!this.sampler.isLakeAt(x + cx * d, z + cz * d)) continue;
        hits++;
        sx += cx;
        sz += cz;
        if (d === 0) break;
      }
      if (hits === 0) continue;
      this.lake = (1 - r / LAKE_RINGS.length) * (0.7 + 0.3 * Math.min(1, hits / 4));
      this.lakeX = x + sx * d;
      this.lakeZ = z + sz * d;
      return;
    }
  }

  private treesAround(x: number, z: number): number {
    let sum = 0;
    for (let dx = -25; dx <= 25; dx += 50) {
      for (let dz = -25; dz <= 25; dz += 50) sum += this.treesInCell(x + dx, z + dz);
    }
    return sum;
  }

  private treesInCell(x: number, z: number): number {
    const cs = this.chunkSize;
    const cx = Math.floor(x / cs);
    const cz = Math.floor(z / cs);
    // Private on purpose there; the name is checked by the compiler, so a rename cannot break this silently
    const trunks = this.chunks["loaded"].get(`${cx}_${cz}`)?.treeColliders;
    if (!trunks || trunks.length === 0) return 0;
    const n = Math.ceil(cs / TREE_CELL);
    let counts = this.treeCounts.get(trunks);
    if (!counts) {
      counts = new Uint16Array(n * n);
      for (let i = 0; i < trunks.length; i += 3) {
        const c = Math.max(0, Math.min(n - 1, Math.floor((trunks[i] - cx * cs) / TREE_CELL)));
        const r = Math.max(0, Math.min(n - 1, Math.floor((trunks[i + 1] - cz * cs) / TREE_CELL)));
        counts[r * n + c]++;
      }
      this.treeCounts.set(trunks, counts);
    }
    return counts[Math.floor((z - cz * cs) / TREE_CELL) * n + Math.floor((x - cx * cs) / TREE_CELL)];
  }
}

export { smooth };

/** Church and clock towers of the map: hero buildings with a clock, a cross or a weathercock, and the two old ones. */
export function bellTowers(manifest: WorldManifest): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (const h of manifest.heroes ?? []) {
    const top = h.finial && (h.finial.kind === "cross" || h.finial.kind === "cock") ? h.finial : null;
    const face = h.clock?.faces[0];
    if (top) out.push({ x: top.x, z: top.z });
    else if (face) out.push({ x: face[0], z: face[2] });
  }
  for (const t of [manifest.zytturm, manifest.stOswald]) if (t) out.push({ x: t.cx, z: t.cz });
  return out;
}
