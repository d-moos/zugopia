/**
 * Course of the stone quay along the lake: one cross-section every few metres of shore (west shore box from
 * regions.json), only where the ground really steps from the lake up to land. A surveyed wall standing on
 * that line is the sea wall already: the quay runs behind it, or in front of it, but not through it.
 */
import type { SurveyedWalls } from "./surveyed";
import type { GlobalTerrainSampler } from "./types";

export interface QuaySection {
  /** Shore point and unit normal towards the lake. */
  x: number;
  z: number;
  nx: number;
  nz: number;
  /** Outer and inner edge of the strip, in metres inland from the shore point. */
  outer: number;
  inner: number;
  /** Height of the paving. */
  top: number;
  /** Number of the shore scan line: lamps and bollards keep their places when others drop out. */
  row: number;
  /** A surveyed wall stands on the lake side of the strip. */
  walled: boolean;
}

const ROW = 3.2;
const OUTER = -1.45;
const INNER = 1.75;
/** Behind a wall the strip is at least this wide. */
const MIN_WIDTH = 2.4;
/** A shore whose ground is mostly higher than this within the strip is a natural bank: no quay. */
const MAX_TOP = 2.9;
/** A quay is level: its paving rises at most this far (m) above the usual height of the shore around it ... */
const MAX_RISE = 0.4;
/** ... which is taken over this many sections to either side, and climbs at most this steeply (m per m). */
const LEVEL_ROWS = 15;
const MAX_SLOPE = 0.1;
const ABOVE_GROUND = 0.05;

export function quayRuns(
  sampler: GlobalTerrainSampler,
  box: { x: [number, number]; z: [number, number] },
  walls: SurveyedWalls,
  chunkSize: number
): QuaySection[][] {
  const drawn = (x: number, z: number) => sampler.sampleRenderedMesh(x, z, chunkSize);

  // 1. Shore points: the first land behind lake water, coming from the west
  const shore: { x: number; y: number; z: number; row: number }[] = [];
  for (let row = 0, z = box.z[0]; z <= box.z[1]; row++, z += ROW) {
    let afloat = false;
    for (let x = box.x[0]; x <= box.x[1]; x += 1.2) {
      if (sampler.isLakeAt(x, z)) afloat = true;
      const h = sampler.sample(x, z);
      if (!afloat || h < 0.36) continue;
      shore.push({ x, y: h, z, row });
      break;
    }
  }

  const runs: (typeof shore)[] = [];
  let run: typeof shore = [];
  const close = () => {
    if (run.length >= 4) runs.push(run);
    run = [];
  };
  for (const p of shore) {
    const prev = run[run.length - 1];
    if (prev && (p.z - prev.z > 6.5 || Math.abs(p.x - prev.x) > 14)) close();
    run.push(p);
  }
  close();

  const out: QuaySection[][] = [];
  for (const pts of runs) {
    // 2. Smooth line, five points at a time
    const line = pts.map((p, i) => {
      let x = 0;
      let y = 0;
      for (let k = -2; k <= 2; k++) {
        const q = pts[Math.max(0, Math.min(pts.length - 1, i + k))];
        x += q.x / 5;
        y += q.y / 5;
      }
      return { x, y, z: p.z, row: p.row };
    });
    const sections: QuaySection[] = line.map((p, i) => {
      const a = line[Math.max(0, i - 1)];
      const b = line[Math.min(line.length - 1, i + 1)];
      const l = Math.hypot(b.x - a.x, b.z - a.z) + 1e-6;
      return { x: p.x, z: p.z, nx: -(b.z - a.z) / l, nz: (b.x - a.x) / l, outer: OUTER, inner: INNER, top: p.y + 0.24, row: p.row, walled: false };
    });

    // 3. Walls along the strip. One that stands well inland closes the strip off at the back; behind one on
    // the shore line itself the strip starts at its land side. Decided once per stretch of wall.
    const wall = sections.map((s) => {
      const from = 2.6;
      let front = Infinity;
      let back = -Infinity;
      for (const [d, y] of walls.hits(s.x + s.nx * from, s.z + s.nz * from, -s.nx, -s.nz, from + INNER + 1.2)) {
        if (y < s.top - 0.1) continue;
        const inland = d - from;
        if (front === Infinity && inland < INNER) front = inland;
        if (front < Infinity && (back === -Infinity || inland - back < 0.8)) back = inland;
      }
      return { front, back };
    });
    for (let i = 0; i < sections.length; i++) {
      if (wall[i].front === Infinity) continue;
      let end = i;
      for (let k = i + 1; k < sections.length && k <= end + 2; k++) if (wall[k].front < Infinity) end = k;
      const fronts = wall.slice(i, end + 1).map((w) => w.front).filter((f) => f < Infinity).sort((p, q) => p - q);
      const before = fronts[fronts.length >> 1] >= 0.5;
      // The edge eases over to its new place on the sections next to the stretch
      for (let k = i - 3; k <= end + 3; k++) {
        const s = sections[k];
        if (!s) continue;
        s.walled ||= !before && k >= i && k <= end;
        for (let j = Math.max(i, k - 3); j <= Math.min(end, k + 3); j++) {
          const ease = Math.max(0, Math.abs(j - k) - 1) * 1.1;
          if (wall[j].front === Infinity) continue;
          if (before) s.inner = Math.min(s.inner, wall[j].front - 0.03 + ease);
          else s.outer = Math.max(s.outer, wall[j].back + 0.03 - ease);
        }
      }
      i = end;
    }
    for (const s of sections) if (s.outer > OUTER) s.inner = Math.max(s.inner, s.outer + MIN_WIDTH);

    // 4. Paving just above the drawn ground over the whole width, but level along the shore: where a bank
    // climbs higher than that, the bank comes down over the paving and not the paving up the bank
    const need = sections.map((s) => {
      let top = s.top;
      for (let k = 0; k <= 4; k++) {
        const off = s.outer + ((s.inner - s.outer) * k) / 4;
        top = Math.max(top, drawn(s.x - s.nx * off, s.z - s.nz * off) + ABOVE_GROUND);
      }
      return top;
    });
    const level = need.map((_, i) => {
      const near = need.slice(Math.max(0, i - LEVEL_ROWS), i + LEVEL_ROWS + 1).sort((a, b) => a - b);
      return near[near.length >> 1];
    });
    sections.forEach((s, i) => (s.top = Math.min(need[i], level[i] + MAX_RISE)));
    const ease = (s: QuaySection, next: QuaySection) => {
      s.top = Math.min(s.top, next.top + MAX_SLOPE * Math.hypot(s.x - next.x, s.z - next.z));
    };
    for (let i = 1; i < sections.length; i++) ease(sections[i], sections[i - 1]);
    for (let i = sections.length - 2; i >= 0; i--) ease(sections[i], sections[i + 1]);

    let part: QuaySection[] = [];
    const finish = () => {
      if (part.length >= 4) out.push(part);
      part = [];
    };
    sections.forEach((s, i) => {
      // (a natural bank, or no room left in front of a wall: the shore is its own edge there)
      if (level[i] > MAX_TOP || s.inner - s.outer < 1) finish();
      else part.push(s);
    });
    finish();
  }
  return out;
}
