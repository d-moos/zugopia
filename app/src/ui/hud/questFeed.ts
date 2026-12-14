/**
 * Quest notice feed: a tiny module-level queue shared by QuestBanner (plays notices) and
 * ExploreHud (hides the tracker / delays the area title while a notice is pending or on screen).
 *
 * Notices only store ids; texts are resolved when a notice is shown, so a locale switch or a
 * quest advancing in the meantime never shows stale text.
 */
import { create } from "zustand";
import { rpgEvents } from "../../rpg/core/events";
import { useRpgStore } from "../../rpg/core/store";

export type QuestNoticeKind = "new" | "updated" | "complete" | "discovered";

export interface QuestNotice {
  id: number;
  kind: QuestNoticeKind;
  questId?: string;
  /** Stage captured when the event fired (new / updated). */
  stageId?: string;
  /** Full landmark name (LANDMARKS[].name) for "discovered". */
  landmarkName?: string;
}

interface QuestFeedState {
  queue: QuestNotice[];
  current: QuestNotice | null;
  /** Bumped when the tracker should pulse (after a new / updated quest banner leaves). */
  flashSeq: number;
  /** Last discovery banner that finished, so the area title can skip a duplicate announcement. */
  lastDiscovered: { name: string; at: number } | null;
}

export const useQuestFeed = create<QuestFeedState>(() => ({
  queue: [],
  current: null,
  flashSeq: 0,
  lastDiscovered: null,
}));

const MAX_QUEUE = 12;
/** Discoveries fired this soon after the feed starts are the starting area: not announced. */
const STARTUP_DISCOVERY_GRACE_MS = 2500;

let nextId = 1;
let feedStartedAt = 0;

function enqueue(n: Omit<QuestNotice, "id">) {
  useQuestFeed.setState((s) => {
    let queue = s.queue;
    // A newer "updated" for the same quest supersedes one that has not been shown yet.
    if (n.kind === "updated") {
      queue = queue.filter((q) => !(q.kind === "updated" && q.questId === n.questId));
    }
    queue = [...queue, { ...n, id: nextId++ }];
    while (queue.length > MAX_QUEUE) {
      const dropIdx = queue.findIndex((q) => q.kind === "discovered");
      queue = queue.filter((_, i) => i !== (dropIdx >= 0 ? dropIdx : 0));
    }
    return { queue };
  });
}

export const questFeed = {
  /** Moves the next queued notice on screen. No-op while one is already showing. */
  showNext(): QuestNotice | null {
    const s = useQuestFeed.getState();
    if (s.current || s.queue.length === 0) return s.current;
    const [head, ...rest] = s.queue;
    useQuestFeed.setState({ current: head, queue: rest });
    return head;
  },

  /** The notice left the screen normally (or was dismissed). Only acts if it is still current. */
  finish(id: number) {
    const s = useQuestFeed.getState();
    if (!s.current || s.current.id !== id) return;
    const n = s.current;
    useQuestFeed.setState({
      current: null,
      flashSeq: n.kind === "new" || n.kind === "updated" ? s.flashSeq + 1 : s.flashSeq,
      lastDiscovered:
        n.kind === "discovered" && n.landmarkName
          ? { name: n.landmarkName, at: performance.now() }
          : s.lastDiscovered,
    });
  },

  /** The notice was interrupted before the player could read it: replay it first next time. */
  requeueFront(id: number) {
    const s = useQuestFeed.getState();
    if (!s.current || s.current.id !== id) return;
    useQuestFeed.setState({ current: null, queue: [s.current, ...s.queue] });
  },

  /** True if a discovery banner for this landmark is queued, showing, or finished in the last few seconds. */
  isDiscoveryAnnounced(name: string, withinMs = 10000): boolean {
    const s = useQuestFeed.getState();
    if (s.current?.kind === "discovered" && s.current.landmarkName === name) return true;
    if (s.queue.some((q) => q.kind === "discovered" && q.landmarkName === name)) return true;
    return Boolean(
      s.lastDiscovered && s.lastDiscovered.name === name && performance.now() - s.lastDiscovered.at < withinMs
    );
  },
};

/** Subscribes the feed to rpgEvents. Returns the unsubscribe function (use as an effect cleanup). */
export function subscribeQuestFeed(): () => void {
  if (feedStartedAt === 0) feedStartedAt = performance.now();

  const offs = [
    rpgEvents.on("quest_started", ({ questId, silent }) => {
      if (silent) return;
      const st = useRpgStore.getState();
      enqueue({ kind: "new", questId, stageId: st.activeQuests[questId]?.stageId });
    }),
    rpgEvents.on("quest_advanced", ({ questId, stageId }) => {
      enqueue({ kind: "updated", questId, stageId });
    }),
    rpgEvents.on("quest_completed", ({ questId }) => {
      enqueue({ kind: "complete", questId });
    }),
    rpgEvents.on("landmark_discovered", ({ name }) => {
      if (performance.now() - feedStartedAt < STARTUP_DISCOVERY_GRACE_MS) return;
      enqueue({ kind: "discovered", landmarkName: name });
    }),
    // Scenario load, save load and new game replace the whole quest state: drop stale notices,
    // and don't announce the area the player lands in.
    rpgEvents.on("scenario_loaded", () => {
      useQuestFeed.setState({ queue: [], current: null });
      feedStartedAt = performance.now();
    }),
  ];
  return () => offs.forEach((off) => off());
}
