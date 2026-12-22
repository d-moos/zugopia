/**
 * Lowers the drawing resolution on a phone that cannot keep up, one step at a time.
 *
 * A step that does not make the game faster is taken back and nothing more is tried: then the limit is
 * elsewhere (many triangles, or Low Power Mode, which holds Safari at 30 pictures a second).
 */
const STEP = 0.82;
const MIN_SCALE = 0.55;
const SLOW_FPS = 42;
/** Seconds measured per decision; the first ones after start or a map load are not counted. */
const WINDOW_S = 4;
const WARM_UP_S = 12;

export class AdaptiveResolution {
  private scale = 1;
  private done = false;
  private time = -WARM_UP_S;
  private frames = 0;
  /** Frame rate before the step that is being judged. */
  private before = 0;

  constructor(private readonly apply: (scale: number) => void) {}

  /** Call once per drawn frame of the open world with the real time since the last one (s). */
  public frame(dt: number) {
    if (this.done || dt > 0.5) return; // a long gap is a hidden page or a load, not a slow frame
    this.time += dt;
    if (this.time < 0) return;
    this.frames++;
    if (this.time < WINDOW_S) return;
    const fps = this.frames / this.time;
    this.time = -1; // let the new size settle
    this.frames = 0;

    if (this.before > 0 && fps < this.before * 1.08) {
      this.set(this.scale / STEP);
      this.done = true;
      return;
    }
    this.before = 0;
    if (fps >= SLOW_FPS || this.scale * STEP < MIN_SCALE) return;
    this.before = fps;
    this.set(this.scale * STEP);
  }

  private set(scale: number) {
    this.scale = scale;
    this.apply(scale);
  }
}
