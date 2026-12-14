import React, { useMemo, useState } from "react";
import { resolveText } from "../rpg/core/i18n";
import { DEFAULT_UI_THEME, type ContentBundle, type DialogueNode, type NpcAppearance, type UiTheme } from "../rpg/schema";
import { DialogueBox } from "../ui/hud/DialogueScene";
import { InteractPrompt, QuestTracker } from "../ui/hud/ExploreHud";
import type { TextSpeed } from "../ui/hud/hudBridge";
import { LANDMARKS } from "../ui/hud/landmarks";
import { NpcPortrait } from "../ui/hud/NpcPortrait";
import { QuestBannerCard, type QuestBannerCardProps } from "../ui/hud/QuestBanner";
import { uiThemeToCssVars } from "../ui/uiTheme";
import "../ui/hud/hud.css";

interface UiGalleryProps {
  bundle: ContentBundle;
  onQuickNote: (targetType: "component", targetId: string, label: string) => void;
}

type ComponentStory = "dialogue" | "quest_tracker" | "quest_banner" | "interact_prompt" | "portraits" | "all_hud";

type DialoguePreset = "choices_en" | "long_de" | "continue_only" | "gsw_fallback" | "spirit";
type BackdropKind = "day" | "golden" | "night" | "bakery";
type Mood = DialogueNode["mood"];
type BannerKind = QuestBannerCardProps["kind"];
type ThemeChoice = "bundle" | UiTheme["preset"];
type PromptVariant = "npc" | "door" | "boat";

const STORY_LABELS: Record<ComponentStory, string> = {
  dialogue: "💬 Dialogue Box",
  quest_tracker: "📜 Quest Tracker",
  quest_banner: "🔔 Quest Banner",
  interact_prompt: "🔘 Interact Prompt",
  portraits: "🙂 Portraits",
  all_hud: "🖥️ Full HUD",
};

const BACKDROPS: Record<BackdropKind, { label: string; bg: string }> = {
  day: {
    label: "☀️ Daylight Zug",
    bg: "linear-gradient(180deg, #87cef5 0%, #c8ecfb 46%, #79b86c 47%, #4b8f5e 100%)",
  },
  golden: {
    label: "🌅 Golden Hour",
    bg: "linear-gradient(180deg, #f3a672 0%, #fbd6a7 48%, #7d7355 49%, #485449 100%)",
  },
  night: {
    label: "🌙 Rainy Night",
    bg: "linear-gradient(180deg, #101c34 0%, #1d3557 52%, #192b3a 53%, #0e1824 100%)",
  },
  bakery: {
    label: "🏠 Bakery Interior",
    bg: "radial-gradient(circle at 50% 35%, #6e4e32 0%, #362418 68%, #1d1610 100%)",
  },
};

const MOODS: Mood[] = ["neutral", "happy", "curious", "worried", "secret"];
const TEXT_SPEEDS: TextSpeed[] = ["slow", "normal", "instant"];
const BANNER_KINDS: BannerKind[] = ["new", "updated", "complete", "discovered"];

const BANNER_SAMPLES: Record<BannerKind, { title: string; body?: string; reward?: string }> = {
  new: {
    title: "The Echo of the Zytturm",
    body: "Master Kaspar hears a mysterious 13th chime drifting toward Lake Zug. Find out where it comes from.",
  },
  updated: { title: "Song of the Lake", body: "Speak with Seegeistli by Lake Zug" },
  complete: { title: "The Echo of the Zytturm", reward: "+45 CHF · 🔔 Brass Tuning Fork" },
  discovered: { title: "Zytturm" },
};

const PROMPT_SAMPLES: Record<PromptVariant, { label: string; keyHint: string; sublabel?: string; button: string }> = {
  npc: { keyHint: "E", label: "Talk to Master Kaspar", sublabel: "Zytturm Clockkeeper", button: "NPC" },
  door: { keyHint: "E", label: "Enter Konditorei Altstadt", sublabel: "Bakery · open until 18:30", button: "Door" },
  boat: { keyHint: "X", label: "Launch boat", button: "Boat" },
};

/** Layout slots copied from the game's CSS (explore.css / map.css / questBanner.css). */
const SLOT_RADAR: React.CSSProperties = {
  position: "absolute",
  right: 26,
  top: 22,
  width: 164,
  height: 164,
  borderRadius: "50%",
  border: "3px dashed rgba(255,255,255,0.65)",
  background: "rgba(255,255,255,0.12)",
  display: "grid",
  placeItems: "center",
  color: "rgba(255,255,255,0.85)",
  font: "800 12px var(--hud-font)",
  textShadow: "0 1px 3px rgba(0,0,0,0.6)",
  pointerEvents: "none",
};
const SLOT_TRACKER: React.CSSProperties = { position: "absolute", right: 26, top: 204, width: 250 };
const SLOT_BANNER: React.CSSProperties = {
  position: "absolute",
  right: 26,
  top: 204,
  display: "flex",
  justifyContent: "flex-end",
};
const DIALOGUE_WIDTH = "min(860px, 94%)";

const mutedNote: React.CSSProperties = { fontSize: 12, fontStyle: "italic" };

/** Names highlighted in dialogue lines, built like the game does (landmarks + NPC names). */
function buildHighlightTerms(bundle: ContentBundle): string[] {
  const terms = LANDMARKS.map((l) => l.short);
  for (const npc of bundle.npcs) {
    for (const locale of ["en", "de"] as const) {
      const name = resolveText(bundle, locale, npc.nameKey).trim();
      if (!name || name === npc.nameKey) continue;
      terms.push(name);
      const words = name.split(/\s+/);
      const last = words[words.length - 1];
      if (words.length > 1 && last.length >= 3) terms.push(last);
    }
  }
  return terms;
}

export const UiGallery: React.FC<UiGalleryProps> = ({ bundle, onQuickNote }) => {
  const [story, setStory] = useState<ComponentStory>("dialogue");
  const [dlgPreset, setDlgPreset] = useState<DialoguePreset>("choices_en");
  const [backdrop, setBackdrop] = useState<BackdropKind>("golden");
  const [lastClick, setLastClick] = useState<string>("Try clicking choices or buttons inside the preview stage.");
  const [textSpeed, setTextSpeed] = useState<TextSpeed>("normal");
  const [replay, setReplay] = useState(0);
  const [letterbox, setLetterbox] = useState(true);
  const [bannerKind, setBannerKind] = useState<BannerKind>("new");
  const [bannerLeaving, setBannerLeaving] = useState(false);
  const [trackerFlash, setTrackerFlash] = useState(0);
  const [promptVariant, setPromptVariant] = useState<PromptVariant>("npc");
  const [talking, setTalking] = useState(false);
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>("bundle");

  const bundleTheme: UiTheme = { ...DEFAULT_UI_THEME, ...bundle.uiTheme };
  const theme: UiTheme = themeChoice === "bundle" ? bundleTheme : { ...bundleTheme, preset: themeChoice };
  const cssVars = uiThemeToCssVars(theme);

  const highlightTerms = useMemo(() => buildHighlightTerms(bundle), [bundle]);
  const npcById = (id: string): NpcAppearance | undefined => bundle.npcs.find((n) => n.id === id)?.appearance;

  const replayAll = () => {
    setReplay((r) => r + 1);
    setBannerLeaving(false);
  };

  const dialogueProps = (() => {
    if (dlgPreset === "long_de") {
      return {
        speakerName: "Meister Kaspar",
        speakerRole: "Zytturm-Uhrmacher",
        appearance: npcById("npc_kaspar"),
        mood: "happy" as Mood,
        text: "Wunderbar! Nimm meine Messing-Stimmgabel. Geh zur Goldenen Stunde, bei Nacht oder im Regen zum Steg an der Seepromenade – die alte Zuger Sage erzählt, dass ein scheues Seegeistli ihrem Klang antwortet.",
        choices: [
          { id: "c1", label: "Ein 13. Glockenschlag? Ich helfe dir nachzuforschen!" },
          { id: "c2", label: "Darf ich einen Blick in die Zytturm-Uhrwerkkammer werfen?" },
          { id: "c3", label: "Wo finde ich die beste Zuger Kirschtorte?" },
        ],
        isLastNode: false,
        showGswFallback: false,
      };
    }
    if (dlgPreset === "continue_only") {
      return {
        speakerName: "Dockmaster Reto",
        speakerRole: "Seepromenade Pier",
        appearance: npcById("npc_reto"),
        mood: "neutral" as Mood,
        text: "Follow the golden quest pin toward the blue-and-white spire of the Zytturm!",
        choices: [],
        isLastNode: false,
        showGswFallback: false,
      };
    }
    if (dlgPreset === "gsw_fallback") {
      return {
        speakerName: "Bäckerin Lina",
        speakerRole: "Konditorei Altstadt",
        appearance: npcById("npc_lina"),
        mood: "happy" as Mood,
        text: "Grüezi! Willkommen in der Konditorei Altstadt – du kommst genau rechtzeitig, die Zuger Kirschtorte ist frisch aus dem Ofen.",
        choices: [
          { id: "c1", label: "Ich kann eine frische Kirschtorte auf den Zugerberg bringen!" },
          { id: "c2", label: "Bis bald in Zug!" },
        ],
        isLastNode: false,
        showGswFallback: true,
      };
    }
    if (dlgPreset === "spirit") {
      return {
        speakerName: "Seegeistli",
        speakerRole: "Spirit of Lake Zug",
        appearance: npcById("npc_seegeistli"),
        mood: "secret" as Mood,
        text: "*Plip-plop…* Only when rain falls or dusk paints the lake do landfolk notice me. Why does the tall blue-and-white tower sing my lullaby?",
        choices: [
          { id: "c1", label: "Strike Kaspar's Brass Tuning Fork gently" },
          { id: "c2", label: "Wait—are you a spirit of Lake Zug?" },
        ],
        isLastNode: false,
        showGswFallback: false,
      };
    }
    return {
      speakerName: "Master Kaspar",
      speakerRole: "Zytturm Clockkeeper",
      appearance: npcById("npc_kaspar"),
      mood: "worried" as Mood,
      text: "Grüezi, explorer! For three evenings now, the Zytturm has rung a mysterious 13th silver note drifting straight toward Lake Zug.",
      choices: [
        { id: "c1", label: "A 13th chime? I'll help you investigate!" },
        { id: "c2", label: "May I peek inside the Zytturm clockwork chamber?" },
      ],
      isLastNode: false,
      showGswFallback: false,
    };
  })();

  const lineKey = `${dlgPreset}|${textSpeed}|${replay}`;
  const renderDialogueBox = () => (
    <DialogueBox
      key={lineKey}
      lineKey={lineKey}
      {...dialogueProps}
      textSpeed={textSpeed}
      highlightTerms={highlightTerms}
      onChoose={(id) => {
        const label = dialogueProps.choices.find((c) => c.id === id)?.label ?? id;
        setLastClick(`Selected dialogue choice #${id}: "${label}"`);
      }}
      onAdvance={() => setLastClick("Clicked: Continue dialogue")}
      onClose={() => setLastClick("Clicked: Close dialogue (Esc Leave)")}
    />
  );

  const renderTracker = () => (
    <div style={SLOT_TRACKER}>
      <QuestTracker
        key={`tracker-${trackerFlash}`}
        title="The Echo of the Zytturm"
        objectiveText="Speak with Seegeistli by Lake Zug"
        meta="142 m south-west"
        flash={trackerFlash > 0}
        onOpen={() => setLastClick("Clicked: Quest tracker (opens the journal in game)")}
      />
    </div>
  );

  const renderPrompt = () => {
    const p = PROMPT_SAMPLES[promptVariant];
    return (
      <div className="hud-ex-float">
        <InteractPrompt
          key={promptVariant}
          keyHint={p.keyHint}
          label={p.label}
          sublabel={p.sublabel}
          onClick={() => setLastClick(`Clicked: ${p.label}`)}
        />
      </div>
    );
  };

  const radarPlaceholder = <div style={SLOT_RADAR}>radar</div>;

  // Room the dialogue box needs above itself: name plate (~30 px) or the stacked choices.
  const dialogueHeadroom = Math.max(40, dialogueProps.choices.length * 46 + 36);

  const stageHeight = story === "all_hud" ? 700 : story === "portraits" ? "auto" : 520;

  const currentNoteLabel =
    story === "dialogue"
      ? `UI · Dialogue Box (${dlgPreset}, ${BACKDROPS[backdrop].label})`
      : story === "quest_banner"
        ? `UI · Quest Banner (${bannerKind}, ${BACKDROPS[backdrop].label})`
        : `UI · ${STORY_LABELS[story]} (${BACKDROPS[backdrop].label})`;

  const showSpeed = story === "dialogue" || story === "quest_banner" || story === "all_hud";
  const showSample = story === "dialogue" || story === "all_hud";
  const showPrompt = story === "interact_prompt" || story === "all_hud";

  const groupStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
    paddingLeft: 8,
    borderLeft: "1px solid var(--cz-border)",
  };

  return (
    <div className="studio-container">
      <div className="st-header">
        <div>
          <h1>✨ UI Gallery</h1>
          <p className="st-subtitle">
            Inspect how Zugopia&apos;s interface looks in every state and lighting mood. Tell me what you&apos;d like to change and watch updates appear live here.
          </p>
        </div>
        <button
          className="st-btn primary"
          onClick={() => onQuickNote("component", `ui:${story}`, currentNoteLabel)}
        >
          💬 Leave Note on This UI
        </button>
      </div>

      {/* Clean Picker Bar */}
      <div className="st-card" style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <div className="st-seg">
            {(Object.keys(STORY_LABELS) as ComponentStory[]).map((id) => (
              <button
                key={id}
                className={`st-seg-btn ${story === id ? "active" : ""}`}
                onClick={() => setStory(id)}
              >
                {STORY_LABELS[id]}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span className="st-muted" style={{ fontWeight: 700 }}>Backdrop</span>
            {(Object.keys(BACKDROPS) as BackdropKind[]).map((bk) => (
              <button
                key={bk}
                className={`st-btn sm ${backdrop === bk ? "active" : ""}`}
                onClick={() => setBackdrop(bk)}
              >
                {BACKDROPS[bk].label}
              </button>
            ))}
          </div>

          <div style={groupStyle}>
            <span className="st-muted" style={{ fontWeight: 700 }}>Theme</span>
            {(["bundle", "cream", "paper", "slate"] as ThemeChoice[]).map((t) => (
              <button
                key={t}
                className={`st-btn sm ${themeChoice === t ? "active" : ""}`}
                onClick={() => setThemeChoice(t)}
                title={t === "bundle" ? "The preset saved in content/ui_theme.json" : "Preview only, not saved"}
              >
                {t === "bundle" ? `Saved (${bundleTheme.preset})` : t}
              </button>
            ))}
          </div>
        </div>

        {/* Story-specific controls (every story has at least one). */}
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          {showSample && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="st-muted" style={{ fontWeight: 700 }}>Sample</span>
              {(
                [
                  ["choices_en", "EN Choices"],
                  ["long_de", "Long German"],
                  ["continue_only", "Continue"],
                  ["gsw_fallback", "GSW Fallback"],
                  ["spirit", "Spirit"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  className={`st-btn sm ${dlgPreset === id ? "teal" : ""}`}
                  onClick={() => setDlgPreset(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {story === "quest_banner" && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="st-muted" style={{ fontWeight: 700 }}>Kind</span>
              {BANNER_KINDS.map((k) => (
                <button
                  key={k}
                  className={`st-btn sm ${bannerKind === k ? "teal" : ""}`}
                  onClick={() => {
                    setBannerKind(k);
                    setBannerLeaving(false);
                  }}
                >
                  {k}
                </button>
              ))}
            </div>
          )}

          {showPrompt && (
            <div style={showSample ? groupStyle : { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="st-muted" style={{ fontWeight: 700 }}>Prompt</span>
              {(Object.keys(PROMPT_SAMPLES) as PromptVariant[]).map((v) => (
                <button
                  key={v}
                  className={`st-btn sm ${promptVariant === v ? "teal" : ""}`}
                  onClick={() => setPromptVariant(v)}
                >
                  {PROMPT_SAMPLES[v].button}
                </button>
              ))}
            </div>
          )}

          {showSpeed && (
            <div style={groupStyle}>
              <span className="st-muted" style={{ fontWeight: 700 }}>Text speed</span>
              {TEXT_SPEEDS.map((s) => (
                <button
                  key={s}
                  className={`st-btn sm ${textSpeed === s ? "active" : ""}`}
                  onClick={() => setTextSpeed(s)}
                >
                  {s}
                </button>
              ))}
              <button className="st-btn sm" onClick={replayAll} title="Remount so the typewriter / slide-in plays again">
                ↻ Replay
              </button>
            </div>
          )}

          {story === "dialogue" && (
            <div style={groupStyle}>
              <button className={`st-btn sm ${letterbox ? "active" : ""}`} onClick={() => setLetterbox((v) => !v)}>
                🎬 Letterbox {letterbox ? "on" : "off"}
              </button>
            </div>
          )}

          {(story === "quest_tracker" || story === "all_hud") && (
            <div style={groupStyle}>
              <button
                className="st-btn sm"
                onClick={() => setTrackerFlash((n) => n + 1)}
                title="The gold pulse the tracker plays after a quest banner folds into it"
              >
                ✨ Flash tracker
              </button>
            </div>
          )}

          {story === "portraits" && (
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button className={`st-btn sm ${talking ? "active" : ""}`} onClick={() => setTalking((v) => !v)}>
                🗣️ Talking {talking ? "on" : "off"}
              </button>
            </div>
          )}
        </div>

        <span className="st-muted" style={mutedNote}>
          Theme: the new HUD uses only the preset (panel / text colours) and the accent colour. The layout fields of ui_theme.json
          (dialogue width, offsets, radius, font scale, opacity, placement, portrait size, quest card width / offset / anchor,
          prompt offset) are not used by the new HUD.
          {story === "all_hud" && " In the game the tracker and prompt hide while a dialogue is open; they are shown together here to check spacing."}
        </span>
      </div>

      {/* Full-Width Live Component Stage */}
      <div
        className="rpg-theme-scope st-stage-frame"
        style={{
          ...cssVars,
          background: BACKDROPS[backdrop].bg,
          height: stageHeight,
          minHeight: 520,
        }}
      >
        {/* Player silhouette reference so spacing around the character is immediately obvious */}
        {story !== "portraits" && (
          <div
            style={{
              position: "absolute",
              left: "50%",
              top: "48%",
              transform: "translate(-50%, -50%)",
              width: 36,
              height: 58,
              borderRadius: "18px 18px 10px 10px",
              border: "2px dashed rgba(255,255,255,0.5)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 19,
              color: "rgba(255,255,255,0.8)",
              pointerEvents: "none",
            }}
            title="Player position on screen"
          >
            🧍
          </div>
        )}

        {story === "dialogue" && (
          <>
            {letterbox && (
              <div className="hud-dlg-scene" key={`lb-${replay}`}>
                <div className="hud-dlg-bar hud-dlg-bar--top" />
                <div className="hud-dlg-bar hud-dlg-bar--bottom" />
                <button
                  type="button"
                  className="hud-dlg-leave"
                  onClick={() => setLastClick("Clicked: Esc Leave (closes the dialogue in game)")}
                >
                  <span className="hud-key">Esc</span>
                  Leave
                </button>
              </div>
            )}
            <div
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: letterbox ? 64 + 22 : 24,
                width: DIALOGUE_WIDTH,
                margin: "0 auto",
                zIndex: 31,
              }}
            >
              {renderDialogueBox()}
            </div>
          </>
        )}

        {story === "quest_tracker" && (
          <>
            {radarPlaceholder}
            {renderTracker()}
          </>
        )}

        {story === "quest_banner" && (
          <>
            {radarPlaceholder}
            <div style={SLOT_BANNER}>
              <QuestBannerCard
                key={`${bannerKind}|${textSpeed}|${replay}`}
                kind={bannerKind}
                {...BANNER_SAMPLES[bannerKind]}
                textSpeed={textSpeed}
                leaving={bannerLeaving}
                onDone={() => setLastClick(`Quest banner (${bannerKind}) finished typing; click it to dismiss`)}
                onDismiss={() => {
                  setBannerLeaving(true);
                  setLastClick(`Dismissed quest banner (${bannerKind}); press Replay to show it again`);
                }}
              />
            </div>
          </>
        )}

        {story === "interact_prompt" && (
          <div style={{ position: "absolute", left: 0, right: 0, bottom: 150, display: "flex", justifyContent: "center" }}>
            {renderPrompt()}
          </div>
        )}

        {story === "portraits" && (
          <div style={{ padding: 18, overflowX: "auto" }}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: `140px repeat(${MOODS.length}, 112px)`,
                gap: 10,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <div />
              {MOODS.map((m) => (
                <div key={m} className="hud-label" style={{ textAlign: "center", color: "#fff", textShadow: "0 1px 3px rgba(0,0,0,0.6)" }}>
                  {m}
                </div>
              ))}
              {bundle.npcs.map((npc) => (
                <React.Fragment key={npc.id}>
                  <div className="hud-panel" style={{ padding: "6px 10px", borderRadius: 12 }}>
                    <div className="hud-display" style={{ fontSize: 15, lineHeight: 1.15 }}>
                      {resolveText(bundle, "en", npc.nameKey)}
                    </div>
                    <div style={{ font: "700 11px var(--hud-font)", color: "var(--hud-ink-2)" }}>
                      {npc.appearance.hat} · {npc.id}
                    </div>
                  </div>
                  {MOODS.map((m) => (
                    <div
                      key={m}
                      className="hud-card"
                      style={{ padding: 4, cursor: "pointer" }}
                      title={`${npc.id} · ${m}`}
                      onClick={() => setLastClick(`Portrait: ${resolveText(bundle, "en", npc.nameKey)} · ${m}`)}
                    >
                      <div style={{ width: 98, height: 119, margin: "0 auto" }}>
                        <NpcPortrait appearance={npc.appearance} mood={m} talking={talking} />
                      </div>
                    </div>
                  ))}
                </React.Fragment>
              ))}
            </div>
          </div>
        )}

        {story === "all_hud" && (
          <>
            {radarPlaceholder}
            {renderTracker()}
            <div
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: 22,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 14,
              }}
            >
              {renderPrompt()}
              <div style={{ width: DIALOGUE_WIDTH, paddingTop: dialogueHeadroom }}>{renderDialogueBox()}</div>
            </div>
          </>
        )}
      </div>

      {/* Gentle footer bar */}
      <div
        className="st-card"
        style={{
          marginTop: 14,
          padding: "11px 16px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <span className="st-muted">✨ {lastClick}</span>
        <span className="st-tag green">● Live Hot-Reload Ready</span>
      </div>
    </div>
  );
};
