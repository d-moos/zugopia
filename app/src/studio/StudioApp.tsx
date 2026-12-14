import React, { useCallback, useEffect, useState } from "react";
import { buildDeepLinkUrl } from "../rpg/core/scenario";
import type { ContentBundle, FeedbackItem, LocaleCode } from "../rpg/schema";
import type { WorldManifest } from "../v3/types";
import { fetchStudioBundle } from "./api";
import { DialogueEditor } from "./DialogueEditor";
import { FeedbackQueue, QuickNotePopover, type QuickNoteContext } from "./FeedbackQueue";
import { LiveTheaterModal, type TheaterSession } from "./LiveTheaterModal";
import { LocalizationDesk } from "./LocalizationDesk";
import { ShowcaseView } from "./ShowcaseView";
import { UiGallery } from "./UiGallery";
import "./studio.css";
import { dataUrl } from "../maps";

type StudioRoom = "showcase" | "ui" | "dialogues" | "translations" | "notes";

export const StudioApp: React.FC = () => {
  const [bundle, setBundle] = useState<ContentBundle | null>(null);
  const [manifest, setManifest] = useState<WorldManifest | null>(null);
  const [room, setRoom] = useState<StudioRoom>("showcase");
  const [previewLocale, setPreviewLocale] = useState<LocaleCode>("en");
  const [loadError, setLoadError] = useState<string | null>(null);

  const [theater, setTheater] = useState<TheaterSession | null>(null);
  const [notePopover, setNotePopover] = useState<QuickNoteContext | null>(null);

  const reloadBundle = useCallback(async () => {
    const data = await fetchStudioBundle();
    setBundle(data);
    return data;
  }, []);

  useEffect(() => {
    reloadBundle().catch((err) => setLoadError(String(err)));
    fetch(dataUrl("world_manifest.json"))
      .then((r) => r.json())
      .then((m) => setManifest(m as WorldManifest))
      .catch(() => {});
  }, [reloadBundle]);

  const openQuickNote = (
    targetType: FeedbackItem["targetType"],
    targetId: string,
    label: string,
    deepLink?: string
  ) => {
    setNotePopover({ targetType, targetId, label, deepLink });
  };

  if (!bundle) {
    return (
      <div
        style={{
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          color: "var(--cz-ink-soft)",
        }}
      >
        <div style={{ fontSize: 28 }}>🏔️</div>
        <div style={{ fontWeight: 700 }}>Opening Zugopia Studio…</div>
        {loadError && <div className="st-status-banner err">{loadError}</div>}
      </div>
    );
  }

  const gswCount = Object.values(bundle.locales.gsw).filter((v) => v.trim().length > 0).length;
  const totalStrings = Object.keys(bundle.locales.en).length;
  const openNotesCount = bundle.feedback.filter((f) => f.status === "open").length;

  const defaultNoteContext = (): QuickNoteContext => {
    if (room === "ui") return { targetType: "component", targetId: "ui:gallery", label: "UI Gallery" };
    if (room === "dialogues") return { targetType: "dialogue", targetId: "dialogues", label: "Dialogues" };
    if (room === "translations") return { targetType: "general", targetId: "translations", label: "Translations" };
    if (room === "notes") return { targetType: "general", targetId: "general", label: "General Note" };
    return { targetType: "general", targetId: "showcase", label: "Showcase" };
  };

  return (
    <div className="studio-shell" onClick={() => notePopover && setNotePopover(null)}>
      {/* Warm Cozy Top Bar */}
      <header className="studio-topbar">
        <div className="studio-brand">
          <span className="studio-brand-mark">🏔️</span>
          <span>Zugopia Studio</span>
          <span className="studio-brand-sub">Review Deck &amp; Story Desk</span>
        </div>

        <div className="studio-topbar-actions" onClick={(e) => e.stopPropagation()}>
          <div className="st-seg" title="Preview language">
            {(["en", "de", "gsw"] as LocaleCode[]).map((loc) => (
              <button
                key={loc}
                className={`st-seg-btn ${previewLocale === loc ? "active" : ""}`}
                onClick={() => setPreviewLocale(loc)}
              >
                {loc === "gsw" ? "🇨🇭 GSW" : loc.toUpperCase()}
              </button>
            ))}
          </div>

          <button
            className="st-btn primary"
            onClick={() => setNotePopover((prev) => (prev ? null : defaultNoteContext()))}
          >
            💬 Leave Note
          </button>

          <a className="st-btn teal" href={`/?locale=${previewLocale}`} target="_blank" rel="noreferrer">
            🎮 Play Full Game ↗
          </a>

          {notePopover && (
            <QuickNotePopover
              context={notePopover}
              existingItems={bundle.feedback}
              onSaved={async () => {
                await reloadBundle();
              }}
              onClose={() => setNotePopover(null)}
            />
          )}
        </div>
      </header>

      {/* Calm 5-Room Left Sidebar */}
      <aside className="studio-sidebar">
        <div className="studio-nav-section">Explore &amp; Review</div>

        <button
          className={`studio-nav-btn ${room === "showcase" ? "active" : ""}`}
          onClick={() => setRoom("showcase")}
        >
          <span className="studio-nav-label">
            <span>🎭</span>
            <span>Showcase</span>
          </span>
          <span className="studio-nav-pill">{bundle.scenarios.length}</span>
        </button>

        <button
          className={`studio-nav-btn ${room === "ui" ? "active" : ""}`}
          onClick={() => setRoom("ui")}
        >
          <span className="studio-nav-label">
            <span>✨</span>
            <span>UI Gallery</span>
          </span>
        </button>

        <div className="studio-nav-section">Write &amp; Polish</div>

        <button
          className={`studio-nav-btn ${room === "dialogues" ? "active" : ""}`}
          onClick={() => setRoom("dialogues")}
        >
          <span className="studio-nav-label">
            <span>💬</span>
            <span>Dialogues</span>
          </span>
          <span className="studio-nav-pill">{bundle.dialogues.length}</span>
        </button>

        <button
          className={`studio-nav-btn ${room === "translations" ? "active" : ""}`}
          onClick={() => setRoom("translations")}
        >
          <span className="studio-nav-label">
            <span>🇨🇭</span>
            <span>Translations</span>
          </span>
          <span className="studio-nav-pill">
            {gswCount}/{totalStrings}
          </span>
        </button>

        <div className="studio-nav-section">Sparring</div>

        <button
          className={`studio-nav-btn ${room === "notes" ? "active" : ""}`}
          onClick={() => setRoom("notes")}
        >
          <span className="studio-nav-label">
            <span>📝</span>
            <span>Notes</span>
          </span>
          {openNotesCount > 0 && <span className="studio-nav-pill">{openNotesCount}</span>}
        </button>

        <div className="studio-sidebar-foot">
          <div className="studio-sidebar-tip">
            <strong>Quick tip:</strong> Spot something you&apos;d like changed? Click{" "}
            <strong>💬 Leave Note</strong> anywhere, then tell me in chat to review your notes.
          </div>
          <button
            className="st-btn soft sm"
            style={{ width: "100%" }}
            onClick={() => reloadBundle()}
          >
            🔄 Refresh Content
          </button>
        </div>
      </aside>

      {/* Spacious Main Workspace */}
      <main className="studio-main">
        {room === "showcase" && (
          <ShowcaseView
            bundle={bundle}
            manifest={manifest}
            locale={previewLocale}
            onOpenTheater={(session) => setTheater(session)}
            onQuickNote={openQuickNote}
          />
        )}

        {room === "ui" && (
          <UiGallery
            bundle={bundle}
            onQuickNote={(t, id, label) => openQuickNote(t, id, label)}
          />
        )}

        {room === "dialogues" && (
          <DialogueEditor
            bundle={bundle}
            onSaved={async () => {
              await reloadBundle();
            }}
            onOpenTheater={(session) => setTheater(session)}
            onQuickNote={openQuickNote}
          />
        )}

        {room === "translations" && (
          <LocalizationDesk
            bundle={bundle}
            onSaved={async () => {
              await reloadBundle();
            }}
            onPreviewGsw={() => {
              setPreviewLocale("gsw");
              const url = buildDeepLinkUrl({
                scenario: "scn_zytturm_clockmaker_dialog",
                locale: "gsw",
              });
              setTheater({
                title: "🇨🇭 Schwiizerdütsch Preview",
                subtitle: "Clockkeeper Kaspar",
                url,
                targetType: "scenario",
                targetId: "scn_zytturm_clockmaker_dialog",
                time: "day",
                weather: "clear",
                locale: "gsw",
              });
            }}
          />
        )}

        {room === "notes" && (
          <FeedbackQueue
            items={bundle.feedback}
            onSaved={async () => {
              await reloadBundle();
            }}
            onOpenDeepLink={(title, url) =>
              setTheater({
                title,
                subtitle: "Saved Note Scene",
                url,
                targetType: "general",
                targetId: title,
                time: "day",
                weather: "clear",
                locale: previewLocale,
              })
            }
          />
        )}
      </main>

      {/* Spacious Live 3D Theater Modal */}
      {theater && (
        <LiveTheaterModal
          session={theater}
          onUpdateSession={setTheater}
          onClose={() => setTheater(null)}
          onQuickNote={(t, id, label, url) => {
            setTheater(null);
            openQuickNote(t, id, label, url);
          }}
        />
      )}
    </div>
  );
};
