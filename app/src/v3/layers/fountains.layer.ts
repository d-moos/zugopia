/**
 * Fountains and drinking taps, each as it really is: plain ones from their surveyed or measured basin, the
 * famous ones from their own model (fountainModels.ts). Only what a photo showed is in the data.
 * Asset: tlm/fountains.json from data_pipeline/tlm_layers/bake_fountains.py. Building blocks: fountainKit.ts.
 */
import type * as THREE from "three";
import type { WorldLayer } from "./index";
import { SectorBuilder, SectorGroup, groundY, loadTlmJson, makeWaterMaterial, pointInRing, propMaterial, rectToWorld, rippleWater, tlmLayerDisabled } from "./tlmShared";
import { Fountain, STONE, ball, block, circle, cyl, grown, hoop, limb, lathe, oblong, prism, type P2 } from "./fountainKit";
import { MODELS, MODEL_SOLID } from "./fountainModels";

interface FountainJson {
  id: string;
  at: [number, number, number];
  kind: string;
  r: number;
  ring?: P2[];
  h?: number;
  /** thickness of the basin wall, where it was measured */
  wall?: number;
  mat?: string;
  post?: string;
  postAt?: P2;
  /** second basin [a, b, length, width] */
  side?: [number, number, number, number];
  flowers?: boolean;
  model?: string;
  /** height of the water it stands on, out in the lake */
  y?: number;
  /** traced from the photos: every basin, block, bowl, channel and post of it (then the outline above is only its extent) */
  parts?: PartJson[];
}
interface PartJson {
  k: "basin" | "block" | "bowl" | "channel" | "wall" | "slab" | "post" | "ball" | "jet" | "boulder" | "spiral" | "statue";
  /** outline, or the middle line of a channel or wall */
  r?: P2[];
  /** place */
  a?: P2;
  /** size (diameter of a bowl, ball or spiral) */
  d?: number;
  /** height above the ground, wall thickness or channel width */
  h?: number;
  t?: number;
  c?: string;
  /** post: what it looks like; to = where its water falls */
  s?: string;
  to?: P2;
  dry?: 1;
}

const darker = (c: string, k: number): string => `#${[1, 3, 5].map((i) => Math.round(parseInt(c.slice(i, i + 2), 16) * k).toString(16).padStart(2, "0")).join("")}`;

/** Drinking tap: a slim post with a small bowl, or a stone block with a hollow. */
function tap(f: Fountain, j: FountainJson): void {
  const c = STONE[j.mat ?? "steel"] ?? STONE.steel;
  if (j.post === "stone_post" || j.mat === "concrete" || j.mat === "light_stone") {
    f.add(block(0.42, 0.9, 0.42), c).add(block(0.5, 0.08, 0.5, 0, 0.86, 0), darker(c, 0.94)).pool(circle(0.15, 10), 0.945);
    f.metal(limb([-0.16, 0.92, 0], [-0.16, 1.12, 0], 0.018), "#9aa1a5").metal(limb([-0.16, 1.12, 0], [-0.03, 1.1, 0], 0.016), "#9aa1a5");
  } else {
    const m = c === STONE.unknown ? "#8f979c" : c;
    f.metal(cyl(0.055, 0.07, 0.95, 9), m).metal(lathe([[0.05, 0.78], [0.19, 0.9], [0.2, 0.94]], 12), m).pool(circle(0.17, 10), 0.925);
    f.metal(limb([0, 0.92, 0], [0, 1.08, 0], 0.016), m).spray(ball(0.03, 0.02, 1.1, 0, [1, 1, 1], 6));
  }
  f.add(cyl(0.34, 0.34, 0.03 + f.foot, 14, 0, -f.foot, 0), "#8d9091");
}

/** What the water comes out of, at p; `to` = a point over the basin. */
function source(f: Fountain, j: FountainJson, p: P2, to: P2, h: number, water: number, stone: string, wide: number): void {
  const d = Math.hypot(to[0] - p[0], to[1] - p[1]) || 1, ux = (to[0] - p[0]) / d, uz = (to[1] - p[1]) / d, reach = Math.min(0.55, Math.max(0.3, d * 0.8));
  const spout = (y: number, r: number) => f.spout([p[0] + ux * r, y, p[1] + uz * r], [p[0] + ux * (r + reach), y, p[1] + uz * (r + reach)], water);
  const middle = d < 0.35 * wide || d < 0.25;
  switch (j.post) {
    case "stone_post":
      f.add(block(0.34, h + 0.75, 0.34, p[0], 0, p[1], -Math.atan2(uz, ux)), stone).add(block(0.42, 0.1, 0.42, p[0], h + 0.75, p[1], -Math.atan2(uz, ux)), darker(stone, 0.93));
      f.add(lathe([[0.16, 0], [0.12, 0.08], [0, 0.14]], 8, p[0], h + 0.85, p[1]), stone);
      return void spout(h + 0.42, 0.17);
    case "wooden_post":
      f.add(cyl(0.13, 0.16, h + 0.7, 9, p[0], 0, p[1]), "#7a5536");
      return void spout(h + 0.4, 0.13);
    case "column":
    case "column_with_figure": {
      const t = Math.min(2.4, 1.3 + wide * 0.35);
      f.add(cyl(0.27, 0.32, h + 0.25, 10, p[0], 0, p[1]), darker(stone, 0.95)).add(cyl(0.15, 0.2, t, 10, p[0], h + 0.2, p[1]), stone);
      f.add(cyl(0.26, 0.17, 0.2, 10, p[0], h + 0.2 + t, p[1]), stone).add(ball(0.17, p[0], h + 0.55 + t, p[1]), darker(stone, 0.95));
      for (const a of middle ? [0, Math.PI] : [Math.atan2(uz, ux)]) {
        f.spout([p[0] + Math.cos(a) * 0.2, h + 0.55, p[1] + Math.sin(a) * 0.2], [p[0] + Math.cos(a) * (0.2 + Math.min(0.5, wide * 0.25)), h + 0.52, p[1] + Math.sin(a) * (0.2 + Math.min(0.5, wide * 0.25))], water);
      }
      return;
    }
    case "obelisk":
      return void f.add(cyl(0.1, 0.32, h + 1.5, 8, p[0], 0, p[1]), stone).add(cyl(0.005, 0.1, 0.35, 8, p[0], h + 1.5, p[1]), stone);
    case "metal_pipe":
      if (middle) return void f.jet(p[0], p[1], water, wide > 5 ? 1.6 : 0.7, wide > 5 ? 0.05 : 0.03);
      f.metal(cyl(0.045, 0.05, h + 0.55, 8, p[0], 0, p[1]), "#79827f");
      return void spout(h + 0.5, 0.03);
    case "wall_spout":
      return void spout(h + 0.4, 0);
    case "sculpture":
      f.add(prism([[p[0] - 0.3, p[1] - 0.22], [p[0] + 0.28, p[1] - 0.3], [p[0] + 0.34, p[1] + 0.2], [p[0] - 0.22, p[1] + 0.3]], 0, h + 1.1), stone);
      return void f.add(ball(0.3, p[0], h + 1.15, p[1], [1, 0.8, 0.9], 7), darker(stone, 0.95));
  }
}

/** Trough, round basin, column fountain, modern basin: the outline does the work. */
function plain(f: Fountain, j: FountainJson): void {
  const ring = j.ring!, h = j.h ?? 0.5, stone = STONE[j.mat ?? "unknown"] ?? STONE.unknown;
  const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)], wide = Math.min(x1 - x0, z1 - z0);
  const t = j.wall ?? Math.min(j.kind === "modern_basin" ? 0.18 : 0.22, wide * 0.18), water = Math.max(h - 0.1, h * 0.55);
  f.basin(ring, h, t, stone, { rim: darker(stone, 1), lip: j.kind === "trough" && j.mat !== "wood" ? 0.03 : 0 });
  if (j.mat === "wood") for (const x of [x0 + 0.25, x1 - 0.25]) f.add(block(0.09, h * 0.9, z1 - z0 + 0.06, x, 0.05, (z0 + z1) / 2), "#5f4630");
  if (j.side) {
    const [a, b, l, w] = j.side;
    f.basin(oblong(l, w, a, b), h * 0.7, Math.min(0.12, w * 0.2), darker(stone, 0.96));
  }
  // the post stands where it was seen; else at the middle of a long side of a trough, in the middle of a round basin
  const mid: P2 = [(x0 + x1) / 2, (z0 + z1) / 2];
  const p: P2 = j.postAt ?? (j.kind === "trough" ? [mid[0], z0 - 0.2] : mid);
  if (j.post) source(f, j, p, mid, h, water, stone, wide);
  if (j.flowers) for (const x of [x0 + 0.3, x1 - 0.3]) for (let i = 0; i < 6; i++) f.add(ball(0.11, x + ((i * 7) % 5 - 2) * 0.07, h + 0.1 + (i % 3) * 0.05, z1 - 0.12 + ((i * 3) % 4 - 1.5) * 0.06, [1, 0.8, 1], 6), i % 3 ? "#d8433f" : "#5c9a45");
}

const TINT: Record<string, string> = { ...STONE, white: "#e6e6e0", brown: "#80624c", dark_stone: "#6f716f", red: "#a9503c", yellow: "#d2b75a", blue: "#4d7fae", green: "#5f8f6d", rust: "#7b4836", black: "#3b3e41" };

/** A band of width w along a line: outline of its left and right edge. */
function ribbon(line: P2[], w: number): P2[] {
  const side = (s: number): P2[] => line.map((p, i) => {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [p[0] - ((b[1] - a[1]) / l) * s, p[1] + ((b[0] - a[0]) / l) * s];
  });
  return [...side(w / 2), ...side(-w / 2).reverse()];
}

/** Everything as traced, part by part. */
function traced(f: Fountain, parts: PartJson[]): void {
  const blocks = parts.filter((q) => q.k === "block" && q.r);
  /** Top of the solid stone under a point: a pool let into a block lies just above it, or the block would hide it. */
  const topAt = (p: P2): number => Math.max(0, ...blocks.filter((b) => pointInRing(b.r!, p[0], p[1])).map((b) => b.h ?? 0.4));
  let slabs = 0;
  for (const q of parts) {
    const c = TINT[q.c ?? "light_stone"] ?? STONE.light_stone, [x, z] = q.a ?? [0, 0], d = q.d ?? 0.6;
    const mid: P2 = q.r && q.k === "basin" ? [q.r.reduce((s, p) => s + p[0], 0) / q.r.length, q.r.reduce((s, p) => s + p[1], 0) / q.r.length] : [x, z];
    const under = q.k === "basin" || q.k === "bowl" || q.k === "channel" ? topAt(q.k === "channel" && q.r ? q.r[Math.floor(q.r.length / 2)] : mid) : 0;
    const sunk = under > 0 && (q.h ?? 0.4) < under + 0.12, h = sunk ? under + 0.06 : q.h ?? 0.4;
    switch (q.k) {
      case "basin":
        if (q.r) f.basin(q.r, h, q.t ?? 0.2, c, { ...(q.dry ? { water: "#b9b5a6" } : {}), ...(sunk ? { level: under + 0.03 } : {}) });
        break;
      case "block":
        if (q.r) f.add(prism(q.r, -f.foot, h), c);
        break;
      case "slab":
        if (q.r) f.add(prism(q.r, -f.foot, Math.max(0.05, q.h ?? 0.06) + 0.025 * slabs++), c); // (each a little higher than the last)
        break;
      case "bowl":
        // a round hollow with a rim, in a block or standing free
        f.add(lathe([[d * 0.36, Math.min(0, h - 0.5) - 0.02], [d * 0.5, h * 0.75], [d * 0.5, h], [d * 0.4, h], [d * 0.36, h - 0.07]], 18, x, 0, z), c).pool(circle(d * 0.4, 14, x, z), sunk ? under + 0.03 : h - 0.05);
        break;
      case "channel":
        if (q.r) {
          const w = q.t ?? 0.4;
          f.add(prism(ribbon(q.r, w + 0.24), -f.foot, Math.max(0.05, h - 0.02)), c);
          for (const s of [-1, 1]) f.add(prism(ribbon(ribbonSide(q.r, (s * (w + 0.12)) / 2), 0.12), 0, h + 0.05), darker(c, 0.95));
          f.pool(ribbon(q.r, w), Math.max(0.07, h));
        }
        break;
      case "wall":
        if (q.r) f.add(prism(ribbon(q.r, q.t ?? 0.25), -f.foot, h), c);
        break;
      case "ball":
        f.add(ball(d / 2, x, Math.max(d * 0.4, h), z, [1, 1, 1], 14), c);
        break;
      case "boulder":
        f.add(ball(d / 2, x, h * 0.35, z, [1, Math.max(0.5, h / d), 0.85], 7), c);
        break;
      case "jet":
        f.jet(x, z, 0.1, Math.max(0.4, h), h > 1.5 ? 0.05 : 0.03);
        break;
      case "spiral": {
        // like a snail shell: starts level with the ground in the west and climbs in three turns, against the clock, to the middle
        const n = 54, at = (i: number, r = 0): P2 => {
          const t = i / n, ang = Math.PI - t * Math.PI * 6 + f.yaw, w = (d / 2) * (1 - 0.84 * t) + r;
          return [x + Math.cos(ang) * w, z + Math.sin(ang) * w];
        };
        const half = (q.t ?? d * 0.13) / 2;
        for (let i = 0; i < n; i++) f.add(prism([at(i, half), at(i + 1, half), at(i + 1, -half), at(i, -half)], -f.foot, 0.12 + (h - 0.12) * ((i + 0.5) / n)), c);
        break;
      }
      case "statue":
        if (q.s === "spiky") {
          for (let i = 0; i < 15; i++) {
            const a = i * 2.4, up = 0.35 + ((i * 0.618) % 1) * 0.65;
            f.metal(limb([x + Math.cos(a) * 0.12, h * 0.55, z + Math.sin(a) * 0.12], [x + Math.cos(a) * 0.62 * (1.2 - up), h * (0.6 + 0.5 * up), z + Math.sin(a) * 0.62 * (1.2 - up)], 0.05, 0.006, 5), c);
          }
          f.metal(ball(0.3, x, h * 0.55, z, [1.5, 0.8, 0.8], 7), c).metal(cyl(0.05, 0.07, h * 0.5, 7, x, 0, z), c);
          break;
        }
        f.add(block(0.5, h * 0.4, 0.5, x, 0, z), darker(c, 0.92)).add(lathe([[0.2, 0], [0.24, h * 0.18], [0.13, h * 0.4], [0.17, h * 0.47], [0.05, h * 0.5]], 9, x, h * 0.4, z), c).add(ball(0.1, x, h * 0.95, z), c);
        break;
      case "post": {
        const to = q.to ?? [x + 0.5, z], l = Math.hypot(to[0] - x, to[1] - z) || 1, ux = (to[0] - x) / l, uz = (to[1] - z) / l, yaw = -Math.atan2(uz, ux);
        const thin = q.s === "metal_pipe" || q.s === "mast" || q.s === "cross", r = thin ? 0.05 : q.s === "column" ? 0.17 : (q.t ?? 0.34) / 2;
        // a bar across at height y, w to each side, towards the compass: 0 = east-west, 90 degrees = north-south
        const bar = (w: number, y: number, dir: number, t: number, hue: string) => {
          const a = dir + f.yaw, [dx, dz] = [Math.cos(a) * w, Math.sin(a) * w];
          f.metal(limb([x - dx, y, z - dz], [x + dx, y, z + dz], t), hue);
        };
        if (q.s === "obelisk") {
          f.add(cyl(r * 0.45, r * 1.2, h * 0.86, 8, x, 0, z), c).add(cyl(0.005, r * 0.45, h * 0.14, 8, x, h * 0.86, z), c);
          break;
        }
        if (q.s === "cross") bar(0.68, h * 0.78, Math.PI / 2, 0.07, "#b9b3a5");
        if (thin || q.s === "column") f.add(cyl(r * 0.85, r, h, 10, x, 0, z), c);
        else f.add(block(r * 2, h, r * 2, x, 0, z, yaw), c).add(block(r * 2 + 0.06, 0.07, r * 2 + 0.06, x, h, z, yaw), darker(c, 0.94));
        if (q.s === "column") f.add(ball(0.2, x, h + 0.12, z), c);
        if (q.s === "mast") {
          for (const [k, y] of [[1, 0.8], [0.6, 0.9]]) bar(k, h * y, 0, 0.03, "#c9533f");
          f.metal(hoop(0.42, 0.03, x, h * 0.62, z, 16), "#d9b23c");
        }
        if (q.to && !q.dry) { const y = Math.min(h - 0.08, 1.1), e = Math.min(l, 0.6); f.spout([x + ux * r, y, z + uz * r], [x + ux * (r + e), y, z + uz * (r + e)], 0.35); }
      }
    }
  }
}

const ribbonSide = (line: P2[], s: number): P2[] => ribbon(line, Math.abs(s) * 2).slice(...(s > 0 ? [0, line.length] : [line.length])) as P2[];

/** Jets out of the paving, over flush gratings. */
function floorJets(f: Fountain, j: FountainJson): void {
  const ring = j.ring ?? circle(1.5, 8), xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
  const [l, w] = [Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)], n = Math.max(3, Math.min(7, Math.round(l)));
  for (let i = 0; i < n; i++) {
    const x = -l / 2 + (l * (i + 0.5)) / n, z = w > 1.5 ? (i % 2 ? 0.25 : -0.25) * w : 0;
    f.metal(cyl(0.35, 0.35, 0.03, 14, x, 0.05, z), "#5a5f62").jet(x, z, 0.06, 0.7 + (i % 3) * 0.25, 0.035);
  }
}

let sectors: SectorGroup | null = null;
let waterMat: THREE.MeshStandardMaterial | null = null;

const layer: WorldLayer = {
  name: "fountains",
  async install({ sampler, chunkManager }) {
    if (tlmLayerDisabled("fountains")) return;
    const data = await loadTlmJson<{ fountains: FountainJson[] }>("fountains.json");
    if (!data?.fountains.length) return;
    const tlm = chunkManager.tlm;
    const sb = new SectorBuilder();
    const counts: Record<string, number> = {};
    for (const j of data.fountains) {
      const [x, z, yaw] = j.at, ring = j.ring ?? circle(0.3, 8);
      // Level on the drawn ground: a little over its middle, with walls that reach down to its lowest point
      const pts = [[x, z] as P2, ...rectToWorld(x, z, yaw, grown(ring, 0.1))], hs = pts.map(([px, pz]) => groundY(sampler, px, pz));
      const low = Math.min(...hs), high = Math.max(...hs), level = Math.max((low + high) / 2, high - (j.h ?? 0.4) * 0.6);
      // (on a terrace or landing of surveyed steps it stands on the stone, not under it)
      const terrace = Math.max(...pts.map(([px, pz]) => sampler.footY(px, pz, 0))), y = j.y ?? (terrace > high + 0.15 ? terrace : level);
      const f = new Fountain(x, y, z, yaw, ring, Math.max(0.15, y - low + 0.15));
      f.post = j.postAt ?? null;
      const model = j.model ? MODELS[j.model] : undefined;
      let solid = j.h ?? 0.9;
      if (model) {
        model(f);
        solid = MODEL_SOLID[j.model!] ?? solid;
      } else if (j.parts) {
        traced(f, j.parts);
        solid = 0;
        for (const q of j.parts) {
          if (q.r && (q.k === "basin" || q.k === "block")) f.collide(tlm, q.r, q.h ?? 0.4);
          else if (q.r && q.k === "wall") f.collide(tlm, ribbon(q.r, q.t ?? 0.25), q.h ?? 0.4);
          else if (q.a && q.k !== "jet") f.collide(tlm, circle((q.k === "post" ? 0.34 : (q.d ?? 0.5)) / 2, 8, ...q.a), q.h ?? 0.4);
        }
      } else if (j.kind === "tap" || !j.ring) tap(f, j);
      else if (j.kind === "floor_jets") {
        floorJets(f, j);
        solid = 0;
      } else if (j.kind === "water_jet") {
        f.jet(0, 0, 0, 5, 0.09);
        solid = 0;
      } else plain(f, j);
      f.build(sb);
      if (solid > 0) f.collide(tlm, ring, solid);
      if (j.postAt && Math.hypot(...j.postAt) > j.r * 0.9) f.collide(tlm, circle(0.2, 8, ...j.postAt), 1);
      counts[j.model ?? j.kind] = (counts[j.model ?? j.kind] ?? 0) + 1;
    }
    tlm.notifyGroundChanged();
    waterMat = makeWaterMaterial();
    const metal = propMaterial(), spray = propMaterial();
    metal.metalness = 0.45;
    metal.roughness = 0.42;
    spray.transparent = true;
    spray.opacity = 0.62;
    spray.depthWrite = false;
    spray.roughness = 0.2;
    const tris = sb.triangleCount;
    sectors = sb.build("fountains", {
      props: { mat: propMaterial(), castShadow: true, viewDist: 420 },
      metal: { mat: metal, castShadow: true, viewDist: 420 },
      water: { mat: waterMat, viewDist: 420 },
      spray: { mat: spray, viewDist: 700 },
    });
    sectors.update();
    console.info(`[fountains] ${data.fountains.length}: ${JSON.stringify(counts)}; ${tris} tris in ${sectors.meshCount} cell meshes`);
    return sectors.group;
  },
  update(elapsed) {
    sectors?.update();
    if (waterMat) rippleWater(waterMat, elapsed);
  },
};

export default layer;
