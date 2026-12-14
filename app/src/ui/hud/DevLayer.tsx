import React, { useEffect, useRef, useState } from "react";
import { resolveText } from "../../rpg/core/i18n";
import { buildDeepLinkUrl } from "../../rpg/core/scenario";
import { useRpgStore } from "../../rpg/core/store";
import type { TimeSlice, WeatherKind } from "../../rpg/schema";
import { blurAfterClick, hudActions, hudLive, useHudStore, type TravelMode } from "./hudBridge";
import { usePinStore } from "./pinStore";
import { LANDMARKS } from "./landmarks";
import "./devLayer.css";

type ClickEvt = React.MouseEvent<HTMLElement>;

const DevBtn: React.FC<{
  active?: boolean;
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}> = ({ active, onClick, title, children }) => (
  <button
    type="button"
    title={title}
    aria-pressed={active === undefined ? undefined : active}
    className={`hud-dev-btn${active ? " hud-dev-is-active" : ""}`}
    onClick={(e: ClickEvt) => {
      onClick();
      blurAfterClick(e);
    }}
  >
    {children}
  </button>
);

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="hud-dev-section">
    <h4 className="hud-dev-h">{title}</h4>
    {children}
  </section>
);

/** The book and explore states disagree with an open book; close it before engine-side jumps. */
function closeBookIfOpen() {
  const st = useRpgStore.getState();
  if (st.journalOpen) st.setJournalOpen(false);
}

const PerfSection: React.FC = () => {
  const fps = useHudStore((s) => s.perf.fps);
  const trisK = useHudStore((s) => s.perf.trisK);
  const calls = useHudStore((s) => s.perf.calls);
  const quality = useHudStore((s) => s.quality);
  const level = fps >= 50 ? "good" : fps >= 30 ? "ok" : "bad";
  return (
    <Section title="Performance">
      <div className="hud-dev-stat">
        <span className={`hud-dev-dot hud-dev-is-${level}`} aria-hidden="true" />
        <b className="hud-dev-num">{Math.round(fps)}</b> FPS
        <span className="hud-dev-muted">· {quality}</span>
      </div>
      <div className="hud-dev-stat hud-dev-muted">
        <span className="hud-dev-num">{trisK}</span>k tris · <span className="hud-dev-num">{calls}</span> draws
      </div>
    </Section>
  );
};

const PositionSection: React.FC = () => {
  const x = useRpgStore((s) => Math.round(s.playerPos.x));
  const z = useRpgStore((s) => Math.round(s.playerPos.z));
  const altitude = useHudStore((s) => s.altitude);
  const locationName = useHudStore((s) => s.locationName);
  const stop = useHudStore((s) => s.nearestStop);
  return (
    <Section title="Position">
      <dl className="hud-dev-kv">
        <dt>x, z</dt>
        <dd className="hud-dev-num">
          {x}, {z}
        </dd>
        <dt>Altitude</dt>
        <dd>
          <span className="hud-dev-num">{altitude}</span> m
        </dd>
        <dt>Place</dt>
        <dd>{locationName || "–"}</dd>
        <dt>Stop</dt>
        <dd>
          {stop ? (
            <>
              {stop.name} (<span className="hud-dev-num">{Math.round(stop.dist)}</span> m)
            </>
          ) : (
            "–"
          )}
        </dd>
      </dl>
    </Section>
  );
};

const ScenarioSection: React.FC = () => {
  const scenarios = useRpgStore((s) => s.bundle?.scenarios);
  const activeId = useRpgStore((s) => s.activeScenarioId);
  if (!scenarios) return null;
  return (
    <Section title={`Scenarios (${scenarios.length})`}>
      {scenarios.length === 0 ? (
        <p className="hud-dev-muted">No scenarios in the content bundle.</p>
      ) : (
        <div className="hud-dev-list">
          {scenarios.map((scn) => (
            <DevBtn
              key={scn.id}
              active={activeId === scn.id}
              title={scn.description || scn.id}
              onClick={() => useRpgStore.getState().hydrateScenario(scn)}
            >
              {scn.title}
            </DevBtn>
          ))}
        </div>
      )}
    </Section>
  );
};

const InteriorSection: React.FC = () => {
  const bundle = useRpgStore((s) => s.bundle);
  const locale = useRpgStore((s) => s.locale);
  const activeInteriorId = useRpgStore((s) => s.activeInteriorId);
  if (!bundle) return null;
  return (
    <Section title="Interiors">
      <div className="hud-dev-row">
        {bundle.interiors.map((intr) => (
          <DevBtn
            key={intr.id}
            active={activeInteriorId === intr.id}
            onClick={() => {
              closeBookIfOpen();
              useRpgStore.getState().enterInterior(intr.id);
            }}
          >
            {resolveText(bundle, locale, intr.nameKey)}
          </DevBtn>
        ))}
        {activeInteriorId && (
          <DevBtn
            onClick={() => {
              closeBookIfOpen();
              useRpgStore.getState().exitInterior();
            }}
          >
            Overworld
          </DevBtn>
        )}
      </div>
    </Section>
  );
};

const TIMES: { id: TimeSlice; label: string }[] = [
  { id: "morning", label: "Morning" },
  { id: "day", label: "Day" },
  { id: "golden", label: "Golden" },
  { id: "night", label: "Night" },
];
const WEATHERS: { id: WeatherKind; label: string }[] = [
  { id: "clear", label: "Clear" },
  { id: "rain", label: "Rain" },
];

const TimeWeatherSection: React.FC = () => {
  const timeSlice = useRpgStore((s) => s.timeSlice);
  const weather = useRpgStore((s) => s.weather);
  return (
    <Section title="Time and weather">
      <div className="hud-dev-row">
        {TIMES.map((t) => (
          <DevBtn key={t.id} active={timeSlice === t.id} onClick={() => useRpgStore.getState().setTimeSlice(t.id)}>
            {t.label}
          </DevBtn>
        ))}
      </div>
      <div className="hud-dev-row">
        {WEATHERS.map((w) => (
          <DevBtn key={w.id} active={weather === w.id} onClick={() => useRpgStore.getState().setWeather(w.id)}>
            {w.label}
          </DevBtn>
        ))}
      </div>
    </Section>
  );
};

const TELEPORTS = LANDMARKS.filter((l) => l.travel);

const TeleportSection: React.FC = () => (
  <Section title="Teleport">
    <div className="hud-dev-row">
      {TELEPORTS.map((l) => (
        <DevBtn
          key={l.id}
          title={`${l.name} (${l.travel!.x}, ${l.travel!.z})`}
          onClick={() => {
            closeBookIfOpen();
            hudActions.travelTo(l.travel!.x, l.travel!.z);
          }}
        >
          {l.short}
        </DevBtn>
      ))}
    </div>
  </Section>
);

const VEHICLES: { mode: Exclude<TravelMode, "walk">; label: string; key: string; toggle: () => void }[] = [
  { mode: "bike", label: "Bike", key: "C", toggle: () => hudActions.toggleBike() },
  { mode: "boat", label: "Boat", key: "X", toggle: () => hudActions.toggleBoat() },
  { mode: "heli", label: "Helicopter", key: "V", toggle: () => hudActions.toggleHeli() },
];

const CameraSection: React.FC = () => {
  const vehicleMode = useHudStore((s) => s.vehicleMode);
  return (
    <Section title="Camera and vehicles">
      <div className="hud-dev-row">
        <DevBtn onClick={() => hudActions.zoomBy(0.72)}>Zoom in</DevBtn>
        <DevBtn onClick={() => hudActions.zoomBy(1.38)}>Zoom out</DevBtn>
      </div>
      <div className="hud-dev-row">
        {VEHICLES.map((v) => (
          <DevBtn key={v.mode} active={vehicleMode === v.mode} title={`Toggle ${v.label.toLowerCase()} (${v.key})`} onClick={v.toggle}>
            {v.label} <span className="hud-dev-kbd">{v.key}</span>
          </DevBtn>
        ))}
      </div>
    </Section>
  );
};

const LinksSection: React.FC = () => {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const flash = (next: "copied" | "failed") => {
    setStatus(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus("idle"), 1800);
  };

  const copyCurrentLink = () => {
    const st = useRpgStore.getState();
    const url =
      window.location.origin +
      buildDeepLinkUrl({
        interior: st.activeInteriorId ?? undefined,
        x: st.activeInteriorId ? undefined : st.playerPos.x,
        z: st.activeInteriorId ? undefined : st.playerPos.z,
        time: st.timeSlice,
        weather: st.weather,
        locale: st.locale,
        dialog: st.activeDialogue?.dialogueId,
        node: st.activeDialogue?.nodeId,
        camDistance: st.activeInteriorId ? undefined : hudLive.camDistance,
        camYaw: st.activeInteriorId ? undefined : hudLive.camYaw,
        dev: true,
      });
    if (!navigator.clipboard) {
      flash("failed");
      return;
    }
    navigator.clipboard.writeText(url).then(
      () => flash("copied"),
      () => flash("failed")
    );
  };

  return (
    <Section title="Links">
      <div className="hud-dev-row">
        <DevBtn
          title="Click something in the world and leave a note (P)"
          onClick={() => {
            closeBookIfOpen();
            usePinStore.getState().setActive(!usePinStore.getState().active);
          }}
        >
          Pin a problem <span className="hud-dev-kbd">P</span>
        </DevBtn>
        <DevBtn onClick={copyCurrentLink}>
          {status === "copied" ? "Scene URL copied" : status === "failed" ? "Copy failed" : "Copy scene URL"}
        </DevBtn>
        <a
          className="hud-dev-btn"
          href="/studio"
          target="_blank"
          rel="noreferrer"
          onClick={(e) => blurAfterClick(e)}
        >
          Open Studio
          <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
            <path d="M4 2h6v6M10 2L3 9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </a>
      </div>
      <span className="hud-dev-live" aria-live="polite">
        {status === "copied" ? "Scene URL copied to the clipboard" : status === "failed" ? "Could not copy the scene URL" : ""}
      </span>
    </Section>
  );
};

const DevPanel: React.FC = () => (
  <aside className="hud-dev-panel" aria-label="Developer tools">
    <header className="hud-dev-head">
      <span className="hud-dev-title">Developer tools</span>
      <span className="hud-dev-kbd">F2</span>
      <button
        type="button"
        className="hud-dev-close"
        aria-label="Close developer tools"
        onClick={(e) => {
          blurAfterClick(e);
          useRpgStore.getState().setDevBarOpen(false);
        }}
      >
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      </button>
    </header>
    <div className="hud-dev-body">
      <PerfSection />
      <PositionSection />
      <ScenarioSection />
      <InteriorSection />
      <TimeWeatherSection />
      <TeleportSection />
      <CameraSection />
      <LinksSection />
    </div>
  </aside>
);

/** F2 developer layer: performance, position, scene launcher, overrides and links. Works in every mode. */
export const DevLayer: React.FC = () => {
  const open = useRpgStore((s) => s.devBarOpen);
  return open ? <DevPanel /> : null;
};
