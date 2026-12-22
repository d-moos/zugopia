import React, { useEffect } from "react";
import "./hud/hud.css";
import "./hud/shell.css";
import { useRpgStore } from "../rpg/core/store";
import { DEFAULT_UI_THEME } from "../rpg/schema";
import { Book } from "./hud/Book";
import { DevLayer } from "./hud/DevLayer";
import { DialogueScene } from "./hud/DialogueScene";
import { ExploreHud } from "./hud/ExploreHud";
import { PinTool } from "./hud/PinTool";
import { usePinStore } from "./hud/pinStore";
import { QuestBanner } from "./hud/QuestBanner";
import { Radar } from "./hud/Radar";
import { uiThemeToCssVars } from "./uiTheme";
import { MAP } from "../maps";
import { IS_TOUCH } from "../device";
import { TouchControls } from "./hud/TouchControls";

interface RpgHudProps {
  onInteract: () => void;
}

/**
 * HUD shell: owns global hotkeys, the theme scope and the always-visible data attribution.
 * Every child is self-contained (reads useRpgStore / useHudStore itself) and decides its own
 * visibility from the game mode:
 *   EXPLORE  -> ExploreHud, Radar, QuestBanner
 *   DIALOGUE -> DialogueScene (owns its own keys: Space / Enter / E / 1-9 / Esc)
 *   MENU     -> Book (map / quests / settings)
 *   F2       -> DevLayer
 *   P        -> PinTool (click-to-pin feedback)
 */
export const RpgHud: React.FC<RpgHudProps> = ({ onInteract }) => {
  const bundle = useRpgStore((s) => s.bundle);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) {
        return;
      }
      if (e.repeat) return;
      const st = useRpgStore.getState();

      if (import.meta.env.DEV && e.code === "F2") {
        e.preventDefault();
        st.setDevBarOpen(!st.devBarOpen);
        return;
      }

      // Dialogue keys are handled inside DialogueScene.
      if (st.mode === "DIALOGUE") return;

      const pin = usePinStore.getState();
      if (import.meta.env.DEV && e.code === "KeyP" && !e.ctrlKey && !e.metaKey && !e.altKey && st.mode === "EXPLORE" && !st.activeInteriorId) {
        pin.setActive(!pin.active);
        return;
      }
      if (e.code === "Escape" && pin.active && !st.journalOpen) {
        e.preventDefault();
        if (pin.draft) pin.setDraft(null);
        else pin.setActive(false);
        return;
      }

      if (e.code === "Tab" || e.code === "KeyM") {
        // Let Tab move focus between controls once focus is inside the open book.
        if (
          e.code === "Tab" &&
          st.journalOpen &&
          document.activeElement instanceof HTMLElement &&
          document.activeElement.closest(".hud-book-layer")
        ) {
          return;
        }
        e.preventDefault();
        const tab = e.code === "KeyM" ? "map" : "quests";
        if (st.journalOpen && st.bookTab === tab) st.setJournalOpen(false);
        else st.openBook(tab);
        return;
      }

      if (e.code === "Escape") {
        if (st.devBarOpen) {
          st.setDevBarOpen(false);
        } else if (st.journalOpen) {
          e.preventDefault();
          st.setJournalOpen(false);
        } else if (st.mode === "EXPLORE") {
          e.preventDefault();
          st.openBook("settings");
        }
        return;
      }

      if (st.mode === "EXPLORE" && (e.code === "KeyE" || e.code === "Enter") && st.nearbyPrompt) {
        e.preventDefault();
        onInteract();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onInteract]);

  if (!bundle) return null;

  const themeStyle = uiThemeToCssVars(bundle.uiTheme ?? DEFAULT_UI_THEME);

  return (
    <div className={`rpg-theme-scope hud-root${IS_TOUCH ? " hud-touch" : ""}`} style={themeStyle}>
      <ExploreHud onInteract={onInteract} />
      {IS_TOUCH && <TouchControls />}
      <Radar />
      <QuestBanner />
      <DialogueScene />
      <Book />
      {import.meta.env.DEV && <DevLayer />}
      {import.meta.env.DEV && <PinTool />}
      <div className="hud-attribution">
        {MAP.attribution}
      </div>
    </div>
  );
};
