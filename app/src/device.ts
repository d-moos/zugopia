/**
 * Phone / tablet detection and the lighter budget those devices get. Decided once at start-up.
 *
 * `?touch=1` / `?touch=0` forces it (to test the phone version on a computer). A laptop with a touch
 * screen counts as a computer: its main pointer is the mouse or trackpad.
 */
function detectTouch(): boolean {
  const forced = new URLSearchParams(window.location.search).get("touch");
  if (forced === "1") return true;
  if (forced === "0") return false;
  return navigator.maxTouchPoints > 0 && window.matchMedia("(pointer: coarse)").matches;
}

export const IS_TOUCH = detectTouch();

export interface DeviceBudget {
  /** Chunk centre to player (m): loaded within `load`, dropped beyond `evict`. */
  load: number;
  evict: number;
  /** Chunk centre to player (m) within which windows and doors are drawn / shadows are cast. */
  details: number;
  shadows: number;
  /** Beyond this distance (m), or this camera distance (m), trees get their simple crowns. */
  farTrees: number;
  farTreesZoom: number;
  shadowMap: number;
  /** Highest device pixel ratio per graphics preset. */
  maxDpr: { fast: number; balanced: number; ultra: number };
}

const COMPUTER: DeviceBudget = {
  load: 1050,
  evict: 1380,
  details: 580,
  shadows: 450,
  farTrees: 520,
  farTreesZoom: 480,
  shadowMap: 2048,
  maxDpr: { fast: 1.15, balanced: 1.5, ultra: 2 },
};

/** A phone has little memory and a small screen: fewer chunks, sharper pixels. */
const PHONE: DeviceBudget = {
  load: 720,
  evict: 900,
  details: 420,
  shadows: 360,
  farTrees: 260,
  farTreesZoom: 160,
  shadowMap: 1024,
  maxDpr: { fast: 1.25, balanced: 1.75, ultra: 2 },
};

export const BUDGET = IS_TOUCH ? PHONE : COMPUTER;
