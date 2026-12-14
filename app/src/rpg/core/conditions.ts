import type {
  Condition,
  NpcDef,
  NpcLocation,
  TimeSlice,
  WeatherKind,
} from "../schema";

export interface EvalStateSnapshot {
  flags: Record<string, boolean>;
  inventory: Record<string, number>;
  activeQuests: Record<string, { stageId: string; completedObjectives: string[] }>;
  completedQuests: string[];
  timeSlice: TimeSlice;
  weather: WeatherKind;
}

export function evalCondition(cond: Condition, state: EvalStateSnapshot): boolean {
  switch (cond.type) {
    case "flag":
      return Boolean(state.flags[cond.key]) === cond.value;
    case "has_item":
      return (state.inventory[cond.itemId] ?? 0) >= cond.minQty;
    case "quest_status": {
      const isCompleted = state.completedQuests.includes(cond.questId);
      const isActive = Boolean(state.activeQuests[cond.questId]);
      if (cond.status === "completed") return isCompleted;
      if (cond.status === "active") return isActive;
      return !isActive && !isCompleted;
    }
    case "quest_stage":
      return state.activeQuests[cond.questId]?.stageId === cond.stageId;
    case "time":
      return cond.slices.includes(state.timeSlice);
    case "weather":
      return state.weather === cond.weather;
  }
}

export function evalAllConditions(
  conditions: Condition[] | undefined,
  state: EvalStateSnapshot
): boolean {
  if (!conditions || conditions.length === 0) return true;
  return conditions.every((c) => evalCondition(c, state));
}

export function resolveNpcLocation(
  npc: NpcDef,
  state: EvalStateSnapshot
): NpcLocation | null {
  for (const slot of npc.schedule) {
    if (!slot.timeSlices.includes(state.timeSlice)) continue;
    if (slot.weather && slot.weather !== state.weather) continue;
    if (!evalAllConditions(slot.conditions, state)) continue;
    return slot.location;
  }
  return null;
}

export function resolveNpcDialogueId(
  npc: NpcDef,
  state: EvalStateSnapshot
): string {
  for (const entry of npc.conditionalDialogues) {
    if (evalAllConditions(entry.conditions, state)) {
      return entry.dialogueId;
    }
  }
  return npc.defaultDialogueId;
}
