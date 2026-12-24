import * as THREE from "three";
import { NO_BUILDING } from "./occlusionCutout";

/**
 * Building detail geometry, derived only from chunk data so it follows the map anywhere:
 * - window / shop front / entrance / door parts (one merged geometry per part, instanced),
 * - roof trim: parapets round flat roofs, fascia boards at eaves and verges, chimneys, roof boxes.
 *
 * Window parts are in the window's local frame: +z points out of the house and the wall plane
 * sits at z = -WALL_OFFSET (the pipeline places records that far in front of the wall).
 */
const WALL_OFFSET = 0.14;
const BACK = -WALL_OFFSET;

type RGB = [number, number, number];

const rgb = (hex: string): RGB => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};

const WHITE = rgb("#ffffff");

class GeoBuilder {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];
  private readonly tag: number[] = [];

  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, colour: RGB, bx = NO_BUILDING, bz = NO_BUILDING) {
    const ux = b.x - a.x;
    const uy = b.y - a.y;
    const uz = b.z - a.z;
    const vx = c.x - a.x;
    const vy = c.y - a.y;
    const vz = c.z - a.z;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const inv = 1 / (Math.hypot(nx, ny, nz) || 1);
    nx *= inv;
    ny *= inv;
    nz *= inv;
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let k = 0; k < 3; k++) {
      this.nor.push(nx, ny, nz);
      this.col.push(colour[0], colour[1], colour[2]);
      this.tag.push(bx, bz);
    }
  }

  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, colour: RGB, bx?: number, bz?: number) {
    this.tri(a, b, c, colour, bx, bz);
    this.tri(a, c, d, colour, bx, bz);
  }

  /**
   * Box from corner `o` spanned by three edge vectors (right-handed: u x v points along w).
   * "wall" leaves out the face against the wall, "rim" the faces nobody sees on a roof edge
   * (bottom and the two ends).
   */
  prism(o: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3, w: THREE.Vector3, colour: RGB, skip: "none" | "wall" | "rim", bx?: number, bz?: number) {
    const p = (i: number, j: number, k: number) =>
      new THREE.Vector3(o.x + u.x * i + v.x * j + w.x * k, o.y + u.y * i + v.y * j + w.y * k, o.z + u.z * i + v.z * j + w.z * k);
    const p000 = p(0, 0, 0);
    const p100 = p(1, 0, 0);
    const p010 = p(0, 1, 0);
    const p110 = p(1, 1, 0);
    const p001 = p(0, 0, 1);
    const p101 = p(1, 0, 1);
    const p011 = p(0, 1, 1);
    const p111 = p(1, 1, 1);
    this.quad(p001, p101, p111, p011, colour, bx, bz); // front
    this.quad(p011, p111, p110, p010, colour, bx, bz); // top
    if (skip !== "wall") this.quad(p100, p000, p010, p110, colour, bx, bz); // back
    if (skip === "rim") return;
    this.quad(p101, p100, p110, p111, colour, bx, bz);
    this.quad(p000, p001, p011, p010, colour, bx, bz);
    this.quad(p000, p100, p101, p001, colour, bx, bz);
  }

  /** Wall-mounted box given by its x/y centre, size, and z range; the face against the wall is left out. */
  box(x: number, y: number, w: number, h: number, z0: number, z1: number, colour: RGB = WHITE) {
    this.prism(
      new THREE.Vector3(x - w / 2, y - h / 2, z0),
      new THREE.Vector3(w, 0, 0),
      new THREE.Vector3(0, h, 0),
      new THREE.Vector3(0, 0, z1 - z0),
      colour,
      z0 <= BACK + 1e-3 ? "wall" : "none"
    );
  }

  get vertexCount() {
    return this.pos.length / 3;
  }

  build(tagged = false): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    if (tagged) g.setAttribute("aBldg", new THREE.Float32BufferAttribute(this.tag, 2));
    return g;
  }
}

/** Flat pane facing out, with 0..1 UVs for the glass texture. */
function pane(w: number, h: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h);
  g.translate(x, y, z);
  return g;
}

/** Natural width (m) of a bay of a glazed row; bays are stretched a little to fill their wall. */
export const BAY_WIDTH = 6.8;

export interface OpeningGeometries {
  classicFrame: THREE.BufferGeometry;
  classicGlass: THREE.BufferGeometry;
  modernFrame: THREE.BufferGeometry;
  /** One bay (BAY_WIDTH) of the glazed rows of tall buildings. */
  bayFrame: THREE.BufferGeometry;
  bayGlass: THREE.BufferGeometry;
  modernGlass: THREE.BufferGeometry;
  shutter: THREE.BufferGeometry;
  shopFrame: THREE.BufferGeometry;
  shopGlass: THREE.BufferGeometry;
  awning: THREE.BufferGeometry;
  entranceFrame: THREE.BufferGeometry;
  entranceGlass: THREE.BufferGeometry;
  doorSurround: THREE.BufferGeometry;
  doorLeaf: THREE.BufferGeometry;
}

export function createOpeningGeometries(): OpeningGeometries {
  const geo = (fill: (b: GeoBuilder) => void) => {
    const b = new GeoBuilder();
    fill(b);
    return b.build();
  };

  const cream = rgb("#fffaf0");
  const sillStone = rgb("#e6ddcc");

  // Classic window: thick surround standing proud of the wall, pane set back behind it
  const classicFrame = geo((b) => {
    for (const x of [-0.52, 0.52]) b.box(x, 0, 0.12, 1.34, BACK, 0.04, cream);
    b.box(0, 0.67, 1.24, 0.13, BACK, 0.07, cream);
    b.box(0, -0.68, 1.36, 0.13, BACK, 0.17, sillStone);
    b.box(0, 0, 0.06, 1.22, BACK, -0.06, cream);
    b.box(0, 0.18, 0.92, 0.06, BACK, -0.06, cream);
  });

  const dark = rgb("#4a5563");
  const concrete = rgb("#e9e7e2");
  // Modern window: slim dark casement inside a light concrete reveal, deep sill slab
  const modernFrame = geo((b) => {
    for (const x of [-1.21, 1.21]) b.box(x, 0, 0.13, 1.52, BACK, 0.08, concrete);
    b.box(0, 0.8, 2.55, 0.12, BACK, 0.1, concrete);
    b.box(0, -0.8, 2.62, 0.13, BACK, 0.18, concrete);
    for (const x of [-1.11, -0.37, 0.37, 1.11]) b.box(x, 0, 0.07, 1.46, BACK, -0.04, dark);
    for (const y of [-0.71, 0.71]) b.box(0, y, 2.25, 0.07, BACK, -0.04, dark);
  });

  // Bay of a glazed row (tall_windows.py, 1.55 m high): head, sill slab and four panes. Few parts, there are many.
  const bayFrame = geo((b) => {
    const w = BAY_WIDTH;
    b.box(0, 0.81, w, 0.12, BACK, 0.06, concrete);
    b.box(0, -0.82, w, 0.14, BACK, 0.12, concrete);
    for (const x of [-0.5, -0.25, 0, 0.25, 0.5]) b.box(x * (w - 0.12), 0, 0.12, 1.52, BACK, -0.01, dark);
  });

  // Shutter: leaf with two raised panels, tinted per instance
  const shutter = geo((b) => {
    b.box(0, 0, 0.38, 1.36, BACK, -0.07, rgb("#e4e4e4"));
    for (const y of [-0.33, 0.33]) b.box(0, y, 0.26, 0.52, BACK, -0.04, WHITE);
  });

  const woodDark = rgb("#6b4a35");
  // Shop front: centre 1.45 m above the floor
  const shopFrame = geo((b) => {
    b.box(0, -1.25, 2.66, 0.42, BACK, 0.04, rgb("#a89c8a"));
    for (const x of [-1.27, 0.42, 1.27]) b.box(x, -0.14, 0.12, 1.82, BACK, 0.05, woodDark);
    b.box(0, -0.99, 2.62, 0.1, BACK, 0.11, rgb("#e6ddcc"));
    b.box(0, 0.42, 2.5, 0.07, BACK, -0.02, woodDark);
    b.box(0.85, -0.55, 0.07, 0.34, BACK, 0.03, rgb("#e7c466"));
    b.box(0, 0.93, 2.72, 0.34, BACK, 0.08, cream);
  });

  // Sloped canvas awning with a hanging valance, striped by vertex colour (tinted per instance)
  const awning = geo((b) => {
    const stripes = 8;
    const width = 2.8;
    const w = width / stripes;
    const shade = rgb("#d9d9d9");
    for (let i = 0; i < stripes; i++) {
      const x0 = -width / 2 + i * w;
      const x1 = x0 + w;
      const colour = i % 2 === 0 ? WHITE : rgb("#a6a6a6");
      const top0 = new THREE.Vector3(x0, 1.14, BACK + 0.08);
      const top1 = new THREE.Vector3(x1, 1.14, BACK + 0.08);
      const lip0 = new THREE.Vector3(x0, 0.72, 0.72);
      const lip1 = new THREE.Vector3(x1, 0.72, 0.72);
      const drop = new THREE.Vector3(0, -0.17, 0);
      const hem0 = lip0.clone().add(drop);
      const hem1 = lip1.clone().add(drop);
      const tip = lip0.clone().add(lip1).multiplyScalar(0.5);
      tip.y -= 0.27;
      b.quad(lip0, lip1, top1, top0, colour);
      b.quad(top0, top1, lip1, lip0, shade); // underside
      b.quad(hem0, hem1, lip1, lip0, colour);
      b.tri(hem0, tip, hem1, colour);
    }
  });

  // Glazed entrance with a flat canopy (modern buildings): centre 1.25 m above the floor
  const entranceFrame = geo((b) => {
    for (const x of [-0.95, 0, 0.95]) b.box(x, -0.05, 0.09, 2.4, BACK, 0.02, dark);
    b.box(0, 1.14, 1.99, 0.09, BACK, 0.02, dark);
    for (const x of [-1.04, 1.04]) b.box(x, -0.02, 0.12, 2.5, BACK, 0.09, concrete);
    for (const x of [-0.16, 0.16]) b.box(x, -0.1, 0.05, 0.6, BACK, 0.05, rgb("#d7dde2"));
    b.box(0, 1.4, 2.7, 0.14, BACK, 0.8, concrete);
    b.box(0, -1.19, 2.4, 0.14, BACK, 0.42, rgb("#c9c3b8"));
  });

  // House door (record centre is 1.15 m above the floor)
  const stone = rgb("#e9e0cf");
  const doorSurround = geo((b) => {
    for (const x of [-0.68, 0.68]) b.box(x, 0, 0.16, 2.3, BACK, 0.07, stone);
    b.box(0, 1.19, 1.58, 0.18, BACK, 0.1, stone);
    b.box(0, 1.42, 1.86, 0.1, BACK, 0.46, rgb("#b5674a"));
    b.box(0, -1.07, 1.7, 0.16, BACK, 0.4, rgb("#cbc3b4"));
  });
  const doorLeaf = geo((b) => {
    b.box(0, 0.05, 1.2, 2.14, BACK, -0.06, rgb("#d0d0d0"));
    for (const x of [-0.27, 0.27]) {
      b.box(x, 0.52, 0.38, 0.72, BACK, -0.03, WHITE);
      b.box(x, -0.46, 0.38, 0.84, BACK, -0.03, WHITE);
    }
  });

  return {
    classicFrame,
    classicGlass: pane(0.92, 1.24, 0, 0, -0.1),
    modernFrame,
    bayFrame,
    bayGlass: pane(BAY_WIDTH - 0.1, 1.52, 0, 0, -0.085),
    modernGlass: pane(2.22, 1.42, 0, 0, -0.085),
    shutter,
    shopFrame,
    shopGlass: pane(2.46, 1.78, 0, -0.12, -0.09),
    awning,
    entranceFrame,
    entranceGlass: pane(1.9, 2.24, 0, -0.01, -0.09),
    doorSurround,
    doorLeaf,
  };
}

/** Stable 0..1 value per building (footprint centre) and purpose. */
export function buildingHash(x: number, z: number, salt = 0): number {
  const v = Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453;
  return v - Math.floor(v);
}

/** Triangles of one roof bucket with their building tags (2 floats per vertex). */
export interface RoofSlice {
  bucket: number;
  pos: Float32Array;
  tags: Float32Array;
}

interface RoofTri {
  p: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  n: THREE.Vector3;
  area: number;
  bucket: number;
}

/** Normal `y` above which a roof face counts as flat (< ~13 degrees). */
const FLAT_NY = 0.975;
const UP = new THREE.Vector3(0, 1, 0);

/** Height of triangle `t` above/below (x, z), or null when (x, z) is outside its plan view. */
function heightOn(t: RoofTri, x: number, z: number): number | null {
  const [a, b, c] = t.p;
  const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
  if (Math.abs(d) < 1e-6) return null;
  const u = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / d;
  const v = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / d;
  const w = 1 - u - v;
  if (u < -0.001 || v < -0.001 || w < -0.001) return null;
  return u * a.y + v * b.y + w * c.y;
}

/** Box along the edge a-b: `side` is the horizontal direction pointing off the roof. */
function edgeBeam(
  out: GeoBuilder,
  a: THREE.Vector3,
  b: THREE.Vector3,
  side: THREE.Vector3,
  from: number,
  to: number,
  y0: number,
  y1: number,
  colour: RGB,
  bx: number,
  bz: number
) {
  const along = new THREE.Vector3().subVectors(b, a);
  const len = along.length();
  const dir = along.clone().divideScalar(len);
  // Overlap the neighbours a little so corners close
  const o = a.clone().addScaledVector(dir, -0.08).addScaledVector(side, from);
  o.y += y0;
  const u = dir.clone().multiplyScalar(len + 0.16);
  const v = new THREE.Vector3(0, y1 - y0, 0);
  const w = side.clone().multiplyScalar(to - from);
  if (new THREE.Vector3().crossVectors(u, v).dot(w) < 0) {
    o.add(w);
    w.negate();
  }
  out.prism(o, u, v, w, colour, "rim", bx, bz);
}

function uprightBox(out: GeoBuilder, x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number, colour: RGB, bx: number, bz: number) {
  const u = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)).multiplyScalar(sx);
  const w = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(sz);
  const o = new THREE.Vector3(x, y, z).addScaledVector(u, -0.5).addScaledVector(w, -0.5);
  out.prism(o, u, new THREE.Vector3(0, sy, 0), w, colour, "none", bx, bz);
}

/**
 * Parapets, fascia boards, chimneys and roof boxes for every building in a chunk. The rims come from
 * the outline of each building's roof faces: an edge used by one face only, with no roof of the same
 * height just beyond it (swissBUILDINGS3D faces do not always share vertices). Hero buildings with a known
 * look (`lookOf`) get their own board colour and no made-up chimney.
 */
export function buildRoofTrim(slices: RoofSlice[], lookOf?: (x: number, z: number) => { trim?: string } | undefined): THREE.BufferGeometry | null {
  const buildings = new Map<string, { x: number; z: number; tris: RoofTri[] }>();
  for (const s of slices) {
    for (let i = 0; i + 8 < s.pos.length; i += 9) {
      const v = i / 3;
      const x = s.tags[v * 2];
      const z = s.tags[v * 2 + 1];
      if (x <= NO_BUILDING) continue;
      const p = [0, 3, 6].map((k) => new THREE.Vector3(s.pos[i + k], s.pos[i + k + 1], s.pos[i + k + 2])) as RoofTri["p"];
      const n = new THREE.Vector3().subVectors(p[1], p[0]).cross(new THREE.Vector3().subVectors(p[2], p[0]));
      const area = n.length() / 2;
      if (area < 0.02) continue;
      n.normalize();
      if (n.y < 0) n.negate();
      const key = `${x}_${z}`;
      let b = buildings.get(key);
      if (!b) buildings.set(key, (b = { x, z, tris: [] }));
      b.tris.push({ p, n, area, bucket: s.bucket });
    }
  }

  const out = new GeoBuilder();
  const coping = rgb("#f1ede3");
  const fascia: Record<number, RGB> = { 0: rgb("#fbeed6"), 1: rgb("#f6e4c8"), 2: rgb("#e8e3d8"), 5: rgb("#dbe4e6") };
  const brickRed = rgb("#b9654c");
  const chimneyStone = rgb("#d9d2c4");
  const soot = rgb("#4c4642");
  const metal = rgb("#b9c0c4");
  const skylight = rgb("#8fc4dc");

  for (const b of buildings.values()) {
    const look = lookOf?.(b.x, b.z);
    const boards = look?.trim ? rgb(look.trim) : null;
    const quant = (p: THREE.Vector3) => `${Math.round(p.x * 20)},${Math.round(p.y * 20)},${Math.round(p.z * 20)}`;
    const edges = new Map<string, { t: RoofTri; i: number; count: number }>();
    for (const t of b.tris) {
      for (let i = 0; i < 3; i++) {
        const ka = quant(t.p[i]);
        const kb = quant(t.p[(i + 1) % 3]);
        const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        const e = edges.get(key);
        if (e) e.count++;
        else edges.set(key, { t, i, count: 1 });
      }
    }

    for (const e of edges.values()) {
      if (e.count !== 1) continue;
      const a = e.t.p[e.i];
      const c = e.t.p[(e.i + 1) % 3];
      const third = e.t.p[(e.i + 2) % 3];
      const len = a.distanceTo(c);
      if (len < 0.7) continue;
      const side = new THREE.Vector3(c.z - a.z, 0, a.x - c.x);
      if (side.lengthSq() < 1e-4) continue;
      side.normalize();
      const mx = (a.x + c.x) / 2;
      const mz = (a.z + c.z) / 2;
      const my = (a.y + c.y) / 2;
      if (side.x * (third.x - mx) + side.z * (third.z - mz) > 0) side.negate();
      const px = mx + side.x * 0.15;
      const pz = mz + side.z * 0.15;
      const covered = b.tris.some((t) => {
        if (t === e.t) return false;
        const [q0, q1, q2] = t.p;
        if ((q0.x < px && q1.x < px && q2.x < px) || (q0.x > px && q1.x > px && q2.x > px)) return false;
        if ((q0.z < pz && q1.z < pz && q2.z < pz) || (q0.z > pz && q1.z > pz && q2.z > pz)) return false;
        const y = heightOn(t, px, pz);
        return y !== null && Math.abs(y - my) < 0.35;
      });
      if (covered) continue;

      if (e.t.n.y >= FLAT_NY) {
        edgeBeam(out, a, c, side, -0.26, 0.07, -0.14, 0.28, coping, b.x, b.z);
      } else {
        const colour = boards ?? fascia[e.t.bucket] ?? fascia[2];
        edgeBeam(out, a, c, side, -0.06, 0.1, -0.2, 0.06, colour, b.x, b.z);
      }
    }

    // Chimney on pitched roofs, a few boxes and skylights on large flat ones
    let pitched: RoofTri | null = null;
    let flatArea = 0;
    const flats: RoofTri[] = [];
    for (const t of b.tris) {
      if (t.n.y >= FLAT_NY) {
        flatArea += t.area;
        flats.push(t);
      } else if (t.n.y > 0.45 && (!pitched || t.area > pitched.area)) {
        pitched = t;
      }
    }
    if (pitched && pitched.area > 9 && buildingHash(b.x, b.z, 1) < 0.75 && !look) {
      const top = pitched.p.reduce((m, p) => (p.y > m.y ? p : m));
      const c = pitched.p[0].clone().add(pitched.p[1]).add(pitched.p[2]).divideScalar(3).lerp(top, 0.35);
      const yaw = Math.atan2(pitched.n.x, pitched.n.z);
      const colour = buildingHash(b.x, b.z, 2) < 0.6 ? brickRed : chimneyStone;
      uprightBox(out, c.x, c.y - 0.45, c.z, 0.62, 1.35, 0.62, yaw, colour, b.x, b.z);
      uprightBox(out, c.x, c.y + 0.9, c.z, 0.78, 0.14, 0.78, yaw, chimneyStone, b.x, b.z);
      uprightBox(out, c.x, c.y + 1.04, c.z, 0.36, 0.14, 0.36, yaw, soot, b.x, b.z);
    }
    if (flatArea > 70) {
      flats.sort((p, q) => q.area - p.area);
      const wanted = Math.min(5, Math.floor(flatArea / 90) + 1);
      // Align with the building: longest edge of its largest flat face
      const big = flats[0].p;
      const longest = [0, 1, 2]
        .map((i) => new THREE.Vector3().subVectors(big[(i + 1) % 3], big[i]))
        .sort((p, q) => q.lengthSq() - p.lengthSq())[0];
      const yaw = Math.atan2(-longest.z, longest.x);
      let placed = 0;
      for (let k = 0; k < flats.length && placed < wanted; k++) {
        const t = flats[k];
        const [p0, p1, p2] = t.p;
        const perimeter = p0.distanceTo(p1) + p1.distanceTo(p2) + p2.distanceTo(p0);
        // Skip slivers: the incircle must hold the box
        if ((2 * t.area) / perimeter < 1.5) continue;
        const la = p1.distanceTo(p2) / perimeter;
        const lb = p2.distanceTo(p0) / perimeter;
        const c = new THREE.Vector3().addScaledVector(p0, la).addScaledVector(p1, lb).addScaledVector(p2, 1 - la - lb);
        if (buildingHash(b.x, b.z, 3 + k) < 0.5) {
          uprightBox(out, c.x, c.y, c.z, 1.7, 0.22, 1.2, yaw, coping, b.x, b.z);
          uprightBox(out, c.x, c.y + 0.22, c.z, 1.45, 0.08, 0.95, yaw, skylight, b.x, b.z);
        } else {
          uprightBox(out, c.x, c.y, c.z, 1.5, 0.7, 1.1, yaw, metal, b.x, b.z);
          uprightBox(out, c.x, c.y + 0.7, c.z, 0.55, 0.12, 0.55, yaw, soot, b.x, b.z);
        }
        placed++;
      }
    }
  }

  return out.vertexCount > 0 ? out.build(true) : null;
}

/** Window glass: at night each window is lit or dark by its own position. */
export function injectLitWindows(mat: THREE.MeshStandardMaterial, uNight: { value: number }) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = uNight;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vLit;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vLit = 1.0;
        #ifdef USE_INSTANCING
          vec3 litAt = instanceMatrix[3].xyz;
          vLit = step(0.36, fract(sin(dot(litAt, vec3(12.9898, 78.233, 37.719))) * 43758.5453));
        #endif`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uNight;\nvarying float vLit;")
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        float litK = mix(1.0, mix(0.1, 1.0, vLit), uNight);
        totalEmissiveRadiance *= litK;
        diffuseColor.rgb *= mix(1.0, mix(0.4, 1.0, vLit), uNight);`
      );
  };
  mat.customProgramCacheKey = () => "lit-window";
}
