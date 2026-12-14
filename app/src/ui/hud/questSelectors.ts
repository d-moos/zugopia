/** Shared derivations over RpgState so tracker, radar, map and book all agree on "the tracked quest". */
import { resolveText } from "../../rpg/core/i18n";
import type { RpgState } from "../../rpg/core/store";
import type { QuestDef, QuestObjective, QuestStage } from "../../rpg/schema";

export interface TrackedQuest {
  quest: QuestDef;
  stage: QuestStage;
  /** First incomplete objective of the current stage (or the first objective if all are done). */
  objective: QuestObjective;
  title: string;
  stageTitle: string;
  objectiveText: string;
  /** World position of the goal, if the objective has one. */
  marker: { x: number; z: number } | null;
}

type QuestInputs = Pick<RpgState, "bundle" | "locale" | "activeQuests">;

/** The tracked quest is the first active quest. Returns null when none is active. */
export function getTrackedQuest(s: QuestInputs): TrackedQuest | null {
  const bundle = s.bundle;
  if (!bundle) return null;
  const questId = Object.keys(s.activeQuests)[0];
  if (!questId) return null;
  const quest = bundle.quests.find((q) => q.id === questId);
  const state = s.activeQuests[questId];
  const stage = quest?.stages.find((st) => st.id === state.stageId);
  if (!quest || !stage) return null;
  const objective =
    stage.objectives.find((o) => !state.completedObjectives.includes(o.id)) ?? stage.objectives[0];
  return {
    quest,
    stage,
    objective,
    title: resolveText(bundle, s.locale, quest.titleKey),
    stageTitle: resolveText(bundle, s.locale, stage.titleKey),
    objectiveText: resolveText(bundle, s.locale, objective.textKey),
    marker: objective.markerPos ? { x: objective.markerPos.x, z: objective.markerPos.z } : null,
  };
}

const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];

/** "178 m south-east" from the player to a target. North is -z, east is +x. */
export function describeBearing(fromX: number, fromZ: number, toX: number, toZ: number): string {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const dist = Math.hypot(dx, dz);
  const distStr = dist < 1000 ? `${Math.round(dist)} m` : `${(dist / 1000).toFixed(1)} km`;
  const idx = Math.round(Math.atan2(dx, -dz) / (Math.PI / 4) + 8) % 8;
  return `${distStr} ${COMPASS[idx]}`;
}
