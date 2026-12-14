import type React from "react";
import type { UiTheme } from "../rpg/schema";

/**
 * Neutral palette of the "toy panel" HUD (app/src/ui/hud/hud.css) per theme preset.
 * Mapped onto the --hud-* tokens by the token block at the top of hud.css.
 * `cream` MUST stay identical to the hud.css fallbacks (the default look of the game).
 */
interface HudPalette {
  /** Main panel fill (--hud-paper). Also the text colour of .hud-key badges. */
  paper: string;
  /** Secondary fill: overflow bag slot, map/book accents (--hud-paper-2). */
  paper2: string;
  /** Inner cards, ghost buttons, checkboxes (--hud-card). */
  card: string;
  /** Text AND outline colour of every panel; background of .hud-key badges (--hud-ink). */
  ink: string;
  /** Secondary text: objectives, sublabels, quest banner body (--hud-ink-2). */
  ink2: string;
  /** Hard drop shadow under panels (--hud-shadow). */
  shadow: string;
  /** Selected / flashing fill on a panel; panel text must stay readable on it (--hud-highlight). */
  highlight: string;
  /** Hover fill on a panel (--hud-hover). */
  hover: string;
  /** Text and icons on gold or other fixed light fills; always dark (--hud-on-gold). */
  onGold: string;
  /** Red used as TEXT on a panel: labels, highlighted names (--hud-red-text). */
  redText: string;
}

export const HUD_PALETTES: Record<UiTheme["preset"], HudPalette> = {
  cream: {
    paper: "#fff6e0",
    paper2: "#f3e3bb",
    card: "#fffdf5",
    ink: "#3b2a1e",
    ink2: "#6b5443",
    shadow: "0 5px 0 rgba(59, 42, 30, 0.33)",
    highlight: "#ffe9a6",
    hover: "#fff0c4",
    onGold: "#3b2a1e",
    redText: "#d8473a",
  },
  paper: {
    paper: "#f5f7fa",
    paper2: "#e2e8f0",
    card: "#ffffff",
    ink: "#1e293b",
    ink2: "#475569",
    shadow: "0 5px 0 rgba(30, 41, 59, 0.3)",
    highlight: "#fde9a8",
    hover: "#e8eef6",
    onGold: "#1e293b",
    redText: "#c53a2e",
  },
  slate: {
    paper: "#1e293b",
    paper2: "#334155",
    card: "#273449",
    ink: "#f1f5f9",
    ink2: "#cbd5e1",
    shadow: "0 5px 0 rgba(0, 0, 0, 0.45)",
    highlight: "#46597a",
    hover: "#2c3b54",
    onGold: "#1e293b",
    redText: "#ff8f85",
  },
};

/**
 * Converts a UiTheme JSON object into CSS custom properties applied to the `.rpg-theme-scope`
 * element of either the live Game HUD root or the Studio UI Gallery stage.
 *
 * The new HUD honours only `preset` (neutral palette below) and `accentColor` (--hud-gold).
 * The layout numbers, `dialogueOpacity`, `dialoguePlacement` and `questCardAnchor` are not read
 * by the hud/ components.
 */
export function uiThemeToCssVars(theme: UiTheme): React.CSSProperties {
  const p = HUD_PALETTES[theme.preset] ?? HUD_PALETTES.cream;
  return {
    "--rpg-surface-solid": p.paper,
    "--rpg-surface-2": p.paper2,
    "--rpg-card": p.card,
    "--rpg-ink": p.ink,
    "--rpg-ink-2": p.ink2,
    "--rpg-shadow": p.shadow,
    "--rpg-highlight": p.highlight,
    "--rpg-hover": p.hover,
    "--rpg-on-gold": p.onGold,
    "--rpg-red-text": p.redText,
    "--rpg-accent": theme.accentColor,
  } as React.CSSProperties;
}
