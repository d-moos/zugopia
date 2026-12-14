/**
 * Label layout for the official place names on the Book map (placeNames.ts): style by kind and
 * importance, reveal by zoom, and greedy declutter (most important first, no overlaps, landmark pins
 * reserved first). Layout is done in scaled basemap pixels (basemap px * scale), so it depends on the
 * zoom only, not on panning: add the view translation when rendering.
 */
import type { Landmark } from "./landmarks";
import type { PlaceName } from "./placeNames";
import { worldToMap } from "./mapData";

export type LabelStyle = "town" | "quarter" | "district" | "minor" | "water" | "forest" | "poi" | "summit" | "muni";

export interface MapLabel {
  key: string;
  text: string;
  style: LabelStyle;
  size: number;
  /** Centre in scaled basemap pixels (add view.tx / view.ty for screen). */
  mx: number;
  my: number;
}

interface StyleSpec {
  style: LabelStyle;
  size: number;
  /** Extra width per character (letter-spacing, caps), as a fraction of the font size. */
  track: number;
  /** Shown from this zoom factor (scale / fit-to-panel scale). */
  minZoom: number;
}

function styleFor(p: PlaceName): StyleSpec {
  if (p.kind === "lake") return { style: "water", size: 17, track: 0.08, minZoom: 0 };
  if (p.kind === "town" && p.imp >= 5) return { style: "town", size: 17, track: 0.3, minZoom: 0 };
  if (p.kind === "municipality") return { style: "muni", size: 12, track: 0.3, minZoom: 0 };
  if (p.kind === "town" || p.kind === "quarter") return { style: "quarter", size: 14, track: 0.02, minZoom: 0 };
  if (p.kind === "forest") return { style: "forest", size: 12.5, track: 0.1, minZoom: 1.2 };
  if (p.kind === "stream") return { style: "water", size: 10.5, track: 0, minZoom: 2.4 };
  if (p.kind === "summit" || p.kind === "pass") return { style: "summit", size: 11, track: 0, minZoom: 1.6 };
  if (p.kind === "poi") return { style: "poi", size: 10.5, track: 0, minZoom: p.imp >= 2 ? 2.6 : 4 };
  if (p.kind === "field" || p.kind === "street" || p.kind === "terrain")
    return { style: "minor", size: 10.5, track: 0, minZoom: p.imp >= 2 ? 2.2 : 3 };
  // district / hamlet
  return p.imp >= 3
    ? { style: "district", size: 12, track: 0, minZoom: 1.25 }
    : { style: "district", size: 11, track: 0, minZoom: 2 };
}

const CHAR_W = 0.56; // average glyph width / font size for the rounded display font
const PAD = 3;

type Box = [number, number, number, number];
const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * @param scale  view scale (CSS px per basemap px)
 * @param fit    the scale at which the whole map fits the panel (zoom factor = scale / fit)
 * @param pins   landmark pins whose dot + label are reserved first; `label` is the text they show
 */
export function layoutMapLabels(
  places: PlaceName[],
  scale: number,
  fit: number,
  pins: { l: Landmark; label: string }[]
): MapLabel[] {
  if (scale <= 0 || fit <= 0) return [];
  const zoom = scale / fit;
  const taken: Box[] = [];
  for (const { l, label } of pins) {
    const p = worldToMap(l.x, l.z);
    const sx = p.px * scale;
    const sy = p.py * scale;
    taken.push([sx - 10, sy - 10, sx + 14 + label.length * 7.2, sy + 10]);
  }
  // A pin already names a place when its label shows the same text, or when the place is one of its
  // aliases and either the pin is discovered (it shows the landmark name) or the two nearly coincide.
  const coveredByPin = (p: PlaceName) =>
    pins.some(
      ({ l, label }) =>
        label === p.name ||
        (l.aliases?.includes(p.name) && (label !== "???" || Math.hypot(p.x - l.x, p.z - l.z) < 150))
    );
  const order = places
    .map((p) => ({ p, s: styleFor(p) }))
    .filter(({ p, s }) => zoom >= s.minZoom && !coveredByPin(p))
    .sort((a, b) => b.p.imp - a.p.imp || b.s.size - a.s.size);

  const out: MapLabel[] = [];
  for (const { p, s } of order) {
    const text = s.style === "summit" && p.kind === "summit" ? `▲ ${p.name}` : p.name;
    const m = worldToMap(p.x, p.z);
    const mx = m.px * scale;
    const my = m.py * scale;
    const w = text.length * s.size * (CHAR_W + s.track) + PAD * 2;
    const h = s.size * 1.25 + PAD;
    // major names may move just above or below their point before they are dropped
    const offsets = p.imp >= 4 ? [0, -h, h] : [0];
    for (const dy of offsets) {
      const box: Box = [mx - w / 2, my + dy - h / 2, mx + w / 2, my + dy + h / 2];
      if (taken.some((t) => overlaps(t, box))) continue;
      taken.push(box);
      out.push({ key: `${p.kind}:${p.name}:${Math.round(p.x)}`, text, style: s.style, size: s.size, mx, my: my + dy });
      break;
    }
  }
  return out;
}
