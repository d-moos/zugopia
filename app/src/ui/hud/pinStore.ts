/** State of the click-to-pin feedback tool (P). main.ts picks the world point, PinTool shows the note box. */
import { create } from "zustand";

export interface PinPoint {
  x: number;
  y: number;
  z: number;
}

export interface PinDraft {
  point: PinPoint;
  /** What the click hit, e.g. "roof:0" or "tree-crown". */
  hit: string;
  /** Short readable kind, e.g. "building" or "tree". */
  kind: string;
  /** Footprint centre of the building under the point, if any. */
  building: { x: number; z: number } | null;
  chunk: string;
  camDistance: number;
  camYaw: number;
  player: { x: number; z: number };
  mode: string;
}

interface PinState {
  active: boolean;
  draft: PinDraft | null;
  setActive: (on: boolean) => void;
  setDraft: (draft: PinDraft | null) => void;
}

export const usePinStore = create<PinState>((set) => ({
  active: false,
  draft: null,
  setActive: (active) => set({ active, draft: null }),
  setDraft: (draft) => set({ draft }),
}));
