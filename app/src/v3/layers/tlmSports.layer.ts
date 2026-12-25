/**
 * swissTLM3D sports grounds (TLM_SPORTBAUTE_PLY / _LIN): painted pitches with line markings and
 * goals / nets / hoops sized from each surveyed rectangle, and the running track as a red band.
 * Asset: /data/v4/tlm/sports.json from data_pipeline/tlm_layers/tlm_sports.py.
 */
import * as THREE from "three";
import type { WorldLayer } from "./index";
import type { GlobalTerrainSampler } from "../types";
import {
  SectorBuilder, SectorGroup, boxAt, circlePts, decalMaterial, drapeLine, drapeRect, groundY, loadTlmJson,
  makeProto, propMaterial, rectToWorld, tlmLayerDisabled,
} from "./tlmShared";

type Kind = "football" | "court" | "tennis" | "basket" | "volley";
interface SportsJson {
  pitches: [number, number, number, number, number, Kind][];
  tracks: [number, number][][];
  trackWidth: number;
}

// Each kind has its own height, so that none ties with another where they overlap
const BASE_LIFT = 0.07;
const INNER_LIFT = 0.1;
const LINE_LIFT = 0.13;
const TRACK_LIFT = 0.12;
const TRACK_LINE_LIFT = 0.16;
let sectors: SectorGroup | null = null;

const C = (c: string) => new THREE.Color(c);
const WHITE = C("#f6f5ee");

function rectLoop(u: number, v: number): [number, number][] {
  return [[-u, -v], [u, -v], [u, v], [-u, v], [-u, -v]];
}

function boxLoop(u0: number, u1: number, v: number): [number, number][] {
  return [[u0, -v], [u1, -v], [u1, v], [u0, v], [u0, -v]];
}

function offsetPolyline(pts: [number, number][], o: number): [number, number][] {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1];
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    return [p[0] - dz * o, p[1] + dx * o];
  });
}

const layer: WorldLayer = {
  name: "tlmSports",
  async install({ sampler, chunkManager }) {
    if (tlmLayerDisabled("sports")) return;
    const data = await loadTlmJson<SportsJson>("sports.json");
    if (!data) return;
    const tlm = chunkManager.tlm;
    const sb = new SectorBuilder();
    const D = "decal";
    const T = "decal-track";
    const P = "props";

    const line = (s: GlobalTerrainSampler, cx: number, cz: number, yaw: number, pts: [number, number][], w = 0.14, col = WHITE) =>
      drapeLine(sb, D, s, rectToWorld(cx, cz, yaw, pts), w, LINE_LIFT, 1.0, col);

    // goal frame facing +u (local +X), open side toward the pitch at -X
    const goalProto = (w: number, h: number, d: number) => makeProto([
      [boxAt(0.12, h, 0.12, 0, 0, -w / 2), "#ffffff"],
      [boxAt(0.12, h, 0.12, 0, 0, w / 2), "#ffffff"],
      [boxAt(0.12, 0.12, w + 0.12, 0, h - 0.12), "#ffffff"],
      [boxAt(d, 0.06, 0.06, d / 2, 0, -w / 2), "#dcdcdc"],
      [boxAt(d, 0.06, 0.06, d / 2, 0, w / 2), "#dcdcdc"],
      [boxAt(0.03, h * 0.95, w, d, 0), "#e9ece9"],
      [boxAt(d, 0.03, w, d / 2, h - 0.06), "#e9ece9"],
    ]);
    const bigGoal = goalProto(7.32, 2.44, 1.6);
    const smallGoal = goalProto(3.0, 2.0, 1.0);
    const netProto = (span: number, h: number, band: number, post = "#5b6168") => makeProto([
      [boxAt(0.1, h, 0.1, 0, 0, -span / 2), post],
      [boxAt(0.1, h, 0.1, 0, 0, span / 2), post],
      [boxAt(0.03, band, span, 0, h - band), "#3a3f44"],
      [boxAt(0.05, 0.07, span, 0, h - 0.07), "#ffffff"],
    ]);
    const hoopProto = makeProto([
      [boxAt(0.16, 3.4, 0.16, 1.1, 0), "#5b6168"],
      [boxAt(1.1, 0.12, 0.12, 0.55, 3.25), "#5b6168"],
      [boxAt(0.06, 1.05, 1.8, 0, 2.9), "#ffffff"],
      [boxAt(0.07, 0.45, 0.59, -0.01, 3.0), "#e8473f"],
      [(() => { const g = new THREE.TorusGeometry(0.23, 0.025, 4, 12); g.rotateX(Math.PI / 2); g.translate(-0.38, 3.05, 0); return g; })(), "#f28c28"],
    ]);

    const counts: Record<string, number> = {};
    for (const [cx, cz, L, W, yaw, kind] of data.pitches) {
      counts[kind] = (counts[kind] ?? 0) + 1;
      // Exclude 3D meadow grass tufts & wildflowers across the entire pitch/court surface while keeping it walkable
      tlm.addGrassObb(cx, cz, yaw, L / 2 + 0.45, W / 2 + 0.45);
      const step = Math.min(1.5, Math.max(0.8, Math.min(L, W) / 10));
      const ux = Math.cos(yaw), uz = -Math.sin(yaw);
      const at = (u: number) => [cx + u * ux, cz + u * uz] as const;
      const yawEnd = (sgn: number) => (sgn > 0 ? yaw : yaw + Math.PI);

      if (kind === "football" || kind === "court") {
        const big = kind === "football";
        const c1 = C(big ? "#56b24e" : "#3f9e5a");
        const c2 = C(big ? "#4c9f46" : "#47a964");
        const band = big ? 6 : 4;
        drapeRect(sb, D, sampler, cx, cz, yaw, -L / 2, L / 2, -W / 2, W / 2, BASE_LIFT, step,
          (u) => (Math.floor((u + L / 2) / band) % 2 === 0 ? c1 : c2));
        const fu = L / 2 - (big ? 2.5 : 1.2);
        const fv = W / 2 - (big ? 2.5 : 1.2);
        line(sampler, cx, cz, yaw, rectLoop(fu, fv));
        line(sampler, cx, cz, yaw, [[0, -fv], [0, fv]]);
        line(sampler, cx, cz, yaw, circlePts(0, 0, Math.min(big ? 9.15 : 3, fv * 0.32)));
        const gwCol = big ? 7.32 : 3.0;
        const gdCol = big ? 1.6 : 1.0;
        for (const s of [-1, 1]) {
          if (big) {
            const pd = Math.min(16.5, fu * 0.32), pw = Math.min(20.16, fv * 0.62);
            const gd = Math.min(5.5, fu * 0.11), gw = Math.min(9.16, fv * 0.3);
            line(sampler, cx, cz, yaw, [[s * fu, -pw], [s * (fu - pd), -pw], [s * (fu - pd), pw], [s * fu, pw]]);
            line(sampler, cx, cz, yaw, [[s * fu, -gw], [s * (fu - gd), -gw], [s * (fu - gd), gw], [s * fu, gw]]);
            line(sampler, cx, cz, yaw, circlePts(s * (fu - Math.min(11, fu * 0.22)), 0, 0.22, 0, Math.PI * 2, 8), 0.3);
          } else {
            const gd = Math.min(6, fu * 0.25), gw = Math.min(5, fv * 0.45);
            line(sampler, cx, cz, yaw, [[s * fu, -gw], [s * (fu - gd), -gw], [s * (fu - gd), gw], [s * fu, gw]]);
          }
          const [gx, gz] = at(s * fu);
          const gyaw = yawEnd(s);
          sb.addProto(P, big ? bigGoal : smallGoal, gx, groundY(sampler, gx, gz) - 0.05, gz, gyaw);
          // U-shaped goal frame (posts + side/back net solid; goal mouth facing pitch stays open!)
          tlm.addSolidPolyline(
            rectToWorld(gx, gz, gyaw, [[0, -gwCol / 2], [gdCol, -gwCol / 2], [gdCol, gwCol / 2], [0, gwCol / 2]]),
            0.08
          );
        }
      } else if (kind === "tennis") {
        drapeRect(sb, D, sampler, cx, cz, yaw, -L / 2, L / 2, -W / 2, W / 2, BASE_LIFT, step, () => C("#c8683e"));
        const s = Math.min(1, (L - 3) / 23.77, (W - 2) / 10.97);
        const hu = 11.885 * s, hd = 5.485 * s, hs = 4.115 * s, sv = 6.4 * s;
        line(sampler, cx, cz, yaw, rectLoop(hu, hd), 0.1);
        line(sampler, cx, cz, yaw, [[-hu, -hs], [hu, -hs]], 0.08);
        line(sampler, cx, cz, yaw, [[-hu, hs], [hu, hs]], 0.08);
        line(sampler, cx, cz, yaw, [[-sv, -hs], [-sv, hs]], 0.08);
        line(sampler, cx, cz, yaw, [[sv, -hs], [sv, hs]], 0.08);
        line(sampler, cx, cz, yaw, [[-sv, 0], [sv, 0]], 0.08);
        const netSpan = hd * 2 + 1.0;
        sb.addProto(P, netProto(netSpan, 1.07, 0.9), cx, groundY(sampler, cx, cz) - 0.04, cz, yaw);
        const [[nx0, nz0], [nx1, nz1]] = rectToWorld(cx, cz, yaw, [[0, -netSpan / 2], [0, netSpan / 2]]);
        tlm.addSolidSegment(nx0, nz0, nx1, nz1, 0.08, { lowWall: true });
        tlm.addSolidCircle(nx0, nz0, 0.09);
        tlm.addSolidCircle(nx1, nz1, 0.09);
      } else if (kind === "basket") {
        drapeRect(sb, D, sampler, cx, cz, yaw, -L / 2, L / 2, -W / 2, W / 2, BASE_LIFT, step, () => C("#5aa36b"));
        const s = Math.min(1, (L - 2) / 28, (W - 2) / 15);
        const hu = 14 * s, hv = 7.5 * s;
        drapeRect(sb, D, sampler, cx, cz, yaw, -hu, hu, -hv, hv, INNER_LIFT, step, () => C("#4a86c8"));
        line(sampler, cx, cz, yaw, rectLoop(hu, hv), 0.1);
        line(sampler, cx, cz, yaw, [[0, -hv], [0, hv]], 0.1);
        line(sampler, cx, cz, yaw, circlePts(0, 0, 1.8 * s), 0.1);
        for (const sg of [-1, 1]) {
          const bu = sg * (hu - 1.575 * s);
          line(sampler, cx, cz, yaw, [[sg * hu, -2.45 * s], [sg * (hu - 5.8 * s), -2.45 * s], [sg * (hu - 5.8 * s), 2.45 * s], [sg * hu, 2.45 * s]], 0.1);
          const r3 = Math.min(6.75 * s, hv - 0.4);
          line(sampler, cx, cz, yaw, sg > 0 ? circlePts(bu, 0, r3, Math.PI / 2, Math.PI * 1.5) : circlePts(bu, 0, r3, -Math.PI / 2, Math.PI / 2), 0.1);
          const [hx, hz] = at(sg * (hu - 1.2 * s));
          const hyaw = yawEnd(sg);
          sb.addProto(P, hoopProto, hx, groundY(sampler, hx, hz) - 0.05, hz, hyaw);
          const [[px, pz]] = rectToWorld(hx, hz, hyaw, [[1.1, 0]]);
          tlm.addSolidCircle(px, pz, 0.12);
        }
      } else {
        // beach volleyball
        drapeRect(sb, D, sampler, cx, cz, yaw, -L / 2, L / 2, -W / 2, W / 2, BASE_LIFT, step, () => C("#ecd8a0"));
        const s = Math.min(1, (L - 0.4) / 16, (W - 0.4) / 8);
        line(sampler, cx, cz, yaw, rectLoop(8 * s, 4 * s), 0.08, C("#3a6fd8"));
        const netSpan = 8 * s + 1.0;
        sb.addProto(P, netProto(netSpan, 2.43, 1.0), cx, groundY(sampler, cx, cz) - 0.04, cz, yaw);
        const [[nx0, nz0], [nx1, nz1]] = rectToWorld(cx, cz, yaw, [[0, -netSpan / 2], [0, netSpan / 2]]);
        tlm.addSolidSegment(nx0, nz0, nx1, nz1, 0.08);
      }
    }

    // running track: red band + white lane lines
    const red = C("#c4553e");
    for (const t of data.tracks) {
      tlm.addGrassPolyline(t, data.trackWidth / 2 + 0.45);
      drapeLine(sb, T, sampler, t, data.trackWidth, TRACK_LIFT, 1.0, red);
      const lanes = 6;
      for (let i = 0; i <= lanes; i++) {
        const o = -data.trackWidth / 2 + 0.1 + ((data.trackWidth - 0.2) * i) / lanes;
        drapeLine(sb, T, sampler, offsetPolyline(t, o), 0.06, TRACK_LINE_LIFT, 1.0, WHITE);
      }
    }

    tlm.notifyGroundChanged();

    const tris = sb.triangleCount;
    sectors = sb.build("tlmSports", {
      decal: { mat: decalMaterial(), viewDist: 650 },
      "decal-track": { mat: decalMaterial(-12), viewDist: 650 },
      props: { mat: propMaterial(), castShadow: true, viewDist: 520 },
    });
    sectors.update();
    console.info(`[tlmSports] pitches ${JSON.stringify(counts)}, ${data.tracks.length} track piece(s); ${tris} tris in ${sectors.meshCount} cell meshes`);
    return sectors.group;
  },
  update() {
    sectors?.update();
  },
};

export default layer;
