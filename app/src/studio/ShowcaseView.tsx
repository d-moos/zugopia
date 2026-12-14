import React, { useState } from "react";
import { resolveText } from "../rpg/core/i18n";
import { buildDeepLinkUrl } from "../rpg/core/scenario";
import type { ContentBundle, FeedbackItem, LocaleCode } from "../rpg/schema";
import type { WorldManifest } from "../v3/types";
import type { TheaterSession } from "./LiveTheaterModal";
import { MapExplorer } from "./MapExplorer";
import { PrefabTurntable } from "./PrefabTurntable";

type ShowcaseSection = "scenes" | "interiors" | "characters" | "quests" | "map";

interface ShowcaseViewProps {
  bundle: ContentBundle;
  manifest: WorldManifest | null;
  locale: LocaleCode;
  onOpenTheater: (session: TheaterSession) => void;
  onQuickNote: (
    targetType: FeedbackItem["targetType"],
    targetId: string,
    label: string,
    deepLink?: string
  ) => void;
}

const TIME_BADGES: Record<string, string> = {
  morning: "🌅 Morning",
  day: "☀️ Day",
  golden: "🌇 Golden Hour",
  night: "🌙 Night",
};

const STYLE_EMOJIS: Record<string, string> = {
  bakery: "🥐",
  zytturm: "🕰️",
  cafe: "☕",
  burg_hall: "🏰",
};

export const ShowcaseView: React.FC<ShowcaseViewProps> = ({
  bundle,
  manifest,
  locale,
  onOpenTheater,
  onQuickNote,
}) => {
  const [section, setSection] = useState<ShowcaseSection>("scenes");

  const launchNpc = (npcId: string) => {
    const npc = bundle.npcs.find((n) => n.id === npcId);
    if (!npc) return;
    const firstSlot = npc.schedule[0];
    const loc = firstSlot?.location;
    const name = resolveText(bundle, locale, npc.nameKey);
    if (!loc) return;
    const time = firstSlot.timeSlices[0] ?? "day";
    const weather = firstSlot.weather ?? "clear";
    if (loc.kind === "interior") {
      const url = buildDeepLinkUrl({ interior: loc.interiorId, time, weather, locale });
      onOpenTheater({
        title: `${npc.appearance.portraitEmoji} ${name}`,
        subtitle: resolveText(bundle, locale, npc.roleKey),
        url,
        targetType: "npc",
        targetId: npc.id,
        time,
        weather,
        locale,
      });
    } else {
      const url = buildDeepLinkUrl({
        x: loc.x - 4,
        z: loc.z + 5,
        camDistance: 46,
        time,
        weather,
        locale,
      });
      onOpenTheater({
        title: `${npc.appearance.portraitEmoji} ${name}`,
        subtitle: resolveText(bundle, locale, npc.roleKey),
        url,
        targetType: "npc",
        targetId: npc.id,
        time,
        weather,
        locale,
      });
    }
  };

  const launchInterior = (interiorId: string) => {
    const intr = bundle.interiors.find((i) => i.id === interiorId);
    if (!intr) return;
    const name = resolveText(bundle, locale, intr.nameKey);
    const url = buildDeepLinkUrl({ interior: intr.id, time: "day", weather: "clear", locale });
    onOpenTheater({
      title: `${STYLE_EMOJIS[intr.style] ?? "🏠"} ${name}`,
      subtitle: "Interior Preview",
      url,
      targetType: "interior",
      targetId: intr.id,
      time: "day",
      weather: "clear",
      locale,
    });
  };

  return (
    <div className="studio-container">
      <div className="st-header">
        <div>
          <h1>🎭 Showcase</h1>
          <p className="st-subtitle">
            Jump straight into any scene, interior, character, or quest moment in 3D to review how it feels and leave quick notes.
          </p>
        </div>

        <div className="st-seg">
          <button className={`st-seg-btn ${section === "scenes" ? "active" : ""}`} onClick={() => setSection("scenes")}>
            🎬 Scenes ({bundle.scenarios.length})
          </button>
          <button className={`st-seg-btn ${section === "interiors" ? "active" : ""}`} onClick={() => setSection("interiors")}>
            🏠 Interiors ({bundle.interiors.length})
          </button>
          <button className={`st-seg-btn ${section === "characters" ? "active" : ""}`} onClick={() => setSection("characters")}>
            🧑 Characters &amp; Props
          </button>
          <button className={`st-seg-btn ${section === "quests" ? "active" : ""}`} onClick={() => setSection("quests")}>
            📜 Quests ({bundle.quests.length})
          </button>
          <button className={`st-seg-btn ${section === "map" ? "active" : ""}`} onClick={() => setSection("map")}>
            🗺️ World Map
          </button>
        </div>
      </div>

      {/* SCENES */}
      {section === "scenes" && (
        <div className="st-card-grid">
          {bundle.scenarios.map((scn) => {
            const url = buildDeepLinkUrl({ scenario: scn.id, locale });
            return (
              <div key={scn.id} className="st-showcase-card">
                <div className="st-showcase-card-top">
                  <div className="st-showcase-title">{scn.title}</div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <span className="st-tag gold">{TIME_BADGES[scn.timeSlice] ?? scn.timeSlice}</span>
                  <span className="st-tag teal">{scn.weather === "rain" ? "🌧️ Rain" : "☀️ Clear"}</span>
                  {scn.location.kind === "interior" && <span className="st-tag">🏠 Interior</span>}
                  {scn.openDialogueId && <span className="st-tag">💬 Opens Dialogue</span>}
                </div>
                <p className="st-showcase-desc">
                  {scn.description || "Jump straight into this live Zugopia moment."}
                </p>
                <div className="st-showcase-actions">
                  <button
                    className="st-btn primary"
                    onClick={() =>
                      onOpenTheater({
                        title: scn.title,
                        subtitle: "Playable Scene",
                        url,
                        targetType: "scenario",
                        targetId: scn.id,
                        time: scn.timeSlice,
                        weather: scn.weather,
                        locale,
                      })
                    }
                  >
                    ▶ Preview in 3D
                  </button>
                  <button
                    className="st-btn soft sm"
                    onClick={() => onQuickNote("scenario", scn.id, `Scene · ${scn.title}`, url)}
                  >
                    💬 Note
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* INTERIORS */}
      {section === "interiors" && (
        <div className="st-card-grid">
          {bundle.interiors.map((intr) => {
            const name = resolveText(bundle, locale, intr.nameKey);
            const url = buildDeepLinkUrl({ interior: intr.id, time: "day", weather: "clear", locale });
            const residents = bundle.npcs.filter((n) =>
              n.schedule.some((s) => s.location.kind === "interior" && s.location.interiorId === intr.id)
            );
            return (
              <div key={intr.id} className="st-showcase-card">
                <div className="st-showcase-card-top">
                  <div className="st-showcase-title">
                    {STYLE_EMOJIS[intr.style] ?? "🏠"} {name}
                  </div>
                  <span className="st-tag">
                    {intr.width}m × {intr.depth}m
                  </span>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <span className="st-tag gold">{intr.props.length} furnishings</span>
                  {residents.map((r) => (
                    <span key={r.id} className="st-tag teal">
                      {r.appearance.portraitEmoji} {resolveText(bundle, locale, r.nameKey)}
                    </span>
                  ))}
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 2 }}>
                  <span className="st-muted" style={{ fontSize: 11.5 }}>Palette:</span>
                  {[intr.wallColor, intr.floorColor, intr.ambientColor].map((hex, i) => (
                    <span
                      key={i}
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: "50%",
                        background: hex,
                        border: "1px solid var(--cz-border-strong)",
                        display: "inline-block",
                      }}
                      title={hex}
                    />
                  ))}
                </div>
                <div className="st-showcase-actions" style={{ marginTop: "auto" }}>
                  <button className="st-btn primary" onClick={() => launchInterior(intr.id)}>
                    🚪 Step Inside (3D)
                  </button>
                  <button
                    className="st-btn soft sm"
                    onClick={() => onQuickNote("interior", intr.id, `Interior · ${name}`, url)}
                  >
                    💬 Note
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* CHARACTERS & PROPS 3D TURNTABLE */}
      {section === "characters" && (
        <PrefabTurntable
          bundle={bundle}
          locale={locale}
          onQuickNote={(t, id, label) => onQuickNote(t, id, label)}
          onVisitNpc={launchNpc}
        />
      )}

      {/* QUESTS (READ-ONLY STORYBOARDS) */}
      {section === "quests" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {bundle.quests.map((q) => {
            const title = resolveText(bundle, locale, q.titleKey);
            const summary = resolveText(bundle, locale, q.summaryKey);
            return (
              <div key={q.id} className="st-card" style={{ marginBottom: 0 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
                  <div>
                    <h3 style={{ marginBottom: 4 }}>📜 {title}</h3>
                    <p className="st-muted" style={{ maxWidth: 680 }}>{summary}</p>
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <span className="st-tag gold">📍 {q.landmark}</span>
                    {q.rewardChf > 0 && <span className="st-tag green">🪙 {q.rewardChf} CHF</span>}
                    <button
                      className="st-btn soft sm"
                      onClick={() => onQuickNote("quest", q.id, `Quest · ${title}`)}
                    >
                      💬 Note
                    </button>
                  </div>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {q.stages.map((st, idx) => {
                    const mk = st.objectives[0]?.markerPos;
                    const stageUrl = buildDeepLinkUrl({
                      quest: `${q.id}:${st.id}`,
                      x: mk ? mk.x - 6 : -392,
                      z: mk ? mk.z + 8 : -447,
                      time: "day",
                      weather: "clear",
                      locale,
                    });
                    return (
                      <div
                        key={st.id}
                        style={{
                          background: "#faf5eb",
                          border: "1px solid var(--cz-border)",
                          borderRadius: 12,
                          padding: "12px 14px",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 12,
                          flexWrap: "wrap",
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 800, fontSize: 13.5, color: "var(--cz-ink)" }}>
                            Step {idx + 1}: {resolveText(bundle, locale, st.titleKey)}
                          </div>
                          <div className="st-muted" style={{ marginTop: 2 }}>
                            {resolveText(bundle, locale, st.descriptionKey)}
                          </div>
                        </div>
                        <button
                          className="st-btn sm teal"
                          onClick={() =>
                            onOpenTheater({
                              title: `${title} — Step ${idx + 1}`,
                              subtitle: resolveText(bundle, locale, st.titleKey),
                              url: stageUrl,
                              targetType: "quest",
                              targetId: `${q.id}:${st.id}`,
                              time: "day",
                              weather: "clear",
                              locale,
                            })
                          }
                        >
                          ▶ Jump Here in 3D
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* WORLD MAP */}
      {section === "map" && (
        <MapExplorer
          bundle={bundle}
          manifest={manifest}
          locale={locale}
          onLaunchCoords={(title, x, z) => {
            const url = buildDeepLinkUrl({ x, z, camDistance: 64, time: "day", weather: "clear", locale });
            onOpenTheater({
              title: `📍 ${title}`,
              subtitle: "Zug World Preview",
              url,
              targetType: "general",
              targetId: `map:${title}`,
              time: "day",
              weather: "clear",
              locale,
            });
          }}
          onLaunchInterior={launchInterior}
          onLaunchNpc={launchNpc}
        />
      )}
    </div>
  );
};
