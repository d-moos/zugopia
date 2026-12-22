/**
 * Every sound of the game, computed as plain sample arrays (no audio files).
 *
 * Pure functions of a fixed seed: no Web Audio, no game state. bake.worker.ts runs them all once in the
 * background; from then on mixer.ts only plays finished buffers, so a sound costs next to nothing.
 *
 * 24 kHz is plenty for these soft sounds and halves both memory and baking time.
 */
export const SAMPLE_RATE = 24000;
const SR = SAMPLE_RATE;
const TAU = Math.PI * 2;

/** All loops leave the bakery equally loud (RMS), all single sounds with the same peak: `gain` does the mixing. */
export const LOOP_RMS = 0.1;
export const SHOT_PEAK = 0.5;

export interface Sound {
  /** One channel (played as mono) or two. */
  bake: () => Float32Array[];
  /** Level in the mix at "Normal", full strength. */
  gain: number;
  loop?: boolean;
}

// ---------------------------------------------------------------- building blocks

type Rnd = () => number;

function random(seed: number): Rnd {
  let s = seed | 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

const seconds = (t: number) => Math.round(t * SR);

function lowpass(x: Float32Array, hz: number): Float32Array {
  const a = 1 - Math.exp((-TAU * hz) / SR);
  let y = 0;
  for (let i = 0; i < x.length; i++) x[i] = y += a * (x[i] - y);
  return x;
}

function highpass(x: Float32Array, hz: number): Float32Array {
  const a = 1 - Math.exp((-TAU * hz) / SR);
  let y = 0;
  for (let i = 0; i < x.length; i++) {
    y += a * (x[i] - y);
    x[i] -= y;
  }
  return x;
}

/** Filtered noise whose end runs into its start, so it can loop without a seam. */
function loopNoise(n: number, rnd: Rnd, shape: (x: Float32Array) => void): Float32Array {
  const fade = seconds(0.4);
  const x = new Float32Array(n + fade);
  for (let i = 0; i < x.length; i++) x[i] = rnd() * 2 - 1;
  shape(x);
  const out = x.slice(0, n);
  for (let i = 0; i < fade; i++) {
    const t = (i / fade) * Math.PI * 0.5;
    out[i] = x[i] * Math.sin(t) + x[n + i] * Math.cos(t);
  }
  return out;
}

/** Loops: what runs past the end goes on at the start. Single sounds: it is cut (shot() fades the end). */
let wrap = false;

/** A sine that glides from f0 to f1 under a soft bump (`decay` 0) or a struck, dying envelope. */
function addTone(
  out: Float32Array,
  at: number,
  dur: number,
  f0: number,
  f1: number,
  amp: number,
  decay = 0,
  vibratoHz = 0,
  vibrato = 0
) {
  const start = seconds(at);
  const n = seconds(dur);
  const end = wrap ? n : Math.min(n, out.length - start);
  const attack = Math.min(n * 0.3, SR * 0.004);
  let phase = 0;
  for (let i = 0; i < end; i++) {
    const t = i / n;
    let f = f0 + (f1 - f0) * t;
    if (vibrato) f *= 1 + vibrato * Math.sin((TAU * vibratoHz * i) / SR);
    phase += (TAU * f) / SR;
    let env: number;
    if (decay) {
      // The last tenth goes to zero, so a tail that is cut short never clicks
      env = Math.min(1, i / attack) * Math.exp(-i / (decay * SR)) * Math.min(1, (1 - t) * 10);
    } else {
      const s = Math.sin(Math.PI * t);
      env = s * s;
    }
    out[(start + i) % out.length] += Math.sin(phase) * env * amp;
  }
}

/** A short puff of filtered noise with a soft start. */
function addPuff(out: Float32Array, rnd: Rnd, at: number, attack: number, decay: number, hz: number, amp: number, lowCut = 0) {
  const start = seconds(at);
  const n = seconds(attack + decay * 5);
  const end = wrap ? n : Math.min(n, out.length - start);
  const a = 1 - Math.exp((-TAU * hz) / SR);
  const b = lowCut ? 1 - Math.exp((-TAU * lowCut) / SR) : 0;
  const rise = Math.max(1, attack * SR);
  let y = 0;
  let low = 0;
  for (let i = 0; i < end; i++) {
    y += a * (rnd() * 2 - 1 - y);
    low += b * (y - low);
    const env = i < rise ? i / rise : Math.exp(-(i - rise) / (decay * SR)) * Math.min(1, ((n - i) / n) * 8);
    out[(start + i) % out.length] += (y - low) * env * amp;
  }
}

/** Two ears from one take: the right one hears it half a loop later, with some of both on each side. */
function wide(x: Float32Array): Float32Array[] {
  const n = x.length;
  const h = n >> 1;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const other = x[(i + h) % n];
    l[i] = x[i] + other * 0.4;
    r[i] = other + x[i] * 0.4;
  }
  return [l, r];
}

function normalizeLoop(ch: Float32Array[]): Float32Array[] {
  let sum = 0;
  let n = 0;
  for (const x of ch) {
    for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
    n += x.length;
  }
  const k = LOOP_RMS / Math.sqrt(sum / n || 1);
  for (const x of ch) for (let i = 0; i < x.length; i++) x[i] *= k;
  return ch;
}

function normalizeShot(x: Float32Array): Float32Array[] {
  let peak = 0;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  const k = SHOT_PEAK / (peak || 1);
  for (let i = 0; i < x.length; i++) x[i] *= k;
  return [x];
}

const loop = (gain: number, make: () => Float32Array[]): Sound => ({
  gain,
  loop: true,
  bake: () => {
    wrap = true;
    return normalizeLoop(make());
  },
});
const shot = (gain: number, length: number, make: (out: Float32Array) => void): Sound => ({
  gain,
  bake: () => {
    wrap = false;
    const out = new Float32Array(seconds(length));
    make(out);
    const tail = Math.min(out.length >> 2, seconds(0.06));
    for (let i = 0; i < tail; i++) out[out.length - 1 - i] *= i / tail;
    return normalizeShot(out);
  },
});

// ---------------------------------------------------------------- ambience loops

function wind(): Float32Array[] {
  const n = seconds(9.1);
  const x = loopNoise(n, random(11), (b) => {
    lowpass(lowpass(b, 620), 620);
    highpass(b, 70);
  });
  for (let i = 0; i < n; i++) {
    const p = (TAU * i) / n; // whole cycles per loop: the swell has no seam either
    x[i] *= 0.7 + 0.2 * Math.sin(p * 2 + 1) + 0.14 * Math.sin(p * 5 + 2.6);
  }
  return wide(x);
}

/** Small waves running up a quay: a soft bed and one lap every second or two. */
function lake(): Float32Array[] {
  const rnd = random(23);
  const T = 10.7;
  const x = loopNoise(seconds(T), rnd, (b) => highpass(lowpass(lowpass(b, 420), 900), 90));
  for (let i = 0; i < x.length; i++) x[i] *= 0.5;
  for (let t = 0.2; t < T - 0.5; t += 1.0 + rnd() * 0.9) {
    const size = 0.55 + rnd() * 0.45;
    addPuff(x, rnd, t, 0.22 + rnd() * 0.16, 0.2, 720, size, 160);
    addPuff(x, rnd, t + 0.24, 0.16, 0.3, 380, size * 0.9, 90);
    for (let k = 0; k < 3; k++) {
      const f = 420 + rnd() * 420;
      addTone(x, t + 0.25 + rnd() * 0.5, 0.05 + rnd() * 0.05, f, f * 1.5, 0.035 * size, 0.02);
    }
  }
  return wide(x);
}

/** A brook is mostly bubbles: hundreds of tiny rising blips over a thin wash. */
function stream(): Float32Array[] {
  const rnd = random(37);
  const T = 6.3;
  const x = loopNoise(seconds(T), rnd, (b) => highpass(lowpass(b, 1100), 350));
  for (let i = 0; i < x.length; i++) x[i] *= 0.32;
  for (let k = 0; k < 260; k++) {
    const f = 380 + rnd() * rnd() * 1300;
    const a = rnd();
    addTone(x, rnd() * T, 0.03 + rnd() * 0.07, f, f * (1.2 + rnd() * 0.5), 0.03 + a * a * 0.17, 0.018 + rnd() * 0.02);
  }
  return wide(lowpass(x, 3800));
}

function rain(): Float32Array[] {
  const rnd = random(41);
  const T = 5.3;
  const x = loopNoise(seconds(T), rnd, (b) => highpass(lowpass(b, 4200), 700));
  for (let i = 0; i < x.length; i++) x[i] *= 0.5;
  for (let k = 0; k < 420; k++) {
    const f = 1300 + rnd() * 2300;
    const a = rnd();
    addTone(x, rnd() * T, 0.02, f, f * 0.8, a * a * 0.3, 0.004);
  }
  return wide(lowpass(x, 6000));
}

/** Three crickets, each with its own pitch and pace (a whole number of chirps per loop). */
function crickets(): Float32Array[] {
  const rnd = random(53);
  const T = 8.3;
  const x = new Float32Array(seconds(T));
  for (const [f, chirps, amp] of [
    [3950, 13, 1],
    [4330, 11, 0.6],
    [4180, 17, 0.4],
  ]) {
    const offset = rnd() * T;
    for (let c = 0; c < chirps; c++) {
      const at = (offset + (c * T) / chirps + rnd() * 0.03) % T;
      const loud = amp * (0.75 + rnd() * 0.25);
      for (let p = 0; p < 4; p++) addTone(x, at + p * 0.034, 0.026, f, f * 0.99, loud * (0.6 + p * 0.13));
    }
  }
  return wide(x);
}

// ---------------------------------------------------------------- vehicle loops (mono: they sit on the player)

function rotor(): Float32Array[] {
  const rnd = random(61);
  const n = seconds(2);
  const x = loopNoise(n, rnd, (b) => lowpass(lowpass(b, 420), 420));
  const beats = 22;
  for (let i = 0; i < n; i++) {
    const t = ((i * beats) / n) % 1;
    const blade = Math.exp(-t * 3.2) * Math.min(1, t * 14);
    x[i] = x[i] * (0.25 + blade) + Math.sin(((TAU * i) / n) * 124) * blade * 0.05;
  }
  return [x];
}

function boat(): Float32Array[] {
  const rnd = random(67);
  const n = seconds(2);
  const x = loopNoise(n, rnd, (b) => highpass(lowpass(b, 700), 160));
  for (let i = 0; i < n; i++) x[i] *= 0.22;
  for (let k = 0; k < 24; k++) {
    const a = 0.8 + rnd() * 0.2;
    addTone(x, (k * 2) / 24, 0.08, 104, 74, 0.34 * a, 0.022);
    addPuff(x, rnd, (k * 2) / 24, 0.003, 0.014, 620, 0.55 * a);
  }
  return [x];
}

/** Freewheel ticks over a little tyre noise. */
function bike(): Float32Array[] {
  const rnd = random(71);
  const T = 1.5;
  const x = loopNoise(seconds(T), rnd, (b) => highpass(lowpass(b, 520), 120));
  for (let i = 0; i < x.length; i++) x[i] *= 0.16;
  for (let k = 0; k < 27; k++) {
    addTone(x, (k * T) / 27, 0.012, 2300, 1900, 0.2 + rnd() * 0.06, 0.0022);
    addPuff(x, rnd, (k * T) / 27, 0.0005, 0.002, 2600, 0.3);
  }
  return [x];
}

/** Wheels on rails heard from beside the track: a low roll and the soft da-dum of the joints. */
function train(): Float32Array[] {
  const rnd = random(73);
  const T = 3.2;
  const x = loopNoise(seconds(T), rnd, (b) => highpass(lowpass(lowpass(b, 300), 520), 55));
  for (let k = 0; k < 4; k++) {
    for (const [late, amp] of [
      [0, 1],
      [0.13, 0.75],
    ]) {
      const at = (k * T) / 4 + late;
      addTone(x, at, 0.16, 118, 82, 0.13 * amp, 0.035);
      addPuff(x, rnd, at, 0.006, 0.022, 480, 0.4 * amp);
    }
  }
  return [x];
}

// ---------------------------------------------------------------- single sounds

const stepGrass = (seed: number) =>
  shot(0.2, 0.2, (x) => {
    const rnd = random(seed);
    addPuff(x, rnd, 0, 0.012, 0.022, 1500, 1, 350);
    addPuff(x, rnd, 0.03 + rnd() * 0.02, 0.012, 0.018, 1900, 0.6, 500);
    addTone(x, 0, 0.07, 105, 70, 0.16, 0.02);
  });

const stepStone = (seed: number) =>
  shot(0.2, 0.14, (x) => {
    const rnd = random(seed);
    const f = 185 + rnd() * 30;
    addTone(x, 0, 0.09, f, f * 0.7, 0.8, 0.016);
    addPuff(x, rnd, 0, 0.002, 0.008, 1500, 0.9);
  });

const stepWood = (seed: number) =>
  shot(0.2, 0.18, (x) => {
    const rnd = random(seed);
    const f = 225 + rnd() * 35;
    addTone(x, 0, 0.14, f, f * 0.92, 0.7, 0.024);
    addTone(x, 0, 0.07, f * 2.3, f * 2.2, 0.2, 0.01);
    addPuff(x, rnd, 0, 0.002, 0.007, 900, 0.7);
  });

/** Soft struck bar (between a marimba and a celesta): the voice of all the little melodies. */
function note(x: Float32Array, at: number, f: number, amp: number, decay: number) {
  const len = decay * 4.5;
  addTone(x, at, len, f, f, amp, decay);
  addTone(x, at, len * 0.6, f * 2, f * 2, amp * 0.22, decay * 0.5);
  addTone(x, at, len * 0.25, f * 4, f * 4, amp * 0.09, decay * 0.14);
}

/** Notes of C major by name, so the melodies read as such. */
const N = { G4: 392, A4: 440, C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880, C6: 1046.5, E6: 1318.5 };

function melody(gain: number, length: number, notes: [at: number, hz: number, amp: number, decay: number][]): Sound {
  return shot(gain, length, (x) => {
    for (const [at, hz, amp, decay] of notes) note(x, at, hz, amp, decay);
    // Two faint echoes give the dry tones a little room
    const d = seconds(0.17);
    for (let i = d; i < x.length; i++) x[i] += x[i - d] * 0.2;
  });
}

/** Church bell: the partials of a tuned minor-third bell, the high ones dying first. */
const bell = (gain: number, f: number) =>
  shot(gain, 4.2, (x) => {
    for (const [ratio, amp, decay] of [
      [0.5, 0.45, 1.5],
      [1, 0.7, 1.05],
      [1.2, 0.55, 0.85],
      [1.5, 0.28, 0.6],
      [2, 0.6, 0.55],
      [2.66, 0.2, 0.28],
      [4, 0.1, 0.12],
    ]) {
      addTone(x, 0, Math.min(4.15, decay * 5), f * ratio, f * ratio, amp, decay);
    }
  });

/** Lake steamer far out: a soft two-note horn, and the hills giving a little of it back. */
const shipHorn = shot(0.13, 4.2, (x) => {
  for (const [f, amp] of [
    [174.6, 1],
    [220, 0.75],
  ]) {
    for (const [k, part] of [
      [1, 1],
      [2, 0.42],
      [3, 0.2],
      [4, 0.07],
    ]) {
      addTone(x, 0, 2.3, f * k * 0.994, f * k, amp * part);
      addTone(x, 0.02, 2.2, f * k * 1.003, f * k * 1.004, amp * part * 0.5); // a second pipe, a hair sharp
    }
  }
  for (let i = x.length - 1, d = seconds(1.3); i >= d; i--) x[i] += x[i - d] * 0.16;
});

/** One cow grazing: a few dull clanks of the same bell. */
const cowbell = (seed: number, f: number) =>
  shot(0.12, 2.6, (x) => {
    const rnd = random(seed);
    for (let t = 0; t < 1.9; t += 0.16 + rnd() * 0.5) {
      const a = 0.45 + rnd() * 0.55;
      for (const [ratio, amp, decay] of [
        [1, 0.7, 0.1],
        [1.52, 0.5, 0.075],
        [2.31, 0.28, 0.045],
        [3.4, 0.1, 0.02],
      ]) {
        addTone(x, t, decay * 5.5, f * ratio, f * ratio * 0.998, amp * a, decay);
      }
    }
  });

/** Great tit: two notes, a few times. */
const birdTit = shot(0.095, 1.4, (x) => {
  for (let k = 0; k < 4; k++) {
    addTone(x, k * 0.31, 0.11, 3750, 3650, 0.8);
    addTone(x, k * 0.31 + 0.13, 0.13, 2850, 2780, 1);
  }
});

/** Blackbird: slow flute notes and a thin twitter at the end. */
const birdBlackbird = shot(0.105, 2.1, (x) => {
  addTone(x, 0, 0.24, 1850, 2050, 1);
  addTone(x, 0.27, 0.2, 2300, 1950, 0.9);
  addTone(x, 0.52, 0.34, 1650, 1720, 1, 0, 18, 0.012);
  addTone(x, 0.92, 0.18, 2100, 2500, 0.8);
  addTone(x, 1.12, 0.26, 2250, 1800, 0.8);
  for (let k = 0; k < 5; k++) addTone(x, 1.45 + k * 0.075, 0.06, 3900 - k * 190, 3300 - k * 120, 0.28);
});

/** Chaffinch: a trill that falls and speeds up, then a flourish. */
const birdChaffinch = shot(0.08, 1.9, (x) => {
  let t = 0;
  for (let k = 0; k < 13; k++) {
    const f = 4100 - k * 125;
    addTone(x, t, 0.07, f * 1.12, f * 0.92, 0.45 + k * 0.035);
    t += 0.125 - k * 0.004;
  }
  addTone(x, t + 0.02, 0.1, 2300, 3300, 0.9);
  addTone(x, t + 0.13, 0.13, 3200, 2200, 0.8);
});

/** Robin: thin, high, hesitant. */
const birdRobin = shot(0.062, 2.0, (x) => {
  const rnd = random(83);
  let t = 0;
  while (t < 1.7) {
    const f = 3000 + rnd() * 1900;
    const d = 0.05 + rnd() * 0.13;
    addTone(x, t, d, f, f * (0.82 + rnd() * 0.36), 0.4 + rnd() * 0.5, 0, 30, rnd() * 0.02);
    t += d + (rnd() < 0.25 ? 0.16 : 0.015);
  }
});

/** House sparrow: plain cheeps. */
const birdSparrow = shot(0.062, 1.1, (x) => {
  for (const [at, f] of [
    [0, 2900],
    [0.3, 3050],
    [0.72, 2850],
  ]) {
    addTone(x, at, 0.05, f * 0.85, f * 1.2, 0.9);
    addTone(x, at + 0.045, 0.07, f * 1.2, f * 0.88, 1);
  }
});

export const SOUNDS = {
  wind: loop(0.24, wind),
  lake: loop(0.19, lake),
  stream: loop(0.17, stream),
  rain: loop(0.17, rain),
  crickets: loop(0.07, crickets),
  rotor: loop(0.42, rotor),
  boat: loop(0.32, boat),
  bike: loop(0.14, bike),
  train: loop(0.3, train),

  stepGrass0: stepGrass(101),
  stepGrass1: stepGrass(103),
  stepGrass2: stepGrass(107),
  stepStone0: stepStone(109),
  stepStone1: stepStone(113),
  stepStone2: stepStone(127),
  stepWood0: stepWood(131),
  stepWood1: stepWood(137),
  stepWood2: stepWood(139),
  hop: shot(0.1, 0.18, (x) => addTone(x, 0, 0.17, 270, 540, 1)),

  click: shot(0.2, 0.09, (x) => {
    addTone(x, 0, 0.08, 640, 560, 0.8, 0.012);
    addTone(x, 0, 0.03, 1500, 1350, 0.25, 0.005);
  }),
  page: shot(0.09, 0.3, (x) => {
    const rnd = random(149);
    addPuff(x, rnd, 0, 0.07, 0.03, 2600, 1, 700);
    addPuff(x, rnd, 0.09, 0.03, 0.025, 1700, 0.6, 500);
  }),
  blip: shot(0.085, 0.08, (x) => {
    addTone(x, 0, 0.075, 430, 450, 1);
    addTone(x, 0, 0.06, 860, 900, 0.22);
  }),

  item: melody(0.24, 0.8, [
    [0, N.G5, 0.7, 0.1],
    [0.08, N.C6, 0.9, 0.16],
  ]),
  questNew: melody(0.3, 1.7, [
    [0, N.G4, 0.7, 0.22],
    [0.13, N.C5, 0.8, 0.24],
    [0.26, N.E5, 1, 0.34],
  ]),
  questUpdated: melody(0.26, 1.1, [
    [0, N.E5, 0.8, 0.16],
    [0.12, N.G5, 0.9, 0.24],
  ]),
  questDone: melody(0.32, 2.4, [
    [0, N.C5, 0.7, 0.2],
    [0.12, N.E5, 0.75, 0.2],
    [0.24, N.G5, 0.8, 0.24],
    [0.4, N.C6, 1, 0.42],
    [0.4, N.E5, 0.45, 0.42],
    [0.62, N.E6, 0.4, 0.36],
  ]),
  discovered: melody(0.26, 2.4, [
    [0, N.A4, 0.6, 0.4],
    [0.18, N.D5, 0.7, 0.4],
    [0.36, N.E5, 0.7, 0.4],
    [0.6, N.A5, 0.75, 0.4],
  ]),

  bellHour: bell(0.17, 311),
  bellQuarter: bell(0.12, 466),
  shipHorn,
  cowbell0: cowbell(151, 520),
  cowbell1: cowbell(157, 655),
  cowbell2: cowbell(163, 790),

  bird0: birdTit,
  bird1: birdBlackbird,
  bird2: birdChaffinch,
  bird3: birdRobin,
  bird4: birdSparrow,
} satisfies Record<string, Sound>;

export type SoundId = keyof typeof SOUNDS;
export type LoopId = "wind" | "lake" | "stream" | "rain" | "crickets" | "rotor" | "boat" | "bike" | "train";
export const BIRDS: SoundId[] = ["bird0", "bird1", "bird2", "bird3", "bird4"];
export const COWBELLS: SoundId[] = ["cowbell0", "cowbell1", "cowbell2"];
export const STEPS = {
  grass: ["stepGrass0", "stepGrass1", "stepGrass2"],
  stone: ["stepStone0", "stepStone1", "stepStone2"],
  wood: ["stepWood0", "stepWood1", "stepWood2"],
} satisfies Record<string, SoundId[]>;
