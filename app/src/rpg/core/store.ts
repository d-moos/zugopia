import { create } from "zustand";
import {
  ContentBundleSchema,
  type ContentBundle,
  type Effect,
  type GameMode,
  type LocaleCode,
  type QuestObjective,
  type ScenarioDef,
  type TimeSlice,
  type WeatherKind,
} from "../schema";
import { evalAllConditions, type EvalStateSnapshot } from "./conditions";
import { rpgEvents } from "./events";
import { resolveText } from "./i18n";
import { MAP, MAP_STORAGE_SUFFIX } from "../../maps";

export const SAVE_STORAGE_KEY = `zugopia_rpg_save_v1${MAP_STORAGE_SUFFIX}`;

const SPAWN_POS = { x: MAP.spawn[0], y: 1, z: MAP.spawn[1] };
/** Landmark a new game starts at (already discovered). */
const START_LANDMARKS = MAP.landmarks.slice(0, 1).map((l) => l.name);

export interface ActiveQuestState {
  stageId: string;
  completedObjectives: string[];
}

export type BookTab = "map" | "quests" | "settings";

export interface Waypoint {
  x: number;
  z: number;
  label: string;
}

export interface NearbyPrompt {
  kind: "npc" | "door" | "exit";
  id: string;
  label: string;
  sublabel?: string;
  x: number;
  z: number;
}

export interface ToastItem {
  id: number;
  icon: string;
  text: string;
}

export interface RpgSaveData {
  version: 1;
  savedAt: string;
  locale: LocaleCode;
  timeSlice: TimeSlice;
  weather: WeatherKind;
  activeInteriorId: string | null;
  overworldReturnPos: { x: number; z: number } | null;
  playerPos: { x: number; y: number; z: number };
  chf: number;
  inventory: Record<string, number>;
  flags: Record<string, boolean>;
  activeQuests: Record<string, ActiveQuestState>;
  completedQuests: string[];
  discoveredLandmarks: string[];
}

export interface RpgState {
  bundle: ContentBundle | null;
  mode: GameMode;
  locale: LocaleCode;
  timeSlice: TimeSlice;
  weather: WeatherKind;
  activeInteriorId: string | null;
  overworldReturnPos: { x: number; z: number } | null;
  playerPos: { x: number; y: number; z: number };
  chf: number;
  inventory: Record<string, number>;
  flags: Record<string, boolean>;
  activeQuests: Record<string, ActiveQuestState>;
  completedQuests: string[];
  discoveredLandmarks: string[];
  activeDialogue: { dialogueId: string; nodeId: string } | null;
  nearbyPrompt: NearbyPrompt | null;
  toasts: ToastItem[];
  activeScenarioId: string | null;
  devBarOpen: boolean;
  /** True while the book overlay (map / quests / settings) is open. */
  journalOpen: boolean;
  bookTab: BookTab;
  /** Player-set map waypoint (not persisted). */
  waypoint: Waypoint | null;

  // Actions
  loadBundle: (raw: unknown) => ContentBundle;
  setMode: (mode: GameMode) => void;
  setLocale: (locale: LocaleCode) => void;
  setTimeSlice: (slice: TimeSlice) => void;
  setWeather: (weather: WeatherKind) => void;
  setDevBarOpen: (open: boolean) => void;
  setJournalOpen: (open: boolean) => void;
  /** Opens the book overlay on a given tab (sets mode MENU). No-op during dialogue. */
  openBook: (tab: BookTab) => void;
  setBookTab: (tab: BookTab) => void;
  setWaypoint: (wp: Waypoint | null) => void;
  /** Marks a landmark (by Landmark.name) as discovered; emits landmark_discovered once. */
  discoverLandmark: (name: string) => void;
  setNearbyPrompt: (prompt: NearbyPrompt | null) => void;
  setPlayerPos: (x: number, y: number, z: number) => void;
  pushToast: (icon: string, text: string) => void;

  giveItem: (itemId: string, qty?: number) => void;
  removeItem: (itemId: string, qty?: number) => void;
  setFlag: (key: string, value: boolean) => void;
  addChf: (amount: number) => void;

  startQuest: (questId: string, stageId?: string, silent?: boolean) => void;
  advanceQuest: (questId: string, nextStageId: string) => void;
  completeQuest: (questId: string) => void;
  evaluateQuestProgress: (trigger?: {
    kind: QuestObjective["kind"];
    targetId?: string;
    x?: number;
    z?: number;
  }) => void;

  applyEffects: (effects?: Effect[]) => void;

  openDialogue: (dialogueId: string, nodeId?: string) => void;
  advanceDialogue: () => void;
  chooseDialogueChoice: (choiceId: string) => void;
  closeDialogue: () => void;

  enterInterior: (interiorId: string, returnPos?: { x: number; z: number }) => void;
  exitInterior: () => void;

  hydrateScenario: (scenario: ScenarioDef) => void;
  /** quiet: no "Progress saved" message (automatic saves). */
  saveToLocalStorage: (quiet?: boolean) => boolean;
  loadFromLocalStorage: () => boolean;
  resetNewGame: () => void;
}

let nextToastId = 1;

function getEvalSnapshot(s: RpgState): EvalStateSnapshot {
  return {
    flags: s.flags,
    inventory: s.inventory,
    activeQuests: s.activeQuests,
    completedQuests: s.completedQuests,
    timeSlice: s.timeSlice,
    weather: s.weather,
  };
}

export const useRpgStore = create<RpgState>((set, get) => ({
  bundle: null,
  mode: "EXPLORE",
  locale: "en",
  timeSlice: "day",
  weather: "clear",
  activeInteriorId: null,
  overworldReturnPos: null,
  playerPos: { ...SPAWN_POS },
  chf: 25,
  inventory: { item_field_camera: 1 },
  flags: {},
  activeQuests: {},
  completedQuests: [],
  discoveredLandmarks: [...START_LANDMARKS],
  activeDialogue: null,
  nearbyPrompt: null,
  toasts: [],
  activeScenarioId: null,
  devBarOpen: false,
  journalOpen: false,
  bookTab: "map",
  waypoint: null,

  loadBundle: (raw) => {
    const parsed = ContentBundleSchema.parse(raw);
    set({ bundle: parsed });
    return parsed;
  },

  setMode: (mode) => set({ mode }),
  setLocale: (locale) => set({ locale }),

  setTimeSlice: (timeSlice) => {
    set({ timeSlice });
    rpgEvents.emit("time_changed", { timeSlice });
  },

  setWeather: (weather) => {
    set({ weather });
    rpgEvents.emit("weather_changed", { weather });
  },

  setDevBarOpen: (devBarOpen) => set({ devBarOpen }),

  setJournalOpen: (journalOpen) => {
    const cur = get();
    if (journalOpen) {
      set({ journalOpen: true, mode: "MENU" });
    } else {
      set({
        journalOpen: false,
        mode: cur.activeDialogue ? "DIALOGUE" : "EXPLORE",
      });
    }
  },

  openBook: (tab) => {
    if (get().mode === "DIALOGUE") return;
    set({ journalOpen: true, bookTab: tab, mode: "MENU" });
  },

  setBookTab: (bookTab) => set({ bookTab }),

  setWaypoint: (waypoint) => set({ waypoint }),

  discoverLandmark: (name) => {
    if (get().discoveredLandmarks.includes(name)) return;
    set((s) => ({ discoveredLandmarks: [...s.discoveredLandmarks, name] }));
    rpgEvents.emit("landmark_discovered", { name });
  },

  setNearbyPrompt: (nearbyPrompt) => {
    const prev = get().nearbyPrompt;
    if (
      prev?.id === nearbyPrompt?.id &&
      prev?.kind === nearbyPrompt?.kind &&
      prev?.label === nearbyPrompt?.label
    ) {
      return;
    }
    set({ nearbyPrompt });
  },

  setPlayerPos: (x, y, z) => {
    set({ playerPos: { x, y, z } });
    get().evaluateQuestProgress({ kind: "visit_zone", x, z });
  },

  pushToast: (icon, text) => {
    const id = nextToastId++;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, icon, text }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 3600);
  },

  giveItem: (itemId, qty = 1) => {
    const s = get();
    const itemDef = s.bundle?.items.find((i) => i.id === itemId);
    const cur = s.inventory[itemId] ?? 0;
    const max = itemDef ? (itemDef.stackable ? itemDef.maxStack : 1) : 99;
    const nextQty = Math.min(max, cur + qty);
    if (nextQty === cur) return;
    set({ inventory: { ...s.inventory, [itemId]: nextQty } });
    if (itemDef) {
      const name = resolveText(s.bundle, s.locale, itemDef.nameKey);
      get().pushToast(itemDef.icon, `+${nextQty - cur} ${name}`);
    }
    rpgEvents.emit("item_acquired", { itemId, qty: nextQty - cur });
    get().evaluateQuestProgress({ kind: "collect_item", targetId: itemId });
  },

  removeItem: (itemId, qty = 1) => {
    const s = get();
    const cur = s.inventory[itemId] ?? 0;
    const next = Math.max(0, cur - qty);
    const inv = { ...s.inventory };
    if (next <= 0) delete inv[itemId];
    else inv[itemId] = next;
    set({ inventory: inv });
  },

  setFlag: (key, value) => {
    set((s) => ({ flags: { ...s.flags, [key]: value } }));
    get().evaluateQuestProgress({ kind: "flag", targetId: key });
  },

  addChf: (amount) => {
    set((s) => ({ chf: Math.max(0, s.chf + amount) }));
    if (amount > 0) get().pushToast("🪙", `+${amount} CHF`);
  },

  startQuest: (questId, stageId, silent = false) => {
    const s = get();
    if (s.activeQuests[questId] || s.completedQuests.includes(questId)) return;
    const q = s.bundle?.quests.find((item) => item.id === questId);
    if (!q) return;
    const chosenStage = stageId ?? q.startStageId;
    set({
      activeQuests: {
        ...s.activeQuests,
        [questId]: { stageId: chosenStage, completedObjectives: [] },
      },
    });
    // Player feedback is the HUD quest banner (listens to quest_* events); no toast here.
    rpgEvents.emit("quest_started", { questId, silent });
  },

  advanceQuest: (questId, nextStageId) => {
    const s = get();
    const q = s.bundle?.quests.find((item) => item.id === questId);
    if (!q || !s.activeQuests[questId]) return;
    set({
      activeQuests: {
        ...s.activeQuests,
        [questId]: { stageId: nextStageId, completedObjectives: [] },
      },
    });
    rpgEvents.emit("quest_advanced", { questId, stageId: nextStageId });
  },

  completeQuest: (questId) => {
    const s = get();
    const q = s.bundle?.quests.find((item) => item.id === questId);
    if (!q || s.completedQuests.includes(questId)) return;
    const nextActive = { ...s.activeQuests };
    delete nextActive[questId];
    set({
      activeQuests: nextActive,
      completedQuests: [...s.completedQuests, questId],
    });
    if (q.rewardChf > 0) get().addChf(q.rewardChf);
    for (const r of q.rewardItems) {
      get().giveItem(r.itemId, r.qty);
    }
    rpgEvents.emit("quest_completed", { questId });
  },

  evaluateQuestProgress: (trigger) => {
    const s = get();
    const bundle = s.bundle;
    if (!bundle) return;

    for (const [questId, qState] of Object.entries(s.activeQuests)) {
      const quest = bundle.quests.find((q) => q.id === questId);
      if (!quest) continue;
      const stage = quest.stages.find((st) => st.id === qState.stageId);
      if (!stage) continue;

      const completed = new Set(qState.completedObjectives);
      let changed = false;

      for (const obj of stage.objectives) {
        if (completed.has(obj.id)) continue;
        let matched = false;

        if (obj.kind === "talk_npc" && trigger?.kind === "talk_npc" && trigger.targetId === obj.targetId) {
          matched = true;
        } else if (
          obj.kind === "enter_interior" &&
          trigger?.kind === "enter_interior" &&
          trigger.targetId === obj.targetId
        ) {
          matched = true;
        } else if (
          obj.kind === "visit_zone" &&
          trigger?.kind === "visit_zone" &&
          obj.x !== undefined &&
          obj.z !== undefined &&
          trigger.x !== undefined &&
          trigger.z !== undefined
        ) {
          const dist = Math.hypot(trigger.x - obj.x, trigger.z - obj.z);
          if (dist <= (obj.radius ?? 30)) matched = true;
        } else if (obj.kind === "collect_item" && obj.targetId) {
          if ((get().inventory[obj.targetId] ?? 0) >= (obj.qty ?? 1)) matched = true;
        } else if (obj.kind === "flag" && obj.targetId) {
          if (Boolean(get().flags[obj.targetId])) matched = true;
        }

        if (matched) {
          completed.add(obj.id);
          changed = true;
        }
      }

      if (changed) {
        const allDone = stage.objectives.every((o) => completed.has(o.id));
        if (allDone) {
          if (stage.onCompleteEffects) get().applyEffects(stage.onCompleteEffects);
          if (stage.nextStageId) {
            get().advanceQuest(questId, stage.nextStageId);
          } else {
            get().completeQuest(questId);
          }
        } else {
          set((cur) => ({
            activeQuests: {
              ...cur.activeQuests,
              [questId]: {
                stageId: qState.stageId,
                completedObjectives: Array.from(completed),
              },
            },
          }));
        }
      }
    }
  },

  applyEffects: (effects) => {
    if (!effects || effects.length === 0) return;
    for (const ef of effects) {
      switch (ef.type) {
        case "set_flag":
          get().setFlag(ef.key, ef.value);
          break;
        case "give_item":
          get().giveItem(ef.itemId, ef.qty);
          break;
        case "remove_item":
          get().removeItem(ef.itemId, ef.qty);
          break;
        case "start_quest":
          get().startQuest(ef.questId);
          break;
        case "advance_quest":
          get().advanceQuest(ef.questId, ef.stageId);
          break;
        case "complete_quest":
          get().completeQuest(ef.questId);
          break;
        case "add_chf":
          get().addChf(ef.amount);
          break;
        case "enter_interior":
          get().enterInterior(ef.interiorId);
          break;
        case "set_time":
          get().setTimeSlice(ef.slice);
          break;
        case "set_weather":
          get().setWeather(ef.weather);
          break;
      }
    }
  },

  openDialogue: (dialogueId, nodeId) => {
    const s = get();
    const dlg = s.bundle?.dialogues.find((d) => d.id === dialogueId);
    if (!dlg) return;
    const startId = nodeId ?? dlg.startNodeId;
    const node = dlg.nodes.find((n) => n.id === startId) ?? dlg.nodes[0];
    set({
      activeDialogue: { dialogueId, nodeId: node.id },
      mode: "DIALOGUE",
      journalOpen: false,
    });
    if (node.effects) get().applyEffects(node.effects);
    if (node.speakerNpcId) {
      rpgEvents.emit("npc_talked", { npcId: node.speakerNpcId, dialogueId });
      get().evaluateQuestProgress({ kind: "talk_npc", targetId: node.speakerNpcId });
    }
  },

  advanceDialogue: () => {
    const s = get();
    if (!s.activeDialogue || !s.bundle) return;
    const dlg = s.bundle.dialogues.find((d) => d.id === s.activeDialogue!.dialogueId);
    const node = dlg?.nodes.find((n) => n.id === s.activeDialogue!.nodeId);
    if (!dlg || !node) {
      get().closeDialogue();
      return;
    }
    // If the node has choices, wait for explicit choice click/key
    const visibleChoices = (node.choices ?? []).filter((c) =>
      evalAllConditions(c.conditions, getEvalSnapshot(s))
    );
    if (visibleChoices.length > 0) return;

    if (node.nextNodeId) {
      const nextNode = dlg.nodes.find((n) => n.id === node.nextNodeId);
      if (nextNode) {
        set({ activeDialogue: { dialogueId: dlg.id, nodeId: nextNode.id } });
        if (nextNode.effects) get().applyEffects(nextNode.effects);
        return;
      }
    }
    get().closeDialogue();
  },

  chooseDialogueChoice: (choiceId) => {
    const s = get();
    if (!s.activeDialogue || !s.bundle) return;
    const dlg = s.bundle.dialogues.find((d) => d.id === s.activeDialogue!.dialogueId);
    const node = dlg?.nodes.find((n) => n.id === s.activeDialogue!.nodeId);
    const choice = node?.choices?.find((c) => c.id === choiceId);
    if (!dlg || !choice) return;

    if (choice.effects) get().applyEffects(choice.effects);

    if (choice.nextNodeId) {
      const nextNode = dlg.nodes.find((n) => n.id === choice.nextNodeId);
      if (nextNode) {
        set({ activeDialogue: { dialogueId: dlg.id, nodeId: nextNode.id } });
        if (nextNode.effects) get().applyEffects(nextNode.effects);
        return;
      }
    }
    get().closeDialogue();
  },

  closeDialogue: () => {
    set((s) => ({
      activeDialogue: null,
      mode: s.journalOpen ? "MENU" : "EXPLORE",
    }));
  },

  enterInterior: (interiorId, returnPos) => {
    const s = get();
    const interior = s.bundle?.interiors.find((i) => i.id === interiorId);
    if (!interior) return;
    const fallbackReturn = returnPos ?? {
      x: interior.overworldDoor.exitX,
      z: interior.overworldDoor.exitZ,
    };
    set({
      activeInteriorId: interiorId,
      overworldReturnPos: fallbackReturn,
      activeDialogue: null,
      journalOpen: false,
      mode: "EXPLORE",
      nearbyPrompt: null,
    });
    rpgEvents.emit("interior_entered", { interiorId });
    get().evaluateQuestProgress({ kind: "enter_interior", targetId: interiorId });
  },

  exitInterior: () => {
    const s = get();
    const prevId = s.activeInteriorId;
    if (!prevId) return;
    const interior = s.bundle?.interiors.find((i) => i.id === prevId);
    const ret = s.overworldReturnPos ??
      (interior
        ? { x: interior.overworldDoor.exitX, z: interior.overworldDoor.exitZ }
        : { x: SPAWN_POS.x, z: SPAWN_POS.z });
    set({
      activeInteriorId: null,
      activeDialogue: null,
      journalOpen: false,
      mode: "EXPLORE",
      nearbyPrompt: null,
    });
    rpgEvents.emit("interior_exited", { interiorId: prevId });
    rpgEvents.emit("teleport_requested", { x: ret.x, z: ret.z });
  },

  hydrateScenario: (scenario) => {
    const inv: Record<string, number> = {};
    for (const item of scenario.inventory) {
      inv[item.itemId] = item.qty;
    }
    const quests: Record<string, ActiveQuestState> = {};
    for (const q of scenario.activeQuests) {
      quests[q.questId] = { stageId: q.stageId, completedObjectives: [] };
    }
    const nextInterior =
      scenario.location.kind === "interior" ? scenario.location.interiorId : null;
    const s = get();
    const interiorDef = nextInterior
      ? s.bundle?.interiors.find((i) => i.id === nextInterior)
      : null;

    set({
      timeSlice: scenario.timeSlice,
      weather: scenario.weather,
      locale: scenario.locale ?? s.locale,
      activeQuests: quests,
      completedQuests: [...scenario.completedQuests],
      flags: { ...scenario.flags },
      inventory: inv,
      chf: scenario.chf,
      activeInteriorId: nextInterior,
      overworldReturnPos: interiorDef
        ? { x: interiorDef.overworldDoor.exitX, z: interiorDef.overworldDoor.exitZ }
        : null,
      activeDialogue: null,
      journalOpen: false,
      mode: "EXPLORE",
      activeScenarioId: scenario.id,
    });

    rpgEvents.emit("time_changed", { timeSlice: scenario.timeSlice });
    rpgEvents.emit("weather_changed", { weather: scenario.weather });
    if (s.activeInteriorId && s.activeInteriorId !== nextInterior) {
      // Tear down the interior scene we are leaving (it would otherwise keep rendering).
      rpgEvents.emit("interior_exited", { interiorId: s.activeInteriorId });
    }
    if (nextInterior) {
      rpgEvents.emit("interior_entered", { interiorId: nextInterior });
    } else if (scenario.location.kind === "overworld") {
      rpgEvents.emit("teleport_requested", {
        x: scenario.location.x,
        z: scenario.location.z,
        camYaw: scenario.location.camYaw,
        camDistance: scenario.location.camDistance,
      });
    }

    if (scenario.openDialogueId) {
      get().openDialogue(scenario.openDialogueId, scenario.openDialogueNodeId);
    }

    rpgEvents.emit("scenario_loaded", { scenarioId: scenario.id });
  },

  saveToLocalStorage: (quiet = false) => {
    try {
      const s = get();
      const payload: RpgSaveData = {
        version: 1,
        savedAt: new Date().toISOString(),
        locale: s.locale,
        timeSlice: s.timeSlice,
        weather: s.weather,
        activeInteriorId: s.activeInteriorId,
        overworldReturnPos: s.overworldReturnPos,
        playerPos: s.playerPos,
        chf: s.chf,
        inventory: s.inventory,
        flags: s.flags,
        activeQuests: s.activeQuests,
        completedQuests: s.completedQuests,
        discoveredLandmarks: s.discoveredLandmarks,
      };
      localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(payload));
      if (!quiet) get().pushToast("💾", "Progress saved");
      return true;
    } catch {
      return false;
    }
  },

  loadFromLocalStorage: () => {
    try {
      const raw = localStorage.getItem(SAVE_STORAGE_KEY);
      if (!raw) return false;
      const data = JSON.parse(raw) as RpgSaveData;
      if (data.version !== 1) return false;
      set({
        locale: data.locale ?? "en",
        timeSlice: data.timeSlice ?? "day",
        weather: data.weather ?? "clear",
        activeInteriorId: data.activeInteriorId ?? null,
        overworldReturnPos: data.overworldReturnPos ?? null,
        playerPos: data.playerPos ?? { ...SPAWN_POS },
        chf: data.chf ?? 25,
        inventory: data.inventory ?? { item_field_camera: 1 },
        flags: data.flags ?? {},
        activeQuests: data.activeQuests ?? {},
        completedQuests: data.completedQuests ?? [],
        discoveredLandmarks: data.discoveredLandmarks ?? [],
        activeDialogue: null,
        mode: "EXPLORE",
      });
      rpgEvents.emit("time_changed", { timeSlice: data.timeSlice ?? "day" });
      rpgEvents.emit("weather_changed", { weather: data.weather ?? "clear" });
      if (data.activeInteriorId) {
        rpgEvents.emit("interior_entered", { interiorId: data.activeInteriorId });
      } else if (data.playerPos) {
        rpgEvents.emit("teleport_requested", { x: data.playerPos.x, z: data.playerPos.z });
      }
      rpgEvents.emit("scenario_loaded", { scenarioId: null });
      return true;
    } catch {
      return false;
    }
  },

  resetNewGame: () => {
    try {
      localStorage.removeItem(SAVE_STORAGE_KEY);
    } catch {
      // Ignore
    }
    set({
      timeSlice: "day",
      weather: "clear",
      activeInteriorId: null,
      overworldReturnPos: null,
      playerPos: { ...SPAWN_POS },
      chf: 25,
      inventory: { item_field_camera: 1 },
      flags: {},
      activeQuests: {},
      completedQuests: [],
      discoveredLandmarks: [...START_LANDMARKS],
      waypoint: null,
      activeDialogue: null,
      journalOpen: false,
      mode: "EXPLORE",
      activeScenarioId: null,
    });
    rpgEvents.emit("time_changed", { timeSlice: "day" });
    rpgEvents.emit("weather_changed", { weather: "clear" });
    rpgEvents.emit("teleport_requested", { x: SPAWN_POS.x, z: SPAWN_POS.z, camDistance: 82 });
    rpgEvents.emit("scenario_loaded", { scenarioId: null });
    get().pushToast("🌱", "New Zugopia adventure started");
  },
}));
