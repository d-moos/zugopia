/**
 * Touch controls on the game canvas: a floating stick for one thumb (bottom left), one finger anywhere
 * else to look around, two fingers to zoom.
 *
 * Every finger is followed by its pointer id, so walking and looking work at the same time. The stick
 * publishes to `touchInput`; the player and the interiors read it next to the keyboard. The HUD draws
 * the stick (ui/hud/TouchControls.tsx) from `stickView`.
 */

/** Read every frame. x: right, z: towards the camera (same axes as D / S), length 0..1. */
export const touchInput = {
  x: 0,
  z: 0,
  /** Thumb pushed well past the ring. */
  turbo: false,
  /** Helicopter buttons, held. */
  up: false,
  down: false,
};

export interface StickView {
  active: boolean;
  /** Where the thumb went down, and its offset from there (CSS px). */
  x: number;
  y: number;
  dx: number;
  dy: number;
  turbo: boolean;
}

let onStick: ((v: StickView) => void) | null = null;
export function setStickListener(fn: ((v: StickView) => void) | null) {
  onStick = fn;
}

export const STICK_RADIUS = 52;
const DEAD_ZONE = 7;
/** Turbo starts here and ends a little earlier, so it does not flicker on the edge. */
const TURBO_ON = STICK_RADIUS * 1.55;
const TURBO_OFF = STICK_RADIUS * 1.3;
/** A second finger this soon after an unmoved stick thumb means "pinch", not "walk". */
const PINCH_GRACE_MS = 260;

export interface TouchCallbacks {
  /** False while a dialogue or menu is open. */
  canPlay: () => boolean;
  /** Finger moved sideways by dx CSS px. */
  onLook: (dx: number) => void;
  /** Factor for the camera distance (< 1 zooms in). */
  onZoom: (factor: number) => void;
}

export function installTouchInput(canvas: HTMLCanvasElement, cb: TouchCallbacks) {
  const looking = new Map<number, { x: number; y: number }>();
  let lastLookDown = -Infinity;
  const stick = { id: -1, x: 0, y: 0, dx: 0, dy: 0, since: 0, moved: false };

  const publish = () => {
    const active = stick.id !== -1;
    const len = Math.hypot(stick.dx, stick.dy);
    if (!active || len < DEAD_ZONE) {
      touchInput.x = 0;
      touchInput.z = 0;
      touchInput.turbo = false;
    } else {
      const strength = Math.min(1, (len - DEAD_ZONE) / (STICK_RADIUS - DEAD_ZONE));
      touchInput.x = (stick.dx / len) * strength;
      touchInput.z = (stick.dy / len) * strength;
      touchInput.turbo = len > (touchInput.turbo ? TURBO_OFF : TURBO_ON);
    }
    onStick?.({ active, x: stick.x, y: stick.y, dx: stick.dx, dy: stick.dy, turbo: touchInput.turbo });
  };

  const releaseStick = () => {
    stick.id = -1;
    stick.dx = 0;
    stick.dy = 0;
    publish();
  };

  const reset = () => {
    looking.clear();
    touchInput.up = false;
    touchInput.down = false;
    releaseStick();
  };

  const inStickArea = (e: PointerEvent) =>
    e.clientX < window.innerWidth * 0.5 && e.clientY > window.innerHeight * 0.45;

  canvas.style.touchAction = "none";

  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" || !cb.canPlay()) return;
    if (stick.id === -1 && looking.size === 0 && inStickArea(e)) {
      Object.assign(stick, { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0, since: e.timeStamp, moved: false });
      publish();
      return;
    }
    if (stick.id === -1 && looking.size === 1 && inStickArea(e)) {
      // Looking first, walking second. Two fingers put down together are a pinch.
      const [first] = looking.values();
      const together = e.timeStamp - lastLookDown < PINCH_GRACE_MS && Math.hypot(first.x - e.clientX, first.y - e.clientY) < 260;
      if (!together) {
        Object.assign(stick, { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0, since: e.timeStamp, moved: false });
        publish();
        return;
      }
    }
    if (stick.id !== -1 && !stick.moved && looking.size === 0 && e.timeStamp - stick.since < PINCH_GRACE_MS) {
      looking.set(stick.id, { x: stick.x + stick.dx, y: stick.y + stick.dy });
      releaseStick();
    }
    if (looking.size < 2) {
      looking.set(e.pointerId, { x: e.clientX, y: e.clientY });
      lastLookDown = e.timeStamp;
    }
  });

  window.addEventListener("pointermove", (e) => {
    if (e.pointerId === stick.id) {
      stick.dx = e.clientX - stick.x;
      stick.dy = e.clientY - stick.y;
      if (Math.hypot(stick.dx, stick.dy) > DEAD_ZONE) stick.moved = true;
      publish();
      return;
    }
    const p = looking.get(e.pointerId);
    if (!p) return;
    if (looking.size === 1) {
      if (cb.canPlay()) cb.onLook(e.clientX - p.x);
    } else {
      const other = [...looking.entries()].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(p.x - other.x, p.y - other.y);
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      if (cb.canPlay() && before > 12 && after > 12) cb.onZoom(before / after);
    }
    p.x = e.clientX;
    p.y = e.clientY;
  });

  const release = (e: PointerEvent) => {
    if (e.pointerId === stick.id) releaseStick();
    looking.delete(e.pointerId);
  };
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);
  window.addEventListener("blur", reset);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) reset();
  });

  // Safari zooms the page on a pinch over the HUD even when the page asks it not to
  for (const type of ["gesturestart", "gesturechange"]) {
    document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  }
}
