/**
 * What a playing field looks like: its painted lines and its goals, nets and hoops. Every field is given
 * by the box of its outer lines, so the markings are real ones (rule book sizes) scaled into that box.
 * Used by tlmSports.layer.ts; the data say which fields lie on which ground.
 */
import * as THREE from "three";
import type { GlobalTerrainSampler } from "../types";
import type { TlmSpatialIndex } from "../tlmSpatial";
import { SectorBuilder, boxAt, circlePts, groundY, makeProto, paintArea, paintLine, rectToWorld, type Proto } from "./tlmShared";

export type Pt = [number, number];

/** One playing field on a ground, in the ground's own frame (u along its yaw, v across; metres). */
export interface FieldJson {
  /** sport */
  s: string;
  /** outer lines [u0, u1, v0, v1] */
  b: [number, number, number, number];
  /** 1 = its long axis runs along v */
  d?: 0 | 1;
  /** line colour ("" or missing = no lines) */
  c?: string;
  /** goals and their width */
  g?: number;
  gw?: number;
  /** hoops */
  h?: number;
  /** net */
  n?: 1;
  /** -1 = its one hoop or sand pit is at the lower end */
  e?: -1;
  /** turned by this many degrees (clockwise) against the ground */
  t?: number;
  /** length of the sand pit */
  p?: number;
  lanes?: number;
}

/** Paint names of the data. (Daylight and tone mapping brighten them on screen: these are darker than they look.) */
export const PAINT: Record<string, string> = {
  green: "#46913f", dark_green: "#2c7040", light_green: "#6fae52", brick_red: "#93402e", dark_red: "#733128", orange_clay: "#a4593a",
  blue: "#2a57a6", light_blue: "#5188c0", dark_blue: "#21397c", grey: "#7c7f82", light_grey: "#a5a7a6", dark_grey: "#575a5f",
  sand: "#d2ba82", brown: "#7f5d3f", black: "#38393d", white: "#dfe3e4", yellow: "#d5a937", purple: "#5f4f94", pink: "#b96f86",
};
export const LINE: Record<string, string> = {
  white: "#f6f5ee", yellow: "#f3cf4a", red: "#d8493f", blue: "#3a6fd8", black: "#3b3d42", green: "#4fae62", orange: "#ee8f3a", light_blue: "#9ad0f0",
};

// ---------- things that stand on a field ----------
function goal(w: number, h: number, d: number, frame = "#ffffff"): Proto {
  return makeProto([
    [boxAt(0.12, h, 0.12, 0, 0, -w / 2), frame],
    [boxAt(0.12, h, 0.12, 0, 0, w / 2), frame],
    [boxAt(0.12, 0.12, w + 0.12, 0, h - 0.12), frame],
    [boxAt(d, 0.06, 0.06, d / 2, 0, -w / 2), "#dcdcdc"],
    [boxAt(d, 0.06, 0.06, d / 2, 0, w / 2), "#dcdcdc"],
    [boxAt(0.03, h * 0.95, w, d, 0), "#e9ece9"],
    [boxAt(d, 0.03, w, d / 2, h - 0.06), "#e9ece9"],
  ]);
}

function net(span: number, h: number, band: number): Proto {
  return makeProto([
    [boxAt(0.1, h, 0.1, 0, 0, -span / 2), "#5b6168"],
    [boxAt(0.1, h, 0.1, 0, 0, span / 2), "#5b6168"],
    [boxAt(0.03, band, span, 0, h - band), "#3a3f44"],
    [boxAt(0.05, 0.07, span, 0, h - 0.07), "#ffffff"],
  ]);
}

const ring = new THREE.TorusGeometry(0.23, 0.025, 4, 12).rotateX(Math.PI / 2).translate(-0.38, 3.05, 0);
const HOOP = makeProto([
  [boxAt(0.16, 3.4, 0.16, 1.1, 0), "#5b6168"],
  [boxAt(1.1, 0.12, 0.12, 0.55, 3.25), "#5b6168"],
  [boxAt(0.06, 1.05, 1.8, 0, 2.9), "#ffffff"],
  [boxAt(0.07, 0.45, 0.59, -0.01, 3.0), "#e8473f"],
  [ring, "#f28c28"],
]);

const goals = new Map<string, Proto>();
const nets = new Map<string, Proto>();
const cached = (m: Map<string, Proto>, key: string, make: () => Proto) => m.get(key) ?? m.set(key, make()).get(key)!;

/** A field's own frame: a along its long axis, b across, both from its centre. */
export class Field {
  readonly A: number;
  readonly B: number;
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  private readonly line: THREE.Color | null;

  constructor(
    readonly f: FieldJson, ground: readonly [number, number, number],
    private readonly sb: SectorBuilder, private readonly sampler: GlobalTerrainSampler, private readonly tlm: TlmSpatialIndex,
    private readonly lift: number, private readonly decal: string, private readonly props: string,
  ) {
    const [u0, u1, v0, v1] = f.b;
    [[this.x, this.z]] = rectToWorld(ground[0], ground[1], ground[2], [[(u0 + u1) / 2, (v0 + v1) / 2]]);
    this.yaw = ground[2] - (f.d ? Math.PI / 2 : 0) + (f.e ? Math.PI : 0) - ((f.t ?? 0) * Math.PI) / 180;
    this.A = f.d ? v1 - v0 : u1 - u0;
    this.B = f.d ? u1 - u0 : v1 - v0;
    this.line = f.c ? new THREE.Color(LINE[f.c] ?? LINE.white) : null;
  }

  world(pts: Pt[]): Pt[] {
    return rectToWorld(this.x, this.z, this.yaw, pts);
  }

  paint(pts: Pt[], w = 0.12): void {
    if (this.line) paintLine(this.sb, this.decal, this.sampler, this.world(pts), w, this.lift, this.line);
  }

  /** A line in a colour of its own, whatever the field's lines are. */
  ink(pts: Pt[], w: number, colour: string): void {
    paintLine(this.sb, this.decal, this.sampler, this.world(pts), w, this.lift, new THREE.Color(colour));
  }

  dashed(pts: Pt[], w = 0.12): void {
    for (let i = 0; i < pts.length - 1; i += 2) this.paint([pts[i], pts[i + 1]], w);
  }

  fill(a0: number, a1: number, b0: number, b1: number, colour: string, under = 0.015): void {
    paintArea(this.sb, this.decal, this.sampler, this.world([[a0, b0], [a1, b0], [a1, b1], [a0, b1]]), [], this.lift - under, new THREE.Color(colour));
  }

  /** Puts a prototype at (a, b); `turn` 1 faces it the other way. */
  stand(p: Proto, a: number, b: number, turn: boolean, scale = 1): Pt {
    const [[x, z]] = this.world([[a, b]]);
    this.sb.addProto(this.props, p, x, groundY(this.sampler, x, z) - 0.04, z, turn ? this.yaw + Math.PI : this.yaw, scale);
    return [x, z];
  }

  box(a0: number, a1: number, b0: number, b1: number, w = 0.12): void {
    this.paint([[a0, b0], [a1, b0], [a1, b1], [a0, b1], [a0, b0]], w);
  }

  /** Goals on both end lines (or one, if only one was seen). */
  goals(width: number, height: number, depth: number, at: number, frame?: string): void {
    const n = Math.min(2, this.f.g ?? 0);
    const g = cached(goals, `${width} ${height} ${frame ?? ""}`, () => goal(width, height, depth, frame));
    for (const s of [1, -1].slice(0, n)) {
      this.stand(g, s * at, 0, s < 0);
      const [d, h] = [s * (at + depth), width / 2];
      this.tlm.addSolidPolyline(this.world([[s * at, -h], [d, -h], [d, h], [s * at, h]]), 0.08);
    }
  }

  net(height: number, band: number, span: number, lowWall: boolean): void {
    if (!this.f.n) return;
    this.stand(cached(nets, `${span.toFixed(1)} ${height}`, () => net(span, height, band)), 0, 0, false);
    const [[x0, z0], [x1, z1]] = this.world([[0, -span / 2], [0, span / 2]]);
    this.tlm.addSolidSegment(x0, z0, x1, z1, 0.08, { lowWall });
    this.tlm.addSolidCircle(x0, z0, 0.09);
    this.tlm.addSolidCircle(x1, z1, 0.09);
  }

  /** Solid but low: can be hopped onto. */
  block(x: number, z: number, hu: number, hv: number): void {
    this.tlm.addSolidObb(x, z, this.yaw, hu, hv, 0, 0, { lowWall: true });
  }

  hoop(a: number, turn: boolean): void {
    this.stand(HOOP, a, 0, turn);
    const [[x, z]] = this.world([[a + (turn ? -1.1 : 1.1), 0]]);
    this.tlm.addSolidCircle(x, z, 0.12);
  }
}

const arc = (a: number, b: number, r: number, from: number, to: number, seg = 40): Pt[] => circlePts(a, b, r, from, to, seg);
const H = Math.PI / 2;

/** Rows of `n` parallel lanes along the field. */
function lanes(f: Field, n: number): void {
  for (let i = 0; i <= n; i++) {
    const b = -f.B / 2 + (f.B * i) / n;
    f.paint([[-f.A / 2, b], [f.A / 2, b]], 0.06);
  }
  f.paint([[-f.A / 2, -f.B / 2], [-f.A / 2, f.B / 2]], 0.08);
  f.paint([[f.A / 2, -f.B / 2], [f.A / 2, f.B / 2]], 0.08);
}

function handballArea(f: Field, s: number, r: number, k: number, dash: boolean): void {
  // two quarter circles round the goal posts, joined by a 3 m straight
  const a = (s * f.A) / 2, half = 1.5 * k;
  const up = arc(a, half, r, s > 0 ? Math.PI : 0, H, 48);
  const pts: Pt[] = [...up.reverse(), ...arc(a, -half, r, s > 0 ? Math.PI : 0, s > 0 ? Math.PI + H : -H, 48)]
    .map(([p, q]) => [p, Math.max(-f.B / 2, Math.min(f.B / 2, q))]);
  if (dash) f.dashed(pts, 0.08);
  else f.paint(pts, 0.08);
}

export const FIELDS: Record<string, (f: Field) => void> = {
  football(f) {
    const { A, B } = f, a = A / 2, b = B / 2;
    // rule book sizes on a real pitch, in proportion on a youth pitch
    const k = Math.min(1, A / 95, B / 58);
    f.box(-a, a, -b, b);
    f.paint([[0, -b], [0, b]]);
    f.paint(arc(0, 0, 9.15 * k, 0, Math.PI * 2, 48));
    f.paint(circlePts(0, 0, 0.15, 0, Math.PI * 2, 8), 0.2);
    for (const s of [-1, 1]) {
      for (const [d, w] of [[16.5 * k, 20.16 * k], [5.5 * k, 9.16 * k]]) f.paint([[s * a, -w], [s * (a - d), -w], [s * (a - d), w], [s * a, w]]);
      const spot = s * (a - 11 * k), half = Math.acos(5.5 / 9.15);
      f.paint(circlePts(spot, 0, 0.15, 0, Math.PI * 2, 8), 0.2);
      f.paint(s > 0 ? arc(spot, 0, 9.15 * k, Math.PI - half, Math.PI + half) : arc(spot, 0, 9.15 * k, -half, half));
      for (const t of [-1, 1]) f.paint(circlePts(s * a, t * b, 1, s > 0 ? (t > 0 ? Math.PI : H) : (t > 0 ? -H : 0), s > 0 ? (t > 0 ? Math.PI + H : Math.PI) : (t > 0 ? 0 : H), 16), 0.1);
    }
    const w = f.f.gw ?? (k > 0.85 ? 7.32 : 5);
    f.goals(w, w > 6 ? 2.44 : 2, w > 6 ? 1.6 : 1.2, a);
  },
  small_football(f) {
    const { A, B } = f, a = A / 2, b = B / 2, r = Math.min(A > 45 ? 5 : 3, B * 0.18), youth = A > 38 && B > 24;
    // (a youth pitch has real penalty areas, about 10 x 20 to 25 m; a small one a goal area)
    const gd = youth ? A * 0.175 : Math.min(6, A * 0.16), gw = youth ? B * 0.37 : Math.min(6, B * 0.3);
    f.box(-a, a, -b, b, 0.1);
    f.paint([[0, -b], [0, b]], 0.1);
    f.paint(arc(0, 0, r, 0, Math.PI * 2, 32), 0.1);
    for (const s of [-1, 1]) f.paint([[s * a, -gw], [s * (a - gd), -gw], [s * (a - gd), gw], [s * a, gw]], 0.1);
    const w = f.f.gw ?? 3;
    f.goals(w, w > 4 ? 2 : w > 2 ? 2 : 1.2, 1, a);
  },
  handball(f) {
    const { A, B } = f, a = A / 2, b = B / 2, k = Math.min(1, A / 40, B / 20);
    f.box(-a, a, -b, b, 0.08);
    f.paint([[0, -b], [0, b]], 0.08);
    for (const s of [-1, 1]) {
      handballArea(f, s, 6 * k, k, false);
      handballArea(f, s, 9 * k, k, true);
      f.paint([[s * (a - 7 * k), -0.5], [s * (a - 7 * k), 0.5]], 0.08);
    }
    f.goals(f.f.gw ?? 3, 2, 1, a, f.f.gw && f.f.gw > 4 ? "#ffffff" : "#e9675c");
  },
  basketball(f) {
    const { A, B } = f, a = A / 2, b = B / 2, k = Math.min(1, A / 28, B / 15);
    f.box(-a, a, -b, b, 0.08);
    f.paint([[0, -b], [0, b]], 0.08);
    f.paint(arc(0, 0, 1.8 * k, 0, Math.PI * 2, 28), 0.08);
    for (const s of [-1, 1]) basketEnd(f, s, a, b, k);
    const n = f.f.h ?? 0;
    for (const s of [1, -1].slice(0, Math.min(2, n))) f.hoop(s * (a - 1.2 * k), s < 0);
  },
  half_basketball(f) {
    // one basket, at the + end of the long axis
    const { A, B } = f, a = A / 2, b = B / 2, k = Math.min(1, A / 14, B / 15);
    f.box(-a, a, -b, b, 0.08);
    basketEnd(f, 1, a, b, k);
    if (f.f.h) f.hoop(a - 1.2 * k, false);
  },
  volleyball(f) {
    const a = f.A / 2, b = f.B / 2, t = f.A / 6;
    f.box(-a, a, -b, b, 0.08);
    for (const q of [-t, 0, t]) f.paint([[q, -b], [q, b]], 0.08);
    f.net(2.43, 1, f.B + 1, false);
  },
  beach_volleyball(f) {
    f.box(-f.A / 2, f.A / 2, -f.B / 2, f.B / 2, 0.08);
    f.net(2.43, 1, f.B + 1, false);
  },
  beach_soccer(f) {
    f.box(-f.A / 2, f.A / 2, -f.B / 2, f.B / 2, 0.08);
    f.goals(f.f.gw ?? 5, 2.2, 1.2, f.A / 2);
  },
  tennis(f) {
    const a = f.A / 2, b = f.B / 2, s = (b * 4.115) / 5.485, sv = (a * 6.4) / 11.885;
    f.box(-a, a, -b, b, 0.09);
    for (const t of [-1, 1]) {
      f.paint([[-a, t * s], [a, t * s]], 0.07);
      f.paint([[t * sv, -s], [t * sv, s]], 0.07);
      f.paint([[t * a, 0], [t * (a - 0.25), 0]], 0.07);
    }
    f.paint([[-sv, 0], [sv, 0]], 0.07);
    f.net(1.07, 0.9, f.B + 1.8, true);
  },
  badminton(f) {
    const a = f.A / 2, b = f.B / 2;
    f.box(-a, a, -b, b, 0.07);
    f.paint([[-a, -b * 0.85], [a, -b * 0.85]], 0.05);
    f.paint([[-a, b * 0.85], [a, b * 0.85]], 0.05);
    for (const t of [-1, 1]) {
      f.paint([[t * a * 0.296, -b], [t * a * 0.296, b]], 0.05);
      f.paint([[t * a, 0], [t * a * 0.296, 0]], 0.05);
    }
    f.net(1.55, 0.76, f.B, true);
  },
  street_hockey(f) {
    const { A, B } = f, a = A / 2, b = B / 2, r = Math.min(4.5, B * 0.17), g = a - Math.min(3.5, A * 0.065);
    // a line from board to board: shorter where the corners are round
    const R = B * 0.32, across = (q: number, w: number, col?: string) => {
      const d = Math.max(0, Math.abs(q) - (a - R)), end = b - R + Math.sqrt(Math.max(0, R * R - d * d)) - 0.15;
      if (col && f.f.c) f.fill(q - w / 2, q + w / 2, -end, end, col, 0);
    };
    across(0, 0.3, LINE.red);
    const zone = A * 0.145;
    for (const s of [-1, 1]) {
      across(s * zone, 0.3, f.f.c === "red" ? LINE.white : LINE.blue);
      across(s * g, 0.08, LINE.red);
      f.paint(arc(s * g, 0, Math.min(2.2, r / 2), s > 0 ? H : -H, s > 0 ? 3 * H : H, 24), 0.08);
      for (const t of [-1, 1]) {
        f.paint(arc(s * A * 0.32, t * B * 0.265, r, 0, Math.PI * 2, 36), 0.08);
        f.paint(circlePts(s * A * 0.32, t * B * 0.265, 0.2, 0, Math.PI * 2, 8), 0.3);
      }
    }
    f.paint(arc(0, 0, r, 0, Math.PI * 2, 36), 0.08);
    f.goals(1.83, 1.22, 1, g, "#d8493f");
  },
  field_hockey(f) {
    const { A, B } = f, a = A / 2, b = B / 2, k = Math.min(1, A / 91.4, B / 55);
    f.box(-a, a, -b, b, 0.09);
    for (const q of [-a / 2, 0, a / 2]) f.paint([[q, -b], [q, b]], 0.09);
    for (const s of [-1, 1]) f.paint(arc(s * a, 0, 14.63 * k + 1.8, s > 0 ? H : -H, s > 0 ? 3 * H : H, 40), 0.09);
    f.goals(3.66, 2.14, 1.2, a);
  },
  running_track_straight: (f) => lanes(f, f.f.lanes ?? Math.max(1, Math.round(f.B / 1.22))),
  long_jump(f) {
    // runway, with the sand pit at the + end
    const a = f.A / 2, b = f.B / 2, pit = Math.min(f.A, f.f.p ?? (f.A < 16 ? f.A : Math.min(8.5, f.A * 0.3)));
    if (pit > 0) f.fill(a - pit, a, -b, b, PAINT.sand);
    if (pit > f.A - 1 || !f.f.c) return;
    const n = Math.max(1, f.f.lanes ?? Math.floor(f.B / 1.3)), w = f.B / n;
    for (let i = 0; i < n; i++) {
      const m = -b + (i + 0.5) * w, h = Math.min(0.61, w / 2);
      for (const q of [m - h, m + h]) f.paint([[-a, q], [a - pit, q]], 0.05);
      f.fill(a - pit - 2.2, a - pit - 2, m - h, m + h, LINE.white, 0);
    }
  },
  high_jump(f) {
    // the landing mat (bar and uprights are put up only for training)
    const { A, B } = f, mat = makeProto([[boxAt(A, 0.7, B), "#3a66a0"], [boxAt(A + 0.02, 0.12, B + 0.02, 0, 0.6), "#d9dddf"]]);
    const [x, z] = f.stand(mat, 0, 0, false);
    f.block(x, z, A / 2, B / 2);
  },
  throwing(f) {
    // a ring at one end and the lines of the landing sector
    const a = f.A / 2, r = 1.07;
    f.fill(-a, -a + 2 * r, -r, r, "#b9bab6");
    f.ink(circlePts(-a + r, 0, r, 0, Math.PI * 2, 20), 0.1, LINE.white);
    f.fill(-a + 2 * r, -a + 2 * r + 0.14, -0.6, 0.6, LINE.white, 0);
    if (f.B > 6) for (const s of [-1, 1]) f.paint([[-a + r, 0], [a, s * Math.min(f.B / 2, f.A * 0.31)]], 0.06);
  },
  unknown_lines(f) {
    f.box(-f.A / 2, f.A / 2, -f.B / 2, f.B / 2, 0.08);
  },
};
FIELDS.ice_rink = FIELDS.street_hockey;
FIELDS.mini_tennis = FIELDS.tennis;

function basketEnd(f: Field, s: number, a: number, b: number, k: number): void {
  const key = 5.8 * k, w = 2.45 * k, hoop = s * (a - 1.575 * k);
  f.paint([[s * a, -w], [s * (a - key), -w], [s * (a - key), w], [s * a, w]], 0.08);
  f.paint(arc(s * (a - key), 0, 1.8 * k, s > 0 ? H : -H, s > 0 ? 3 * H : H, 28), 0.08);
  // three-point line: an arc that ends in straights along the side lines
  const r = Math.min(6.75 * k, b * 0.98), side = Math.min(6.6 * k, b * 0.94), t = Math.asin(Math.min(1, side / r));
  const pts = s > 0 ? arc(hoop, 0, r, Math.PI - t, Math.PI + t, 56) : arc(hoop, 0, r, -t, t, 56);
  f.paint([[s * a, pts[0][1]], ...pts, [s * a, pts[pts.length - 1][1]]], 0.08);
}
