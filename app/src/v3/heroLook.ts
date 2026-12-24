import * as THREE from "three";
import type { FootprintIndex } from "./footprintIndex";
import { NO_BUILDING } from "./occlusionCutout";
import type { HeroLook, HeroRecord } from "./types";

/**
 * True colours of hero buildings (heroes.json `look`). The chunk files hold what the pipeline guessed from the
 * building register and the orthophoto; here the triangles of a hero go to the right material and get its colour.
 */

/** Wall / roof bucket (index in ChunkManager.wallMats / roofMats) per material name. */
const WALL_BUCKET: Record<string, number> = { plaster: 0, brick: 3, ashlar: 4, timber: 5, render: 7 };
const ROOF_BUCKET: Record<string, number> = { tile: 0, slate: 2, flat: 3, metal: 5 };
/** Average colour of each bucket as drawn (texture x material): a wished colour is divided by it. */
const WALL_BASE = ["#fae6b8", "#f5be93", "#efa8a0", "#b5644a", "#e6decd", "#b98a55", "#cce3be", "#eef1f6"];
const ROOF_BASE = ["#c4583a", "#a94632", "#666c78", "#dedbd3", "#8fae6a", "#a9bcc4"];
/** Roof faces steeper than about 62 degrees belong to a spire or tower roof. */
const SPIRE_NY = 0.47;

/** What a base colour must be multiplied with to look like `want`. */
export const colourRatio = (want: string, base: string): THREE.Color => {
  const a = new THREE.Color(want);
  const b = new THREE.Color(base);
  return new THREE.Color(a.r / b.r, a.g / b.g, a.b / b.b);
};

/** Roof faces with a normal `y` above this are level (they get gravel, not tiles). */
const LEVEL_NY = 0.96;

/** Colour multiplier for a triangle (its tag, normal y and lowest point), or null to leave the usual one. */
export type Painter = (bx: number, bz: number, ny: number, lowY: number) => THREE.Color | null;

/** Triangles of one bucket with their building tags (2 floats per vertex). */
export interface TaggedSlice {
  pos: Float32Array;
  tags: Float32Array;
}

/** Normal y (0..1) of the triangle starting at float `i`. */
function levelness(p: Float32Array, i: number): number {
  const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
  const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  return Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
}

export class HeroLooks {
  private readonly byTag = new Map<string, HeroLook>();
  private readonly cache = new Map<string, THREE.Color>();

  /** Looks of the heroes whose footprints are in this chunk; null if there are none. */
  static forChunk(heroes: HeroRecord[] | undefined, footprints: FootprintIndex): HeroLooks | null {
    const out = new HeroLooks();
    for (const h of heroes ?? []) {
      if (!h.look || !h.fp) continue;
      for (const [x, z] of h.fp) {
        for (let r = 0; r < footprints.tops.length; r++) {
          const cx = footprints.centreX(r);
          const cz = footprints.centreZ(r);
          if (Math.abs(cx - x) < 0.03 && Math.abs(cz - z) < 0.03) out.byTag.set(`${cx}_${cz}`, h.look);
        }
      }
    }
    return out.byTag.size ? out : null;
  }

  // Neighbouring triangles nearly always belong to the same building
  private lastX = NaN;
  private lastZ = NaN;
  private last: HeroLook | undefined;

  of(bx: number, bz: number): HeroLook | undefined {
    if (bx !== this.lastX || bz !== this.lastZ) {
      this.lastX = bx;
      this.lastZ = bz;
      this.last = this.byTag.get(`${bx}_${bz}`);
    }
    return this.last;
  }

  /**
   * Porches reach further out than the tagging looks for a building. Roof triangles without a building take
   * the hero they touch (over shared corners, step by step), so that a porch gets one colour all round.
   */
  private adoptPorches(slices: TaggedSlice[]) {
    const key = (p: Float32Array, i: number) => `${Math.round(p[i] * 20)},${Math.round(p[i + 1] * 20)},${Math.round(p[i + 2] * 20)}`;
    const corners = new Map<string, [number, number]>();
    const open: { s: TaggedSlice; i: number }[] = [];
    for (const s of slices) {
      for (let i = 0; i + 8 < s.pos.length; i += 9) {
        const t = (i / 3) * 2;
        if (s.tags[t] <= NO_BUILDING) open.push({ s, i });
        else if (this.of(s.tags[t], s.tags[t + 1])) for (const k of [0, 3, 6]) corners.set(key(s.pos, i + k), [s.tags[t], s.tags[t + 1]]);
      }
    }
    for (let found = true; found; ) {
      found = false;
      for (let n = open.length - 1; n >= 0; n--) {
        const { s, i } = open[n];
        const tag = corners.get(key(s.pos, i)) ?? corners.get(key(s.pos, i + 3)) ?? corners.get(key(s.pos, i + 6));
        if (!tag) continue;
        const t = (i / 3) * 2;
        for (let k = 0; k < 6; k += 2) [s.tags[t + k], s.tags[t + k + 1]] = tag;
        for (const k of [0, 3, 6]) corners.set(key(s.pos, i + k), tag);
        open.splice(n, 1);
        found = true;
      }
    }
  }

  private colour(want: string, base: string): THREE.Color {
    const key = want + base;
    let c = this.cache.get(key);
    if (!c) this.cache.set(key, (c = colourRatio(want, base)));
    return c;
  }

  /** Bucket a triangle belongs to: the hero's material, or the one it is in. Level parts of a tiled roof are gravel. */
  private target(kind: "wall" | "roof", bucket: number, pos: Float32Array, i: number, bx: number, bz: number): number {
    const mat = this.of(bx, bz)?.[kind]?.mat;
    if (mat === undefined) return bucket;
    if (kind === "roof" && (mat === "tile" || mat === "slate") && (bucket === 3 || levelness(pos, i) > LEVEL_NY)) return 3;
    return (kind === "wall" ? WALL_BUCKET : ROOF_BUCKET)[mat] ?? bucket;
  }

  /** Tags all triangles and moves the heroes' ones to the bucket of their real material. */
  rebucket(raw: Float32Array[], kind: "wall" | "roof", footprints: FootprintIndex): TaggedSlice[] {
    const slices = raw.map((pos) => ({ pos, tags: footprints.tagTriangles(pos) }));
    if (kind === "roof") this.adoptPorches(slices);
    const out = slices.map(() => ({ pos: [] as number[], tags: [] as number[], changed: false }));
    slices.forEach(({ pos, tags }, bucket) => {
      for (let i = 0; i + 8 < pos.length; i += 9) {
        const t = (i / 3) * 2;
        const target = this.target(kind, bucket, pos, i, tags[t], tags[t + 1]);
        if (target !== bucket) out[bucket].changed = out[target].changed = true;
      }
    });
    if (!out.some((o) => o.changed)) return slices;
    slices.forEach(({ pos, tags }, bucket) => {
      for (let i = 0; i + 8 < pos.length; i += 9) {
        const t = (i / 3) * 2;
        const o = out[this.target(kind, bucket, pos, i, tags[t], tags[t + 1])];
        if (!o.changed) continue;
        for (let k = 0; k < 9; k++) o.pos.push(pos[i + k]);
        for (let k = 0; k < 6; k++) o.tags.push(tags[t + k]);
      }
    });
    return slices.map((s, i) => (out[i].changed ? { pos: new Float32Array(out[i].pos), tags: new Float32Array(out[i].tags) } : s));
  }

  painter(kind: "wall" | "roof", bucket: number): Painter {
    return (bx, bz, ny, lowY) => {
      const look = this.of(bx, bz);
      if (!look) return null;
      if (kind === "wall") return look.wall?.color ? this.colour(look.wall.color, WALL_BASE[bucket]) : null;
      if (look.spire && (Math.abs(ny) < SPIRE_NY || lowY >= (look.spireY ?? Infinity))) return this.colour(look.spire, ROOF_BASE[bucket]);
      return look.roof?.color && bucket !== 3 ? this.colour(look.roof.color, ROOF_BASE[bucket]) : null;
    };
  }
}
