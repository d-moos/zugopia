/**
 * Bakes every sound off the main thread (about 0.2 s in all), hands them over one by one and ends.
 * Short sounds first: they are the ones a first click or step wants.
 */
import { SOUNDS, type SoundId } from "./synth";

export interface BakedSound {
  id: SoundId;
  channels: Float32Array<ArrayBuffer>[];
}

const ids = Object.keys(SOUNDS) as SoundId[];
for (const long of [false, true]) {
  for (const id of ids) {
    if ("loop" in SOUNDS[id] !== long) continue;
    const channels = SOUNDS[id].bake() as Float32Array<ArrayBuffer>[];
    self.postMessage({ id, channels } satisfies BakedSound, { transfer: channels.map((c) => c.buffer) });
  }
}
self.close();
