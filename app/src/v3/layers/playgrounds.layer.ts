/**
 * Playgrounds with the things that really stand on each: its sand, woodchip or rubber areas and every tower,
 * slide, swing and climbing net seen in the photos, at its place and in its size.
 * Asset: tlm/playgrounds.json from data_pipeline/tlm_layers/bake_playgrounds.py (verdicts: spot_reviews.json).
 */
import * as THREE from "three";
import type { WorldLayer } from "./index";
import {
  SectorBuilder, SectorGroup, boxAt, decalMaterial, gableAt, groundY, loadTlmJson, makeProto, paintArea, propMaterial, rectToWorld, tlmLayerDisabled, type Proto,
} from "./tlmShared";
import { block, cyl, hoop, limb, type P3 } from "./fountainKit";

interface PlaygroundJson {
  id: string;
  at: [number, number];
  /** [ring in metres from `at` (x, z), surface] */
  areas: [[number, number][], string][];
  /** [kind, x, z (from `at`), length, width, yaw, colour] */
  pieces: [string, number, number, number, number, number, string][];
  /** winding slides: [line from the top down, colour] */
  chutes?: [[number, number][], string][];
}
type Part = [THREE.BufferGeometry, THREE.ColorRepresentation];

const GROUND: Record<string, string> = {
  sand: "#d9c38b", woodchips: "#94704a", gravel: "#aaa79c", rubber_red: "#a14a38", rubber_green: "#4d9150", rubber_blue: "#3c6fae", rubber_grey: "#7c7f82", paving: "#b3b2aa",
};
const COLOUR: Record<string, string> = {
  wood: "#a9774a", red: "#cf3f36", blue: "#3a72bd", green: "#4a9a4c", yellow: "#e8bd3c", orange: "#e5832f", grey: "#9a9da0", steel: "#b3babf", white: "#e9e8e2", mixed: "#d8524a",
};
const POST = "#8a5f3a", STEEL = "#aeb5ba", ROPE = "#c4443a";

const legs = (l: number, w: number, h: number, c: string, t = 0.1): Part[] =>
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]): Part => [boxAt(t, h, t, (a * (l - t)) / 2, -0.1, (b * (w - t)) / 2), c]);

/** A-frame at both ends and a bar between them, along x. */
function swingFrame(l: number, w: number, h: number, c: string): Part[] {
  const out: Part[] = [[limb([-l / 2, h, 0], [l / 2, h, 0], 0.06), c]];
  for (const x of [-l / 2, l / 2]) for (const s of [-1, 1]) out.push([limb([x, h, 0], [x + Math.sign(x) * 0.12, -0.05, (s * w) / 2], 0.055), c]);
  return out;
}

/** Tower with a roof at the back, the slide running out along +x. */
function tower(l: number, w: number, c: string, roof: string): Part[] {
  const s = Math.min(Math.max(1.3, l * 0.38), 2.2), d = Math.min(s, Math.max(1.2, w)), x = -l / 2 + s / 2, deck = 1.35, run = Math.max(1.4, l - s);
  const slide: P3[] = [[x + s / 2, deck + 0.05, 0], [x + s / 2 + run * 0.45, deck * 0.5, 0], [x + s / 2 + run * 0.85, 0.24, 0], [x + s / 2 + run, 0.2, 0]];
  const out: Part[] = [...legs(s, d, 2.5, c, 0.13).map(([g, k]): Part => [g.translate(x, 0, 0), k]), [boxAt(s, 0.1, d, x, deck - 0.1), "#c79a66"], [gableAt(s + 0.4, d + 0.4, 0.75, 2.4, x, 0), roof]];
  for (const z of [-1, 1]) out.push([boxAt(s, 0.55, 0.05, x, deck, (z * d) / 2), c]);
  for (let i = 0; i < slide.length - 1; i++) {
    const [a, b] = [slide[i], slide[i + 1]], len = Math.hypot(b[0] - a[0], b[1] - a[1]), tilt = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const put = (g: THREE.BufferGeometry) => g.rotateZ(tilt).translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0);
    out.push([put(new THREE.BoxGeometry(len + 0.04, 0.05, 0.5)), STEEL]);
    for (const z of [-1, 1]) out.push([put(new THREE.BoxGeometry(len + 0.04, 0.18, 0.05).translate(0, 0.07, z * 0.26)), STEEL]);
  }
  out.push([limb([x - s / 2 - 0.45, 0, 0.25], [x - s / 2, deck, 0.25], 0.04), c], [limb([x - s / 2 - 0.45, 0, -0.25], [x - s / 2, deck, -0.25], 0.04), c]);
  for (let i = 1; i < 5; i++) out.push([boxAt(0.05, 0.05, 0.5, x - s / 2 - 0.45 + 0.09 * i, (deck * i) / 5), c]);
  return out;
}

function build(kind: string, l: number, w: number, colour: string): [Proto, number] | null {
  const c = COLOUR[colour] ?? COLOUR.wood, frame = colour === "wood" ? POST : c;
  switch (kind) {
    case "tower_with_slide": return [makeProto(tower(l, w, frame, colour === "wood" ? "#b8463c" : COLOUR.yellow)), 1];
    case "castle": {
      const t = Math.min(2, l * 0.35, w * 0.6), out: Part[] = [];
      for (const [a, b] of [[-1, -1], [1, 1], ...(w > 3 ? [[-1, 1], [1, -1]] : [])]) {
        const x = (a * (l - t)) / 2, z = (b * (w - t)) / 2;
        out.push([block(t, 2.5, t, x, -0.1, z), frame], [new THREE.ConeGeometry(t * 0.78, 1.1, 4).rotateY(Math.PI / 4).translate(x, 2.95, z), "#b8463c"]);
      }
      out.push([block(l - t, 1.35, 0.2, 0, -0.1, -(w - t) / 2), c], [block(l - t, 1.35, 0.2, 0, -0.1, (w - t) / 2), c], [block(l * 0.5, 0.12, w * 0.6, 0, 1.2, 0), "#c79a66"]);
      return [makeProto(out), 1];
    }
    case "ship":
      return [makeProto([[boxAt(l * 0.8, 1, w * 0.8, -l * 0.08, -0.1), frame], [new THREE.CylinderGeometry(w * 0.4, w * 0.2, 1, 3).translate(l * 0.36, 0.4, 0), frame], [boxAt(l * 0.3, 0.7, w * 0.7, -l * 0.3, 0.9), c],
        [limb([0, 0.9, 0], [0, 4.2, 0], 0.07), POST], [boxAt(0.05, 0.6, 0.9, 0, 3.5, 0.45), "#e9e8e2"]]), 1];
    case "slide": {
      const h = Math.min(2, Math.max(1.1, l * 0.36));
      return [makeProto([[new THREE.BoxGeometry(Math.hypot(l * 0.8, h), 0.06, 0.5).rotateZ(-Math.atan2(h, l * 0.8)).translate(l * 0.1, h / 2 + 0.1, 0), STEEL], ...[-1, 1].map((s): Part => [new THREE.BoxGeometry(Math.hypot(l * 0.8, h), 0.2, 0.05).rotateZ(-Math.atan2(h, l * 0.8)).translate(l * 0.1, h / 2 + 0.17, s * 0.26), c]),
        [limb([-l / 2, 0, 0.2], [-l * 0.3, h, 0.2], 0.04), c], [limb([-l / 2, 0, -0.2], [-l * 0.3, h, -0.2], 0.04), c]]), 0];
    }
    case "swing": {
      const n = Math.max(1, Math.min(4, Math.round(l / 1.7))), out = swingFrame(Math.max(1.8, l), Math.max(1.4, w), 2.3, frame);
      for (let i = 0; i < n; i++) {
        const x = -l / 2 + ((i + 0.5) * l) / n;
        out.push([boxAt(0.5, 0.05, 0.2, x, 0.5), "#33373b"]);
        for (const s of [-0.22, 0.22]) out.push([boxAt(0.02, 1.76, 0.02, x + s, 0.52), "#70767a"]);
      }
      return [makeProto(out), 1];
    }
    case "nest_swing": {
      const out = swingFrame(Math.max(2.4, l), Math.max(1.6, w), 2.4, frame);
      out.push([hoop(0.55, 0.05, 0, 0.6, 0), "#2f3438"], [cyl(0.5, 0.5, 0.03, 12, 0, 0.58, 0), "#5b6166"]);
      for (const [a, b] of [[-0.5, 0], [0.5, 0], [0, 0.5], [0, -0.5]]) out.push([limb([a, 0.62, b], [a * 0.5, 2.38, 0], 0.012, 0.012, 4), "#70767a"]);
      return [makeProto(out), 1];
    }
    case "net_pyramid": {
      const h = Math.min(5, Math.max(2.4, l * 0.62)), out: Part[] = [[limb([0, 0, 0], [0, h, 0], 0.07), STEEL]];
      for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; out.push([limb([(Math.cos(a) * l) / 2, 0, (Math.sin(a) * w) / 2], [0, h, 0], 0.025, 0.025, 4), ROPE]); }
      for (const t of [0.15, 0.32, 0.5, 0.68, 0.84]) for (let i = 0; i < 6; i++) {
        const p = (k: number): P3 => { const a = (k / 6) * Math.PI * 2; return [((Math.cos(a) * l) / 2) * (1 - t), h * t, ((Math.sin(a) * w) / 2) * (1 - t)]; };
        out.push([limb(p(i), p(i + 1), 0.02, 0.02, 4), ROPE]);
      }
      return [makeProto(out), 1];
    }
    case "climbing_frame": {
      const h = 2.1, out = legs(l, w, h, frame), nx = Math.max(1, Math.round(l / 1.1)), nz = Math.max(1, Math.round(w / 1.1));
      for (const y of [0.7, 1.4, h - 0.08]) {
        for (let i = 0; i <= nz; i++) out.push([boxAt(l, 0.05, 0.05, 0, y, -w / 2 + (i * w) / nz), i % 2 ? ROPE : frame]);
        for (let i = 0; i <= nx; i++) out.push([boxAt(0.05, 0.05, w, -l / 2 + (i * l) / nx, y), i % 2 ? ROPE : frame]);
      }
      return [makeProto(out), 1];
    }
    case "monkey_bars": {
      const out = legs(l, w, 2.2, frame), n = Math.max(3, Math.round(l / 0.4));
      for (const s of [-1, 1]) out.push([boxAt(l, 0.07, 0.07, 0, 2.1, (s * (w - 0.1)) / 2), frame]);
      for (let i = 1; i < n; i++) out.push([boxAt(0.04, 0.04, w, -l / 2 + (i * l) / n, 2.1), STEEL]);
      return [makeProto(out), 1];
    }
    case "play_house":
      return [makeProto([[boxAt(l * 0.86, 1.25, w * 0.86, 0, -0.05), frame], [gableAt(l, w, Math.min(0.8, w * 0.5), 1.18), colour === "red" ? "#8f3b32" : "#b8463c"], [boxAt(0.04, 0.9, 0.5, l * 0.43, 0), "#4b3524"], [boxAt(0.4, 0.35, 0.04, 0, 0.6, w * 0.43), "#4b3524"]]), 1];
    case "seesaw":
      return [makeProto([[new THREE.BoxGeometry(l, 0.1, 0.24).rotateZ(0.13).translate(0, 0.52, 0), c], [cyl(0.12, 0.2, 0.5, 8), "#6a6f73"], ...[-1, 1].map((s): Part => [boxAt(0.05, 0.28, 0.4, s * l * 0.4, 0.52 + s * l * 0.4 * 0.13), "#33373b"])]), 0];
    case "spring_rider":
      return [makeProto([[cyl(0.13, 0.13, 0.4, 8), "#50565a"], [boxAt(0.85, 0.32, 0.22, 0, 0.4), c], [boxAt(0.24, 0.35, 0.18, 0.34, 0.66), c], [boxAt(0.05, 0.05, 0.5, 0.2, 0.82), "#33373b"]]), 0];
    case "carousel":
      return [makeProto([[cyl(Math.max(0.6, l / 2), Math.max(0.6, l / 2), 0.12, 16, 0, 0.12), c], [cyl(0.06, 0.06, 0.85, 8), STEEL], [hoop(Math.max(0.35, l * 0.28), 0.03, 0, 0.9, 0), STEEL]]), 0];
    case "sandpit_with_rim": {
      const t = 0.24, out: Part[] = [[boxAt(l - t, 0.16, w - t, 0, -0.06), GROUND.sand]];
      for (const s of [-1, 1]) out.push([boxAt(l, 0.42, t, 0, -0.1, (s * (w - t)) / 2), frame], [boxAt(t, 0.42, w, (s * (l - t)) / 2, -0.1), frame]);
      out.push([new THREE.ConeGeometry(0.4, 0.3, 8).translate(l * 0.15, 0.2, -w * 0.12), "#e3cf9a"], [cyl(0.12, 0.09, 0.2, 8, -l * 0.18, 0.1, w * 0.1), COLOUR.red]);
      return [makeProto(out), -1];
    }
    case "balance_beam": {
      const n = Math.max(2, Math.round(l / 1.8) + 1);
      return [makeProto([[boxAt(l, 0.14, 0.2, 0, 0.32), "#b98a58"], ...Array.from({ length: n }, (_, i): Part => [cyl(0.09, 0.1, 0.42, 7, -l / 2 + 0.15 + (i * (l - 0.3)) / (n - 1), -0.08), POST])]), 0];
    }
    case "water_play":
      return [makeProto([[boxAt(l * 0.9, 0.16, w * 0.4, 0, 0.42), "#b98a58"], [boxAt(l * 0.86, 0.05, w * 0.28, 0, 0.55), "#6fc3d3"], ...[-1, 1].map((s): Part => [boxAt(0.12, 0.5, 0.12, s * l * 0.36, -0.05), POST]),
        [cyl(0.07, 0.09, 1.05, 8, -l * 0.42, 0), "#3f6f8f"], [limb([-l * 0.42, 1.0, 0], [-l * 0.42 - 0.4, 1.2, 0], 0.03), "#3f6f8f"]]), 0];
    case "trampoline":
      return [makeProto([[boxAt(l, 0.09, w, 0, 0), "#5a5f63"], [boxAt(l * 0.78, 0.03, w * 0.78, 0, 0.09), "#26292c"]]), -1];
    case "boulder":
      return [makeProto([[new THREE.IcosahedronGeometry(1, 0).scale(l / 2, Math.min(1.1, Math.max(l, w) * 0.42), w / 2).translate(0, 0.25, 0), "#a3a29b"]]), 0];
    case "sun_sail":
      return [makeProto([...legs(l, w, 2.7, STEEL, 0.09), [boxAt(l, 0.04, w, 0, 2.7), colour === "mixed" ? COLOUR.yellow : c]]), -1];
    case "table_tennis":
      return [makeProto([[boxAt(2.74, 0.07, 1.52, 0, 0.72), "#4b8a78"], [boxAt(0.03, 0.16, 1.7, 0, 0.79), "#8d9194"], [boxAt(0.25, 0.95, 1.1, -0.8, -0.2), "#b7b5ac"], [boxAt(0.25, 0.95, 1.1, 0.8, -0.2), "#b7b5ac"]]), 1];
    case "roofed_tower":
      return [makeProto([...legs(l, w, 2.7, frame, 0.14), [boxAt(l, 0.1, w, 0, 1.3), "#c79a66"], [boxAt(l, 0.5, 0.05, 0, 1.4, w / 2), frame], [boxAt(l, 0.5, 0.05, 0, 1.4, -w / 2), frame],
        [new THREE.ConeGeometry(Math.max(l, w) * 0.78, 1.2, 4).rotateY(Math.PI / 4).scale(1, 1, w / l).translate(0, 3.2, 0), "#8a4a38"]]), 1];
    case "covered_walk":
      return [makeProto([...legs(l, w, 2.2, frame, 0.12), [boxAt(l, 0.1, w, 0, 1.0), "#c79a66"], [boxAt(l, 0.45, 0.05, 0, 1.1, w / 2), c], [boxAt(l, 0.45, 0.05, 0, 1.1, -w / 2), c], [gableAt(l, w + 0.4, 0.6, 2.15), "#8a4a38"]]), 1];
    case "rope_carousel": {
      const h = 3.4, out: Part[] = [[limb([0, 0, 0], [0, h, 0], 0.07), STEEL], [hoop(l / 2, 0.05, 0, 0.45, 0, 18), "#3a3f43"], [hoop(l * 0.32, 0.03, 0, 1.4, 0, 14), ROPE]];
      for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; out.push([limb([(Math.cos(a) * l) / 2, 0.45, (Math.sin(a) * l) / 2], [0, h - 0.1, 0], 0.018, 0.018, 4), ROPE]); }
      return [makeProto(out), 0];
    }
    case "post_row": {
      // upright posts, tall at the back and lower towards +x
      const n = Math.max(3, Math.round(l / 0.55));
      return [makeProto(Array.from({ length: n }, (_, i): Part => [cyl(0.11, 0.12, 1.9 - (1.45 * i) / (n - 1), 8, -l / 2 + (i * l) / (n - 1), -0.05, 0), frame])), 0];
    }
    case "wave_ramp": {
      const pts = [new THREE.Vector2(-l / 2, -0.1), ...Array.from({ length: 25 }, (_, i) => new THREE.Vector2(-l / 2 + (l * i) / 24, 0.45 + 0.35 * Math.sin((i / 24) * Math.PI * 5 - Math.PI / 2))), new THREE.Vector2(l / 2, -0.1)];
      return [makeProto([[new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: w, bevelEnabled: false }).translate(0, 0, -w / 2), "#b98a58"]]), 0];
    }
    case "rope_course": {
      const n = Math.max(3, Math.round(l / 2.3)), out: Part[] = [];
      for (let i = 0; i < n; i++) out.push([cyl(0.1, 0.12, 2.3, 8, -l / 2 + (i * l) / (n - 1), -0.05, (i % 2 ? 0.35 : -0.35) * w), POST]);
      for (let i = 1; i < n; i++) {
        const a: P3 = [-l / 2 + ((i - 1) * l) / (n - 1), 0, ((i - 1) % 2 ? 0.35 : -0.35) * w], b: P3 = [-l / 2 + (i * l) / (n - 1), 0, (i % 2 ? 0.35 : -0.35) * w];
        for (const y of [0.45, 1.6]) out.push([limb([a[0], y, a[2]], [b[0], y, b[2]], y < 1 ? 0.07 : 0.025), y < 1 ? "#b98a58" : ROPE]);
        for (const t of [0.3, 0.6]) out.push([limb([a[0] + (b[0] - a[0]) * t, 0.45, a[2] + (b[2] - a[2]) * t], [a[0] + (b[0] - a[0]) * t, 1.6, a[2] + (b[2] - a[2]) * t], 0.018, 0.018, 4), ROPE]);
      }
      return [makeProto(out), 0];
    }
    case "hoop":
      return [makeProto([[boxAt(0.14, 3.2, 0.14, -0.7), STEEL], [boxAt(0.7, 0.1, 0.1, -0.35, 3.05), STEEL], [boxAt(0.05, 0.95, 1.5, 0, 2.75), "#eceae4"], [hoop(0.23, 0.025, 0.27, 2.95, 0), "#e5832f"]]), -1];
    case "small_goal":
      return [makeProto([[boxAt(0.08, 1.4, 0.08, 0, 0, -w / 2), "#eceae4"], [boxAt(0.08, 1.4, 0.08, 0, 0, w / 2), "#eceae4"], [boxAt(0.08, 0.08, w, 0, 1.36), "#eceae4"], [boxAt(0.03, 1.2, w, -0.6, 0), "#d9dcd9"]]), -1];
    case "unknown_piece":
      // small: something to sit or balance on
      if (Math.max(l, w) < 1.4) return [makeProto([[cyl(Math.max(l, w) * 0.42, Math.max(l, w) * 0.46, 0.45, 12, 0, -0.05), c]]), 0];
      // long and thin: a cable runway between two frames; else something to climb on
      if (l > 8) return [makeProto([...[-1, 1].flatMap((s): Part[] => [[limb([s * l * 0.5, 0, 0.8], [s * (l * 0.5 - 0.3), 2.9, 0], 0.08), frame], [limb([s * l * 0.5, 0, -0.8], [s * (l * 0.5 - 0.3), 2.9, 0], 0.08), frame]]),
        [boxAt(l - 0.6, 0.03, 0.03, 0, 2.85), "#6d7277"], [boxAt(0.03, 1.8, 0.03, l * 0.3, 1.0), "#6d7277"], [cyl(0.2, 0.2, 0.05, 10, l * 0.3, 0.95, 0), "#33373b"]]), -1];
      return [makeProto([...legs(l, w, 1.5, frame), [boxAt(l, 0.1, w, 0, 0.75), "#c79a66"], [boxAt(l, 0.06, 0.06, 0, 1.42, w / 2), frame], [boxAt(l, 0.06, 0.06, 0, 1.42, -w / 2), frame]]), 1];
  }
  return null;
}

let sectors: SectorGroup | null = null;

const layer: WorldLayer = {
  name: "playgrounds",
  async install({ sampler, chunkManager }) {
    if (tlmLayerDisabled("playgrounds")) return;
    const data = await loadTlmJson<{ playgrounds: PlaygroundJson[] }>("playgrounds.json");
    if (!data?.playgrounds.length) return;
    const tlm = chunkManager.tlm, sb = new SectorBuilder(), counts: Record<string, number> = {};
    for (const p of data.playgrounds) {
      const [x0, z0] = p.at;
      p.areas.forEach(([ring, surface], i) => {
        const world = ring.map(([x, z]): [number, number] => [x0 + x, z0 + z]);
        tlm.addGrassPolygon(world, 0.2);
        if (GROUND[surface]) paintArea(sb, "decal", sampler, world, [], 0.06 + 0.03 * Math.min(i, 3), new THREE.Color(GROUND[surface]));
      });
      for (const [line, colour] of p.chutes ?? []) {
        const n = line.length - 1, top = 2.2, c = COLOUR[colour] ?? COLOUR.blue;
        const at = (i: number): P3 => { const x = x0 + line[i][0], z = z0 + line[i][1]; return [x, groundY(sampler, x, z) + top - ((top - 0.3) * i) / n, z]; };
        const parts: Part[] = [];
        const o = at(0);
        for (let i = 0; i < n; i++) {
          const [a, b] = [at(i), at(i + 1)].map((q): P3 => [q[0] - o[0], q[1] - o[1], q[2] - o[2]]);
          parts.push([limb(a, b, 0.42, 0.42, 9), c]);
          if (i % 2) parts.push([limb([a[0], a[1], a[2]], [a[0], -top, a[2]], 0.06), STEEL]);
        }
        parts.push([boxAt(1.2, 0.1, 1.2, 0, -0.45), "#c79a66"], ...[[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([a, b]): Part => [boxAt(0.12, top + 0.9, 0.12, a, -top - 0.1, b), POST]));
        sb.addProto("props", makeProto(parts), ...o);
        tlm.addSolidCircle(o[0], o[2], 0.7);
      }
      for (const [kind, dx, dz, l, w, yaw, colour] of p.pieces) {
        const made = build(kind, l, w, colour);
        if (!made) continue;
        const [proto, solid] = made, x = x0 + dx, z = z0 + dz;
        counts[kind] = (counts[kind] ?? 0) + 1;
        const ys = rectToWorld(x, z, yaw, [[0, 0], [-l / 2, 0], [l / 2, 0], [0, -w / 2], [0, w / 2]]).map(([a, b]) => groundY(sampler, a, b));
        sb.addProto("props", proto, x, (Math.max(...ys) + ys[0]) / 2 + 0.06, z, yaw);
        tlm.addGrassObb(x, z, yaw, l / 2 + 0.2, w / 2 + 0.2);
        // (one can walk under a swing or a sail and through a sandpit)
        if (kind === "swing" || kind === "nest_swing") for (const s of [-1, 1]) tlm.addSolidObb(x, z, yaw, 0.15, w / 2, (s * l) / 2, 0);
        else if (solid >= 0) tlm.addSolidObb(x, z, yaw, l / 2, w / 2, 0, 0, { lowWall: solid === 0 });
      }
    }
    tlm.notifyGroundChanged();
    const tris = sb.triangleCount;
    sectors = sb.build("playgrounds", {
      decal: { mat: decalMaterial(), viewDist: 420 },
      props: { mat: propMaterial(), castShadow: true, viewDist: 420 },
    });
    sectors.update();
    console.info(`[playgrounds] ${data.playgrounds.length}: ${JSON.stringify(counts)}; ${tris} tris in ${sectors.meshCount} cell meshes`);
    return sectors.group;
  },
  update() {
    sectors?.update();
  },
};

export default layer;
