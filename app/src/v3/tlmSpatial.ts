/**
 * Fast O(1) 2D spatial hash index (25 m cells) for swissTLM3D runtime layers:
 * 1. Exact grass-tuft & wildflower exclusions (`blocksGrass(x, z)`) so 3D grass never sprouts
 *    through TLM sports pitches, running tracks, garden pools, ponds, parking bays, cabins, sheds,
 *    raised beds, flower beds, grave beds, or platforms.
 * 2. Exact player & vehicle collision (`testSolid` with smooth wall-sliding `pushOut`, plus
 *    `hitsWaterSolid` for offshore bath structures), distinguishing full-height solid obstacles
 *    from hoppable low obstacles (`lowWall = true`).
 *
 * All queries are allocation-free and inspect only a single 25 m grid cell for normal radii.
 */

import { MAP } from "../maps";

/** The grid reaches a little past the map, for shapes that lie across its edge. */
const EDGE = 200;
const MIN_X = MAP.bounds.minX - EDGE;
const MAX_X = MAP.bounds.maxX + EDGE;
const MIN_Z = MAP.bounds.minZ - EDGE;
const MAX_Z = MAP.bounds.maxZ + EDGE;
const CELL_SIZE = 25;
const INV_CELL = 1 / CELL_SIZE;
const GRID_W = Math.ceil((MAX_X - MIN_X) / CELL_SIZE);
const GRID_H = Math.ceil((MAX_Z - MIN_Z) / CELL_SIZE);
/** Pre-expand solid AABBs on insertion so any query with radius <= SOLID_PAD needs only 1 cell lookup. */
const SOLID_PAD = 2.0;

interface CircleShape {
  readonly kind: 0;
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
  readonly lowWall: boolean;
  readonly waterSolid: boolean;
  readonly cx: number;
  readonly cz: number;
  readonly r: number;
}

interface ObbShape {
  readonly kind: 1;
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
  readonly lowWall: boolean;
  readonly waterSolid: boolean;
  readonly cx: number;
  readonly cz: number;
  /** Unit world vector of local +X: (cos yaw, -sin yaw). Local +Z is (-uz, ux) = (sin yaw, cos yaw). */
  readonly ux: number;
  readonly uz: number;
  readonly halfU: number;
  readonly halfV: number;
}

interface CapsuleShape {
  readonly kind: 2;
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
  readonly lowWall: boolean;
  readonly waterSolid: boolean;
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly r: number;
}

interface PolygonShape {
  readonly kind: 3;
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
  readonly lowWall: boolean;
  readonly waterSolid: boolean;
  /** Packed [x1, z1, x2, z2, ...] closed ring edges. */
  readonly edges: Float32Array;
  /** Outward Minkowski radius added to the polygon (e.g. 0.35 m pool coping). */
  readonly margin: number;
}

type TlmShape = CircleShape | ObbShape | CapsuleShape | PolygonShape;

export interface SolidOptions {
  /** If true, mid-hop players (`airborne = true`) clear this obstacle, matching surveyed AV low walls. */
  lowWall?: boolean;
  /** If true, also blocks the Lake Zug boat from clipping through offshore structures (divers, rafts). */
  waterSolid?: boolean;
}

function buildRingEdges(ring: readonly (readonly [number, number])[]): {
  edges: Float32Array;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
} | null {
  const n = ring.length;
  if (n < 3) return null;
  // Drop duplicate closing vertex if present
  const closed =
    Math.abs(ring[0][0] - ring[n - 1][0]) < 1e-4 && Math.abs(ring[0][1] - ring[n - 1][1]) < 1e-4;
  const count = closed ? n - 1 : n;
  if (count < 3) return null;

  const edges = new Float32Array(count * 4);
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < count; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % count];
    const x1 = a[0];
    const z1 = a[1];
    if (x1 < minX) minX = x1;
    if (x1 > maxX) maxX = x1;
    if (z1 < minZ) minZ = z1;
    if (z1 > maxZ) maxZ = z1;
    const o = i * 4;
    edges[o] = x1;
    edges[o + 1] = z1;
    edges[o + 2] = b[0];
    edges[o + 3] = b[1];
  }
  return { edges, minX, minZ, maxX, maxZ };
}

function pointInShape(s: TlmShape, x: number, z: number): boolean {
  if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) return false;
  switch (s.kind) {
    case 0: {
      const dx = x - s.cx;
      const dz = z - s.cz;
      return dx * dx + dz * dz <= s.r * s.r;
    }
    case 1: {
      const dx = x - s.cx;
      const dz = z - s.cz;
      const lu = dx * s.ux + dz * s.uz;
      if (lu < -s.halfU || lu > s.halfU) return false;
      const lv = -dx * s.uz + dz * s.ux;
      return lv >= -s.halfV && lv <= s.halfV;
    }
    case 2: {
      const ex = s.x2 - s.x1;
      const ez = s.z2 - s.z1;
      const l2 = ex * ex + ez * ez;
      let t = l2 > 1e-9 ? ((x - s.x1) * ex + (z - s.z1) * ez) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = x - (s.x1 + ex * t);
      const dz = z - (s.z1 + ez * t);
      return dx * dx + dz * dz <= s.r * s.r;
    }
    case 3: {
      const edges = s.edges;
      let inside = false;
      let bestD2 = Infinity;
      const checkMargin = s.margin > 0;
      for (let e = 0; e < edges.length; e += 4) {
        const x1 = edges[e];
        const z1 = edges[e + 1];
        const x2 = edges[e + 2];
        const z2 = edges[e + 3];
        if (z1 > z !== z2 > z && x < ((x2 - x1) * (z - z1)) / (z2 - z1) + x1) inside = !inside;
        if (checkMargin) {
          const ex = x2 - x1;
          const ez = z2 - z1;
          const l2 = ex * ex + ez * ez;
          let t = l2 > 1e-9 ? ((x - x1) * ex + (z - z1) * ez) / l2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const dx = x - (x1 + ex * t);
          const dz = z - (z1 + ez * t);
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) bestD2 = d2;
        }
      }
      return inside || (checkMargin && bestD2 <= s.margin * s.margin);
    }
  }
}

function hitAndPushShape(
  s: TlmShape,
  x: number,
  z: number,
  radius: number,
  out: { x: number; z: number } | null
): boolean {
  if (x < s.minX - radius || x > s.maxX + radius || z < s.minZ - radius || z > s.maxZ + radius) {
    return false;
  }
  switch (s.kind) {
    case 0: {
      const dx = x - s.cx;
      const dz = z - s.cz;
      const rr = s.r + radius;
      const d2 = dx * dx + dz * dz;
      if (d2 >= rr * rr) return false;
      if (out) {
        const d = Math.sqrt(d2);
        if (d > 1e-5) {
          const k = (rr + 0.01) / d;
          out.x = s.cx + dx * k;
          out.z = s.cz + dz * k;
        } else {
          out.x = s.cx + rr + 0.01;
          out.z = s.cz;
        }
      }
      return true;
    }
    case 1: {
      const dx = x - s.cx;
      const dz = z - s.cz;
      const vx = -s.uz;
      const vz = s.ux;
      const lu = dx * s.ux + dz * s.uz;
      const lv = dx * vx + dz * vz;
      const cu = lu < -s.halfU ? -s.halfU : lu > s.halfU ? s.halfU : lu;
      const cv = lv < -s.halfV ? -s.halfV : lv > s.halfV ? s.halfV : lv;
      const du = lu - cu;
      const dv = lv - cv;
      const d2 = du * du + dv * dv;
      if (d2 >= radius * radius) return false;
      if (out) {
        let nu: number;
        let nv: number;
        if (d2 > 1e-10) {
          const d = Math.sqrt(d2);
          const target = radius + 0.01;
          nu = cu + (du / d) * target;
          nv = cv + (dv / d) * target;
        } else {
          const penU = s.halfU - Math.abs(lu);
          const penV = s.halfV - Math.abs(lv);
          if (penU < penV) {
            nu = (lu < 0 ? -1 : 1) * (s.halfU + radius + 0.01);
            nv = lv;
          } else {
            nu = lu;
            nv = (lv < 0 ? -1 : 1) * (s.halfV + radius + 0.01);
          }
        }
        out.x = s.cx + nu * s.ux + nv * vx;
        out.z = s.cz + nu * s.uz + nv * vz;
      }
      return true;
    }
    case 2: {
      const ex = s.x2 - s.x1;
      const ez = s.z2 - s.z1;
      const l2 = ex * ex + ez * ez;
      let t = l2 > 1e-9 ? ((x - s.x1) * ex + (z - s.z1) * ez) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = s.x1 + ex * t;
      const qz = s.z1 + ez * t;
      const dx = x - qx;
      const dz = z - qz;
      const rr = s.r + radius;
      const d2 = dx * dx + dz * dz;
      if (d2 >= rr * rr) return false;
      if (out) {
        const d = Math.sqrt(d2);
        if (d > 1e-5) {
          const k = (rr + 0.01) / d;
          out.x = qx + dx * k;
          out.z = qz + dz * k;
        } else {
          const l = Math.sqrt(l2) || 1;
          out.x = qx + (-ez / l) * (rr + 0.01);
          out.z = qz + (ex / l) * (rr + 0.01);
        }
      }
      return true;
    }
    case 3: {
      const edges = s.edges;
      const effR = s.margin + radius;
      const r2 = effR * effR;
      let inside = false;
      let bestD2 = Infinity;
      let bestX = x;
      let bestZ = z;
      let bestEx = 1;
      let bestEz = 0;
      for (let e = 0; e < edges.length; e += 4) {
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
        const qx = x1 + ex * t;
        const qz = z1 + ez * t;
        const d2 = (x - qx) * (x - qx) + (z - qz) * (z - qz);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestX = qx;
          bestZ = qz;
          bestEx = ex;
          bestEz = ez;
        }
      }
      if (!inside && bestD2 >= r2) return false;
      if (out) {
        const d = Math.sqrt(bestD2);
        const target = effR + 0.01;
        if (d < 1e-5) {
          const el = Math.hypot(bestEx, bestEz) || 1;
          let nx = bestEz / el;
          let nz = -bestEx / el;
          const tx = bestX + nx * 0.02;
          const tz = bestZ + nz * 0.02;
          let testInside = false;
          for (let e = 0; e < edges.length; e += 4) {
            const x1 = edges[e];
            const z1 = edges[e + 1];
            const x2 = edges[e + 2];
            const z2 = edges[e + 3];
            if (z1 > tz !== z2 > tz && tx < ((x2 - x1) * (tz - z1)) / (z2 - z1) + x1) testInside = !testInside;
          }
          if (testInside) {
            nx = -nx;
            nz = -nz;
          }
          out.x = bestX + nx * target;
          out.z = bestZ + nz * target;
        } else if (inside) {
          const k = (d + target) / d;
          out.x = x + (bestX - x) * k;
          out.z = z + (bestZ - z) * k;
        } else {
          const k = target / d;
          out.x = bestX + (x - bestX) * k;
          out.z = bestZ + (z - bestZ) * k;
        }
      }
      return true;
    }
  }
}

export class TlmSpatialIndex {
  private readonly grassGrid: (TlmShape[] | null)[] = new Array(GRID_W * GRID_H).fill(null);
  private readonly solidGrid: (TlmShape[] | null)[] = new Array(GRID_W * GRID_H).fill(null);
  private readonly onGroundChanged?: () => void;

  constructor(onGroundChanged?: () => void) {
    this.onGroundChanged = onGroundChanged;
  }

  /** Notify listeners (e.g. LivingGroundCover) after a TLM layer finishes registering grass masks. */
  public notifyGroundChanged(): void {
    this.onGroundChanged?.();
  }

  private insert(grid: (TlmShape[] | null)[], shape: TlmShape, pad: number): void {
    const gx0 = Math.max(0, Math.floor((shape.minX - pad - MIN_X) * INV_CELL));
    const gx1 = Math.min(GRID_W - 1, Math.floor((shape.maxX + pad - MIN_X) * INV_CELL));
    const gz0 = Math.max(0, Math.floor((shape.minZ - pad - MIN_Z) * INV_CELL));
    const gz1 = Math.min(GRID_H - 1, Math.floor((shape.maxZ + pad - MIN_Z) * INV_CELL));
    for (let gz = gz0; gz <= gz1; gz++) {
      const row = gz * GRID_W;
      for (let gx = gx0; gx <= gx1; gx++) {
        const idx = row + gx;
        let bucket = grid[idx];
        if (!bucket) {
          bucket = [];
          grid[idx] = bucket;
        }
        bucket.push(shape);
      }
    }
  }

  private makeObb(
    x: number,
    z: number,
    yaw: number,
    halfU: number,
    halfV: number,
    offU: number,
    offV: number,
    lowWall: boolean,
    waterSolid: boolean
  ): ObbShape {
    const ux = Math.cos(yaw);
    const uz = -Math.sin(yaw);
    const vx = -uz;
    const vz = ux;
    const cx = x + offU * ux + offV * vx;
    const cz = z + offU * uz + offV * vz;
    const extX = Math.abs(ux) * halfU + Math.abs(vx) * halfV;
    const extZ = Math.abs(uz) * halfU + Math.abs(vz) * halfV;
    return {
      kind: 1,
      minX: cx - extX,
      minZ: cz - extZ,
      maxX: cx + extX,
      maxZ: cz + extZ,
      lowWall,
      waterSolid,
      cx,
      cz,
      ux,
      uz,
      halfU,
      halfV,
    };
  }

  // ---- Grass-mask exclusion registration ----

  public addGrassCircle(cx: number, cz: number, r: number): void {
    this.insert(
      this.grassGrid,
      {
        kind: 0,
        minX: cx - r,
        minZ: cz - r,
        maxX: cx + r,
        maxZ: cz + r,
        lowWall: false,
        waterSolid: false,
        cx,
        cz,
        r,
      },
      0
    );
  }

  public addGrassObb(
    x: number,
    z: number,
    yaw: number,
    halfU: number,
    halfV: number,
    offU = 0,
    offV = 0
  ): void {
    this.insert(this.grassGrid, this.makeObb(x, z, yaw, halfU, halfV, offU, offV, false, false), 0);
  }

  public addGrassSegment(x1: number, z1: number, x2: number, z2: number, r: number): void {
    this.insert(
      this.grassGrid,
      {
        kind: 2,
        minX: Math.min(x1, x2) - r,
        minZ: Math.min(z1, z2) - r,
        maxX: Math.max(x1, x2) + r,
        maxZ: Math.max(z1, z2) + r,
        lowWall: false,
        waterSolid: false,
        x1,
        z1,
        x2,
        z2,
        r,
      },
      0
    );
  }

  public addGrassPolyline(pts: readonly (readonly [number, number])[], r: number): void {
    for (let i = 0; i < pts.length - 1; i++) {
      this.addGrassSegment(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r);
    }
  }

  public addGrassPolygon(ring: readonly (readonly [number, number])[], margin = 0): void {
    const built = buildRingEdges(ring);
    if (!built) return;
    this.insert(
      this.grassGrid,
      {
        kind: 3,
        minX: built.minX - margin,
        minZ: built.minZ - margin,
        maxX: built.maxX + margin,
        maxZ: built.maxZ + margin,
        lowWall: false,
        waterSolid: false,
        edges: built.edges,
        margin,
      },
      0
    );
  }

  // ---- Solid / low-wall collider registration ----

  public addSolidCircle(cx: number, cz: number, r: number, opts?: SolidOptions): void {
    this.insert(
      this.solidGrid,
      {
        kind: 0,
        minX: cx - r,
        minZ: cz - r,
        maxX: cx + r,
        maxZ: cz + r,
        lowWall: !!opts?.lowWall,
        waterSolid: !!opts?.waterSolid,
        cx,
        cz,
        r,
      },
      SOLID_PAD
    );
  }

  public addSolidObb(
    x: number,
    z: number,
    yaw: number,
    halfU: number,
    halfV: number,
    offU = 0,
    offV = 0,
    opts?: SolidOptions
  ): void {
    this.insert(
      this.solidGrid,
      this.makeObb(x, z, yaw, halfU, halfV, offU, offV, !!opts?.lowWall, !!opts?.waterSolid),
      SOLID_PAD
    );
  }

  public addSolidSegment(x1: number, z1: number, x2: number, z2: number, r: number, opts?: SolidOptions): void {
    this.insert(
      this.solidGrid,
      {
        kind: 2,
        minX: Math.min(x1, x2) - r,
        minZ: Math.min(z1, z2) - r,
        maxX: Math.max(x1, x2) + r,
        maxZ: Math.max(z1, z2) + r,
        lowWall: !!opts?.lowWall,
        waterSolid: !!opts?.waterSolid,
        x1,
        z1,
        x2,
        z2,
        r,
      },
      SOLID_PAD
    );
  }

  public addSolidPolyline(pts: readonly (readonly [number, number])[], r: number, opts?: SolidOptions): void {
    for (let i = 0; i < pts.length - 1; i++) {
      this.addSolidSegment(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r, opts);
    }
  }

  public addSolidPolygon(ring: readonly (readonly [number, number])[], margin = 0, opts?: SolidOptions): void {
    const built = buildRingEdges(ring);
    if (!built) return;
    this.insert(
      this.solidGrid,
      {
        kind: 3,
        minX: built.minX - margin,
        minZ: built.minZ - margin,
        maxX: built.maxX + margin,
        maxZ: built.maxZ + margin,
        lowWall: !!opts?.lowWall,
        waterSolid: !!opts?.waterSolid,
        edges: built.edges,
        margin,
      },
      SOLID_PAD
    );
  }

  // ---- O(1) Runtime Queries ----

  /** True if (x, z) lies inside any registered TLM non-grass footprint. */
  public blocksGrass(x: number, z: number): boolean {
    const gx = Math.floor((x - MIN_X) * INV_CELL);
    const gz = Math.floor((z - MIN_Z) * INV_CELL);
    if (gx < 0 || gx >= GRID_W || gz < 0 || gz >= GRID_H) return false;
    const bucket = this.grassGrid[gz * GRID_W + gx];
    if (!bucket) return false;
    for (let i = 0; i < bucket.length; i++) {
      if (pointInShape(bucket[i], x, z)) return true;
    }
    return false;
  }

  /** Tests solid & low-wall TLM colliders, optionally writing the nearest free slide position into `out`. */
  public testSolid(
    x: number,
    z: number,
    radius: number,
    out: { x: number; z: number } | null,
    skipLowWalls: boolean
  ): boolean {
    if (radius <= SOLID_PAD) {
      const gx = Math.floor((x - MIN_X) * INV_CELL);
      const gz = Math.floor((z - MIN_Z) * INV_CELL);
      if (gx < 0 || gx >= GRID_W || gz < 0 || gz >= GRID_H) return false;
      const bucket = this.solidGrid[gz * GRID_W + gx];
      if (!bucket) return false;
      for (let i = 0; i < bucket.length; i++) {
        const s = bucket[i];
        if (skipLowWalls && s.lowWall) continue;
        if (hitAndPushShape(s, x, z, radius, out)) return true;
      }
      return false;
    }

    // Fallback for unusually large query radii (> 2.0 m)
    const extra = radius - SOLID_PAD;
    const gx0 = Math.max(0, Math.floor((x - extra - MIN_X) * INV_CELL));
    const gx1 = Math.min(GRID_W - 1, Math.floor((x + extra - MIN_X) * INV_CELL));
    const gz0 = Math.max(0, Math.floor((z - extra - MIN_Z) * INV_CELL));
    const gz1 = Math.min(GRID_H - 1, Math.floor((z + extra - MIN_Z) * INV_CELL));
    for (let gz = gz0; gz <= gz1; gz++) {
      const row = gz * GRID_W;
      for (let gx = gx0; gx <= gx1; gx++) {
        const bucket = this.solidGrid[row + gx];
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const s = bucket[i];
          if (skipLowWalls && s.lowWall) continue;
          if (hitAndPushShape(s, x, z, radius, out)) return true;
        }
      }
    }
    return false;
  }

  /** Tests offshore water structures (diving platforms, rafts) for Lake Zug boat navigation. */
  public hitsWaterSolid(x: number, z: number, radius: number): boolean {
    const gx = Math.floor((x - MIN_X) * INV_CELL);
    const gz = Math.floor((z - MIN_Z) * INV_CELL);
    if (gx < 0 || gx >= GRID_W || gz < 0 || gz >= GRID_H) return false;
    const bucket = this.solidGrid[gz * GRID_W + gx];
    if (!bucket) return false;
    for (let i = 0; i < bucket.length; i++) {
      const s = bucket[i];
      if (s.waterSolid && hitAndPushShape(s, x, z, radius, null)) return true;
    }
    return false;
  }
}
