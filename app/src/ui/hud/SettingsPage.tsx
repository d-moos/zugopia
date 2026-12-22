import React, { useState } from "react";
import { useRpgStore } from "../../rpg/core/store";
import type { LocaleCode } from "../../rpg/schema";
import { blurAfterClick, hudActions, useHudStore, type QualityPreset, type SoundLevel, type TextSpeed } from "./hudBridge";
import { MAP } from "../../maps";
import { IS_TOUCH } from "../../device";

const DATA_LINE = MAP.attribution;

interface SegOption<T extends string> {
  value: T;
  label: string;
}

interface SegProps<T extends string> {
  label: string;
  value: T;
  options: SegOption<T>[];
  onChange: (v: T) => void;
  muted?: boolean;
}

/** Segmented control: real buttons with aria-pressed. */
function Seg<T extends string>({ label, value, options, onChange, muted }: SegProps<T>) {
  return (
    <div className={`hud-set-seg${muted ? " hud-set-is-muted" : ""}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          className={value === o.value ? "hud-set-is-on" : undefined}
          onClick={(e) => {
            if (o.value !== value) onChange(o.value);
            blurAfterClick(e);
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const Row: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({ label, hint, children }) => (
  <div className="hud-set-row">
    <div className="hud-set-rowlabel">
      <span>{label}</span>
      {hint && <small>{hint}</small>}
    </div>
    {children}
  </div>
);

const ON_OFF: SegOption<"on" | "off">[] = [
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

const LOCALES: SegOption<LocaleCode>[] = [
  { value: "en", label: "English" },
  { value: "de", label: "Deutsch" },
  { value: "gsw", label: "Schwiizerdütsch" },
];

const QUALITIES: SegOption<QualityPreset>[] = [
  { value: "fast", label: "Fast" },
  { value: "balanced", label: "Balanced" },
  // Ambient occlusion needs more memory than a phone browser has to give
  ...(IS_TOUCH ? [] : [{ value: "ultra" as const, label: "Ultra" }]),
];

const TEXT_SPEEDS: SegOption<TextSpeed>[] = [
  { value: "slow", label: "Slow" },
  { value: "normal", label: "Normal" },
  { value: "instant", label: "Instant" },
];

const SOUND_LEVELS: SegOption<SoundLevel>[] = [
  { value: "off", label: "Off" },
  { value: "quiet", label: "Quiet" },
  { value: "normal", label: "Normal" },
  { value: "loud", label: "Loud" },
];

/** Keys, then what they do. Shown as a two-column list. */
const TOUCH_CONTROLS: [string, string][] = [
  ["Left thumb", "Walk. Push far out to run"],
  ["Drag", "Look around"],
  ["Pinch", "Zoom"],
  ["Tap the small map", "Open the map"],
];

const CONTROLS: { keys: string[]; label: string }[] = [
  { keys: ["W", "A", "S", "D"], label: "Move" },
  { keys: ["E"], label: "Interact, or rotate the camera right when nobody is nearby" },
  { keys: ["Q"], label: "Rotate the camera left" },
  { keys: ["Drag"], label: "Rotate the camera" },
  { keys: ["Scroll", "+", "−"], label: "Zoom" },
  { keys: ["Shift"], label: "Turbo" },
  { keys: ["C"], label: "Bike" },
  { keys: ["X"], label: "Boat" },
  { keys: ["V"], label: "Helicopter" },
  { keys: ["Space"], label: "Fly up (helicopter)" },
  { keys: ["F", "Ctrl"], label: "Fly down (helicopter)" },
  { keys: ["M"], label: "Map" },
  { keys: ["Tab"], label: "Journal" },
  { keys: ["Esc"], label: "Menu" },
  ...(import.meta.env.DEV ? [{ keys: ["F2"], label: "Developer tools" }] : []),
];

const SaveButtons: React.FC = () => {
  const [confirming, setConfirming] = useState(false);

  if (confirming) {
    return (
      <div className="hud-set-confirm" role="alertdialog" aria-label="Start a new game">
        <p>Start over? Progress will be lost.</p>
        <div className="hud-set-buttons">
          <button
            type="button"
            className="hud-btn hud-set-danger"
            onClick={(e) => {
              blurAfterClick(e);
              setConfirming(false);
              const st = useRpgStore.getState();
              st.resetNewGame();
              st.setJournalOpen(false);
            }}
          >
            Yes, start over
          </button>
          <button
            type="button"
            className="hud-btn ghost"
            autoFocus
            onClick={(e) => {
              blurAfterClick(e);
              setConfirming(false);
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="hud-set-buttons">
      <button
        type="button"
        className="hud-btn"
        onClick={(e) => {
          blurAfterClick(e);
          useRpgStore.getState().saveToLocalStorage();
        }}
      >
        Save game
      </button>
      <button
        type="button"
        className="hud-btn ghost"
        onClick={(e) => {
          blurAfterClick(e);
          setConfirming(true);
        }}
      >
        New game
      </button>
    </div>
  );
};

/** Player settings on the left; controls and credits on the right. */
export const SettingsPage: React.FC = () => {
  const locale = useRpgStore((s) => s.locale);
  const quality = useHudStore((s) => s.quality);
  const tiltShift = useHudStore((s) => s.tiltShift);
  const transitMarkers = useHudStore((s) => s.transitMarkers);
  const textSpeed = useHudStore((s) => s.textSpeed);
  const sound = useHudStore((s) => s.sound);
  const fullscreen = useHudStore((s) => s.fullscreen);
  const tiltInactive = quality === "fast";

  return (
    <div className="hud-book-page">
      <div className="hud-book-col">
        <h2 className="hud-book-h2">Settings</h2>

        <Row label="Language" hint="Swiss German falls back to German, then English, where a line is not written yet.">
          <Seg label="Language" value={locale} options={LOCALES} onChange={(v) => useRpgStore.getState().setLocale(v)} />
        </Row>

        <Row label="Sound">
          <Seg
            label="Sound"
            value={sound}
            options={SOUND_LEVELS}
            onChange={(v) => useHudStore.getState().set({ sound: v })}
          />
        </Row>

        <Row label="Graphics">
          <Seg label="Graphics" value={quality} options={QUALITIES} onChange={(v) => hudActions.setQuality(v)} />
        </Row>

        <Row label="Miniature blur" hint={tiltInactive ? "No effect on the Fast preset." : "Blurs the top and bottom of the picture."}>
          <Seg
            label="Miniature blur"
            value={tiltShift ? "on" : "off"}
            options={ON_OFF}
            muted={tiltInactive}
            onChange={(v) => hudActions.setTiltShift(v === "on")}
          />
        </Row>

        <Row label="Transit stop markers">
          <Seg
            label="Transit stop markers"
            value={transitMarkers ? "on" : "off"}
            options={ON_OFF}
            onChange={(v) => hudActions.setTransitMarkers(v === "on")}
          />
        </Row>

        <Row label="Text speed">
          <Seg
            label="Text speed"
            value={textSpeed}
            options={TEXT_SPEEDS}
            onChange={(v) => useHudStore.getState().set({ textSpeed: v })}
          />
        </Row>

        {/* An iPhone has no fullscreen for web pages: there the game is put on the home screen instead */}
        {document.fullscreenEnabled && (
          <Row label="Fullscreen" hint={IS_TOUCH ? undefined : "Hold Esc to leave fullscreen."}>
            <Seg
              label="Fullscreen"
              value={fullscreen ? "on" : "off"}
              options={ON_OFF}
              onChange={(v) => {
                if ((v === "on") !== useHudStore.getState().fullscreen) hudActions.toggleFullscreen();
              }}
            />
          </Row>
        )}

        <SaveButtons />
      </div>

      <div className="hud-book-col">
        <section className="hud-card hud-set-card">
          <h3 className="hud-set-cardtitle">Controls</h3>
          <ul className="hud-set-controls">
            {IS_TOUCH && TOUCH_CONTROLS.map(([what, does]) => (
              <li key={what}>
                <span>
                  <b>{what}:</b> {does}
                </span>
              </li>
            ))}
            {(IS_TOUCH ? [] : CONTROLS).map((c) => (
              <li key={c.label}>
                <span className="hud-set-keys">
                  {c.keys.map((k) => (
                    <span key={k} className="hud-key hud-set-key">
                      {k}
                    </span>
                  ))}
                </span>
                <span>{c.label}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="hud-card hud-set-card">
          <h3 className="hud-set-cardtitle">Credits and data sources</h3>
          <p className="hud-book-text">
            The whole world is built from Swiss open data: terrain, buildings, roofs, paths, trees and transit
            all come from public sources.
          </p>
          <p className="hud-set-dataline">{DATA_LINE}</p>
        </section>
      </div>
    </div>
  );
};
