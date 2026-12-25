/**
 * Road and foot bridges from `manifest.roadBridges`, plus the steel girders of rail viaducts.
 * Road: asphalt deck with kerbs, a thick stone slab, parapet walls with coping, end pillars,
 * abutments, and arches over piers where there is room. Foot: plank deck, timber beam,
 * post-and-rail fence and trestle legs. Visual only: the player walks the terrain.
 */
import * as THREE from "three";
import { splitMeshByCell } from "./cellSplit";
import { GlobalTerrainSampler, RailTrack, RoadBridge, WorldManifest } from "./types";

type Point = [number, number, number];

interface Station {
  x: number;
  y: number;
  z: number;
  /** Unit normal in XZ, already stretched by the mitre factor. */
  nx: number;
  nz: number;
  dist: number;
}

/** Deck half width in m: the surveyed carriageway plus a narrow kerb each side. */
export function bridgeHalfWidth(br: RoadBridge): number {
  return br.w ? br.w * 0.5 + 0.4 : br.kind === "foot" ? 1.65 : 3.4;
}

/**
 * Which polylines pass near a spot. The world's streams, tracks and bridges are tested against each other
 * at load; asking every line every time grows with the square of the map, so they are bucketed in a grid.
 */
export class PathIndex {
  private cells = new Map<number, number[]>();

  constructor(lines: readonly (readonly ArrayLike<number>[])[], private cell = 48) {
    const add = (x: number, z: number, i: number) => {
      const key = this.key(Math.floor(x / cell), Math.floor(z / cell));
      const list = this.cells.get(key);
      if (!list) this.cells.set(key, [i]);
      else if (list[list.length - 1] !== i) list.push(i);
    };
    lines.forEach((line, i) => {
      for (let k = 0; k < line.length; k++) {
        const ax = line[k][0];
        const az = line[k][2];
        add(ax, az, i);
        if (k + 1 >= line.length) break;
        const dx = line[k + 1][0] - ax;
        const dz = line[k + 1][2] - az;
        // samples every half cell, so no point of the line is farther than a quarter cell from one
        const n = Math.ceil(Math.hypot(dx, dz) / (cell * 0.5));
        for (let s = 1; s < n; s++) add(ax + (dx * s) / n, az + (dz * s) / n, i);
      }
    });
  }

  private key(ix: number, iz: number) {
    return (ix + 32768) * 65536 + (iz + 32768);
  }

  /** Indices of every line that comes within `reach` m of (x, z), and possibly a few that do not. */
  near(x: number, z: number, reach: number): number[] {
    const pad = reach + this.cell * 0.25;
    const out: number[] = [];
    for (let ix = Math.floor((x - pad) / this.cell); ix <= Math.floor((x + pad) / this.cell); ix++) {
      for (let iz = Math.floor((z - pad) / this.cell); iz <= Math.floor((z + pad) / this.cell); iz++) {
        const list = this.cells.get(this.key(ix, iz));
        if (list) for (const i of list) if (!out.includes(i)) out.push(i);
      }
    }
    return out;
  }
}

/** Nearest point of a line in plan: its distance, height and position. */
export function distToPath(x: number, z: number, line: readonly Point[]): { d: number; y: number; x: number; z: number } {
  let best = Infinity;
  let y = 0;
  let px = x;
  let pz = z;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay, az] = line[i];
    const dx = line[i + 1][0] - ax;
    const dz = line[i + 1][2] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (d < best) {
      best = d;
      y = ay + (line[i + 1][1] - ay) * t;
      px = ax + dx * t;
      pz = az + dz * t;
    }
  }
  return { d: best, y, x: px, z: pz };
}

/** Triangle soup with vertex colours; flat normals come from the winding (materials are double sided). */
class Soup {
  private pos: number[] = [];
  private col: number[] = [];

  quad(a: Point, b: Point, c: Point, d: Point, color: THREE.Color): void {
    this.pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let i = 0; i < 6; i++) this.col.push(color.r, color.g, color.b);
  }

  /** Upright box of half extents (hx across `n`, hz along it) from y0 to y1. */
  box(x: number, z: number, nx: number, nz: number, hx: number, hz: number, y0: number, y1: number, color: THREE.Color): void {
    const tx = nz;
    const tz = -nx;
    const corner = (u: number, v: number, y: number): Point => [x + nx * u * hx + tx * v * hz, y, z + nz * u * hx + tz * v * hz];
    const ring: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let i = 0; i < 4; i++) {
      const [u0, v0] = ring[i];
      const [u1, v1] = ring[(i + 1) % 4];
      this.quad(corner(u0, v0, y0), corner(u1, v1, y0), corner(u1, v1, y1), corner(u0, v0, y1), color);
    }
    this.quad(corner(-1, -1, y1), corner(1, -1, y1), corner(1, 1, y1), corner(-1, 1, y1), color);
  }

  mesh(name: string): THREE.Mesh | null {
    if (this.pos.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide })
    );
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }
}

const c = (hex: string) => new THREE.Color(hex);
const ASPHALT = c("#767982");
const LINE = c("#f3efe2");
const KERB = c("#bfb6a2");
const STONE = c("#b39c7a");
const STONE_DARK = c("#8a785c");
const COPING = c("#d8ccae");
const PLANK = [c("#c98f55"), c("#b67c45"), c("#d29c62")];
const TIMBER = c("#8a5a34");
const RAIL_WOOD = c("#7a4a28");

/** Stations every `step` m along the surveyed line, with mitred normals. */
function stations(pts: readonly Point[], step: number): Station[] {
  const dense: Point[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay, az] = pts[i];
    const [bx, by, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      dense.push([ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t]);
    }
  }
  if (dense.length === 0) return [];
  dense.push(pts[pts.length - 1]);

  let dist = 0;
  return dense.map(([x, y, z], i) => {
    if (i > 0) dist += Math.hypot(x - dense[i - 1][0], z - dense[i - 1][2]);
    const a = dense[Math.max(0, i - 1)];
    const b = dense[Math.min(dense.length - 1, i + 1)];
    const tx = b[0] - a[0];
    const tz = b[2] - a[2];
    const tl = Math.hypot(tx, tz) || 1;
    const sx = x - a[0] || b[0] - x;
    const sz = z - a[2] || b[2] - z;
    const sl = Math.hypot(sx, sz) || 1;
    const miter = Math.min(1.35, 1 / Math.max(0.3, (tx * sx + tz * sz) / (tl * sl)));
    return { x, y, z, nx: (-tz / tl) * miter, nz: (tx / tl) * miter, dist };
  });
}

/** Point `off` m to the side of a station at height `y`. */
const at = (s: Station, off: number, y: number): Point => [s.x + s.nx * off, y, s.z + s.nz * off];

/** A strip between two (offset, height-above-deck) edges, segment a -> b. */
function strip(soup: Soup, a: Station, b: Station, o0: number, h0: number, o1: number, h1: number, color: THREE.Color) {
  soup.quad(at(a, o0, a.y + h0), at(a, o1, a.y + h1), at(b, o1, b.y + h1), at(b, o0, b.y + h0), color);
}

/** A solid bar running along the deck: offsets `o ± half`, heights h0..h1 above it. */
function bar(soup: Soup, a: Station, b: Station, o: number, half: number, h0: number, h1: number, color: THREE.Color) {
  strip(soup, a, b, o - half, h1, o + half, h1, color);
  strip(soup, a, b, o - half, h0, o - half, h1, color);
  strip(soup, a, b, o + half, h0, o + half, h1, color);
}

export interface BridgeContext {
  sampler: GlobalTerrainSampler;
  manifest: WorldManifest;
}

export function buildRoadBridges({ sampler, manifest }: BridgeContext): THREE.Group {
  const group = new THREE.Group();
  group.name = "road-bridges";
  const road = new Soup();
  const foot = new Soup();
  const all = manifest.roadBridges || [];
  const cs = manifest.meta.chunkSize;
  // (never below the lake surface, except on dry land that lies below the lake)
  const ground = (x: number, z: number) => {
    const h = sampler.sampleRenderedMesh(x, z, cs);
    return h >= 0 || (sampler.hasLowland && !sampler.isLakeAt(x, z, 0)) ? h : 0;
  };

  // Piers must not stand in a stream or on a track.
  const riverIndex = new PathIndex(manifest.rivers);
  const railIndex = new PathIndex(manifest.railTracks.map((t) => t.pts));
  const deckIndex = new PathIndex(all.map((b) => b.pts));
  const widestRiver = Math.max(2.4, ...(manifest.riverWidths ?? [3]));
  const widestDeck = Math.max(3.4, ...all.map(bridgeHalfWidth));
  const blocked = (x: number, z: number) =>
    riverIndex
      .near(x, z, widestRiver * 0.5 + 1)
      .some((i) => distToPath(x, z, manifest.rivers[i]).d < Math.max(manifest.riverWidths?.[i] ?? 3, 2.4) * 0.5 + 1) ||
    railIndex.near(x, z, 3.4).some((i) => !manifest.railTracks[i].bridge && distToPath(x, z, manifest.railTracks[i].pts).d < 3.4);

  all.forEach((br, index) => {
    const isFoot = br.kind === "foot";
    const soup = isFoot ? foot : road;
    const st = stations(br.pts, isFoot ? 0.55 : 1.5);
    if (st.length < 2) return;
    const hw = bridgeHalfWidth(br);
    const len = st[st.length - 1].dist;
    const slab = isFoot ? 0.28 : 0.55;

    // Where a neighbouring deck overlaps (twin chains, forks), leave the parapet out.
    const onOtherDeck = (p: Point, y: number) =>
      deckIndex.near(p[0], p[2], widestDeck).some((oi) => {
        if (oi === index) return false;
        const o = all[oi];
        const hit = distToPath(p[0], p[2], o.pts);
        return hit.d < bridgeHalfWidth(o) - 0.2 && Math.abs(hit.y - y) < 1.2;
      });

    // Two lanes of one bridge come as two axes less than a deck width apart. Both decks then end on the
    // line between them, at the mean height and without kerb, slab side or parapet: one carriageway.
    const seamAt = (s: Station, side: number): { off: number; y: number } | null => {
      let seam: { off: number; y: number } | null = null;
      const nl = Math.hypot(s.nx, s.nz) || 1;
      for (const oi of isFoot ? [] : deckIndex.near(s.x, s.z, hw + widestDeck)) {
        const o = all[oi];
        if (oi === index || o.kind !== br.kind) continue;
        const hit = distToPath(s.x, s.z, o.pts);
        const across = ((hit.x - s.x) * s.nx + (hit.z - s.z) * s.nz) * (side / nl);
        const share = hw / (hw + bridgeHalfWidth(o));
        if (across < 0.1 || across * share >= hw || hit.d > across + 0.3 || Math.abs(hit.y - s.y) > 1.2) continue;
        if (!seam || across * share < seam.off) seam = { off: across * share, y: s.y + (hit.y - s.y) * share };
      }
      return seam;
    };
    const seams = new Map(st.map((s) => [s, { [-1]: seamAt(s, -1), [1]: seamAt(s, 1) } as Record<number, ReturnType<typeof seamAt>>]));
    const seamed = (side: number, ...at: Station[]) => at.some((s) => seams.get(s)![side]);
    /** Edge of a layer lying `h` above the deck: `off` m out, or on the seam. */
    const rim = (s: Station, side: number, off: number, h: number): Point => {
      const seam = seams.get(s)![side];
      return seam ? at(s, side * seam.off, seam.y + h) : at(s, side * off, s.y + h);
    };

    for (let i = 0; i < st.length - 1; i++) {
      const a = st[i];
      const b = st[i + 1];
      if (isFoot) {
        strip(soup, a, b, -hw, 0.03, hw, 0.03, PLANK[(i * 7 + index) % PLANK.length]);
      } else {
        const lane = hw - 0.55;
        const edge = [-1, 1].map((side) => (seamed(side, a, b) ? hw : lane));
        soup.quad(rim(a, -1, edge[0], 0.03), rim(a, 1, edge[1], 0.03), rim(b, 1, edge[1], 0.03), rim(b, -1, edge[0], 0.03), ASPHALT);
        for (const side of [-1, 1]) if (!seamed(side, a, b)) bar(soup, a, b, side * (lane + 0.27), 0.27, 0.0, 0.11, KERB);
        if ((br.w ?? 6) >= 5 && a.dist % 4 < 2) strip(soup, a, b, -0.09, 0.045, 0.09, 0.045, LINE);
      }
      // Slab: two faces, underside, and a light cornice lip
      const body = isFoot ? TIMBER : STONE;
      for (const side of [-1, 1]) {
        if (seamed(side, a, b)) continue;
        strip(soup, a, b, side * hw, -slab, side * hw, 0.03, body);
        bar(soup, a, b, side * (hw + 0.06), 0.09, -0.12, 0.05, isFoot ? RAIL_WOOD : COPING);
      }
      soup.quad(rim(a, -1, hw, -slab), rim(a, 1, hw, -slab), rim(b, 1, hw, -slab), rim(b, -1, hw, -slab), isFoot ? RAIL_WOOD : STONE_DARK);

      for (const side of [-1, 1]) {
        if (seamed(side, a, b)) continue;
        if (onOtherDeck(at(a, side * (hw - 0.1), a.y), a.y) || onOtherDeck(at(b, side * (hw - 0.1), b.y), b.y)) continue;
        if (isFoot) {
          bar(soup, a, b, side * (hw - 0.08), 0.07, 0.92, 1.04, RAIL_WOOD);
          bar(soup, a, b, side * (hw - 0.08), 0.04, 0.48, 0.58, TIMBER);
        } else {
          bar(soup, a, b, side * (hw - 0.05), 0.17, 0.0, 0.72, STONE);
          bar(soup, a, b, side * (hw - 0.05), 0.25, 0.72, 0.86, COPING);
        }
      }
    }

    // Fence posts, or the larger end pillars of a parapet
    const posts: number[] = [];
    const spacing = isFoot ? 2.0 : len;
    const count = Math.max(1, Math.round(len / spacing));
    for (let k = 0; k <= count; k++) posts.push((k / count) * len);
    const stationAt = (d: number) => st.reduce((best, s) => (Math.abs(s.dist - d) < Math.abs(best.dist - d) ? s : best), st[0]);
    for (const d of posts) {
      const s = stationAt(d);
      const nl = Math.hypot(s.nx, s.nz) || 1;
      for (const side of [-1, 1]) {
        const [px, , pz] = at(s, side * (hw - 0.07), s.y);
        if (seamed(side, s) || onOtherDeck([px, s.y, pz], s.y)) continue;
        if (isFoot) {
          soup.box(px, pz, s.nx / nl, s.nz / nl, 0.09, 0.09, s.y - 0.1, s.y + 1.16, RAIL_WOOD);
        } else {
          soup.box(px, pz, s.nx / nl, s.nz / nl, 0.32, 0.32, s.y - slab, s.y + 1.05, STONE);
          soup.box(px, pz, s.nx / nl, s.nz / nl, 0.4, 0.4, s.y + 1.05, s.y + 1.22, COPING);
        }
      }
    }

    // Abutment blocks where an end stands clear of the ground
    for (const s of [st[0], st[st.length - 1]]) {
      const nl = Math.hypot(s.nx, s.nz) || 1;
      const g = Math.min(ground(s.x, s.z), ground(...xz(at(s, hw, 0))), ground(...xz(at(s, -hw, 0))));
      if (s.y - slab - g < 0.15) continue;
      soup.box(s.x, s.z, s.nx / nl, s.nz / nl, hw + 0.2, 0.55, g - 0.4, s.y - 0.13, isFoot ? STONE_DARK : STONE);
    }

    // Supports: the two ends plus piers about every 11 m where the ground is clear.
    const supports: Station[] = [st[0]];
    const spans = Math.max(1, Math.round(len / 11));
    for (let k = 1; k < spans; k++) {
      for (const shift of [0, 2, -2, 3.5, -3.5]) {
        const s = stationAt((k / spans) * len + shift);
        if (s.y - slab - ground(s.x, s.z) < 0.8 || blocked(s.x, s.z)) continue;
        supports.push(s);
        const nl = Math.hypot(s.nx, s.nz) || 1;
        const g = ground(s.x, s.z) - 0.4;
        const top = s.y - slab;
        if (isFoot) {
          for (const side of [-1, 1]) {
            const [px, , pz] = at(s, side * (hw - 0.25), 0);
            soup.box(px, pz, s.nx / nl, s.nz / nl, 0.14, 0.14, g, top, TIMBER);
          }
          soup.box(s.x, s.z, s.nx / nl, s.nz / nl, hw, 0.16, top - 0.22, top, RAIL_WOOD);
        } else {
          soup.box(s.x, s.z, s.nx / nl, s.nz / nl, hw * 0.92, 0.65, g, top, STONE);
          soup.box(s.x, s.z, s.nx / nl, s.nz / nl, hw, 0.8, top - 0.3, top, COPING);
        }
        break;
      }
    }
    supports.push(st[st.length - 1]);
    if (isFoot) return;

    // Segmental arches between supports wherever the deck is high enough above the ground.
    for (let k = 0; k < supports.length - 1; k++) {
      const from = supports[k].dist;
      const to = supports[k + 1].dist;
      const inside = st.filter((s) => s.dist >= from && s.dist <= to);
      if (inside.length < 3) continue;
      const mid = inside[inside.length >> 1];
      const clear = mid.y - slab - ground(mid.x, mid.z);
      if (clear < 0.7) continue;
      const rise = Math.min(clear - 0.25, (to - from) * 0.35, 3);
      const drop = (s: Station) => {
        const u = ((s.dist - from) / (to - from)) * 2 - 1;
        return slab + 0.12 + rise * (1 - Math.sqrt(Math.max(0, 1 - u * u)));
      };
      for (let i = 0; i < inside.length - 1; i++) {
        const a = inside[i];
        const b = inside[i + 1];
        const da = drop(a);
        const db = drop(b);
        for (const side of [-1, 1]) {
          const o = side * hw * 0.96;
          soup.quad(at(a, o, a.y - slab), at(b, o, b.y - slab), at(b, o, b.y - db), at(a, o, a.y - da), STONE);
          // light arch ring
          const r = side * hw * 0.975;
          soup.quad(at(a, r, a.y - da + 0.22), at(b, r, b.y - db + 0.22), at(b, r, b.y - db), at(a, r, a.y - da), COPING);
        }
        soup.quad(at(a, -hw * 0.96, a.y - da), at(a, hw * 0.96, a.y - da), at(b, hw * 0.96, b.y - db), at(b, -hw * 0.96, b.y - db), STONE_DARK);
      }
    }
  });

  for (const m of [road.mesh("road-bridge"), foot.mesh("foot-bridge")]) if (m) group.add(splitMeshByCell(m));
  return group;
}

function xz(p: Point): [number, number] {
  return [p[0], p[2]];
}

const STEEL = c("#5f7f96");
const STEEL_LIGHT = c("#86a6bb");

/** Half width (m) of a track's ballast bed. */
export function railBedHalfWidth(t: RailTrack): number {
  return t.kind === "funicular" ? 1.85 : 2.35;
}

/** Height of a track's ballast over the rail level in the manifest (m). */
export const RAIL_BED_LIFT = 0.38;

/** Top of the drawn ballast beds at (x, z), or -Infinity beside them. Same rule as in transit.ts: never under the drawn ground. */
export function railBedTop(manifest: WorldManifest, index: PathIndex, sampler: GlobalTerrainSampler, x: number, z: number): number {
  let top = -Infinity;
  for (const i of index.near(x, z, 2.5)) {
    const t = manifest.railTracks[i];
    const half = railBedHalfWidth(t);
    const hit = distToPath(x, z, t.pts);
    if (hit.d > half + 0.1) continue;
    let y = Math.max(hit.y, sampler.sample(hit.x, hit.z));
    const sx = hit.d > 0.05 ? ((x - hit.x) / hit.d) * half : 0;
    const sz = hit.d > 0.05 ? ((z - hit.z) / hit.d) * half : 0;
    for (const k of [-1, 0, 1]) y = Math.max(y, sampler.sampleRenderedMesh(hit.x + sx * k, hit.z + sz * k, manifest.meta.chunkSize));
    top = Math.max(top, y + RAIL_BED_LIFT);
  }
  return top;
}

/** Plate girders (web, flanges, stiffeners) along the edges of rail bridge pieces. */
export class RailGirders {
  private soup = new Soup();
  private since = 0;

  private index: PathIndex;

  constructor(private manifest: WorldManifest) {
    this.index = new PathIndex(manifest.railTracks.map((t) => t.pts));
  }

  /**
   * No girder on the side (sx, sz) of this spot: another bridge track runs beside it at deck level, or the
   * girder would stand in the bed of a track that is already back on the ground.
   */
  private hasNeighbour(own: RailTrack, x: number, y: number, z: number, sx: number, sz: number, halfW: number): boolean {
    const o = halfW + 0.14;
    return this.index.near(x, z, 10).some((ti) => {
      const t = this.manifest.railTracks[ti];
      if (t === own) return false;
      const bed = railBedHalfWidth(t);
      const reach = t.bridge ? 10 : o + bed + 0.2;
      const beside = t.pts.some(([ax, ay, az], i) => {
        const next = t.pts[i + 1];
        if (!next) return false;
        // Where that segment crosses the line through the spot along (sx, sz)
        const dx = next[0] - ax;
        const dz = next[2] - az;
        const cross = sx * dz - sz * dx;
        if (Math.abs(cross) < 1e-6) return false;
        const u = (sz * (ax - x) - sx * (az - z)) / cross;
        if (u < -0.02 || u > 1.02) return false;
        const off = (dz * (ax - x) - dx * (az - z)) / cross;
        return off > 0.14 && off < reach && Math.abs(ay + (next[1] - ay) * u - y) < 2;
      });
      if (beside) return true;
      const hit = distToPath(x + sx * o, z + sz * o, t.pts);
      return hit.d < bed && Math.abs(hit.y - y) < 1.2;
    });
  }

  /** Cut into short pieces, so the walls end close to where another track splits off. */
  segment(own: RailTrack, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, halfW: number): void {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 1.5));
    const lerp = (a: number, b: number, k: number) => a + ((b - a) * k) / n;
    for (let k = 0; k < n; k++) {
      this.piece(own, lerp(x0, x1, k), lerp(y0, y1, k), lerp(z0, z1, k), lerp(x0, x1, k + 1), lerp(y0, y1, k + 1), lerp(z0, z1, k + 1), halfW);
    }
  }

  private piece(own: RailTrack, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, halfW: number): void {
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.4) return;
    const nx = -(z1 - z0) / len;
    const nz = (x1 - x0) / len;
    const a: Station = { x: x0, y: y0, z: z0, nx, nz, dist: 0 };
    const b: Station = { x: x1, y: y1, z: z1, nx, nz, dist: len };
    strip(this.soup, a, b, -halfW, -0.85, halfW, -0.85, STEEL);
    this.since += len;
    const rib = this.since >= 2.6;
    if (rib) this.since = 0;
    for (const side of [-1, 1]) {
      // No wall between parallel tracks, only on the outside of the viaduct.
      if (this.hasNeighbour(own, (x0 + x1) / 2, (y0 + y1) / 2 - 0.38, (z0 + z1) / 2, nx * side, nz * side, halfW)) continue;
      const o = side * (halfW + 0.14);
      bar(this.soup, a, b, o, 0.1, -0.85, 0.34, STEEL);
      bar(this.soup, a, b, o, 0.2, 0.34, 0.48, STEEL_LIGHT);
      bar(this.soup, a, b, o, 0.2, -0.95, -0.82, STEEL_LIGHT);
      if (rib) {
        const [rx, , rz] = at(a, side * (halfW + 0.27), 0);
        this.soup.box(rx, rz, nx, nz, 0.06, 0.09, y0 - 0.85, y0 + 0.34, STEEL_LIGHT);
      }
    }
  }

  mesh(): THREE.Mesh | null {
    return this.soup.mesh("rail-bridge");
  }
}
