/**
 * Fits the mouth of a road underpass into the ramp that leads down to it, as the ground is drawn.
 * Only the mouth stands in the open: its lid ends where the ground closes over it, just below the street
 * (and so below any track or platform on that ground).
 */

/** Drawn ground above the road level, `side` m across the bore and `into` m along it (+ = inwards). */
export type BoreGround = (side: number, into: number) => number;

export interface UnderpassMouth {
  /** Where the mouth stands along the bore, and how far the lid reaches in from there (m). */
  off: number;
  len: number;
  /** Top of the lid over the centre line and its rise across the bore (m per m), on a sloping street. */
  top: number;
  tilt: number;
  /** Height of the opening above the road over the centre line; its top leans with the lid (m). */
  openH: number;
}

/** The lid stays this far (m) under the ground that closes over it. */
const UNDER_GROUND = 0.06;
const LID = 0.35;
const MAX_TILT = 0.3;
/** A lower opening is no underpass: there the height model has no ramp, or hardly any ground over the road. */
const MIN_OPENING = 1.4;
/** At least this much of it (m) has to show above the ground in front, and this much is enough. */
const MIN_SHOWN = 0.8;
const GOOD_SHOWN = 1.6;
/** Longest piece of lid in the open (m). Where a ramp climbs slowly, the mouth moves in instead. */
const MAX_OPEN_LID = 8;
/** The lid goes on this far (m) under the ground. */
const TUCK = 0.8;
/** How far out (m) the foot of the ramp is looked for. */
const RAMP = 10;

/** `reach`: how far in the ground is looked at (half way to the other mouth on a short underpass). */
export function fitUnderpass(ground: BoreGround, openW: number, outerW: number, reach: number): UnderpassMouth | null {
  // Highest plane that the ground still covers where the lid ends
  const lidAt = (into: number) => {
    const h = [-0.5, -0.25, 0, 0.25, 0.5].map((s) => Math.min(ground(s * outerW, into), ground(s * outerW, into + TUCK)));
    const tilt = Math.max(-MAX_TILT, Math.min(MAX_TILT, (h[4] - h[0]) / outerW));
    return { tilt, level: Math.min(...h.map((v, i) => v - tilt * (i / 4 - 0.5) * outerW)) };
  };
  const ramp = (into: number) => [-0.3, 0, 0.3].reduce((sum, s) => sum + ground(s * openW, into), 0) / 3;

  // Foot of the ramp. (The drawn ground does not reach the road level in a narrow cutting.)
  let foot = Infinity;
  for (let d = Math.min(4, reach); d >= -RAMP; d -= 0.5) foot = Math.min(foot, ramp(d));
  // Street level: where the climbing ground flattens out and leaves enough room below, else its highest point
  let street = 0;
  let lid = lidAt(0);
  for (let d = 0; d <= reach; d += 0.5) {
    const here = lidAt(d);
    // (5 cm more headroom is worth 1 m more lid)
    if (here.level > lid.level + (d - street) * 0.05) {
      lid = here;
      street = d;
    }
    if (here.level - LID - foot >= GOOD_SHOWN && lidAt(d + 2).level - here.level < 0.25) break;
  }
  const top = lid.level - UNDER_GROUND;
  const openH = Math.min(openW < 4.2 ? 3.2 : 4.4, top - LID);
  if (openH < MIN_OPENING || foot > openH * 0.55 || openH - foot < MIN_SHOWN) return null;

  // The mouth stands at the surveyed portal, where the walls and stairs beside it end. It moves out to where
  // the ramp is low enough not to fill the opening, or in if the lid would lie in the open for too long.
  const low = Math.max(foot + (openH - foot) * 0.35, openH - GOOD_SHOWN);
  let off = Math.max(0, street - MAX_OPEN_LID);
  while (off > -RAMP && ramp(off) > low) off -= 0.5;
  return { off, len: street + TUCK - off, top, tilt: lid.tilt, openH };
}
