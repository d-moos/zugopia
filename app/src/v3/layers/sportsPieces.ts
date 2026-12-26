/**
 * Single objects on sports grounds: ramps of a skate park, minigolf lanes, table tennis tables, the shot put
 * ring ... Each is built to its real size, its length along +x (ramps rise towards +x, a goal's back is at +x).
 * Used by tlmSports.layer.ts.
 */
import * as THREE from "three";
import { boxAt, makeProto, type Proto } from "./tlmShared";

type Part = [THREE.BufferGeometry, THREE.ColorRepresentation];
const SMOOTH = "#b7babb", PLATE = "#a4a8aa", STEEL = "#6d7277", COPING = "#dfb03a";

/** Side view extruded across the width. */
function profile(pts: [number, number][], w: number): THREE.BufferGeometry {
  return new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y))), { depth: w, bevelEnabled: false }).translate(0, 0, -w / 2);
}

function quarter(l: number, h: number, w: number, deck: number): Part[] {
  const run = l - deck, pts: [number, number][] = [[-l / 2, -0.3], [-l / 2, 0.03]];
  for (let i = 1; i <= 7; i++) pts.push([-l / 2 + run * Math.sin((i / 7) * (Math.PI / 2)), Math.max(0.035, h * (1 - Math.cos((i / 7) * (Math.PI / 2))))]);
  pts.push([l / 2, h], [l / 2, -0.3]);
  return [[profile(pts, w), SMOOTH], [boxAt(0.09, 0.07, w, -l / 2 + run, h - 0.02), COPING]];
}

const turned = (parts: Part[], yaw: number, x = 0, z = 0): Part[] => parts.map(([g, c]) => [g.rotateY(yaw).translate(x, 0, z), c]);

export function piece(kind: string, l: number, w: number, h?: number): Proto | null {
  switch (kind) {
    case "quarter_pipe":
      return makeProto(quarter(l, h ?? 1.3, w, Math.min(1.1, l * 0.35)));
    case "half_pipe": {
      const q = Math.min(3, l * 0.36), k = h ?? 1.6;
      return makeProto([...turned(quarter(q, k, w, q * 0.3), 0, l / 2 - q / 2), ...turned(quarter(q, k, w, q * 0.3), Math.PI, -l / 2 + q / 2), [boxAt(l, 0.34, w, 0, -0.3), SMOOTH]]);
    }
    case "bowl": {
      const q = Math.min(2.4, l * 0.3, w * 0.3), k = h ?? 1.3;
      return makeProto([...turned(quarter(q, k, w, q * 0.35), 0, l / 2 - q / 2), ...turned(quarter(q, k, l, q * 0.35), Math.PI / 2, 0, -w / 2 + q / 2),
        ...turned(quarter(q, k, l, q * 0.35), -Math.PI / 2, 0, w / 2 - q / 2), [boxAt(l, 0.34, w, 0, -0.3), SMOOTH]]);
    }
    case "bank":
      return makeProto([[profile([[-l / 2, -0.3], [-l / 2, 0.02], [l / 2, h ?? 0.9], [l / 2, -0.3]], w), SMOOTH]]);
    case "funbox": {
      const k = h ?? 0.7, s = Math.min(l * 0.34, k * 3.2);
      return makeProto([[profile([[-l / 2, -0.3], [-l / 2, 0.02], [-l / 2 + s, k], [l / 2 - s, k], [l / 2, 0.02], [l / 2, -0.3]], w), SMOOTH],
        [boxAt(l - 2 * s, 0.04, w * 0.96, 0, k - 0.01), PLATE]]);
    }
    case "pyramid": {
      const k = h ?? 0.7, top = 0.38, g = new THREE.CylinderGeometry(top * Math.SQRT1_2, Math.SQRT1_2, k + 0.3, 4).rotateY(Math.PI / 4).toNonIndexed();
      g.scale(l, 1, w).translate(0, (k + 0.3) / 2 - 0.3, 0).computeVertexNormals();
      return makeProto([[g, SMOOTH]]);
    }
    case "ledge":
      return makeProto([[boxAt(l, (h ?? 0.45) + 0.3, w, 0, -0.3), "#cfd0ce"], [boxAt(l, 0.06, 0.07, 0, (h ?? 0.45) - 0.03, w / 2), STEEL]]);
    case "platform":
      return makeProto([[boxAt(l, (h ?? 0.9) + 0.3, w, 0, -0.3), PLATE]]);
    case "rail": {
      const k = h ?? 0.45, n = Math.max(2, Math.round(l / 2) + 1);
      return makeProto([[boxAt(l, 0.06, 0.06, 0, k), "#d9574b"], ...Array.from({ length: n }, (_, i): Part => [boxAt(0.05, k + 0.2, 0.05, -l / 2 + 0.15 + (i * (l - 0.3)) / (n - 1), -0.2), "#d9574b"])]);
    }
    case "minigolf_lane": {
      const r = Math.min(1.2, w * 0.96), flat = l - r;
      return makeProto([
        [boxAt(flat, 0.62, w, -r / 2, -0.5), "#a8452f"], [new THREE.CylinderGeometry(r, r, 0.62, 14).translate(l / 2 - r, -0.19, 0), "#a8452f"],
        [boxAt(flat, 0.7, 0.07, -r / 2, -0.5, -w / 2), "#dfe0dc"], [boxAt(flat, 0.7, 0.07, -r / 2, -0.5, w / 2), "#dfe0dc"],
        [boxAt(0.36, 0.3, Math.min(0.5, w * 0.45), l * 0.08, 0.1), "#3a6ea8"], [boxAt(0.03, 0.95, 0.03, l / 2 - r, 0.1), "#eceae3"], [boxAt(0.28, 0.18, 0.02, l / 2 - r + 0.15, 0.86), "#efc94f"],
      ]);
    }
    case "throwing_ring":
      return makeProto([[new THREE.RingGeometry(l / 2 - 0.1, l / 2, 28).rotateX(-Math.PI / 2).translate(0, 0.02, 0), "#f0efe9"], ...[-1, 1].map((s): Part => [boxAt(0.1, 0.01, 0.7, 0, 0.015, s * (l / 2 + 0.35)), "#f0efe9"])]);
    case "throwing_circle":
      return makeProto([[new THREE.CylinderGeometry(l / 2 + 0.12, l / 2 + 0.12, 0.3, 24).translate(0, -0.05, 0), "#f0efe9"], [new THREE.CylinderGeometry(l / 2, l / 2, 0.3, 24).translate(0, -0.035, 0), "#b9bab6"],
        [boxAt(0.12, 0.12, 1.15, l / 2 + 0.06, 0.1), "#f0efe9"]]);
    case "throwing_cage": {
      const parts: Part[] = [[new THREE.CylinderGeometry(1.25, 1.25, 0.3, 20).translate(0, -0.05, 0), "#b9bab6"]], k = h ?? 4.5, pts: [number, number][] = [];
      for (let i = 0; i <= 6; i++) { const a = Math.PI / 2 + (i / 6) * Math.PI; pts.push([Math.cos(a) * l * 0.5, Math.sin(a) * w * 0.5]); }
      pts.unshift([l * 0.45, w * 0.42]);
      pts.push([l * 0.45, -w * 0.42]);
      pts.forEach(([x, z], i) => {
        parts.push([boxAt(0.1, k, 0.1, x, 0, z), "#4d8f84"]);
        if (!i) return;
        const [px, pz] = pts[i - 1], d = Math.hypot(x - px, z - pz), yaw = -Math.atan2(z - pz, x - px);
        for (let y = 0.2; y < k; y += 0.55) parts.push([boxAt(d, 0.03, 0.03, 0, y).rotateY(yaw).translate((x + px) / 2, 0, (z + pz) / 2), "#6fb0a4"]);
      });
      return makeProto(parts);
    }
    case "workout_bars": {
      const parts: Part[] = [], c = "#4e9a52", n = Math.max(1, Math.round(l / 2.4));
      for (let i = 0; i <= n; i++) for (const s of [-1, 1]) parts.push([boxAt(0.1, i % 2 ? 2.1 : 2.6, 0.1, -l / 2 + (i * l) / n, 0, (s * w) / 2), c]);
      for (const s of [-1, 1]) parts.push([boxAt(l, 0.06, 0.06, 0, 2.05, (s * w) / 2), c]);
      for (let i = 0; i <= n * 3; i++) parts.push([boxAt(0.045, 0.045, w, -l / 2 + (i * l) / (n * 3), 2.05), c]);
      return makeProto(parts);
    }
    case "table_tennis":
      return makeProto([[boxAt(2.74, 0.07, 1.52, 0, 0.72), "#4b8a78"], [boxAt(2.76, 0.012, 0.04, 0, 0.79), "#f0efe9"], [boxAt(0.03, 0.16, 1.7, 0, 0.79), "#8d9194"],
        [boxAt(0.25, 0.95, 1.1, -0.8, -0.2), "#b7b5ac"], [boxAt(0.25, 0.95, 1.1, 0.8, -0.2), "#b7b5ac"]]);
    case "small_goal": {
      const k = h ?? (w > 2.2 ? 2 : 1.1), d = Math.max(0.5, l), f = "#f4f4f2";
      return makeProto([[boxAt(0.08, k, 0.08, -d / 2, 0, -w / 2), f], [boxAt(0.08, k, 0.08, -d / 2, 0, w / 2), f], [boxAt(0.08, 0.08, w + 0.08, -d / 2, k - 0.08), f],
        [boxAt(d, 0.05, 0.05, 0, 0, -w / 2), "#dcdcdc"], [boxAt(d, 0.05, 0.05, 0, 0, w / 2), "#dcdcdc"], [boxAt(0.03, k * 0.8, w, d / 2, 0), "#e9ece9"]]);
    }
  }
  return null;
}
/** Things the player cannot walk through; the others are low or flat. */
export const HIGH = new Set(["quarter_pipe", "half_pipe", "bowl", "platform", "workout_bars", "table_tennis", "throwing_cage"]);
export const FLAT = new Set(["throwing_circle", "throwing_ring", "throwing_cage"]);
