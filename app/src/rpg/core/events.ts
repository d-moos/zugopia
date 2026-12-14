import type { TimeSlice, WeatherKind } from "../schema";

export type RpgEventMap = {
  npc_talked: { npcId: string; dialogueId: string };
  interior_entered: { interiorId: string };
  interior_exited: { interiorId: string };
  item_acquired: { itemId: string; qty: number };
  quest_started: { questId: string; silent?: boolean };
  quest_advanced: { questId: string; stageId: string };
  quest_completed: { questId: string };
  time_changed: { timeSlice: TimeSlice };
  weather_changed: { weather: WeatherKind };
  scenario_loaded: { scenarioId: string | null };
  landmark_discovered: { name: string };
  teleport_requested: { x: number; z: number; camYaw?: number; camDistance?: number };
};

type Listener<T> = (payload: T) => void;

export class RpgEventBus {
  private listeners = new Map<keyof RpgEventMap, Set<Listener<unknown>>>();

  public on<K extends keyof RpgEventMap>(event: K, fn: Listener<RpgEventMap[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(fn as Listener<unknown>);
    return () => {
      set?.delete(fn as Listener<unknown>);
    };
  }

  public emit<K extends keyof RpgEventMap>(event: K, payload: RpgEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      (fn as Listener<RpgEventMap[K]>)(payload);
    }
  }
}

export const rpgEvents = new RpgEventBus();
