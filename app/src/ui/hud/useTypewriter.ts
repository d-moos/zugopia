import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TextSpeed } from "./hudBridge";

/** Characters per second for each player text-speed preference. 0 = no animation. */
export const TEXT_SPEED_CPS: Record<TextSpeed, number> = {
  slow: 22,
  normal: 42,
  instant: 0,
};

/** Extra pause (ms) after sentence-ending punctuation, and after soft pauses (comma, colon, dash). */
const PAUSE_HARD_MS = 260;
const PAUSE_SOFT_MS = 110;
const HARD_STOPS = new Set([".", "!", "?", "…", "。", "！", "？"]);
const SOFT_STOPS = new Set([",", ";", ":", "—", "–", "、", "，"]);
const CLOSERS = /^["'»«“”‘’)\]*]+$/u;

/** Split into user-perceived characters so emoji / combining marks are never cut in half. */
export function splitGraphemes(text: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Seg) {
    const out: string[] = [];
    for (const s of new Seg(undefined, { granularity: "grapheme" }).segment(text)) out.push(s.segment);
    return out;
  }
  return Array.from(text);
}

interface Timeline {
  /** prefix[i] = UTF-16 length of the first i graphemes. */
  prefix: number[];
  /** at[i] = ms after start at which grapheme i becomes visible. */
  at: number[];
  total: number;
}

function buildTimeline(text: string, cps: number): Timeline {
  const g = splitGraphemes(text);
  const prefix = new Array<number>(g.length + 1);
  const at = new Array<number>(g.length);
  prefix[0] = 0;
  const step = cps > 0 ? 1000 / cps : 0;
  let t = 0;
  for (let i = 0; i < g.length; i++) {
    prefix[i + 1] = prefix[i] + g[i].length;
    at[i] = t;
    t += step;
    // Pause once per punctuation run, only when whitespace follows ("Wait…" pauses once, "3.5" never).
    // Closing quotes / brackets / asterisks after the mark are skipped: `*Plip-plop…* Only` pauses.
    const next = g[i + 1];
    if (next !== undefined && /\s/u.test(next)) {
      let k = i;
      while (k >= 0 && CLOSERS.test(g[k])) k--;
      const p = k >= 0 ? g[k] : "";
      if (HARD_STOPS.has(p)) t += PAUSE_HARD_MS;
      else if (SOFT_STOPS.has(p)) t += PAUSE_SOFT_MS;
    }
  }
  return { prefix, at, total: g.length };
}

export interface Typewriter {
  /** The revealed prefix of `text` (always a whole number of graphemes). */
  shown: string;
  /** True once the whole text is visible. */
  done: boolean;
  /** Reveal everything immediately. Safe to call repeatedly. */
  finish: () => void;
  /** Synchronous read of `done` for event handlers (never stale, even before the next render). */
  isDone: () => boolean;
}

/**
 * Progressive text reveal driven by elapsed time (requestAnimationFrame), so background tabs
 * and slow frames never drift: when the tab comes back the reveal simply catches up.
 *
 * Restarts whenever `text`, `charsPerSecond` or `resetKey` changes. The restart is applied during
 * render (never one frame late), so a new line can never be momentarily reported as `done`.
 *
 * @param charsPerSecond  <= 0 or non-finite = instant.
 * @param resetKey        Optional identity of the line; pass it when two lines may share the same text.
 */
export function useTypewriter(text: string, charsPerSecond: number, resetKey?: string | number): Typewriter {
  const instant = !(charsPerSecond > 0) || !Number.isFinite(charsPerSecond);
  const timeline = useMemo(() => buildTimeline(text, instant ? 0 : charsPerSecond), [text, charsPerSecond, instant]);
  const lineId = `${resetKey ?? ""}\u0000${text}`;

  const [state, setState] = useState<{ lineId: string; count: number }>(() => ({
    lineId,
    count: instant ? timeline.total : 0,
  }));

  // Render-time reset: a stale count from the previous line is never used.
  const count = state.lineId === lineId ? state.count : instant ? timeline.total : 0;
  const done = count >= timeline.total;

  const doneRef = useRef(done);
  doneRef.current = done;
  const lineRef = useRef(lineId);
  lineRef.current = lineId;
  const totalRef = useRef(timeline.total);
  totalRef.current = timeline.total;
  const countRef = useRef(count);
  countRef.current = count;
  const stateLineRef = useRef(state.lineId);
  stateLineRef.current = state.lineId;
  const rafRef = useRef<number | null>(null);

  const cancel = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  useEffect(() => {
    cancel();
    if (instant || timeline.total === 0) {
      setState((s) => (s.lineId === lineId && s.count === timeline.total ? s : { lineId, count: timeline.total }));
      return;
    }
    setState((s) => (s.lineId === lineId ? s : { lineId, count: 0 }));
    // Same line, new speed (settings changed mid-line): continue from the current position.
    const from = stateLineRef.current === lineId ? countRef.current : 0;
    if (from >= timeline.total) return;
    let start: number | null = null;
    let last = -1;
    const tick = (now: number) => {
      if (start === null) start = now - (timeline.at[from] ?? 0);
      const elapsed = now - start;
      // Advance a cursor over the precomputed timeline (monotonic, O(total) overall).
      let n = Math.max(last, 0);
      while (n < timeline.total && timeline.at[n] <= elapsed) n++;
      if (n !== last) {
        last = n;
        setState((s) => {
          if (s.lineId !== lineId) return s;
          if (s.count >= n) return s; // finish() may already have revealed everything
          return { lineId, count: n };
        });
      }
      if (n >= timeline.total) {
        rafRef.current = null;
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return cancel;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineId, timeline, instant]);

  const finish = useCallback(() => {
    cancel();
    doneRef.current = true;
    const id = lineRef.current;
    const total = totalRef.current;
    setState((s) => (s.lineId === id && s.count >= total ? s : { lineId: id, count: total }));
  }, []);

  const isDone = useCallback(() => doneRef.current, []);

  const shown = done ? text : text.slice(0, timeline.prefix[count] ?? 0);
  return { shown, done, finish, isDone };
}
