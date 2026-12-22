/**
 * The mixing desk: a handful of looping layers with smooth faders, and short single sounds.
 *
 *   loops ─┐
 *   birds, bells ─┴─ ambience (muffled indoors) ─┐
 *   steps, chimes, buttons ──────────────────────┴─ limiter ─ volume ─ out
 *
 * Works on any BaseAudioContext, so the same graph can be rendered offline to measure levels.
 * Everything plays from buffers that synth.ts computed once; one that is not there yet is skipped. A layer has nodes only while it is audible, and
 * the number of single sounds at once is capped, so the audio graph stays small whatever happens.
 */
import { SAMPLE_RATE, SOUNDS, type LoopId, type SoundId } from "./synth";

const MAX_VOICES = 16;
/** Seconds a silent layer keeps its nodes, so walking along the edge of its range does not rebuild it. */
const LAYER_LINGER = 5;
/** The browser's compressor adds about 4 dB of make-up gain; this takes most of it out again. */
const LIMITER_TRIM = 0.75;

/** The surroundings play their loop twice, the second take slower: together they do not repeat for minutes. */
const SECOND_TAKE = 0.93;

interface Layer {
  /** One take (vehicles) or two (surroundings). */
  takes: AudioBufferSourceNode[];
  tone: BiquadFilterNode;
  gain: GainNode;
  pan: StereoPannerNode;
  level: number;
  rate: number;
  hz: number;
  panTo: number;
  silentSince: number;
}

export interface ShotOptions {
  gain?: number;
  rate?: number;
  pan?: number;
  /** Seconds from now. */
  delay?: number;
  /** Part of the surroundings: muffled indoors. */
  outside?: boolean;
}

export class Mixer {
  private readonly buffers = new Map<SoundId, AudioBuffer>();
  private readonly layers = new Map<LoopId, Layer>();
  private readonly ambience: GainNode;
  private readonly walls: BiquadFilterNode;
  private readonly effects: GainNode;
  private readonly volume: GainNode;
  private voices = 0;

  constructor(private readonly ctx: BaseAudioContext) {
    this.volume = ctx.createGain();
    this.volume.gain.value = 0;
    this.volume.connect(ctx.destination);
    const trim = ctx.createGain();
    trim.gain.value = LIMITER_TRIM;
    trim.connect(this.volume);
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.knee.value = 6;
    limiter.ratio.value = 14;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.18;
    limiter.connect(trim);
    this.effects = ctx.createGain();
    this.effects.connect(limiter);
    this.walls = ctx.createBiquadFilter();
    this.walls.type = "lowpass";
    this.walls.frequency.value = 12000;
    this.walls.Q.value = 0.3;
    this.walls.connect(limiter);
    this.ambience = ctx.createGain();
    this.ambience.connect(this.walls);
  }

  setVolume(v: number, fade = 0.05) {
    this.volume.gain.setTargetAtTime(v, this.ctx.currentTime, fade);
  }

  /** Indoors the world outside is only a murmur through the walls. */
  setIndoors(indoors: boolean) {
    const t = this.ctx.currentTime;
    this.ambience.gain.setTargetAtTime(indoors ? 0.3 : 1, t, 0.25);
    this.walls.frequency.setTargetAtTime(indoors ? 420 : 12000, t, 0.25);
  }

  /** Hands over a sound's samples (one array per channel). */
  add(id: SoundId, channels: Float32Array<ArrayBuffer>[]) {
    const buf = this.ctx.createBuffer(channels.length, channels[0].length, SAMPLE_RATE);
    channels.forEach((c, i) => buf.copyToChannel(c, i));
    this.buffers.set(id, buf);
  }

  /** Takes layers that have been silent for a while out of the graph. */
  sweep() {
    const now = this.ctx.currentTime;
    for (const [id, l] of this.layers) {
      if (l.level > 0 || now - l.silentSince < LAYER_LINGER) continue;
      for (const src of l.takes) {
        src.stop();
        src.disconnect();
      }
      l.tone.disconnect();
      l.gain.disconnect();
      l.pan.disconnect();
      this.layers.delete(id);
    }
  }

  /**
   * Moves a layer's fader: `level` 0..1, `rate` = speed and pitch, `hz` = low-pass, `pan` -1..1.
   * `fade` is the time constant in seconds. Unchanged values cost nothing.
   */
  setLayer(id: LoopId, level: number, fade = 0.7, rate = 1, hz = 11000, pan = 0) {
    if (level < 0.004) level = 0;
    const now = this.ctx.currentTime;
    let l = this.layers.get(id);
    if (!l) {
      const buffer = this.buffers.get(id);
      if (level === 0 || !buffer) return;
      const tone = this.ctx.createBiquadFilter();
      tone.type = "lowpass";
      tone.Q.value = 0.4;
      tone.frequency.value = hz;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;
      tone.connect(gain).connect(panner).connect(this.ambience);
      const takes: AudioBufferSourceNode[] = [];
      for (let i = 0; i < buffer.numberOfChannels; i++) {
        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        src.playbackRate.value = i ? rate * SECOND_TAKE : rate;
        src.connect(tone);
        src.start(now, Math.random() * buffer.duration);
        takes.push(src);
      }
      l = { takes, tone, gain, pan: panner, level: 0, rate, hz, panTo: pan, silentSince: now };
      this.layers.set(id, l);
    }
    if (level !== l.level && (level === 0 || Math.abs(level - l.level) > 0.015)) {
      // Two takes together are 3 dB louder than one
      l.gain.gain.setTargetAtTime((level * SOUNDS[id].gain) / Math.sqrt(l.takes.length), now, fade);
      if (level === 0) l.silentSince = now;
      l.level = level;
    }
    if (Math.abs(rate - l.rate) > 0.01) {
      l.takes.forEach((src, i) => src.playbackRate.setTargetAtTime(i ? rate * SECOND_TAKE : rate, now, 0.35));
      l.rate = rate;
    }
    if (Math.abs(hz - l.hz) > l.hz * 0.05) {
      l.tone.frequency.setTargetAtTime(hz, now, 0.6);
      l.hz = hz;
    }
    if (Math.abs(pan - l.panTo) > 0.05) {
      l.pan.pan.setTargetAtTime(pan, now, 0.4);
      l.panTo = pan;
    }
  }

  play(id: SoundId, { gain = 1, rate = 1, pan = 0, delay = 0, outside = false }: ShotOptions = {}) {
    const buffer = this.buffers.get(id);
    if (!buffer || this.voices >= MAX_VOICES || gain < 0.01) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = gain * SOUNDS[id].gain;
    const p = this.ctx.createStereoPanner();
    p.pan.value = pan;
    src.connect(g).connect(p).connect(outside ? this.ambience : this.effects);
    this.voices++;
    src.onended = () => {
      this.voices--;
      src.disconnect();
      g.disconnect();
      p.disconnect();
    };
    src.start(this.ctx.currentTime + delay);
  }

  /** What is playing, for checks from the console. */
  snapshot() {
    const layers: Record<string, number> = {};
    for (const [id, l] of this.layers) layers[id] = +l.level.toFixed(3);
    return { layers, voices: this.voices, sounds: this.buffers.size };
  }
}
