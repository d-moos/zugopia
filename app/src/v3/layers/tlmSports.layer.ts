/**
 * Sports grounds as they really are: the surface in its true colour, then every playing field on it with
 * its own lines, goals, nets and hoops, plus running tracks, skate parks, minigolf and riding arenas.
 * What each place is was checked against photos (data_pipeline/spot_reviews.json); a place nobody checked
 * gets a sport only where the data are certain, else a plain surface.
 * Asset: tlm/sports.json from data_pipeline/tlm_layers/tlm_sports.py. Fields: sportsKit.ts.
 */
import * as THREE from "three";
import type { WorldLayer } from "./index";
import type { GlobalTerrainSampler } from "../types";
import {
  SectorBuilder, SectorGroup, boxAt, decalMaterial, groundY, hash01, loadTlmJson, makeProto, paintArea, paintLine,
  propMaterial, rectToWorld, tlmLayerDisabled, type Proto,
} from "./tlmShared";
import { FLAT, HIGH, piece } from "./sportsPieces";
import { FIELDS, Field, LINE, PAINT, type FieldJson, type Pt } from "./sportsKit";

interface GroundJson {
  id: string;
  /** centre x, z and yaw: the frame of everything else here */
  at: [number, number, number];
  /** what it is made of; "lawn" = the meadow of the map, only mown */
  surf: string;
  col?: string;
  ring: Pt[];
  holes?: Pt[][];
  /** 0, 1, 2: lies on that many other grounds */
  lvl?: number;
  edge?: string;
  /** height, for a court on a flat roof */
  y?: number;
  /** patches of another colour */
  inner?: [Pt[], string][];
  fields?: FieldJson[];
  /** single objects: [kind, u, v, length, width, direction in degrees (0 = +u, 90 = +v), height] */
  pieces?: [string, number, number, number, number, number, number?][];
  /** pump track: middle line of the riding track, closed */
  path?: Pt[];
  pathWidth?: number;
  /** stands on it: "skatepark" | "pumptrack" | "minigolf" | "equestrian" | "boules" */
  kit?: string;
}
interface TrackJson {
  /** middle line of the inner edge, closed or open */
  pts: Pt[];
  width: number;
  lanes: number;
  col: string;
  line: string;
}
interface SportsJson {
  grounds: GroundJson[];
  tracks: TrackJson[];
}

// Each kind of paint has its own height, so that none ties with another where they overlap
const BASE_LIFT = 0.06;
const LEVEL = 0.03;
const INNER_LIFT = 0.035;
const LINE_LIFT = 0.07;
/** Patches and fields painted over each other: each a hair higher, so that they do not fight where they meet. */
const FIELD_STEP = 0.005;
const TRACK_LIFT = 0.19;
let sectors: SectorGroup | null = null;

const C = (c: string) => new THREE.Color(c);
/** Natural grass is mown in stripes of two greens, `STRIPE` metres wide. */
const MOWN = [C("#58ab50"), C("#4f9f48")];
const STRIPE = 6;

/** The part of a polygon between u = lo and u = hi. */
function band(ring: Pt[], lo: number, hi: number): Pt[] {
  let out = ring;
  for (const inside of [(u: number) => u - lo, (u: number) => hi - u]) {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const p = src[i], q = src[(i + 1) % src.length], a = inside(p[0]), b = inside(q[0]);
      if (a >= 0) out.push(p);
      if (a >= 0 !== b >= 0) out.push([p[0] + ((q[0] - p[0]) * a) / (a - b), p[1] + ((q[1] - p[1]) * a) / (a - b)]);
    }
  }
  return out;
}

function inRing(ring: Pt[], u: number, v: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ui, vi] = ring[i], [uj, vj] = ring[j];
    if (vi > v !== vj > v && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) inside = !inside;
  }
  return inside;
}

function offsetLine(pts: Pt[], o: number): Pt[] {
  const n = pts.length, closed = Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]) < 0.01;
  return pts.map((p, i) => {
    const a = pts[i > 0 ? i - 1 : closed ? n - 2 : 0], b = pts[i < n - 1 ? i + 1 : closed ? 1 : n - 1];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    return [p[0] - (dz / l) * o, p[1] + (dx / l) * o];
  });
}

/** Wedge with its high end at +x. */
function wedge(l: number, h: number, w: number): THREE.BufferGeometry {
  const s = new THREE.Shape([new THREE.Vector2(-l / 2, 0), new THREE.Vector2(l / 2, 0), new THREE.Vector2(l / 2, h)]);
  return new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false }).translate(0, 0, -w / 2);
}

function quarterPipe(l: number, h: number, w: number): THREE.BufferGeometry {
  const s = new THREE.Shape([new THREE.Vector2(-l / 2, 0)]);
  for (let i = 1; i <= 6; i++) s.lineTo(-l / 2 + l * 0.7 * Math.sin((i / 6) * (Math.PI / 2)), h * (1 - Math.cos((i / 6) * (Math.PI / 2))));
  s.lineTo(l / 2, h);
  s.lineTo(l / 2, 0);
  s.closePath();
  return new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false }).translate(0, 0, -w / 2);
}

const layer: WorldLayer = {
  name: "tlmSports",
  async install({ sampler: terrain, chunkManager }) {
    if (tlmLayerDisabled("sports")) return;
    const data = await loadTlmJson<SportsJson>("sports.json");
    if (!data?.grounds) return;
    const tlm = chunkManager.tlm;
    const sb = new SectorBuilder();
    const D = "decal", T = "decal-lines", P = "props";

    // ---------- things that stand on whole grounds ----------
    const rink = makeProto([[boxAt(1, 1.05, 0.12), "#f4f6f6"], [boxAt(1, 0.12, 0.14, 0, 0.02), "#f0c84a"], [boxAt(1, 0.06, 0.16, 0, 1.05), "#3a6fb8"]]);
    const rail = makeProto([[boxAt(1, 0.1, 0.06, 0, 0.55), "#f4f1ea"], [boxAt(1, 0.1, 0.06, 0, 1.05), "#f4f1ea"]]);
    const post = makeProto([[boxAt(0.12, 1.25, 0.12), "#e9e4d8"]]);
    const kerb = makeProto([[boxAt(1, 0.2, 0.12), "#9a7650"]]);
    const skate: [Proto, number, number][] = [
      [makeProto([[quarterPipe(2.6, 1.5, 5), "#b9bcbd"], [boxAt(0.1, 0.08, 5, 0.52, 1.5), "#e2b23c"]]), 1.3, 2.5],
      [makeProto([[wedge(2.4, 0.8, 2.6).translate(-1.9, 0, 0), "#c6c8c8"], [boxAt(1.5, 0.8, 2.6), "#b2b5b6"], [wedge(2.4, 0.8, 2.6).rotateY(Math.PI).translate(1.9, 0, 0), "#c6c8c8"]]), 3, 1.3],
      [makeProto([[boxAt(3.6, 0.45, 0.7), "#d3d4d2"], [boxAt(3.6, 0.06, 0.08, 0, 0.45, 0.32), "#6d7176"]]), 1.8, 0.35],
      [makeProto([[boxAt(3.4, 0.06, 0.06, 0, 0.5), "#e2574c"], [boxAt(0.06, 0.5, 0.06, -1.4), "#e2574c"], [boxAt(0.06, 0.5, 0.06, 1.4), "#e2574c"]]), 1.7, 0.1],
    ];
    const lane = makeProto([
      [boxAt(6.2, 0.1, 1.15), "#c9584a"], [boxAt(6.2, 0.16, 0.08, 0, 0, -0.6), "#ecebe6"], [boxAt(6.2, 0.16, 0.08, 0, 0, 0.6), "#ecebe6"],
      [boxAt(0.5, 0.35, 0.5, 0.6), "#3f78c2"], [new THREE.CylinderGeometry(0.65, 0.65, 0.12, 12).translate(3.1, 0.06, 0), "#c9584a"],
      [boxAt(0.03, 0.9, 0.03, 3.1), "#f0efe9"], [boxAt(0.3, 0.2, 0.02, 3.25, 0.7), "#f3cf4a"],
    ]);
    const hump = makeProto([[new THREE.SphereGeometry(1, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1.5, 0.6, 1.3), "#6c6f73"]]);

    /** A row of pieces, each stretched to its share of the edge, all round a ring; `gap` leaves an entrance on the longest side. */
    const enclose = (sampler: GlobalTerrainSampler, ring: Pt[], proto: Proto, step: number, gap: number, low: boolean, posts?: Proto) => {
      let longest = 0;
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length], r = ring[longest], s = ring[(longest + 1) % ring.length];
        if (Math.hypot(q[0] - p[0], q[1] - p[1]) > Math.hypot(s[0] - r[0], s[1] - r[1])) longest = i;
      });
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (l < 0.05) return;
        const at = (t: number): Pt => [p[0] + ((q[0] - p[0]) * t) / l, p[1] + ((q[1] - p[1]) * t) / l];
        const spans = i === longest && gap > 0 && l > gap * 3 ? [[0, l * 0.25], [l * 0.25 + gap, l]] : [[0, l]];
        const yaw = Math.atan2(-(q[1] - p[1]), q[0] - p[0]);
        for (const [a, b] of spans) {
          const n = Math.max(1, Math.round((b - a) / step)), w = (b - a) / n;
          for (let k = 0; k < n; k++) {
            const [x, z] = at(a + (k + 0.5) * w), y0 = groundY(sampler, ...at(a + k * w)), y1 = groundY(sampler, ...at(a + (k + 1) * w));
            sb.addProto(P, proto, x, Math.min(y0, y1) - 0.02, z, yaw, [w + 0.04, 1, 1]);
            if (posts) sb.addProto(P, posts, ...((g: Pt) => [g[0], groundY(sampler, g[0], g[1]) - 0.05, g[1]] as const)(at(a + k * w)), yaw);
          }
          tlm.addSolidSegment(...at(a), ...at(b), 0.1, { lowWall: low });
        }
      });
    };

    const counts: Record<string, number> = {};
    for (const g of data.grounds) {
      // (a court on a roof lies level at that height, everything else on the drawn ground)
      const sampler = g.y === undefined ? terrain : ({ sampleRenderedMesh: () => g.y } as unknown as GlobalTerrainSampler);
      const world = (pts: Pt[]) => rectToWorld(g.at[0], g.at[1], g.at[2], pts);
      const ring = world(g.ring);
      const base = BASE_LIFT + LEVEL * (g.lvl ?? 0);
      // No meadow plants on it, and it stays walkable
      tlm.addGrassPolygon(ring, 0.45);
      if (g.surf === "natural_grass") {
        const us = g.ring.map((p) => p[0]), u0 = Math.min(...us), u1 = Math.max(...us);
        const n = Math.max(1, Math.round((u1 - u0) / STRIPE));
        for (let i = 0; i < n; i++) {
          const part = band(g.ring, u0 + ((u1 - u0) * i) / n, u0 + ((u1 - u0) * (i + 1)) / n);
          if (part.length > 2) paintArea(sb, D, sampler, world(part), [], base, MOWN[i % 2]);
        }
      } else if (g.surf !== "lawn") {
        paintArea(sb, D, sampler, ring, (g.holes ?? []).map(world), base, C(PAINT[g.col ?? "grey"] ?? g.col ?? PAINT.grey));
      }
      (g.inner ?? []).forEach(([patch, col], i) => {
        tlm.addGrassPolygon(world(patch), 0.3);
        paintArea(sb, D, sampler, world(patch), [], base + INNER_LIFT + FIELD_STEP * i, C(PAINT[col] ?? col));
      });
      const lines = base + Math.max(LINE_LIFT, INNER_LIFT + FIELD_STEP * (g.inner?.length ?? 0) + 0.02);
      (g.fields ?? []).forEach((f, i) => {
        counts[f.s] = (counts[f.s] ?? 0) + 1;
        FIELDS[f.s]?.(new Field(f, g.at, sb, sampler, tlm, lines + FIELD_STEP * i, T, P));
      });
      for (const [kind, u, v, l, w, deg, h] of g.pieces ?? []) {
        const proto = piece(kind, l, w, h);
        if (!proto) continue;
        counts[kind] = (counts[kind] ?? 0) + 1;
        const [[x, z]] = world([[u, v]]), yaw = g.at[2] - (deg * Math.PI) / 180;
        // on the highest ground under it: what hangs over on a slope is hidden by its skirt
        const ys = rectToWorld(x, z, yaw, [[0, 0], [-l / 2, -w / 2], [l / 2, -w / 2], [l / 2, w / 2], [-l / 2, w / 2]]).map(([a, b]) => groundY(sampler, a, b));
        sb.addProto(P, proto, x, (kind === "minigolf_lane" ? Math.max(...ys) : (Math.max(...ys) + ys[0]) / 2) + base + (g.inner?.length ? INNER_LIFT + FIELD_STEP * g.inner.length : 0.01), z, yaw);
        if (!FLAT.has(kind)) tlm.addSolidObb(x, z, yaw, l / 2, w / 2, 0, 0, { lowWall: !HIGH.has(kind) });
      }
      if (g.edge === "boards") enclose(sampler, ring, rink, 2, 2.2, true);

      if (g.path) {
        // pump track: the riding surface follows its real line, with rollers along the straights
        const line = world(g.path), wide = g.pathWidth ?? 2.2;
        const [left, right] = [offsetLine(line, -wide / 2), offsetLine(line, wide / 2)], lift = base + INNER_LIFT + FIELD_STEP * (g.inner?.length ?? 0);
        for (let i = 0; i < line.length - 1; i++) paintArea(sb, T, sampler, [left[i], left[i + 1], right[i + 1], right[i]], [], lift, C("#6d7074"));
        let carry = 2;
        for (let i = 0; i < line.length - 1; i++) {
          const [a, b] = [line[i], line[i + 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
          for (; carry < l; carry += 3.4) {
            const x = a[0] + ((b[0] - a[0]) * carry) / l, z = a[1] + ((b[1] - a[1]) * carry) / l;
            sb.addProto(P, hump, x, groundY(sampler, x, z) - 0.05, z, Math.atan2(-(b[1] - a[1]), b[0] - a[0]), [0.95, 1, wide / 2.6]);
          }
          carry -= l;
        }
      }
      if (!g.kit || g.pieces || g.path) continue;
      counts[g.kit] = (counts[g.kit] ?? 0) + 1;
      const us = g.ring.map((p) => p[0]), vs = g.ring.map((p) => p[1]);
      const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
      const seed = Math.abs(g.at[0] * 7.3 + g.at[1] * 3.1);
      /** Spots of a loose grid inside the ground, `m` metres clear of its edge. */
      const spots = (du: number, dv: number, m: number): Pt[] => {
        const out: Pt[] = [];
        for (let u = u0 + du / 2; u < u1; u += du) {
          for (let v = v0 + dv / 2; v < v1; v += dv) {
            if ([[-m, -m], [m, -m], [m, m], [-m, m]].every(([a, b]) => inRing(g.ring, u + a, v + b))) out.push([u, v]);
          }
        }
        return out;
      };
      const put = (proto: Proto, [u, v]: Pt, turn: number, hu = 0, hv = 0) => {
        const [[x, z]] = world([[u, v]]);
        sb.addProto(P, proto, x, groundY(sampler, x, z) + 0.02, z, g.at[2] + turn);
        if (hu) tlm.addSolidObb(x, z, g.at[2] + turn, hu, hv, 0, 0, { lowWall: true });
      };
      if (g.kit === "equestrian") enclose(sampler, ring, rail, 3, 4, true, post);
      else if (g.kit === "boules") enclose(sampler, ring, kerb, 3, 0, true);
      else if (g.kit === "skatepark") {
        const [quarter, qu, qv] = skate[0];
        for (const s of [-1, 1]) for (let v = v0 + 3; v < v1 - 2; v += 5.2) {
          const u = s > 0 ? u1 - 1.8 : u0 + 1.8;
          if (inRing(g.ring, u, v) && inRing(g.ring, u, v + 2)) put(quarter, [u, v], s > 0 ? 0 : Math.PI, qu, qv);
        }
        spots(7.5, 5.5, 2.4).filter(([u]) => u > u0 + 5 && u < u1 - 5).forEach((p, i) => {
          const [proto, hu, hv] = skate[1 + (Math.floor(hash01(seed + i) * 3) % 3)];
          put(proto, p, 0, hu, hv);
        });
      } else if (g.kit === "minigolf") spots(9, 3.2, 1.4).slice(0, 18).forEach((p) => put(lane, p, 0));
      else if (g.kit === "pumptrack") {
        // a closed loop of humps inside the outline
        const inset = g.ring.map(([u, v]): Pt => [((u - (u0 + u1) / 2) * 0.72) + (u0 + u1) / 2, ((v - (v0 + v1) / 2) * 0.68) + (v0 + v1) / 2]);
        const loop = [...world(inset), world(inset)[0]];
        paintLine(sb, T, sampler, loop, 2.4, base + INNER_LIFT, C("#7b7e82"));
        let carry = 0;
        for (let i = 0; i < loop.length - 1; i++) {
          const [a, b] = [loop[i], loop[i + 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
          for (; carry < l; carry += 4) {
            const x = a[0] + ((b[0] - a[0]) * carry) / l, z = a[1] + ((b[1] - a[1]) * carry) / l;
            sb.addProto(P, hump, x, groundY(sampler, x, z) - 0.05, z, Math.atan2(-(b[1] - a[1]), b[0] - a[0]));
          }
          carry -= l;
        }
      }
    }

    // ---------- running tracks: the band with its lanes ----------
    for (const t of data.tracks) {
      const inner = offsetLine(t.pts, -t.width / 2), outer = offsetLine(t.pts, t.width / 2);
      tlm.addGrassPolyline(t.pts, t.width / 2 + 0.45);
      for (let i = 0; i < t.pts.length - 1; i++) {
        paintArea(sb, D, terrain, [inner[i], inner[i + 1], outer[i + 1], outer[i]], [], TRACK_LIFT, C(PAINT[t.col] ?? t.col));
      }
      if (!t.line) continue;
      for (let i = 0; i <= t.lanes; i++) {
        paintLine(sb, T, terrain, offsetLine(t.pts, -t.width / 2 + 0.05 + ((t.width - 0.1) * i) / t.lanes), 0.07, TRACK_LIFT + 0.04, C(LINE[t.line] ?? LINE.white));
      }
    }

    tlm.notifyGroundChanged();

    const tris = sb.triangleCount;
    sectors = sb.build("tlmSports", {
      decal: { mat: decalMaterial(), viewDist: 650 },
      "decal-lines": { mat: decalMaterial(-10), viewDist: 420 },
      props: { mat: propMaterial(), castShadow: true, viewDist: 520 },
    });
    sectors.update();
    console.info(`[tlmSports] ${data.grounds.length} grounds ${JSON.stringify(counts)}, ${data.tracks.length} track(s); ${tris} tris in ${sectors.meshCount} cell meshes`);
    return sectors.group;
  },
  update() {
    sectors?.update();
  },
};

export default layer;
