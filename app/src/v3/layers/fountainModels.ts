/**
 * The famous fountains of Zug, modelled by hand from photos (see spot_reviews.json: "model"). Each function
 * builds one in its own space: metres, y = 0 at the ground, +x east and +z south turned by the fountain's yaw.
 * Parts shared with plain fountains: fountainKit.ts.
 */
import * as THREE from "three";
import {
  GOLD, STONE, ball, block, ccw, circle, cyl, grown, hoop, lathe, limb, oblong, person, pipe, prism, type Fountain, type P2, type P3,
} from "./fountainKit";

const BLUE = "#2f6fb0", WHITE = "#f2f0ea", BLACK = "#2c2d30", RED = "#a93226", GREEN = "#2f7a55", BRONZE = "#5b5138", IRON = "#3d4247";
const TAU = Math.PI * 2;

/** Zug's coat of arms: white, blue, white. `n` = the direction it faces (angle in the xz plane). */
function arms(f: Fountain, x: number, y: number, z: number, w: number, h: number, n: number): void {
  const at = (dy: number, hh: number, c: string, t = 0.05) => f.add(block(t, hh, w, 0, 0, 0).rotateY(-n).translate(x, y + dy, z), c);
  at(0.68 * h, 0.32 * h, WHITE);
  at(0.36 * h, 0.32 * h, BLUE);
  at(0.1 * h, 0.26 * h, WHITE);
  f.add(new THREE.CylinderGeometry(w / 2, w / 2, 0.05, 12, 1, false, 0, Math.PI).rotateX(Math.PI / 2).rotateZ(-Math.PI / 2).rotateY(Math.PI / 2).rotateY(-n).translate(x, y + 0.12 * h, z), WHITE);
}

/** Old town basin: carved panels on every side, an iron band under the rim and a paved step round it. */
function carvedBasin(f: Fountain, ring: P2[], h: number, o: { pilasters?: boolean; step?: number } = {}): void {
  const stone = "#aaa69b", r = ccw(ring);
  if (o.step !== 0) f.add(prism(grown(r, o.step ?? 0.5), -f.foot, 0.14), "#bdb8ab");
  f.basin(r, h, 0.24, stone, { rim: "#b9b5a9", water: "#4f9c8d" });
  f.metal(ringWall(grown(r, 0.02), h - 0.17, h - 0.07), "#4b4038");
  r.forEach((p, i) => {
    const q = r[(i + 1) % r.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]), yaw = -Math.atan2(q[1] - p[1], q[0] - p[0]);
    const [mx, mz] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], n: P2 = [(q[1] - p[1]) / l, -(q[0] - p[0]) / l];
    const ph = h - 0.48;
    f.add(block(l * 0.76, ph, 0.05, mx + n[0] * 0.01, 0.24, mz + n[1] * 0.01, yaw), "#b7b3a7");
    f.add(block(l * 0.6, ph * 0.62, 0.05, mx + n[0] * 0.035, 0.24 + ph * 0.19, mz + n[1] * 0.035, yaw), "#a19d92");
    if (o.pilasters) f.add(cyl(0.12, 0.14, h - 0.2, 8, p[0], 0.12, p[1]), "#b4b0a4");
  });
}

/** A band standing on an outline, from y0 to y1. */
function ringWall(ring: P2[], y0: number, y1: number): THREE.BufferGeometry {
  const t: number[] = [];
  ccw(ring).forEach((p, i, r) => {
    const q = r[(i + 1) % r.length];
    t.push(p[0], y0, p[1], p[0], y1, p[1], q[0], y1, q[1], p[0], y0, p[1], q[0], y1, q[1], q[0], y0, q[1]);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(t), 3));
  g.computeVertexNormals();
  return g;
}

/** Long spout pipe on an iron stand, as at the old town fountains: from the column to near the rim. */
function longSpout(f: Fountain, angle: number, r0: number, r1: number, y: number, water: number): void {
  const c = Math.cos(angle), s = Math.sin(angle);
  f.spout([c * r0, y, s * r0], [c * r1, y + 0.05, s * r1], water, "#5f6d62");
  for (const t of [-0.07, 0.07]) f.metal(limb([c * (r1 - 0.25) - s * t, water, s * (r1 - 0.25) + c * t], [c * (r1 - 0.3), y, s * (r1 - 0.3)], 0.018), IRON);
}

/** Capital with volutes: a flaring bell, a square-ish plate and four scrolls. */
function capital(f: Fountain, y: number, r: number, h: number, bell: string, plate: string, scroll = GOLD): void {
  f.metal(lathe([[r, 0], [r * 1.05, h * 0.2], [r * 1.35, h * 0.55], [r * 1.9, h * 0.85]], 10, 0, y, 0), bell);
  f.add(cyl(r * 2.05, r * 1.95, h * 0.17, 8, 0, y + h * 0.84, 0), plate);
  for (let i = 0; i < 4; i++) {
    const a = (i + 0.5) * (Math.PI / 2);
    f.metal(ball(r * 0.33, Math.cos(a) * r * 1.8, y + h * 0.76, Math.sin(a) * r * 1.8, [1, 1, 1], 8), scroll);
    f.metal(ball(r * 0.28, Math.cos(i * Math.PI / 2) * r * 1.5, y + h * 0.5, Math.sin(i * Math.PI / 2) * r * 1.5, [0.8, 1.5, 0.8], 7), scroll);
  }
}

/** Gilded lion masks with a pipe in the mouth, `n` of them round a column of radius r. */
function lions(f: Fountain, n: number, y: number, r: number, turn = 0): number[] {
  return Array.from({ length: n }, (_, i) => {
    const a = turn + (i / n) * TAU, c = Math.cos(a), s = Math.sin(a);
    f.metal(ball(0.13, c * r, y, s * r, [1, 1.15, 1], 8));
    f.metal(ball(0.17, c * (r - 0.03), y - 0.24, s * (r - 0.03), [0.7, 1.4, 0.7], 8));
    return a;
  });
}

// ---------- the models ----------
type Model = (f: Fountain) => void;

/** 1541: black and gold column, lion spouts, armoured banner bearer with Zug's flag and shield. */
const kolin: Model = (f) => {
  const h = 1.15, water = h - 0.1;
  carvedBasin(f, f.ring, h);
  // two coats of arms on the side towards the square
  for (const s of [-0.32, 0.32]) arms(f, Math.cos(2.0) * 2.86 + s * Math.sin(2.0), 0.3, Math.sin(2.0) * 2.86 - s * Math.cos(2.0), 0.42, 0.5, 2.0);
  f.add(lathe([[0.62, 0.4], [0.62, 1.05], [0.48, 1.22], [0.4, 1.3]], 12), "#b9b4a6");
  f.metal(hoop(0.4, 0.06, 0, 1.34, 0)).add(cyl(0.37, 0.39, 0.86, 10, 0, 1.36, 0), BLACK);
  for (const a of lions(f, 4, 1.98, 0.39, 0.5)) longSpout(f, a, 0.48, 1.95, 1.98, water);
  for (let i = 0; i < 4; i++) f.metal(ball(0.06, Math.cos(0.5 + (i + 0.5) * TAU / 4) * 0.37, 1.8, Math.sin(0.5 + (i + 0.5) * TAU / 4) * 0.37, [0.5, 5, 1.2], 6));
  f.metal(hoop(0.38, 0.05, 0, 2.24, 0)).add(cyl(0.29, 0.33, 1.1, 10, 0, 2.26, 0), BLACK);
  for (let i = 0; i < 4; i++) f.metal(ball(0.07, Math.cos(0.5 + i * TAU / 4) * 0.3, 2.82, Math.sin(0.5 + i * TAU / 4) * 0.3, [0.5, 6.4, 1.1], 6));
  f.metal(hoop(0.31, 0.05, 0, 3.36, 0));
  capital(f, 3.38, 0.3, 0.68, GOLD, BLACK);
  f.add(cyl(0.42, 0.5, 0.14, 6, 0, 4.06, 0), "#3a3f45");
  // the banner bearer
  const y = 4.2, t = 1.85;
  const { right, left } = person(f, 0, y, 0, t, { skin: "#7a4d38", torso: "#2f3136", legs: [BLUE, WHITE], hat: "#46474b", beard: "#33241d", belt: GOLD }, [0.1, 0.62, 0.3], [0.02, 0.43, -0.25]);
  for (const s of [-0.09, 0, 0.09]) f.metal(limb([0.13, y + 0.98, s * 0.6], [0.2, y + 1.36, s * 1.4], 0.014));
  for (const s of [-1, 1]) f.metal(ball(0.12, 0, y + 1.47, s * 0.24, [1, 0.8, 1], 8), "#3b3d43").metal(hoop(0.085, 0.015, 0.03, y + 0.48, s * 0.12));
  f.add(ball(0.1, 0.02, y + 1.84, 0.12, [0.8, 0.45, 2], 8), WHITE).add(ball(0.08, 0.05, y + 1.86, 0, [1, 0.5, 1.2], 8), BLUE);
  f.metal(limb([right[0], y + 0.95, right[2]], [right[0], y + 3.15, right[2]], 0.022));
  f.metal(ball(0.05, right[0], y + 3.2, right[2], [0.6, 2.4, 0.6], 6));
  const [fx, fz] = [right[0], right[2] + 0.27]; // the flag blows along +z
  f.add(block(0.03, 0.24, 0.5, fx, y + 2.76, fz), WHITE).add(block(0.032, 0.23, 0.5, fx, y + 2.53, fz), BLUE).add(block(0.03, 0.24, 0.5, fx, y + 2.29, fz), WHITE);
  f.metal(block(0.05, 0.92, 0.5, left[0] + 0.07, y - 0.02, left[2] - 0.02));
  arms(f, left[0] + 0.11, y + 0.02, left[2] - 0.02, 0.42, 0.86, 0);
};

/** Green and red column with a knight in silver armour: halberd and Zug's shield. */
const schwarzmurer: Model = (f) => {
  const h = 1.0, water = h - 0.1;
  carvedBasin(f, circle(2.55, 8).map(([x, z]): P2 => [x * Math.cos(0.393) - z * Math.sin(0.393), x * Math.sin(0.393) + z * Math.cos(0.393)]), h, { pilasters: true });
  f.add(cyl(0.42, 0.46, 0.75, 12, 0, 0.4, 0), "#b9b4a6");
  f.metal(hoop(0.4, 0.05, 0, 1.18, 0)).add(lathe([[0.4, 0], [0.42, 0.25], [0.32, 0.55], [0.42, 0.72], [0.36, 1.02], [0.3, 1.16]], 10, 0, 1.18, 0), GREEN);
  for (const a of lions(f, 4, 1.55, 0.36, 0)) if (Math.abs(Math.sin(a)) < 0.5) longSpout(f, a, 0.42, 1.7, 1.5, water);
  f.metal(hoop(0.33, 0.04, 0, 1.76, 0)).metal(hoop(0.31, 0.04, 0, 2.34, 0));
  f.add(cyl(0.25, 0.28, 0.72, 10, 0, 2.35, 0), "#7e2b25");
  capital(f, 3.05, 0.26, 0.52, GOLD, GREEN);
  const y = 3.58, t = 1.65;
  const { right, left } = person(f, 0, y, 0, t, { skin: "#c08f72", torso: "#c3c8cc", legs: ["#b9bfc4", "#b9bfc4"], hat: "#3c3a3a", beard: "#5a3a26", belt: GOLD, metal: true }, [0.06, 0.8, 0.24], [0.04, 0.42, -0.22]);
  for (const s of [-1, 1]) f.metal(hoop(0.08, 0.02, 0, y + 1.32, s * 0.22)).metal(hoop(0.085, 0.016, 0.03, y + 0.42, s * 0.11));
  f.add(ball(0.1, -0.05, y + 1.66, 0.06, [1.6, 0.5, 1], 8), WHITE);
  f.add(limb([right[0], y, right[2]], [right[0], y + 2.3, right[2]], 0.022), "#8a5a34");
  f.metal(block(0.03, 0.26, 0.24, right[0], y + 1.98, right[2] + 0.12), "#c9ced2").metal(limb([right[0], y + 2.3, right[2]], [right[0], y + 2.62, right[2]], 0.03, 0.004), "#c9ced2");
  arms(f, left[0] + 0.1, y + 0.02, left[2], 0.42, 0.72, 0);
  f.metal(block(0.03, 0.72, 0.46, left[0] + 0.06, y, left[2]));
};

/** St. Oswald, king, with gold hair and halo, red and blue cloak and a gold vessel. */
const oswald: Model = (f) => {
  const h = 0.95, water = h - 0.1;
  carvedBasin(f, f.ring, h, { step: 0.35 });
  f.add(block(0.62, 0.7, 0.62, 0, 0.45, 0, 0.785), "#b3aea1");
  f.metal(hoop(0.3, 0.05, 0, 1.18, 0)).add(cyl(0.27, 0.3, 0.6, 10, 0, 1.18, 0), RED);
  for (const a of lions(f, 4, 1.5, 0.28, 0.785)) f.spout([Math.cos(a) * 0.36, 1.45, Math.sin(a) * 0.36], [Math.cos(a) * 0.8, 1.42, Math.sin(a) * 0.8], water, IRON);
  f.metal(hoop(0.27, 0.045, 0, 1.8, 0)).add(lathe([[0.17, 0], [0.25, 0.32], [0.26, 0.55], [0.18, 1.0], [0.16, 1.25]], 12, 0, 1.82, 0), "#27486e");
  f.metal(hoop(0.18, 0.04, 0, 3.08, 0));
  capital(f, 3.1, 0.19, 0.42, RED, GREEN);
  const y = 3.54, t = 1.35;
  // robe instead of legs
  f.add(lathe([[0.27, 0], [0.24, 0.35], [0.19, 0.75]], 10, 0, y, 0), RED).add(lathe([[0.3, 0.05], [0.24, 0.6], [0.2, 1.08]], 10, -0.05, y, 0), "#2b5f93");
  const { left } = person(f, 0, y, 0, t, { skin: "#d6a88b", torso: RED, arms: RED, legs: [RED, RED], belt: GOLD }, [0.16, 0.62, 0.16], [0.17, 0.7, -0.12]);
  f.metal(ball(0.12, -0.02, y + 1.24, 0, [1, 1.1, 1.1], 9)).metal(hoop(0.11, 0.03, 0, y + 1.36, 0, 8));
  f.metal(new THREE.TorusGeometry(0.2, 0.014, 5, 18).rotateY(Math.PI / 2).translate(-0.1, y + 1.3, 0));
  f.metal(lathe([[0.03, 0], [0.06, 0.03], [0.025, 0.08], [0.075, 0.17], [0.05, 0.24], [0.01, 0.3]], 8, left[0] + 0.03, left[1], left[2]));
};

/** 1977, Rolf Brem: Greth Schell carries her tipsy husband home in a basket. */
const greth: Model = (f) => {
  const h = 0.65, water = h - 0.1;
  f.add(prism(grown(f.ring, 0.75), -f.foot, 0.12), "#8f8a80");
  f.basin(f.ring, h, 0.2, "#a5a296", { rim: "#b3afa3", water: "#4d7f73" });
  ccw(f.ring).forEach((p, i, r) => {
    const q = r[(i + 1) % r.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (l > 1) f.add(block(l * 0.78, 0.28, 0.05, (p[0] + q[0]) / 2 + (q[1] - p[1]) / l * 0.01, 0.24, (p[1] + q[1]) / 2 - (q[0] - p[0]) / l * 0.01, -Math.atan2(q[1] - p[1], q[0] - p[0])), "#8d8a80");
  });
  f.add(lathe([[0.3, 0.2], [0.24, 0.9], [0.2, 1.85], [0.24, 1.95]], 12), "#83998a").add(cyl(0.27, 0.24, 0.1, 12, 0, 1.95, 0), "#77715f");
  for (const s of [0, 1, 2, 3]) {
    const a = s * Math.PI / 2, c = Math.cos(a), q = Math.sin(a);
    f.metal(pipe([[c * 0.2, 1.05, q * 0.2], [c * 0.34, 1.16, q * 0.34], [c * 0.46, 1.06, q * 0.46]], 0.026), BRONZE);
    f.spray(limb([c * 0.46, 1.05, q * 0.46], [c * 0.52, water, q * 0.52], 0.018));
  }
  const y = 2.05, B = "#574c36";
  // she: bent forward, long skirt, apron
  f.metal(lathe([[0.27, 0], [0.24, 0.3], [0.16, 0.72]], 9, 0, y, 0), B).metal(limb([0, y + 0.68, 0], [0.16, y + 1.12, 0], 0.17, 0.13, 9), B);
  f.metal(limb([0.13, y + 1.05, 0], [0.25, y + 1.22, 0], 0.085, 0.07), B);
  f.metal(ball(0.1, 0.27, y + 1.25, 0, [1, 1.15, 0.95], 9), "#665a42").metal(ball(0.115, 0.24, y + 1.28, 0, [0.95, 1.05, 1.05], 9), B);
  f.metal(limb([0.16, y + 1.05, 0.14], [0.38, y + 0.85, 0.12], 0.045), B).metal(limb([0.16, y + 1.05, -0.14], [0.38, y + 0.85, -0.12], 0.045), B);
  // the basket with him in it, arms spread, birch rod raised
  f.metal(lathe([[0.13, 0], [0.2, 0.5], [0.23, 0.56]], 9, -0.2, y + 0.72, 0), "#4b412d");
  f.metal(limb([-0.2, y + 1.2, 0], [-0.22, y + 1.6, 0], 0.15, 0.11, 9), B).metal(ball(0.1, -0.2, y + 1.75, 0, [1, 1.15, 0.95], 9), "#665a42");
  for (const s of [-1, 1]) {
    f.metal(limb([-0.21, y + 1.56, 0.1 * s], [-0.16, y + 1.72, 0.5 * s], 0.045, 0.035), B);
    f.metal(limb([-0.2, y + 1.82, 0.05 * s], [-0.22, y + 2.03, 0.17 * s], 0.05, 0.012), B).metal(ball(0.025, -0.22, y + 2.05, 0.18 * s), B);
  }
  f.metal(limb([-0.16, y + 1.7, 0.5], [-0.12, y + 2.2, 0.58], 0.014), B).metal(ball(0.06, -0.12, y + 2.24, 0.59, [0.8, 2.2, 0.8], 7), B);
};

/** 1956, Andreas Kögler: bronze boy with a pike, on the corner of the basin. */
const hecht: Model = (f) => {
  const h = 0.8, [px, pz] = f.post ?? [-0.6, 0.2], B = "#5e6d56";
  f.basin(f.ring, h, 0.22, "#a9a69b", { rim: "#b5b1a6", water: "#5a8a78" });
  f.add(block(0.72, 0.42, 0.72, px, h - 0.04, pz, 0.6), "#a19e93").metal(block(0.6, 0.06, 0.5, px, h + 0.38, pz), B);
  const y = h + 0.44, d = Math.atan2(-pz, -px), c = Math.cos(d), s = Math.sin(d); // he looks into the basin
  const at = (a: number, b: number, side: number): P3 => [px + a * c - side * s, y + b, pz + a * s + side * c];
  f.metal(limb(at(0, 0.24, 0), at(0.05, 0.72, 0), 0.13, 0.15, 9), B).metal(ball(0.1, ...at(0.1, 0.93, 0), [1, 1.15, 0.95], 9), B).metal(ball(0.105, ...at(0.07, 0.97, 0), [1, 0.9, 1], 8), "#4d5a48");
  f.metal(limb(at(-0.02, 0.24, 0.1), at(0.28, 0.12, 0.14), 0.08, 0.065), B).metal(limb(at(0.28, 0.12, 0.14), at(-0.1, 0.05, 0.15), 0.055), B);
  f.metal(limb(at(-0.02, 0.24, -0.1), at(0.26, 0.36, -0.13), 0.08, 0.065), B).metal(limb(at(0.26, 0.36, -0.13), at(0.24, 0, -0.13), 0.055), B);
  f.metal(limb(at(0.06, 0.66, 0.15), at(0.3, 0.55, 0.03), 0.045), B).metal(limb(at(0.06, 0.66, -0.15), at(0.32, 0.42, -0.02), 0.045), B);
  f.metal(pipe([at(0.24, 0.78, 0.02), at(0.36, 0.5, 0), at(0.42, 0.16, 0)], 0.06, 7), "#66785e").metal(limb(at(0.24, 0.76, 0.02), at(0.18, 0.95, 0.04), 0.03, 0.09, 4), "#66785e");
  f.spray(pipe([at(0.43, 0.14, 0), at(0.52, -0.05, 0), at(0.6, -0.5, 0)], 0.026, 5));
};

/** The old draw well, rebuilt in 1990: steel cylinder in a cage of posts under a pointed roof. */
const sodbrunnen: Model = (f) => {
  const r = 0.95;
  f.add(cyl(r, r, 0.7 + f.foot, 16, 0, -f.foot, 0), "#9b9789").add(cyl(r + 0.06, r + 0.06, 0.1, 16, 0, 0.66, 0), "#aeaa9d");
  for (let i = 0; i < 4; i++) f.add(block(0.75, 0.17 * (4 - i), 0.34, 0.2, 0, r + 0.18 + i * 0.3), "#a29e91");
  f.metal(cyl(0.47, 0.47, 1.0, 18, 0, 0.72, 0), "#b9c0c5").pool(circle(0.44, 14), 1.74, "#7fc3cf");
  f.spray(cyl(0.485, 0.485, 0.9, 18, 0, 0.8, 0), "#cfe6ec");
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU, b = ((i + 1) / 6) * TAU, p = (q: number, y: number): P3 => [Math.cos(q) * 0.74, y, Math.sin(q) * 0.74];
    f.metal(limb(p(a, 0.7), p(a, 3.4), 0.035), IRON);
    for (const y of [1.9, 2.75, 2.95, 3.15, 3.38]) f.metal(limb(p(a, y), p(b, y), 0.02), IRON);
  }
  f.metal(lathe([[0.98, 0], [0.5, 0.42], [0.02, 1.05]], 6, 0, 3.4, 0), "#6b7074").metal(ball(0.07, 0, 4.5, 0)).metal(limb([0, 4.5, 0], [0, 4.95, 0], 0.012), IRON).metal(block(0.24, 0.12, 0.015, 0.1, 4.76, 0), IRON);
};

/** Ilya and Emilia Kabakov: a marble drinking pillar on a drop-shaped base with a wedge of grass. */
const drinking: Model = (f) => {
  // +x points to the round end of the drop
  const drop: P2[] = [[-3, 0], ...Array.from({ length: 11 }, (_, i): P2 => { const a = -1.9 + (i / 10) * 3.8; return [0.45 + Math.cos(a) * 0.92, Math.sin(a) * 0.92]; })];
  f.add(prism(drop, -f.foot, 0.13), "#c9c7c0").add(prism([[-2.75, 0], [-0.25, -0.62], [-0.25, 0.62]], 0.1, 0.2), "#5a9a3f");
  for (let i = 0; i < 14; i++) f.add(block(0.05, 0.13 + (i % 3) * 0.05, 0.05, -0.4 - i * 0.16, 0.18, ((i * 7) % 5 - 2) * 0.09 * (1 - i / 16)), "#69ad48");
  f.add(lathe([[0.34, 0], [0.31, 0.5], [0.29, 0.85], [0.33, 1.25], [0.33, 1.45], [0.27, 1.54], [0, 1.55]], 14, 0, 0.12, 0), STONE.white_marble);
  f.add(ball(0.2, 0.4, 1.32, 0, [1.1, 0.55, 1], 10), STONE.white_marble).pool(circle(0.15, 10, 0.42, 0), 1.42).metal(pipe([[0.3, 1.45, 0], [0.36, 1.55, 0], [0.42, 1.5, 0]], 0.015), "#c5ccd1");
};

/** Claire Ochsner's Giraffalla (1999): a turning creature in red, blue and yellow over a wavy pool with jets. */
const giraffalla: Model = (f) => {
  const R = "#d8352c", B = "#2440c4", Y = "#f0c02c", T = "#2f9db0", O = "#ee7a2f", [x, z] = f.post ?? [0, 0];
  f.basin(f.ring, 0.28, 0.12, "#8c9296", { rim: "#a9afb3", water: "#7e9aa0" });
  for (let i = 0; i < 9; i++) { const a = 0.4 + (i / 9) * TAU, r = i % 2 ? 1.5 : 2.4; f.jet(x - 0.6 + Math.cos(a) * r * 1.5, z + Math.sin(a) * r * 0.7, 0.2, 0.75 + (i % 3) * 0.2, 0.035); }
  const at = (g: THREE.BufferGeometry, c: string) => f.add(g.translate(x, 0, z), c);
  f.metal(cyl(0.05, 0.05, 1.0, 8, x, 0.1, z), "#b9bfc3").spray(lathe([[0.75, 0], [0.6, 0.35], [0.3, 0.6], [0.06, 0.7]], 12, x, 0.18, z));
  at(ball(0.3, 0, 1.15, 0, [1, 1, 1], 14), R);
  at(pipe([[0, 1.4, 0], [0.02, 1.8, 0], [0.12, 2.2, 0], [0.05, 2.6, 0], [0.2, 3.1, 0]], 0.13, 9), B);
  at(ball(0.42, 0, 2.55, 0, [1, 1.05, 0.7], 12), "#d8452f");
  for (const [dx, dy, c] of [[-1.05, 0.35, R], [-1.2, 0, O], [-1.0, -0.3, R], [-0.75, 0.75, O], [-0.35, 0.95, R]] as const) at(limb([-0.1, 2.55, 0], [dx, 2.55 + dy, 0], 0.17, 0.015, 7), c);
  for (const s of [-1, 1]) at(ball(0.17, -0.02, 2.62, 0.26 * s, [1, 1, 0.5], 10), Y);
  // the long neck: up and round in a curl
  const curl: P3[] = [[0.2, 2.8, 0], [0.75, 3.15, 0], [1.05, 3.8, 0], [0.8, 4.5, 0], [0.1, 4.75, 0], [-0.5, 4.4, 0], [-0.5, 3.85, 0], [-0.08, 3.65, 0], [0.18, 3.95, 0], [-0.05, 4.15, 0]];
  const hues = [B, T, R, B, "#3aa070", T, R, B, O];
  for (let i = 0; i < curl.length - 1; i++) { const r = 0.21 - i * 0.012; at(limb(curl[i], curl[i + 1], r, r - 0.012, 9), hues[i]); at(ball(r, ...curl[i + 1], [1, 1, 1], 9), hues[i]); }
  at(pipe([[0.1, 2.35, 0], [0.5, 1.95, 0], [0.95, 1.9, 0], [1.2, 2.2, 0]], 0.11, 8), T); at(ball(0.16, 1.22, 2.3, 0, [1, 1, 1], 9), B);
  at(limb([-0.1, 2.3, 0], [-0.55, 1.85, 0], 0.13, 0.07), "#3aa070"); at(new THREE.TorusGeometry(0.24, 0.055, 7, 16).translate(-0.75, 1.65, 0), Y); at(limb([0.1, 2.2, 0], [0.45, 1.75, 0], 0.03), B); at(ball(0.11, 0.48, 1.68, 0, [1, 1, 1], 8), R);
};

/** Johanna Näf's lotus pond: level with the ground, five bronze leaves in a swirl. */
const lotos: Model = (f) => {
  f.basin(circle(2.7, 24), 0.12, 0.45, "#a9abaa", { water: "#8f9f3a" });
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU, pts = [0, 0.35, 0.75, 1.1, 1.35].map((t): P3 => [Math.cos(a + t * 0.95) * (0.35 + t * 0.72), 0.12, Math.sin(a + t * 0.95) * (0.35 + t * 0.72)]);
    for (let k = 0; k < 4; k++) { const w = [0.1, 0.2, 0.2, 0.12, 0.02]; f.metal(limb(pts[k], pts[k + 1], w[k], w[k + 1], 8).scale(1, 0.45, 1).translate(0, 0.07, 0), "#5c4a43"); }
  }
};

/** Josef Maria Odermatt: a disc of Jura limestone held by three pairs of rusty steel posts. */
const odermatt: Model = (f) => {
  f.add(cyl(1.75, 1.8, 0.12 + f.foot, 24, 0, -f.foot, 0), "#8a6a58").add(cyl(0.5, 0.6, 0.35, 12, 0, 0.1, 0), "#5b4a42");
  f.add(cyl(1.14, 1.05, 0.38, 26, 0, 0.42, 0), "#d8cba8").add(cyl(1.15, 1.15, 0.05, 26, 0, 0.77, 0), "#e6ddc4").pool(circle(0.76, 20), 0.835, "#9cc7cb").metal(cyl(0.02, 0.02, 0.25, 6, 0, 0.8, 0), "#777c80");
  for (const deg of [270, 145, 25]) {
    const a = (deg * Math.PI) / 180;
    for (const s of [-0.13, 0.13]) f.metal(block(0.12, 1.52, 0.12, Math.cos(a) * 1.24 - Math.sin(a) * s, 0, Math.sin(a) * 1.24 + Math.cos(a) * s, -a), "#6a4334");
  }
};

/** The schoolboy with his books beside a ribbed stone bowl (Burgbach school, 1936). */
const burgbach: Model = (f) => {
  f.add(cyl(0.62, 0.66, 0.07 + f.foot, 18, 0, -f.foot, 0), "#b5b1a6");
  f.add(lathe([[0.3, 0.06], [0.55, 0.3], [0.68, 0.7], [0.56, 0.72], [0.5, 0.6]], 16), "#a8a498").pool(circle(0.53, 14), 0.63);
  for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; f.add(limb([Math.cos(a) * 0.36, 0.1, Math.sin(a) * 0.36], [Math.cos(a) * 0.62, 0.68, Math.sin(a) * 0.62], 0.07, 0.12, 6), "#b3afa3"); }
  const [px, pz] = f.post ?? [-0.4, 0.75];
  f.add(block(0.34, 1.6, 0.34, px, 0, pz), "#9d998c").metal(ball(0.1, px, 1.2, pz, [1.9, 3, 1.9], 6), "#8d897d").add(block(0.46, 0.16, 0.46, px, 1.6, pz), "#a8a498");
  f.spout([px * 0.75, 0.95, pz * 0.75], [px * 0.4, 0.95, pz * 0.4], 0.62, "#b08b3e");
  const S = "#83715a";
  person(f, px, 1.76, pz, 1.25, { skin: S, torso: "#7a6952", legs: [S, S] }, [0.18, 0.6, 0.06], [0.02, 0.56, -0.17]);
  f.add(block(0.14, 0.03, 0.2, px + 0.24, 1.76 + 0.76, pz + 0.05), "#96866c").add(ball(0.085, px, 1.76 + 1.18, pz, [1, 0.8, 1.05], 8), "#6b5b46");
};

/** Josef Staub's Spirale V: a widening band of brushed steel over a wide granite basin. */
const spirale: Model = (f) => {
  f.basin(circle(4, 32), 0.5, 0.5, "#bfae9d", { rim: "#cbbcad", water: "#7cc6d6" });
  for (let i = 0; i < 6; i++) { const a = 0.2 + (i / 6) * TAU; f.add(cyl(0.4, 0.3, 0.14, 12, Math.cos(a) * 4.35, 0, Math.sin(a) * 4.35), "#b3a292").pool(circle(0.3, 10, Math.cos(a) * 4.35, Math.sin(a) * 4.35), 0.15); f.jet(Math.cos(a + 0.5) * 2.4, Math.sin(a + 0.5) * 2.4, 0.38, 0.6, 0.02); }
  // the band climbs from the foot in almost two widening turns, against the clock, to its free end in the west
  const n = 46, pos: number[] = [], at = (i: number, up: number, out: number): P3 => {
    const t = i / n, a = Math.PI + (1 - t) * TAU * 1.85, r = 0.34 + 1.45 * Math.pow(t, 0.85) + out;
    return [Math.cos(a) * r, 0.42 + 2.3 * Math.pow(t, 0.92) + up * (0.26 + 0.34 * t), Math.sin(a) * r];
  };
  const face = (a: P3, b: P3, c: P3, d: P3) => pos.push(...a, ...b, ...c, ...a, ...c, ...d, ...a, ...c, ...b, ...a, ...d, ...c); // both sides
  for (let i = 0; i < n; i++) {
    for (const o of [0, 0.13]) face(at(i, 0, o), at(i, 1, o), at(i + 1, 1, o), at(i + 1, 0, o));
    for (const u of [0, 1]) face(at(i, u, 0), at(i, u, 0.13), at(i + 1, u, 0.13), at(i + 1, u, 0));
  }
  face(at(n, 0, 0), at(n, 1, 0), at(n, 1, 0.13), at(n, 0, 0.13));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.computeVertexNormals();
  f.metal(g, "#b4bbc0").metal(cyl(0.3, 0.42, 0.3, 14, 0, 0.35, 0), "#a5acb1");
};

/** Elisabeth Arpagaus: blue and green glass bricks in the long still pool of the Kantonsschule. */
const glasbausteine: Model = (f) => {
  f.basin(f.ring, 0.4, 0.5, "#c9c7bf", { water: "#8aa3a5" });
  const xs = f.ring.map((p) => p[0]), zs = f.ring.map((p) => p[1]), [a, b, c, d] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const col = ["#2766a3", "#1f7f8c", "#2e7f5c", "#22405a", "#3b8fc0"];
  for (let i = 0; i < 90; i++) {
    const u = (i * 0.618034) % 1, v = (i * 0.754878) % 1;
    f.metal(block(0.42, 0.12, 0.1, a + 0.9 + u * (b - a - 1.8), 0.28, c + 0.9 + v * (d - c - 1.8)), col[i % 5]);
  }
};

/** John Grüniger's Stadthofbrunnen: six granite blocks in a low brick-rimmed pool. */
const stadthof: Model = (f) => {
  const G = "#b9bcba", D = "#a7abaa";
  f.basin(circle(2.4, 28), 0.3, 0.26, "#7d6455", { rim: "#8d7262", water: "#8c8a78" });
  // the six blocks as they lie seen from above, pointing to the middle: [outline in metres east / north of the point, top]
  const blocks: [P2[], number, string][] = [
    [[[-1.12, 0.6], [-0.88, 0.86], [0, 0.05], [-0.18, -0.16]], 1.15, G], [[[-0.05, 1], [1.3, 0.6], [1, 0.12], [0.35, 0.12]], 0.5, D],
    [[[0.68, -0.28], [1.4, 0.05], [1.45, -0.58], [0.74, -0.5]], 0.95, G], [[[0.42, -0.85], [0.68, -0.72], [0.95, -1], [0.6, -1.2]], 1.95, D],
    [[[-0.02, -0.92], [0.2, -0.95], [0.12, -2.2], [-0.24, -2.16]], 0.65, G], [[[-0.12, -0.48], [-0.82, -0.42], [-0.62, -1.08], [-0.2, -0.72]], 2.6, G],
  ];
  for (const [ring, top, c] of blocks) f.add(prism(ring.map(([e, n]): P2 => [e - 0.1, -(n + 0.4)]), 0.05, top), c);
};

/** The jet off the lake promenade, 25 m high. */
const seejet: Model = (f) => {
  f.add(hoop(1.3, 0.12, 0, 0.1, 0, 24), "#d9dcdc");
  for (let i = 0; i < 10; i++) f.add(ball(0.09, Math.cos(i * TAU / 10) * 1.15, 0.22, Math.sin(i * TAU / 10) * 1.15, [1, 1, 1], 6), "#f4e9b8");
  f.spray(cyl(0.1, 0.17, 23.5, 7, 0, 0.1, 0), "#f2fafc").spray(ball(0.45, 0.05, 23.8, 0, [1, 2.6, 1], 8), "#f2fafc");
  // the wind carries a veil of drops to one side; it thins out on its way down
  for (let i = 0; i < 46; i++) {
    const t = ((i * 0.618034) % 1) ** 1.4, y = 23.4 - t * 21, w = 0.35 + t * 1.5, r = 0.17 * (1 - 0.7 * t);
    f.spray(ball(r, 0.15 + ((i * 0.754878) % 1) * w, y, (((i * 0.569840) % 1) - 0.5) * 0.7 * w, [1, 2.8, 1], 5), "#f0f9fc");
  }
  f.spray(lathe([[1.7, 0], [0.9, 0.5], [0.2, 1.4]], 9), "#eaf6fa");
};

/** Josef Rickenbacher: a reclining man with a lamb on a block of Jura limestone, water in the other half. */
const rickenbacher: Model = (f) => {
  const S = "#bdb9ad", M = "#c8c4b8"; // +x = along the long side, towards his head; +z = his side
  f.add(prism(f.ring, -f.foot, 0.5), S).pool([[-0.88, -0.72], [0.82, -0.72], [0.86, -0.26], [0.16, -0.2], [0.1, 0.24], [-0.88, 0.2]], 0.515, "#7fa9ab");
  f.metal(cyl(0.02, 0.02, 0.24, 6, -0.75, 0.5, -0.5), "#7b8084").spray(pipe([[-0.75, 0.74, -0.5], [-0.6, 0.8, -0.5], [-0.4, 0.54, -0.5]], 0.018, 4));
  f.add(limb([-0.95, 0.66, 0.48], [0.1, 0.72, 0.5], 0.15, 0.22, 9), M).add(limb([0.05, 0.72, 0.5], [0.55, 0.98, 0.48], 0.24, 0.27, 9), M);
  f.add(ball(0.2, 0.68, 1.3, 0.46, [1, 1.1, 0.95], 10), M).add(limb([0.6, 1.0, 0.66], [0.85, 0.6, 0.66], 0.11), M).add(limb([0.6, 1.0, 0.3], [0.35, 0.72, 0.16], 0.1), M);
  f.add(ball(0.14, 0.32, 0.72, 0.18, [1.4, 0.9, 0.9], 8), S).add(ball(0.08, 0.5, 0.86, 0.14), S).add(block(0.24, 0.24, 0.34, -1.0, 0.5, 0.48), M);
};

/** Barbara Jäggi's rust-red steel boulders in and beside a shallow pond with reeds. */
const findlinge: Model = (f) => {
  f.basin(f.ring, 0.14, 0.35, "#c3c2ba", { water: "#6d7f62" });
  const rock = (x: number, z: number, r: number, h: number, tilt: number, c: string) =>
    f.metal(new THREE.IcosahedronGeometry(1, 0).scale(r, h, r * 0.85).rotateZ(tilt).translate(x, h * 0.8, z), c);
  rock(6, 0, 1.15, 1.75, -0.3, "#8c3b2d");
  rock(7, 8, 0.9, 1.25, 0.25, "#7c3327");
  rock(9, -31.5, 1, 1.3, 0.15, "#84372a");
  // reeds along the north edge
  for (let i = 0; i < 70; i++) {
    const u = (i * 0.618034) % 1, v = (i * 0.754878) % 1, h = 0.9 + ((i * 7) % 5) * 0.16, x = -10.8 + u * 21.6, z = -9.8 + v * 1.8;
    f.add(limb([x, 0.05, z], [x + 0.12 * Math.sin(i), h, z + 0.1 * Math.cos(i * 2)], 0.05, 0.012, 4), i % 3 ? "#7f9a4c" : "#9aa65a");
  }
};

export const MODELS: Record<string, Model> = {
  kolin, schwarzmurer, oswald, greth, hecht, sodbrunnen, drinking, giraffalla, lotos, odermatt, burgbach, spirale, glasbausteine, stadthof, seejet, rickenbacher, findlinge,
};
/** How high each stands above its basin's rim does not matter for walking, but whether it has a rim to walk into does. */
export const MODEL_SOLID: Record<string, number> = { lotos: 0.12, seejet: 0, findlinge: 0.14, giraffalla: 0.28, drinking: 1 };
