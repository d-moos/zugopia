/**
 * Building blocks for fountains: basins from any outline, posts, spouts, jets and simple figures. A fountain
 * is modelled in its own space (metres, y = 0 at the ground, +x along its yaw) and merged into the cell meshes.
 * Used by fountains.layer.ts (plain fountains) and fountainModels.ts (the famous ones).
 */
import * as THREE from "three";
import type { TlmSpatialIndex } from "../tlmSpatial";
import { SectorBuilder, makeProto, rectToWorld, shapeTris } from "./tlmShared";

export type P2 = [number, number];
export type P3 = [number, number, number];
type Part = [THREE.BufferGeometry, THREE.ColorRepresentation];

export const STONE: Record<string, string> = {
  grey_stone: "#a9a79f", light_stone: "#d2ccbd", yellow_sandstone: "#cdb78c", granite: "#b4b6b6", concrete: "#c2c0b9", white_marble: "#eeece6",
  wood: "#8d6442", steel: "#a7adb1", bronze: "#6d6a4d", cast_iron: "#4a5157", painted: "#dcdcd4", unknown: "#b9b5aa",
};
export const WATER = "#5fb9c4";
export const GOLD = "#e0b13c";

// ---------- shapes ----------
export const cyl = (rTop: number, rBottom: number, h: number, seg = 10, x = 0, y = 0, z = 0): THREE.BufferGeometry =>
  new THREE.CylinderGeometry(rTop, rBottom, h, seg).translate(x, y + h / 2, z);
export const block = (w: number, h: number, d: number, x = 0, y = 0, z = 0, yaw = 0): THREE.BufferGeometry =>
  new THREE.BoxGeometry(w, h, d).rotateY(yaw).translate(x, y + h / 2, z);
export const ball = (r: number, x: number, y: number, z: number, s: P3 = [1, 1, 1], seg = 10): THREE.BufferGeometry =>
  new THREE.SphereGeometry(r, seg, Math.max(5, Math.round(seg * 0.6))).scale(...s).translate(x, y, z);
export const hoop = (r: number, tube: number, x: number, y: number, z: number, seg = 14): THREE.BufferGeometry =>
  new THREE.TorusGeometry(r, tube, 5, seg).rotateX(Math.PI / 2).translate(x, y, z);

/** A round bar from a to b, `r0` thick at a and `r1` at b. */
export function limb(a: P3, b: P3, r0: number, r1 = r0, seg = 7): THREE.BufferGeometry {
  const from = new THREE.Vector3(...a), dir = new THREE.Vector3(...b).sub(from), l = dir.length() || 1e-3;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return new THREE.CylinderGeometry(r1, r0, l, seg).translate(0, l / 2, 0).applyQuaternion(q).translate(...a);
}

/** A round bar through several points. */
export function pipe(pts: P3[], r: number, seg = 6): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(curve, Math.max(4, pts.length * 4), r, seg, false);
}

/** Turned shape: radius at each height, from the bottom up. */
export const lathe = (profile: P2[], seg = 12, x = 0, y = 0, z = 0): THREE.BufferGeometry =>
  new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), seg).translate(x, y, z);

/** Prism over an outline in (x, z), from y0 to y1; flat top. */
export function prism(ring: P2[], y0: number, y1: number): THREE.BufferGeometry {
  const t: number[] = [];
  const r = ccw(ring);
  r.forEach((p, i) => {
    const q = r[(i + 1) % r.length];
    t.push(p[0], y0, p[1], p[0], y1, p[1], q[0], y1, q[1], p[0], y0, p[1], q[0], y1, q[1], q[0], y0, q[1]);
  });
  for (const [a, b, c] of shapeTris(r)) for (const k of [a, c, b]) t.push(r[k][0], y1, r[k][1]);
  return solid(t);
}

function solid(tris: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(tris), 3));
  g.computeVertexNormals();
  return g;
}

const area = (r: P2[]): number => r.reduce((s, p, i) => s + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0) / 2;
/** Outline ordered so that `prism` and `basin` face outwards. */
export const ccw = (ring: P2[]): P2[] => (area(ring) > 0 ? ring : [...ring].reverse());

/** The outline moved outwards by d (inwards if negative). */
export function grown(ring: P2[], d: number): P2[] {
  const r = ccw(ring), n = r.length;
  return r.map((c, i) => {
    const p = r[(i + n - 1) % n], q = r[(i + 1) % n];
    const l1 = Math.hypot(c[0] - p[0], c[1] - p[1]) || 1, l2 = Math.hypot(q[0] - c[0], q[1] - c[1]) || 1;
    const n1 = [(c[1] - p[1]) / l1, -(c[0] - p[0]) / l1], n2 = [(q[1] - c[1]) / l2, -(q[0] - c[0]) / l2];
    let mx = n1[0] + n2[0], mz = n1[1] + n2[1];
    const m = Math.hypot(mx, mz) || 1;
    mx /= m; mz /= m;
    const k = d / Math.max(0.4, mx * n1[0] + mz * n1[1]);
    return [c[0] + mx * k, c[1] + mz * k];
  });
}

export const circle = (r: number, seg = 16, cx = 0, cz = 0): P2[] =>
  Array.from({ length: seg }, (_, i) => [cx + r * Math.cos((i / seg) * Math.PI * 2), cz + r * Math.sin((i / seg) * Math.PI * 2)]);
export const oblong = (l: number, w: number, cx = 0, cz = 0): P2[] =>
  [[cx - l / 2, cz - w / 2], [cx + l / 2, cz - w / 2], [cx + l / 2, cz + w / 2], [cx - l / 2, cz + w / 2]];

// ---------- one fountain ----------
export class Fountain {
  private readonly parts: Record<"props" | "metal" | "spray", Part[]> = { props: [], metal: [], spray: [] };
  /** where the post of the real one stands, if it is not in the middle */
  post: P2 | null = null;
  private readonly pools: { ring: P2[]; y: number; colour: string }[] = [];

  /**
   * `ring` = the main basin's outer edge; `foot` = how far (m) the ground falls away under it: walls reach that
   * deep, so they never float on a slope.
   */
  constructor(readonly x: number, readonly y: number, readonly z: number, readonly yaw: number, readonly ring: P2[], readonly foot: number) {}

  add(g: THREE.BufferGeometry, colour: THREE.ColorRepresentation): this {
    this.parts.props.push([g, colour]);
    return this;
  }

  /** Gold, chrome, bronze: a shinier material. */
  metal(g: THREE.BufferGeometry, colour: THREE.ColorRepresentation = GOLD): this {
    this.parts.metal.push([g, colour]);
    return this;
  }

  /** Falling or rising water. */
  spray(g: THREE.BufferGeometry, colour = "#e6f6fa"): this {
    this.parts.spray.push([g, colour]);
    return this;
  }

  pool(ring: P2[], y: number, colour = WATER): this {
    this.pools.push({ ring: ccw(ring), y, colour });
    return this;
  }

  /** Open basin with `t` thick walls, its rim at height h and the water 10 cm under it. */
  basin(ring: P2[], h: number, t: number, colour: string, o: { rim?: string; lip?: number; water?: string; y0?: number; level?: number } = {}): this {
    const out = ccw(ring), inn = grown(out, -t), y0 = o.y0 ?? -this.foot, level = o.level ?? Math.max(h - 0.1, h * 0.55);
    const wall: number[] = [], top: number[] = [];
    const quad = (to: number[], a: P3, b: P3, c: P3, d: P3) => to.push(...a, ...b, ...c, ...a, ...c, ...d);
    const lip = o.lip ? grown(out, o.lip) : out;
    out.forEach((_, i) => {
      const j = (i + 1) % out.length;
      quad(wall, [out[i][0], y0, out[i][1]], [out[i][0], h, out[i][1]], [out[j][0], h, out[j][1]], [out[j][0], y0, out[j][1]]);
      quad(wall, [inn[j][0], level - 0.05, inn[j][1]], [inn[j][0], h, inn[j][1]], [inn[i][0], h, inn[i][1]], [inn[i][0], level - 0.05, inn[i][1]]);
      quad(top, [lip[i][0], h, lip[i][1]], [inn[i][0], h, inn[i][1]], [inn[j][0], h, inn[j][1]], [lip[j][0], h, lip[j][1]]);
      if (o.lip) quad(top, [lip[i][0], h - 0.12, lip[i][1]], [lip[i][0], h, lip[i][1]], [lip[j][0], h, lip[j][1]], [lip[j][0], h - 0.12, lip[j][1]]);
    });
    this.add(solid(wall), colour).add(solid(top), o.rim ?? colour);
    return this.pool(inn, level, o.water);
  }

  /** Water spout: a pipe from a (on a post) out to b, and the thread of water falling to height `to`. */
  spout(a: P3, b: P3, to: number, colour = "#6a6f66"): this {
    this.metal(limb(a, b, 0.035), colour);
    return this.spray(pipe([b, [b[0] + (b[0] - a[0]) * 0.12, b[1] - (b[1] - to) * 0.35, b[2] + (b[2] - a[2]) * 0.12], [b[0] + (b[0] - a[0]) * 0.18, to, b[2] + (b[2] - a[2]) * 0.18]], 0.022, 4));
  }

  /** Upright jet of height h. */
  jet(x: number, z: number, y: number, h: number, r = 0.05): this {
    this.spray(cyl(r * 0.6, r, h * 0.9, 6, x, y, z));
    return this.spray(ball(r * 3.2, x, y + h * 0.92, z, [1, 1.3, 1], 7)).spray(lathe([[r * 7, 0], [r * 3, h * 0.35], [r * 1.4, h * 0.85]], 7, x, y, z), "#d4eef4");
  }

  // ---------- into the world ----------
  build(sb: SectorBuilder): void {
    for (const slot of ["props", "metal", "spray"] as const) {
      if (this.parts[slot].length) sb.addProto(slot, makeProto(this.parts[slot]), this.x, this.y, this.z, this.yaw);
    }
    for (const { ring, y, colour } of this.pools) {
      const w = rectToWorld(this.x, this.z, this.yaw, ring), c = new THREE.Color(colour);
      for (const [a, b, d] of shapeTris(w)) {
        const [p, q, r] = [w[a], w[b], w[d]].map(([x, z]) => [x, this.y + y, z]);
        const up = (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]) >= 0;
        sb.addTri("water", p, up ? q : r, up ? r : q, c, [0, 1, 0]);
      }
    }
  }

  /** Nobody walks through it and no meadow grows in it. `h` = its height: low rims can be hopped over. */
  collide(tlm: TlmSpatialIndex, ring: P2[], h: number, margin = 0.05): void {
    const w = rectToWorld(this.x, this.z, this.yaw, ring);
    tlm.addGrassPolygon(w, 0.4);
    if (h > 0.12) tlm.addSolidPolygon(w, margin, { lowWall: h < 0.7 });
  }
}

export interface Dress {
  skin: string; torso: string; arms?: string; legs: [string, string]; hat?: string; beard?: string; belt?: string; metal?: boolean;
}

/**
 * A standing figure, feet at (x, y, z), facing +x, `h` tall. Returns where its hands are, so that a model can
 * put a flag, a shield or a halberd in them. `right` / `left` = hand positions relative to the feet, in body heights.
 */
export function person(f: Fountain, x: number, y: number, z: number, h: number, d: Dress, right: P3, left: P3): { right: P3; left: P3 } {
  const at = ([a, b, c]: P3): P3 => [x + a * h, y + b * h, z + c * h];
  const put = (g: THREE.BufferGeometry, c: string) => (d.metal ? f.metal(g, c) : f.add(g, c));
  for (const s of [0, 1]) {
    const side = s ? -1 : 1; // 0 = right leg (+z), 1 = left
    put(limb(at([0.03 * side, 0.02, 0.075 * side]), at([0.02, 0.27, 0.07 * side]), 0.036 * h, 0.05 * h), d.legs[s]);
    put(limb(at([0.02, 0.27, 0.07 * side]), at([0, 0.5, 0.05 * side]), 0.055 * h, 0.075 * h), d.torso);
    put(block(0.15 * h, 0.04 * h, 0.07 * h, ...at([0.03 + 0.03 * side, 0, 0.075 * side])), d.legs[s]);
  }
  put(lathe([[0.105 * h, 0], [0.085 * h, 0.09 * h], [0.125 * h, 0.24 * h], [0.11 * h, 0.31 * h], [0.05 * h, 0.35 * h]], 10, ...at([0, 0.48, 0])), d.torso);
  if (d.belt) put(hoop(0.092 * h, 0.014 * h, ...at([0, 0.56, 0])), d.belt);
  put(ball(0.066 * h, ...at([0.01, 0.9, 0]), [1, 1.15, 0.95]), d.skin);
  if (d.beard) put(ball(0.05 * h, ...at([0.045, 0.865, 0]), [0.8, 1.1, 1]), d.beard);
  if (d.hat) {
    put(cyl(0.05 * h, 0.075 * h, 0.06 * h, 10, ...at([0, 0.945, 0])), d.hat);
    put(cyl(0.115 * h, 0.125 * h, 0.022 * h, 12, ...at([0, 0.94, 0])), d.hat);
  }
  const hands = { right: at(right), left: at(left) };
  for (const [hand, s] of [[hands.right, 1], [hands.left, -1]] as const) {
    const shoulder = at([0, 0.79, 0.125 * s]);
    const elbow: P3 = [(shoulder[0] + hand[0]) / 2 - 0.03 * h, (shoulder[1] + hand[1]) / 2 - 0.04 * h, (shoulder[2] + hand[2]) / 2 + 0.05 * h * s];
    put(limb(shoulder, elbow, 0.048 * h, 0.036 * h), d.arms ?? d.torso);
    put(limb(elbow, hand, 0.036 * h, 0.028 * h), d.arms ?? d.torso);
    put(ball(0.034 * h, ...hand), d.arms ?? d.skin);
  }
  return hands;
}
