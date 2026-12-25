/**
 * Where streams meet: which run gives way, how far a point lies outside another run's water, and at what
 * height that water stands. streams.ts draws every run on its own and asks here near the others.
 */

/** One station along a stream run (streams.ts builds them every 1.5 m). */
export interface Sample {
  x: number;
  z: number;
  /** Surveyed water line, then the drawn water height. */
  y: number;
  /** Lowest height at which the water clears the drawn ground. */
  need: number;
  /** Unit normal in XZ and the mitre stretch along it. */
  nx: number;
  nz: number;
  miter: number;
  dist: number;
  /** Half width of the water against the normal and along it (they differ beside a surveyed wall). */
  hl: number;
  hr: number;
  /** Free distance to a surveyed wall on that side, else Infinity. */
  wl: number;
  wr: number;
  fade: number;
  /** No other run is near: nothing to look up. */
  alone: boolean;
}

export interface Run {
  /** Index in manifest.rivers. */
  li: number;
  width: number;
  samples: Sample[];
}

export interface OtherWater {
  run: number;
  /** Distance (m) to the edge of its water: negative inside. */
  edge: number;
  y: number;
}

const CELL = 8;
/** Distances to another water are known up to this far (m) outside it. */
export const JOIN_REACH = 3.5;
/** Water crossing this much higher or lower (m) is another level: a channel over a stream. */
const LEVEL = 1.5;

export class StreamJoins {
  /** Per ground cell: the stations whose cross-section reaches it (run * 65536 + index), and the run if there is just one. */
  private cells = new Map<number, { run: number; list: number[] }>();
  private order = new Map<number, boolean>();

  constructor(private runs: Run[]) {
    runs.forEach((run, ri) => {
      run.samples.forEach((s, i) => {
        this.across(s, (c) => {
          const cell = this.cells.get(c);
          if (!cell) this.cells.set(c, { run: ri, list: [ri * 65536 + i] });
          else {
            if (cell.run !== ri) cell.run = -1;
            cell.list.push(ri * 65536 + i);
          }
        });
      });
    });
    for (const run of runs) {
      for (const s of run.samples) {
        s.alone = true;
        this.across(s, (c) => {
          if (this.cells.get(c)!.run === -1) s.alone = false;
        });
      }
    }
  }

  /** The cells under a station's cross-section, JOIN_REACH beyond the water on both sides. */
  private across(s: Sample, visit: (cell: number) => void): void {
    const width = s.hl + s.hr + JOIN_REACH * 2;
    const n = Math.ceil(width / (CELL * 0.5));
    let last = NaN;
    for (let k = 0; k <= n; k++) {
      const off = (width * k) / n - s.hl - JOIN_REACH;
      const c = this.key(s.x + s.nx * off, s.z + s.nz * off);
      if (c !== last) visit(c);
      last = c;
    }
  }

  private key(x: number, z: number): number {
    return (Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768);
  }

  /** The other runs whose water is near (x, z), at about the height `y`. */
  others(own: number, x: number, z: number, y: number): OtherWater[] {
    const cell = this.cells.get(this.key(x, z));
    if (!cell || cell.run === own) return [];
    const best = new Map<number, { d: number; edge: number; y: number }>();
    for (const id of cell.list) {
      const ri = Math.floor(id / 65536);
      const i = id % 65536;
      if (ri === own) continue;
      const line = this.runs[ri].samples;
      if (i + 1 >= line.length) continue;
      const a = line[i];
      const b = line[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const raw = ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1);
      // Beyond the end of a run there is no water of it
      if ((raw < 0 && i === 0) || (raw > 1 && i + 2 === line.length)) continue;
      const t = Math.max(0, Math.min(1, raw));
      const ox = x - a.x - dx * t;
      const oz = z - a.z - dz * t;
      const d = Math.hypot(ox, oz);
      const known = best.get(ri);
      if (known && known.d <= d) continue;
      const half = ox * a.nx + oz * a.nz >= 0 ? a.hr + (b.hr - a.hr) * t : a.hl + (b.hl - a.hl) * t;
      best.set(ri, { d, edge: d - half, y: a.y + (b.y - a.y) * t });
    }
    const out: OtherWater[] = [];
    for (const [run, o] of best) if (o.edge < JOIN_REACH && Math.abs(o.y - y) < LEVEL) out.push({ run, edge: o.edge, y: o.y });
    return out;
  }

  /** Does run `a` give way to `b`? The wider one stays; of two alike the one that ends in the other gives way. */
  yields(a: number, b: number): boolean {
    const k = a * 65536 + b;
    let known = this.order.get(k);
    if (known === undefined) {
      const wa = this.runs[a].width;
      const wb = this.runs[b].width;
      const ab = this.endsIn(a, b);
      const ba = this.endsIn(b, a);
      known = Math.abs(wa - wb) > 0.1 * Math.max(wa, wb) ? wa < wb : ab !== ba ? ab : a > b;
      this.order.set(k, known);
      this.order.set(b * 65536 + a, !known);
    }
    return known;
  }

  private endsIn(a: number, b: number): boolean {
    const line = this.runs[a].samples;
    return [line[0], line[line.length - 1]].some((s) => this.others(a, s.x, s.z, s.y).some((o) => o.run === b && o.edge < 0.3));
  }

  /** Brings the water of a side stream to the level of the stream it runs into, over its last metres. */
  level(reach: number): void {
    this.runs.forEach((run, ri) => {
      const line = run.samples;
      for (const from of [0, line.length - 1]) {
        const end = line[from];
        const into = this.others(ri, end.x, end.z, end.y).find((o) => o.edge < 0 && this.yields(ri, o.run));
        if (!into) continue;
        const step = from === 0 ? 1 : -1;
        let shore = NaN;
        for (let i = from; i >= 0 && i < line.length; i += step) {
          const s = line[i];
          const there = this.others(ri, s.x, s.z, s.y).find((o) => o.run === into.run);
          if (Number.isNaN(shore) && !(there && there.edge < 0)) shore = s.dist;
          const away = Number.isNaN(shore) ? 0 : Math.abs(s.dist - shore);
          if (away > reach) break;
          const w = 1 - away / reach;
          s.y = Math.max(s.need, s.y + ((there?.y ?? into.y) - s.y) * w * w * (3 - 2 * w));
        }
      }
    });
  }
}
