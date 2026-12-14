import React, { useEffect, useState } from "react";
import { useRpgStore, type BookTab } from "../../rpg/core/store";
import { blurAfterClick } from "./hudBridge";
import { MapPage } from "./MapPage";
import { QuestsPage } from "./QuestsPage";
import { SettingsPage } from "./SettingsPage";
import "./book.css";

const TABS: { id: BookTab; label: string; key: string }[] = [
  { id: "map", label: "Map", key: "M" },
  { id: "quests", label: "Quests", key: "Tab" },
  { id: "settings", label: "Settings", key: "Esc" },
];

/** Time the close animation needs before the page content unmounts (matches book.css). */
const CLOSE_MS = 320;

/**
 * Book overlay with Map / Quests / Settings tabs.
 * The shell (RpgHud) owns M / Tab / Esc; this component adds arrow keys and Q / E to flip tabs.
 * The frame stays mounted so it can animate out; page content mounts only while open.
 */
export const Book: React.FC = () => {
  const open = useRpgStore((s) => s.journalOpen);
  const tab = useRpgStore((s) => s.bookTab);
  const [contentMounted, setContentMounted] = useState(open);

  useEffect(() => {
    if (open) {
      setContentMounted(true);
      return;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".hud-book-layer")) active.blur();
    const t = window.setTimeout(() => setContentMounted(false), CLOSE_MS);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
      const st = useRpgStore.getState();
      if (!st.journalOpen || st.mode === "DIALOGUE") return;
      let dir = 0;
      if (e.code === "ArrowLeft" || e.code === "KeyQ") dir = -1;
      else if (e.code === "ArrowRight" || e.code === "KeyE") dir = 1;
      if (!dir) return;
      e.preventDefault();
      const idx = TABS.findIndex((t) => t.id === st.bookTab);
      st.setBookTab(TABS[(idx + dir + TABS.length) % TABS.length].id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const close = () => useRpgStore.getState().setJournalOpen(false);

  return (
    <div className={`hud-book-layer${open ? " hud-book-is-open" : ""}`} aria-hidden={!open} inert={!open}>
      <div className="hud-book-backdrop" onClick={close} />
      <section className="hud-panel hud-book-panel" role="dialog" aria-modal="true" aria-label="Book">
        <div className="hud-book-tabs" role="tablist" aria-label="Book sections">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`hud-book-tab${tab === t.id ? " hud-book-is-active" : ""}`}
              onClick={(e) => {
                useRpgStore.getState().setBookTab(t.id);
                blurAfterClick(e);
              }}
            >
              <span>{t.label}</span>
              <span className="hud-key hud-book-tabkey" aria-hidden="true">
                {t.key}
              </span>
            </button>
          ))}
        </div>

        <button
          type="button"
          className="hud-book-close"
          aria-label="Close book"
          onClick={(e) => {
            blurAfterClick(e);
            close();
          }}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
          </svg>
          <span className="hud-key hud-book-tabkey">Esc</span>
        </button>

        <div className="hud-book-pages" role="tabpanel">
          {(open || contentMounted) &&
            (tab === "map" ? <MapPage /> : tab === "quests" ? <QuestsPage /> : <SettingsPage />)}
        </div>
      </section>
    </div>
  );
};
