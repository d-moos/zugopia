import React, { useId } from "react";
import type { DialogueNode, NpcAppearance } from "../../rpg/schema";
import "./dialogue.css";

export type PortraitMood = DialogueNode["mood"];

export interface NpcPortraitProps {
  appearance: NpcAppearance;
  mood?: PortraitMood;
  /** Mouth flaps and the bust bobs while true (the line is being typed). */
  talking?: boolean;
  className?: string;
}

const INK = "#3b2a1e";
const MOUTH = "#7a2e22";
const STRAW = "#e6c67c";
const TOQUE = "#fffaf0";
const CAP_WHITE = "#f8fafc";
const HALO = "#a5f3fc";

/* Head is a circle at (70, 76) r42 inside a 140 x 170 viewBox (same frame as design/hud-mockup.html). */
const EYE_L = 54;
const EYE_R = 86;
const EYE_Y = 76;

function Eyes({ mood }: { mood: PortraitMood }) {
  const dot = (cx: number, r = 5) => (
    <g key={cx}>
      <circle cx={cx} cy={EYE_Y} r={r} fill={INK} />
      <circle cx={cx + 1.7} cy={EYE_Y - 1.8} r={r * 0.32} fill="#fff" />
    </g>
  );
  switch (mood) {
    case "happy":
      return (
        <g className="hud-portrait-eyes" fill="none" stroke={INK} strokeWidth={4} strokeLinecap="round">
          <path d={`M${EYE_L - 6} ${EYE_Y + 2}q6 -8 12 0`} />
          <path d={`M${EYE_R - 6} ${EYE_Y + 2}q6 -8 12 0`} />
        </g>
      );
    case "curious":
      return <g className="hud-portrait-eyes">{dot(EYE_L, 4.6)}{dot(EYE_R, 6.4)}</g>;
    case "worried":
      return <g className="hud-portrait-eyes">{dot(EYE_L, 4.4)}{dot(EYE_R, 4.4)}</g>;
    case "secret":
      return (
        <g className="hud-portrait-eyes">
          {[EYE_L, EYE_R].map((cx) => (
            <g key={cx}>
              <path d={`M${cx - 5.5} ${EYE_Y}a5.5 5.5 0 0 0 11 0z`} fill={INK} />
              <path d={`M${cx - 7} ${EYE_Y - 0.5}h14`} stroke={INK} strokeWidth={3} strokeLinecap="round" />
            </g>
          ))}
        </g>
      );
    default:
      return <g className="hud-portrait-eyes">{dot(EYE_L)}{dot(EYE_R)}</g>;
  }
}

function Brows({ mood }: { mood: PortraitMood }) {
  let d: string;
  switch (mood) {
    case "happy":
      d = "M46 63q7-6 15-1M79 62q8-5 15 1";
      break;
    case "curious":
      d = "M47 64h12M79 58q8-7 16-1";
      break;
    case "worried":
      d = "M46 66l14-5M94 66l-14-5";
      break;
    case "secret":
      d = "M46 63l14 3M80 62q7-5 15 0";
      break;
    default:
      d = "M47 64q6-2 12 0M81 64q6-2 12 0";
  }
  return <path d={d} fill="none" stroke={INK} strokeWidth={3.2} strokeLinecap="round" />;
}

function Mouth({ mood, talking }: { mood: PortraitMood; talking: boolean }) {
  const open = (shape: React.ReactNode) => <g className="hud-portrait-mouth">{shape}</g>;
  const filled = { fill: MOUTH, stroke: INK, strokeWidth: 2.5 } as const;
  const line = { fill: "none", stroke: INK, strokeWidth: 3, strokeLinecap: "round" } as const;
  if (mood === "happy") return open(<path d="M59 98h22a11 11 0 0 1-22 0z" {...filled} />);
  if (talking) {
    if (mood === "worried") return open(<ellipse cx={70} cy={104} rx={6} ry={5} {...filled} />);
    if (mood === "secret") return open(<ellipse cx={74} cy={103} rx={6.5} ry={4.5} {...filled} />);
    if (mood === "curious") return open(<ellipse cx={70} cy={104} rx={6} ry={6.5} {...filled} />);
    return open(<ellipse cx={70} cy={103} rx={9} ry={7} {...filled} />);
  }
  switch (mood) {
    case "curious":
      return open(<circle cx={70} cy={104} r={4} {...filled} />);
    case "worried":
      return open(<path d="M61 105q4.5-4 9 0t9 0" {...line} />);
    case "secret":
      return open(<path d="M63 103q8 5 15-3" {...line} />);
    default:
      return open(<path d="M62 101q8 7 16 0" {...line} />);
  }
}

function Hat({ appearance }: { appearance: NpcAppearance }) {
  const s = { stroke: INK, strokeWidth: 4, strokeLinejoin: "round" } as const;
  switch (appearance.hat) {
    case "captain":
      return (
        <g>
          <path d="M27 60c2-28 23-38 43-38s41 10 43 38c-22-9-64-9-86 0z" fill={CAP_WHITE} {...s} />
          <path d="M27 60c22-9 64-9 86 0v7c-22-8-64-8-86 0z" fill={appearance.pantsColor} {...s} strokeWidth={3} />
          <path d="M35 67q35-9 70 0q-35 13-70 0z" fill={appearance.pantsColor} {...s} strokeWidth={3.5} />
          <circle cx={70} cy={44} r={6.5} fill={appearance.accentColor} stroke={INK} strokeWidth={2.5} />
          <path d="M70 40v8M66.5 46q3.5 3 7 0" fill="none" stroke={INK} strokeWidth={1.6} strokeLinecap="round" />
        </g>
      );
    case "baker":
      return (
        <g>
          <path d="M36 50a16 16 0 0 1 10-27a21 21 0 0 1 48 0a16 16 0 0 1 10 27z" fill={TOQUE} {...s} />
          <rect x={34} y={44} width={72} height={18} rx={7} fill={TOQUE} {...s} />
          <path d="M50 47v12M62 46v14M78 46v14M90 47v12" stroke={INK} strokeWidth={1.8} opacity={0.35} strokeLinecap="round" />
        </g>
      );
    case "clockmaker":
      return (
        <g transform="rotate(-7 70 50)">
          <rect x={45} y={10} width={50} height={40} rx={6} fill={appearance.hairColor} {...s} />
          <rect x={45} y={36} width={50} height={9} fill={appearance.accentColor} stroke={INK} strokeWidth={3} />
          <ellipse cx={70} cy={50} rx={44} ry={7.5} fill={appearance.hairColor} {...s} />
          <circle cx={84} cy={40.5} r={3} fill={INK} opacity={0.55} />
        </g>
      );
    case "beanie":
      return (
        <g>
          <path d="M27 64C26 36 46 22 70 22S114 36 113 64z" fill={appearance.shirtColor} {...s} />
          <rect x={24} y={56} width={92} height={15} rx={7.5} fill={appearance.shirtColor} {...s} />
          <path d="M36 59v9M48 58v10M60 58v10M72 58v10M84 58v10M96 58v10M106 59v9" stroke={INK} strokeWidth={1.8} opacity={0.3} strokeLinecap="round" />
          <circle cx={70} cy={19} r={9} fill={appearance.accentColor} stroke={INK} strokeWidth={3.5} />
        </g>
      );
    case "straw":
      return (
        <g>
          <ellipse cx={70} cy={54} rx={60} ry={12} fill={STRAW} {...s} />
          <path d="M42 54c0-22 10-31 28-31s28 9 28 31z" fill={STRAW} {...s} />
          <path d="M42.5 45h55v8h-55z" fill={appearance.accentColor} stroke={INK} strokeWidth={2.5} />
          <path d="M20 56q12 5 24 6M96 62q12-1 24-6" fill="none" stroke={INK} strokeWidth={1.6} opacity={0.35} strokeDasharray="3 3" />
        </g>
      );
    default:
      return null;
  }
}

/**
 * Parametric chibi bust drawn from NpcAppearance (no art assets). Colours and hats mirror
 * rpg/scene/characterFactory.ts so the 2D portrait matches the 3D NPC.
 */
export const NpcPortrait: React.FC<NpcPortraitProps> = ({ appearance, mood = "neutral", talking = false, className }) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const isSpirit = appearance.hat === "spirit" || appearance.emissiveSpirit;
  const auraId = `hud-portrait-aura-${uid}`;
  const coversTop = appearance.hat === "beanie" || appearance.hat === "baker" || appearance.hat === "captain";

  const cls = [
    "hud-portrait-root",
    talking ? "hud-portrait--talking" : "",
    isSpirit ? "hud-portrait--spirit" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls} aria-hidden="true">
      <svg viewBox="0 0 140 170" className="hud-portrait-svg">
        {isSpirit && (
          <defs>
            <radialGradient id={auraId} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor={HALO} stopOpacity={0.75} />
              <stop offset="55%" stopColor={appearance.shirtColor} stopOpacity={0.28} />
              <stop offset="100%" stopColor={HALO} stopOpacity={0} />
            </radialGradient>
          </defs>
        )}
        {isSpirit ? (
          <circle cx={70} cy={86} r={74} fill={`url(#${auraId})`} />
        ) : (
          <ellipse cx={70} cy={166} rx={48} ry={6} fill="rgba(0,0,0,0.13)" />
        )}
        <g className="hud-portrait-float">
          <g className="hud-portrait-bob">
            {/* shoulders / shirt */}
            {isSpirit ? (
              <path
                d="M26 168c0-33 18-48 44-48s44 15 44 48q-11-8-22 0t-22 0t-22 0t-22 0z"
                fill={appearance.shirtColor}
                stroke={INK}
                strokeWidth={4}
                strokeLinejoin="round"
                opacity={0.92}
              />
            ) : (
              <path d="M22 170c0-34 20-50 48-50s48 16 48 50z" fill={appearance.shirtColor} stroke={INK} strokeWidth={4} />
            )}
            <path d="M58 122l12 16 12-16" fill={appearance.accentColor} stroke={INK} strokeWidth={3} strokeLinejoin="round" />

            {/* back hair */}
            <path d="M25 84C20 42 46 26 70 26s50 16 45 58z" fill={appearance.hairColor} stroke={INK} strokeWidth={4} />
            {isSpirit && <circle cx={70} cy={76} r={47} fill="none" stroke="#e6fbff" strokeWidth={5} opacity={0.7} />}
            {/* head */}
            <circle cx={70} cy={76} r={42} fill={appearance.skinColor} stroke={INK} strokeWidth={4} />

            {/* Kaspar-style beard for the clockmaker (characterFactory adds one too) */}
            {appearance.hat === "clockmaker" && (
              <path
                d="M33 92c4 30 25 36 37 36s33-6 37-36c-10 9-23 12-37 12s-27-3-37-12z"
                fill={appearance.hairColor}
                stroke={INK}
                strokeWidth={4}
                strokeLinejoin="round"
              />
            )}

            {/* fringe (hidden under hats that cover the crown) */}
            {!coversTop && (
              <path
                d="M30 68C31 44 49 33 70 33s39 11 40 35c-9-9-21-13-32-12c-5 6-15 9-26 6c-8 0-16 2-22 6z"
                fill={appearance.hairColor}
                stroke={INK}
                strokeWidth={3.5}
                strokeLinejoin="round"
              />
            )}

            <Brows mood={mood} />
            <Eyes mood={mood} />
            <circle cx={44} cy={89} r={6} fill={isSpirit ? "#ffb3c7" : "#e99a7c"} opacity={mood === "worried" ? 0.4 : 0.7} />
            <circle cx={96} cy={89} r={6} fill={isSpirit ? "#ffb3c7" : "#e99a7c"} opacity={mood === "worried" ? 0.4 : 0.7} />
            <Mouth mood={mood} talking={talking} />

            {appearance.hat === "clockmaker" && (
              <g>
                <path d="M94 82q6 12 4 26" fill="none" stroke={appearance.accentColor} strokeWidth={2} strokeDasharray="2 2.5" />
                <circle cx={EYE_R} cy={EYE_Y} r={10} fill="#fff" fillOpacity={0.28} stroke={appearance.accentColor} strokeWidth={3} />
                <circle cx={EYE_R} cy={EYE_Y} r={11.5} fill="none" stroke={INK} strokeWidth={1.5} />
              </g>
            )}

            <Hat appearance={appearance} />

            {isSpirit && (
              <g className="hud-portrait-halo">
                <ellipse cx={70} cy={22} rx={30} ry={7} fill="none" stroke={HALO} strokeWidth={6} opacity={0.85} />
                <ellipse cx={70} cy={22} rx={30} ry={7} fill="none" stroke="#fff" strokeWidth={2} />
              </g>
            )}
          </g>
        </g>
        {isSpirit && (
          <g className="hud-portrait-sparkles" fill="#fff" stroke={HALO} strokeWidth={1.2}>
            <path d="M16 46l2.5 6 6 2.5-6 2.5-2.5 6-2.5-6-6-2.5 6-2.5z" />
            <path d="M124 30l2 4.5 4.5 2-4.5 2-2 4.5-2-4.5-4.5-2 4.5-2z" />
            <path d="M122 120l2 4.5 4.5 2-4.5 2-2 4.5-2-4.5-4.5-2 4.5-2z" />
          </g>
        )}
      </svg>
    </div>
  );
};

/** Neutral glyph for narrator lines (no speaker NPC): an open book with a quill. */
export const NarratorGlyph: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 40 32" className={className} aria-hidden="true">
    <path d="M4 8q8-4 16 1v19q-8-5-16-1z" fill="#fffdf5" stroke={INK} strokeWidth={2.4} strokeLinejoin="round" />
    <path d="M36 8q-8-4-16 1v19q8-5 16-1z" fill="#fffdf5" stroke={INK} strokeWidth={2.4} strokeLinejoin="round" />
    <path d="M8 13q5-2 9 1M8 18q5-2 9 1M24 13q4-2 8-1" fill="none" stroke={INK} strokeWidth={1.4} opacity={0.5} strokeLinecap="round" />
    <path d="M37 1C30 4 26 10 24 20l2 1C29 13 33 7 37 1z" fill="#d8473a" stroke={INK} strokeWidth={1.8} strokeLinejoin="round" />
  </svg>
);
