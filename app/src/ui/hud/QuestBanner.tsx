import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveText } from "../../rpg/core/i18n";
import { useRpgStore, type RpgState } from "../../rpg/core/store";
import type { ContentBundle, LocaleCode } from "../../rpg/schema";
import { IconBell, IconCheck, IconCompass, IconFlag } from "./HudIcons";
import { useHudStore, type TextSpeed } from "./hudBridge";
import { LANDMARKS } from "./landmarks";
import { questFeed, subscribeQuestFeed, useQuestFeed, type QuestNotice, type QuestNoticeKind } from "./questFeed";
import "./questBanner.css";

/* ------------------------------------------------------------------------------------------ */
/* Typewriter                                                                                  */
/* ------------------------------------------------------------------------------------------ */

type GraphemeSegmenter = { segment: (s: string) => Iterable<{ segment: string }> };

let segmenter: GraphemeSegmenter | null | undefined;

/** Splits into user-perceived characters (emoji, flags, combining marks stay whole). */
function splitGraphemes(text: string): string[] {
  if (!text) return [];
  if (segmenter === undefined) {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => GraphemeSegmenter })
      .Segmenter;
    segmenter = typeof Seg === "function" ? new Seg(undefined, { granularity: "grapheme" }) : null;
  }
  if (!segmenter) return Array.from(text);
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

/** Characters per second for the title and body lines. */
const CPS: Record<Exclude<TextSpeed, "instant">, { title: number; body: number }> = {
  slow: { title: 15, body: 28 },
  normal: { title: 26, body: 50 },
};
/** Typing starts once the card has (mostly) slid in. */
const TYPE_START_DELAY_MS = 560;
const TITLE_BODY_GAP_MS = 250;

/* ------------------------------------------------------------------------------------------ */
/* Presentational card (no store access; used by the Studio gallery)                           */
/* ------------------------------------------------------------------------------------------ */

const RIBBON: Record<QuestNoticeKind, string> = {
  new: "New quest",
  updated: "Quest updated",
  complete: "Quest complete",
  discovered: "Discovered",
};

const SEAL: Record<QuestNoticeKind, React.ReactNode> = {
  new: <IconBell size={28} />,
  updated: <IconFlag size={26} />,
  complete: <IconCheck size={26} />,
  discovered: <IconCompass size={28} />,
};

export interface QuestBannerCardProps {
  kind: QuestNoticeKind;
  title: string;
  body?: string;
  reward?: string;
  textSpeed?: TextSpeed;
  /** Called once when the text is fully typed (or the player clicked to finish it). */
  onDone?: () => void;
  /** Called on a click after typing finished (dismiss early). */
  onDismiss?: () => void;
  /** Slide the card back out to the right. */
  leaving?: boolean;
}

export const QuestBannerCard: React.FC<QuestBannerCardProps> = (props) => (
  // Remount on content change so typing restarts cleanly.
  <QuestBannerCardInner key={`${props.kind}\u0000${props.title}\u0000${props.body ?? ""}`} {...props} />
);

const QuestBannerCardInner: React.FC<QuestBannerCardProps> = ({
  kind,
  title,
  body,
  reward,
  textSpeed = "normal",
  onDone,
  onDismiss,
  leaving = false,
}) => {
  const titleG = useMemo(() => splitGraphemes(title), [title]);
  const bodyG = useMemo(() => splitGraphemes(body ?? ""), [body]);
  const [entered, setEntered] = useState(false);
  const [prog, setProg] = useState({ t: 0, b: 0 });
  const finishedRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const done = prog.t >= titleG.length && prog.b >= bodyG.length;

  // Slide in on the next frame (mounting with the "in" class would skip the transition).
  useEffect(() => {
    const t = window.setTimeout(() => setEntered(true), 30);
    return () => window.clearTimeout(t);
  }, []);

  // Time-based typewriter: counts are derived from elapsed time, so frame drops never slow it down.
  useEffect(() => {
    if (!entered) return;
    if (textSpeed === "instant") {
      finishedRef.current = true;
      setProg({ t: titleG.length, b: bodyG.length });
      return;
    }
    const cps = CPS[textSpeed] ?? CPS.normal;
    const start = performance.now() + TYPE_START_DELAY_MS;
    const titleMs = (titleG.length / cps.title) * 1000;
    let last = { t: -1, b: -1 };
    let raf = 0;
    const tick = (now: number) => {
      if (finishedRef.current) return;
      const el = Math.max(0, now - start);
      const t = Math.min(titleG.length, Math.floor((el * cps.title) / 1000));
      const bodyEl = el - titleMs - TITLE_BODY_GAP_MS;
      const b = t >= titleG.length && bodyEl > 0 ? Math.min(bodyG.length, Math.floor((bodyEl * cps.body) / 1000)) : 0;
      if (t !== last.t || b !== last.b) {
        last = { t, b };
        // Never move backwards (e.g. if the text speed changes mid-line and the timeline restarts).
        setProg((p) => (t <= p.t && b <= p.b ? p : { t: Math.max(p.t, t), b: Math.max(p.b, b) }));
      }
      if (t >= titleG.length && b >= bodyG.length) {
        finishedRef.current = true;
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [entered, textSpeed, titleG, bodyG]);

  // Fire onDone exactly once per card. The guard is set when it fires (StrictMode-safe).
  const doneFiredRef = useRef(false);
  useEffect(() => {
    if (!done || doneFiredRef.current) return;
    doneFiredRef.current = true;
    onDoneRef.current?.();
  }, [done]);

  const handleClick = () => {
    if (!done) {
      finishedRef.current = true;
      setProg({ t: titleG.length, b: bodyG.length });
    } else {
      onDismiss?.();
    }
  };

  const typingTitle = entered && prog.t < titleG.length;
  const typingBody = entered && !typingTitle && prog.b < bodyG.length;
  const isIn = entered && !leaving;

  return (
    <div
      className={`hud-panel hud-qb-card hud-qb-${kind}${isIn ? " hud-qb-in" : ""}`}
      role="status"
      aria-label={`${RIBBON[kind]}: ${title}${body ? `. ${body}` : ""}${reward ? `. ${reward}` : ""}`}
      onClick={handleClick}
    >
      <div className="hud-qb-rib">{RIBBON[kind]}</div>
      <div className="hud-qb-seal">{SEAL[kind]}</div>
      <h3 className="hud-qb-title" aria-hidden="true">
        <TypedText graphemes={titleG} count={prog.t} caret={typingTitle} />
      </h3>
      {bodyG.length > 0 && (
        <p className="hud-qb-body" aria-hidden="true">
          <TypedText graphemes={bodyG} count={prog.b} caret={typingBody} />
        </p>
      )}
      {reward && (
        <div className={`hud-qb-reward${done ? " hud-qb-reward-on" : ""}`} aria-hidden="true">
          {reward}
        </div>
      )}
    </div>
  );
};

/** Typed part + caret + invisible remainder (reserves the final layout so lines never re-wrap). */
const TypedText: React.FC<{ graphemes: string[]; count: number; caret: boolean }> = ({ graphemes, count, caret }) => (
  <>
    {graphemes.slice(0, count).join("")}
    {caret && <span className="hud-qb-caret" />}
    <span className="hud-qb-ghost">{graphemes.slice(count).join("")}</span>
  </>
);

/* ------------------------------------------------------------------------------------------ */
/* Notice -> text (resolved at show time)                                                      */
/* ------------------------------------------------------------------------------------------ */

interface NoticeText {
  title: string;
  body?: string;
  reward?: string;
}

function resolveNotice(
  n: QuestNotice,
  bundle: ContentBundle | null,
  locale: LocaleCode,
  activeQuests: RpgState["activeQuests"]
): NoticeText | null {
  if (n.kind === "discovered") {
    const name = n.landmarkName ?? "";
    if (!name) return null;
    return { title: LANDMARKS.find((l) => l.name === name)?.short ?? name };
  }
  if (!bundle || !n.questId) return null;
  const quest = bundle.quests.find((q) => q.id === n.questId);
  if (!quest) return null;
  const t = (key: string | undefined) => resolveText(bundle, locale, key);

  if (n.kind === "complete") {
    const parts: string[] = [];
    if (quest.rewardChf > 0) parts.push(`+${quest.rewardChf} CHF`);
    for (const r of quest.rewardItems) {
      const item = bundle.items.find((i) => i.id === r.itemId);
      if (!item) continue;
      parts.push(`${item.icon} ${t(item.nameKey)}${r.qty > 1 ? ` ×${r.qty}` : ""}`);
    }
    return { title: t(quest.titleKey), reward: parts.length ? parts.join(" · ") : undefined };
  }

  const stage =
    quest.stages.find((s) => s.id === n.stageId) ?? quest.stages.find((s) => s.id === quest.startStageId);
  if (!stage) return { title: t(quest.titleKey) };
  const state = activeQuests[quest.id];
  const objective =
    (state && state.stageId === stage.id
      ? stage.objectives.find((o) => !state.completedObjectives.includes(o.id))
      : undefined) ?? stage.objectives[0];
  const objectiveText = objective ? t(objective.textKey) : "";

  if (n.kind === "new") {
    const desc = t(stage.descriptionKey);
    return { title: t(quest.titleKey), body: desc || objectiveText || undefined };
  }
  // updated
  return { title: t(stage.titleKey) || t(quest.titleKey), body: objectiveText || undefined };
}

/* ------------------------------------------------------------------------------------------ */
/* Connected banner                                                                            */
/* ------------------------------------------------------------------------------------------ */

/** How long a fully typed notice stays on screen. */
const HOLD_MS: Record<QuestNoticeKind, number> = {
  new: 2600,
  updated: 2400,
  complete: 2600,
  discovered: 1800,
};
/** Matches the slide-out transition in questBanner.css. */
const SLIDE_OUT_MS = 520;
/** Breathing room before the next notice (e.g. right after a dialogue closes). */
const NEXT_DELAY_MS = 420;

/** Quest slide-in banner from the right. Plays queued quest / discovery notices one at a time in EXPLORE mode. */
export const QuestBanner: React.FC = () => {
  const explore = useRpgStore((s) => s.mode === "EXPLORE");
  const inInterior = useRpgStore((s) => s.activeInteriorId !== null);
  const textSpeed = useHudStore((s) => s.textSpeed);
  const current = useQuestFeed((s) => s.current);
  const queued = useQuestFeed((s) => s.queue.length);
  const [leaving, setLeaving] = useState(false);

  const typedRef = useRef(false);
  const leavingRef = useRef(false);
  const holdTimer = useRef<number | undefined>(undefined);
  const outTimer = useRef<number | undefined>(undefined);

  // Event subscription (cleanup makes StrictMode's double mount harmless; the queue lives in questFeed).
  useEffect(() => subscribeQuestFeed(), []);

  // Resolve the notice's text once when it comes on screen.
  const text = useMemo(() => {
    if (!current) return null;
    const s = useRpgStore.getState();
    return resolveNotice(current, s.bundle, s.locale, s.activeQuests);
  }, [current]);

  // Pull the next notice when the player is in control and nothing is showing.
  useEffect(() => {
    if (!explore || current || queued === 0) return;
    const t = window.setTimeout(() => questFeed.showNext(), NEXT_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [explore, current, queued]);

  // Per-notice reset + timer cleanup.
  useEffect(() => {
    typedRef.current = false;
    leavingRef.current = false;
    setLeaving(false);
    return () => {
      window.clearTimeout(holdTimer.current);
      window.clearTimeout(outTimer.current);
    };
  }, [current]);

  // A notice we cannot resolve (quest removed from the bundle) is dropped silently.
  useEffect(() => {
    if (current && !text) questFeed.finish(current.id);
  }, [current, text]);

  // Interrupted by dialogue / menu: replay unread notices later, drop ones already read.
  useEffect(() => {
    if (explore || !current) return;
    window.clearTimeout(holdTimer.current);
    window.clearTimeout(outTimer.current);
    if (typedRef.current) questFeed.finish(current.id);
    else questFeed.requeueFront(current.id);
  }, [explore, current]);

  const slideOut = useCallback(() => {
    if (!current || leavingRef.current) return;
    const id = current.id;
    leavingRef.current = true;
    window.clearTimeout(holdTimer.current);
    setLeaving(true);
    outTimer.current = window.setTimeout(() => questFeed.finish(id), SLIDE_OUT_MS);
  }, [current]);

  const handleDone = useCallback(() => {
    if (!current) return;
    typedRef.current = true;
    window.clearTimeout(holdTimer.current);
    holdTimer.current = window.setTimeout(slideOut, HOLD_MS[current.kind]);
  }, [current, slideOut]);

  if (!current || !text || !explore) return null;

  return (
    <div className="hud-qb">
      <div className={`hud-qb-slot${inInterior ? " hud-qb-indoor" : ""}`}>
        <QuestBannerCard
          key={current.id}
          kind={current.kind}
          title={text.title}
          body={text.body}
          reward={text.reward}
          textSpeed={textSpeed}
          leaving={leaving}
          onDone={handleDone}
          onDismiss={slideOut}
        />
      </div>
    </div>
  );
};
