import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { evalAllConditions } from "../../rpg/core/conditions";
import { isUsingGswFallback, resolveText } from "../../rpg/core/i18n";
import { useRpgStore } from "../../rpg/core/store";
import type { ContentBundle, DialogueNode, LocaleCode, NpcAppearance } from "../../rpg/schema";
import { blurAfterClick, useHudStore, type TextSpeed } from "./hudBridge";
import { LANDMARKS } from "./landmarks";
import { NarratorGlyph, NpcPortrait } from "./NpcPortrait";
import { TEXT_SPEED_CPS, useTypewriter } from "./useTypewriter";
import "./dialogue.css";

/* ------------------------------------------------------------------------------------------------
 * Highlighting: names worth remembering are wrapped in <em> (rendered as React nodes, never HTML).
 * Ranges are computed on the full line, then cut at the typewriter's reveal position.
 * ---------------------------------------------------------------------------------------------- */

type Range = [start: number, end: number];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildMatcher(terms: string[] | undefined): RegExp | null {
  if (!terms || terms.length === 0) return null;
  const uniq = Array.from(new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 2)));
  if (uniq.length === 0) return null;
  uniq.sort((a, b) => b.length - a.length); // longest first: "Master Kaspar" wins over "Kaspar"
  // Unicode-aware word boundaries (JS \b is ASCII-only: it would break on "Schönegg" and
  // would let "Zugerberg" match inside "Zugerbergbahn").
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${uniq.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}])`, "gu");
}

function findRanges(text: string, matcher: RegExp | null): Range[] {
  if (!matcher || !text) return [];
  const out: Range[] = [];
  matcher.lastIndex = 0;
  for (let m = matcher.exec(text); m; m = matcher.exec(text)) {
    if (m[0].length === 0) {
      matcher.lastIndex++;
      continue;
    }
    out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

/** Renders text[from, to) with highlight ranges applied. */
function renderSlice(text: string, ranges: Range[], from: number, to: number, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let pos = from;
  for (const [s, e] of ranges) {
    if (e <= from) continue;
    if (s >= to) break;
    const hs = Math.max(s, from);
    const he = Math.min(e, to);
    if (hs > pos) nodes.push(text.slice(pos, hs));
    nodes.push(
      <em key={`${keyPrefix}${hs}`} className="hud-dlg-name">
        {text.slice(hs, he)}
      </em>
    );
    pos = he;
  }
  if (pos < to) nodes.push(text.slice(pos, to));
  return nodes;
}

/* ------------------------------------------------------------------------------------------------
 * DialogueBox: props-only presentational component (also used by the Studio component gallery).
 * Needs an ancestor with class "rpg-theme-scope" for the --hud-* tokens. It flows in normal
 * layout; the plate, portrait and choices overflow above it, so leave ~110 px of room on top.
 * ---------------------------------------------------------------------------------------------- */

/** Imperative input API so a wrapper can route keyboard input through the box's reveal gate. */
export interface DialogueBoxControl {
  /** Space / Enter / E. Finishes the line if still typing; else confirms the highlighted choice; else advances. */
  primary: () => void;
  /** Number keys (0-based index into the visible choices). Finishes the line if still typing. */
  pick: (index: number) => void;
  /** Arrow Up / Down, W / S: moves the choice cursor (no-op while typing or without choices). */
  move: (delta: number) => void;
  /** True when the current line is fully revealed. */
  isRevealed: () => boolean;
}

export interface DialogueBoxProps {
  speakerName: string;
  speakerRole?: string;
  /** Omit for narrator lines (no portrait; the box layout adapts). */
  appearance?: NpcAppearance;
  mood?: DialogueNode["mood"];
  text: string;
  choices: { id: string; label: string }[];
  /** Advancing will close the dialogue: the cue shows ■ instead of ▼. */
  isLastNode: boolean;
  showGswFallback?: boolean;
  textSpeed?: TextSpeed;
  highlightTerms?: string[];
  onChoose: (id: string) => void;
  onAdvance: () => void;
  /** Not rendered by the box itself; DialogueScene renders the "Esc Leave" control and calls it. */
  onClose: () => void;
  /** Identity of the line (dialogue + node + locale). Restarts the typewriter / reveal gate even if the text repeats. */
  lineKey?: string;
  /** Receives the imperative input API (see DialogueBoxControl). */
  controlRef?: React.Ref<DialogueBoxControl>;
}

/** After a line is revealed, Space/E/Enter cannot confirm a choice for this long (stops mash-through picking #1). */
const CONFIRM_LOCK_MS = 250;

export const DialogueBox: React.FC<DialogueBoxProps> = ({
  speakerName,
  speakerRole,
  appearance,
  mood = "neutral",
  text,
  choices,
  isLastNode,
  showGswFallback,
  textSpeed = "normal",
  highlightTerms,
  onChoose,
  onAdvance,
  lineKey,
  controlRef,
}) => {
  const resetKey = lineKey ?? "";
  const tw = useTypewriter(text, TEXT_SPEED_CPS[textSpeed], resetKey);

  const termsKey = highlightTerms ? highlightTerms.join("\u0001") : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const matcher = useMemo(() => buildMatcher(highlightTerms), [termsKey]);
  const ranges = useMemo(() => findRanges(text, matcher), [text, matcher]);

  // Choice cursor, reset during render whenever the line changes.
  const [cursor, setCursor] = useState({ key: resetKey, text, index: 0 });
  const cursorIndex =
    cursor.key === resetKey && cursor.text === text ? Math.min(cursor.index, Math.max(choices.length - 1, 0)) : 0;
  const setCursorIndex = useCallback(
    (index: number) => setCursor({ key: resetKey, text, index }),
    [resetKey, text]
  );

  const showChoices = tw.done && choices.length > 0;

  // Latest values for the imperative handlers (never stale closures).
  const live = useRef({ choices, cursorIndex, onChoose, onAdvance, tw, setCursorIndex });
  live.current = { choices, cursorIndex, onChoose, onAdvance, tw, setCursorIndex };

  const revealedAt = useRef(0);
  useEffect(() => {
    if (tw.done) revealedAt.current = performance.now();
  }, [tw.done, resetKey, text]);

  /** THE reveal gate: every advance/choose input goes through here. */
  const gate = useCallback((action: () => void) => {
    const { tw: t } = live.current;
    if (!t.isDone()) {
      t.finish();
      revealedAt.current = performance.now();
      return;
    }
    action();
  }, []);

  const control = useMemo<DialogueBoxControl>(
    () => ({
      primary: () =>
        gate(() => {
          const { choices: cs, cursorIndex: ci, onChoose: choose, onAdvance: adv } = live.current;
          if (cs.length > 0) {
            if (performance.now() - revealedAt.current < CONFIRM_LOCK_MS) return;
            const c = cs[ci];
            if (c) choose(c.id);
          } else {
            adv();
          }
        }),
      pick: (index) =>
        gate(() => {
          const c = live.current.choices[index];
          if (c) live.current.onChoose(c.id);
        }),
      move: (delta) => {
        const { choices: cs, cursorIndex: ci, tw: t, setCursorIndex: set } = live.current;
        if (!t.isDone() || cs.length === 0) return;
        set((ci + delta + cs.length) % cs.length);
      },
      isRevealed: () => live.current.tw.isDone(),
    }),
    [gate]
  );
  useImperativeHandle(controlRef, () => control, [control]);

  const onBoxClick = () => {
    gate(() => {
      // With choices on screen a click on the box itself does nothing: pick a choice instead.
      if (live.current.choices.length === 0) live.current.onAdvance();
    });
  };

  const isNarrator = !appearance;
  const cut = tw.shown.length;
  const visibleNodes = renderSlice(text, ranges, 0, cut, "v");
  const ghostNodes = cut < text.length ? renderSlice(text, ranges, cut, text.length, "g") : null;

  return (
    <div
      className={`hud-dlg-box hud-panel${isNarrator ? " hud-dlg-box--narrator" : ""}${tw.done ? " hud-dlg-box--revealed" : ""}`}
      onClick={onBoxClick}
    >
      {appearance ? (
        <NpcPortrait className="hud-dlg-portrait" appearance={appearance} mood={mood} talking={!tw.done} />
      ) : null}

      {speakerName ? (
        <div className="hud-dlg-plate">
          {isNarrator && <NarratorGlyph className="hud-dlg-plate-glyph" />}
          <b>{speakerName}</b>
          {speakerRole ? <small>{speakerRole}</small> : null}
        </div>
      ) : isNarrator ? (
        <div className="hud-dlg-plate hud-dlg-plate--glyph-only">
          <NarratorGlyph className="hud-dlg-plate-glyph" />
        </div>
      ) : null}

      {showGswFallback && (
        <span className="hud-dlg-gsw" title="No Swiss-German text in gsw.json yet, showing the DE/EN fallback">
          GSW → DE fallback
        </span>
      )}

      {/* Screen readers get the whole line at once; the typed copy is decorative. */}
      <span className="hud-dlg-sr" aria-live="polite">
        {text}
      </span>
      <p className="hud-dlg-line" aria-hidden="true">
        {visibleNodes}
        {/* The unrevealed rest stays in the flow, invisible, so the box never grows or re-wraps while typing. */}
        {ghostNodes && <span className="hud-dlg-ghost">{ghostNodes}</span>}
      </p>

      {tw.done && choices.length === 0 && (
        <div className={`hud-dlg-next${isLastNode ? " hud-dlg-next--end" : ""}`} aria-hidden="true">
          {isLastNode ? "■" : "▼"}
        </div>
      )}

      {showChoices && (
        <div className="hud-dlg-choices" role="menu">
          {choices.map((c, i) => (
            <button
              key={c.id}
              type="button"
              role="menuitem"
              className={`hud-dlg-choice hud-panel${i === cursorIndex ? " hud-dlg-choice--on" : ""}`}
              style={{ animationDelay: `${Math.min(i, 8) * 0.07}s` }}
              onMouseEnter={() => setCursorIndex(i)}
              onFocus={() => setCursorIndex(i)}
              onClick={(e) => {
                e.stopPropagation();
                blurAfterClick(e);
                gate(() => onChoose(c.id));
              }}
            >
              <span className="hud-dlg-cursor" aria-hidden="true">
                ▶
              </span>
              <span className="hud-dlg-choice-label">{c.label}</span>
              {i < 9 && <span className="hud-key hud-dlg-choice-key">{i + 1}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------
 * DialogueScene: store-connected wrapper (letterbox, Leave control, keyboard, exit animation).
 * ---------------------------------------------------------------------------------------------- */

interface DialogueView {
  props: Omit<DialogueBoxProps, "onChoose" | "onAdvance" | "onClose" | "controlRef" | "textSpeed" | "highlightTerms">;
}

const EXIT_MS = 380;
const OPEN_GRACE_MS = 200;
const ADVANCE_CODES = new Set(["Space", "Enter", "NumpadEnter", "KeyE"]);

function digitIndex(code: string): number {
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(code);
  return m ? Number(m[1]) - 1 : -1;
}

function buildHighlightTerms(bundle: ContentBundle | null, locale: LocaleCode): string[] {
  const terms: string[] = LANDMARKS.map((l) => l.short);
  if (bundle) {
    for (const npc of bundle.npcs) {
      const name = resolveText(bundle, locale, npc.nameKey).trim();
      if (!name || name === npc.nameKey) continue;
      terms.push(name);
      // Content mostly says "Kaspar" / "Nori": also highlight the given name of "Master Kaspar".
      const words = name.split(/\s+/);
      const last = words[words.length - 1];
      if (words.length > 1 && last.length >= 3) terms.push(last);
    }
  }
  return terms;
}

export const DialogueScene: React.FC = () => {
  const mode = useRpgStore((s) => s.mode);
  const activeDialogue = useRpgStore((s) => s.activeDialogue);
  const bundle = useRpgStore((s) => s.bundle);
  const locale = useRpgStore((s) => s.locale);
  const flags = useRpgStore((s) => s.flags);
  const inventory = useRpgStore((s) => s.inventory);
  const activeQuests = useRpgStore((s) => s.activeQuests);
  const completedQuests = useRpgStore((s) => s.completedQuests);
  const timeSlice = useRpgStore((s) => s.timeSlice);
  const weather = useRpgStore((s) => s.weather);
  const devBarOpen = useRpgStore((s) => s.devBarOpen);
  const advanceDialogue = useRpgStore((s) => s.advanceDialogue);
  const chooseDialogueChoice = useRpgStore((s) => s.chooseDialogueChoice);
  const closeDialogue = useRpgStore((s) => s.closeDialogue);
  const textSpeed = useHudStore((s) => s.textSpeed);

  const open = mode === "DIALOGUE";

  // A new activeDialogue object = a new line, even when dialogue/node ids repeat (loops back to a node).
  const seqRef = useRef({ obj: null as unknown, seq: 0 });
  if (activeDialogue && seqRef.current.obj !== activeDialogue) {
    seqRef.current = { obj: activeDialogue, seq: seqRef.current.seq + 1 };
  }
  const seq = seqRef.current.seq;

  const highlightTerms = useMemo(() => buildHighlightTerms(bundle, locale), [bundle, locale]);

  const view = useMemo<DialogueView | null>(() => {
    if (!open || !activeDialogue || !bundle) return null;
    const dlg = bundle.dialogues.find((d) => d.id === activeDialogue.dialogueId);
    const node = dlg?.nodes.find((n) => n.id === activeDialogue.nodeId);
    if (!dlg || !node) return null;
    const speakerNpc = node.speakerNpcId ? bundle.npcs.find((n) => n.id === node.speakerNpcId) : undefined;
    const visibleChoices = (node.choices ?? []).filter((c) =>
      evalAllConditions(c.conditions, { flags, inventory, activeQuests, completedQuests, timeSlice, weather })
    );
    const hasNext = Boolean(node.nextNodeId && dlg.nodes.some((n) => n.id === node.nextNodeId));
    return {
      props: {
        speakerName: speakerNpc
          ? resolveText(bundle, locale, speakerNpc.nameKey)
          : resolveText(bundle, locale, node.speakerNameKey),
        speakerRole: speakerNpc ? resolveText(bundle, locale, speakerNpc.roleKey) : undefined,
        appearance: speakerNpc?.appearance,
        mood: node.mood,
        text: resolveText(bundle, locale, node.textKey),
        choices: visibleChoices.map((c) => ({ id: c.id, label: resolveText(bundle, locale, c.textKey) })),
        isLastNode: visibleChoices.length === 0 && !hasNext,
        showGswFallback: devBarOpen && isUsingGswFallback(bundle, locale, node.textKey),
        lineKey: `${dlg.id}|${node.id}|${locale}|${seq}`,
      },
    };
  }, [open, activeDialogue, bundle, locale, flags, inventory, activeQuests, completedQuests, timeSlice, weather, devBarOpen, seq]);

  // Exit animation: keep rendering the last line for EXIT_MS after the dialogue closes.
  const visible = view !== null;
  const lastViewRef = useRef<DialogueView | null>(null);
  if (view) lastViewRef.current = view;
  const [exitDone, setExitDone] = useState(true);
  useEffect(() => {
    if (visible) {
      setExitDone(false);
      return;
    }
    const t = window.setTimeout(() => {
      lastViewRef.current = null;
      setExitDone(true);
    }, EXIT_MS);
    return () => window.clearTimeout(t);
  }, [visible]);
  const shownView = visible ? view : exitDone ? null : lastViewRef.current;
  const closing = !visible;

  const controlRef = useRef<DialogueBoxControl | null>(null);

  // Keyboard: one capture-phase window listener, only while in dialogue mode. Capture +
  // stopImmediatePropagation keeps the same keydown from reaching RpgHud / player.ts after the
  // store has already left DIALOGUE (e.g. Esc would otherwise also open the settings book, and the
  // last E/Enter would re-trigger "interact").
  useEffect(() => {
    if (!open) return;
    const openedAt = performance.now();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (useRpgStore.getState().mode !== "DIALOGUE") return;
      const code = e.code;
      const digit = digitIndex(code);
      const isAdvance = ADVANCE_CODES.has(code);
      const isMove = code === "ArrowUp" || code === "ArrowDown" || code === "KeyW" || code === "KeyS";
      if (code !== "Escape" && !isAdvance && !isMove && digit < 0) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;

      if (code === "Escape") {
        useRpgStore.getState().closeDialogue();
        return;
      }
      // The keypress that started the conversation must not also skip its first line.
      if (performance.now() - openedAt < OPEN_GRACE_MS) return;
      const box = controlRef.current;
      if (!box) return;
      if (isAdvance) box.primary();
      else if (digit >= 0) box.pick(digit);
      else box.move(code === "ArrowUp" || code === "KeyW" ? -1 : 1);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [open]);

  if (!shownView) return null;

  return (
    <div className={`hud-dlg-scene${closing ? " hud-dlg-scene--out" : ""}`}>
      <div className="hud-dlg-bar hud-dlg-bar--top" />
      <div className="hud-dlg-bar hud-dlg-bar--bottom" />
      <button
        type="button"
        className="hud-dlg-leave"
        onClick={(e) => {
          blurAfterClick(e);
          if (!closing) closeDialogue();
        }}
      >
        <span className="hud-key">Esc</span>
        Leave
      </button>
      <div className="hud-dlg-dock">
        <DialogueBox
          {...shownView.props}
          textSpeed={textSpeed}
          highlightTerms={highlightTerms}
          onChoose={(id) => {
            if (!closing) chooseDialogueChoice(id);
          }}
          onAdvance={() => {
            if (!closing) advanceDialogue();
          }}
          onClose={() => {
            if (!closing) closeDialogue();
          }}
          controlRef={controlRef}
        />
      </div>
    </div>
  );
};
