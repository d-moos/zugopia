import React, { useState } from "react";
import type { FeedbackItem, LocaleCode, TimeSlice, WeatherKind } from "../rpg/schema";

export interface TheaterSession {
  title: string;
  subtitle?: string;
  url: string;
  targetType: FeedbackItem["targetType"];
  targetId: string;
  time: TimeSlice;
  weather: WeatherKind;
  locale: LocaleCode;
}

interface LiveTheaterModalProps {
  session: TheaterSession;
  onUpdateSession: (next: TheaterSession) => void;
  onClose: () => void;
  onQuickNote: (targetType: FeedbackItem["targetType"], targetId: string, label: string, deepLink: string) => void;
}

const TIME_LABELS: Record<TimeSlice, string> = {
  morning: "🌅 Morning",
  day: "☀️ Day",
  golden: "🌇 Golden",
  night: "🌙 Night",
};

export const LiveTheaterModal: React.FC<LiveTheaterModalProps> = ({
  session,
  onUpdateSession,
  onClose,
  onQuickNote,
}) => {
  const [reloadNonce, setReloadNonce] = useState(1);

  const patchParam = (patch: { time?: TimeSlice; weather?: WeatherKind; locale?: LocaleCode }) => {
    const nextTime = patch.time ?? session.time;
    const nextWeather = patch.weather ?? session.weather;
    const nextLocale = patch.locale ?? session.locale;
    const u = new URL(session.url, window.location.origin);
    u.searchParams.set("time", nextTime);
    u.searchParams.set("weather", nextWeather);
    u.searchParams.set("locale", nextLocale);
    onUpdateSession({
      ...session,
      time: nextTime,
      weather: nextWeather,
      locale: nextLocale,
      url: u.pathname + u.search,
    });
    setReloadNonce((n) => n + 1);
  };

  return (
    <div className="st-theater-backdrop" onClick={onClose}>
      <div className="st-theater-shell" onClick={(e) => e.stopPropagation()}>
        <div className="st-theater-bar">
          <div className="st-theater-title">
            <span>🎮 {session.title}</span>
            {session.subtitle && <span className="st-tag">{session.subtitle}</span>}
          </div>

          <div className="st-theater-controls">
            <div className="st-seg">
              {(["morning", "day", "golden", "night"] as TimeSlice[]).map((ts) => (
                <button
                  key={ts}
                  className={`st-seg-btn ${session.time === ts ? "active" : ""}`}
                  onClick={() => patchParam({ time: ts })}
                >
                  {TIME_LABELS[ts]}
                </button>
              ))}
            </div>

            <button
              className={`st-btn sm ${session.weather === "rain" ? "teal" : ""}`}
              onClick={() => patchParam({ weather: session.weather === "rain" ? "clear" : "rain" })}
            >
              {session.weather === "rain" ? "🌧️ Rain" : "☀️ Clear"}
            </button>

            <div className="st-seg">
              {(["en", "de", "gsw"] as LocaleCode[]).map((loc) => (
                <button
                  key={loc}
                  className={`st-seg-btn ${session.locale === loc ? "active" : ""}`}
                  onClick={() => patchParam({ locale: loc })}
                >
                  {loc === "gsw" ? "🇨🇭 GSW" : loc.toUpperCase()}
                </button>
              ))}
            </div>

            <button
              className="st-btn sm"
              onClick={() => setReloadNonce((n) => n + 1)}
              title="Reload 3D Preview"
            >
              🔄 Reload
            </button>

            <button
              className="st-btn sm primary"
              onClick={() =>
                onQuickNote(
                  session.targetType,
                  session.targetId,
                  `${session.title} (${session.time}, ${session.weather})`,
                  session.url
                )
              }
            >
              💬 Leave Note
            </button>

            <a
              className="st-btn sm"
              href={session.url}
              target="_blank"
              rel="noreferrer"
              title="Open in Full Browser Tab"
            >
              ↗ Full Tab
            </a>

            <button className="st-btn sm soft" onClick={onClose} title="Close Preview">
              ✕ Close
            </button>
          </div>
        </div>

        <iframe
          key={`${session.url}-${reloadNonce}`}
          className="st-theater-iframe"
          src={session.url}
          title={session.title}
        />
      </div>
    </div>
  );
};
