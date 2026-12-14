import React, { useEffect, useMemo, useState } from "react";
import { resolveText } from "../rpg/core/i18n";
import { buildDeepLinkUrl } from "../rpg/core/scenario";
import type {
  ContentBundle,
  DialogueChoice,
  DialogueDef,
  DialogueNode,
  Effect,
  LocaleCode,
} from "../rpg/schema";
import { saveEntity, saveLocaleTable } from "./api";
import type { TheaterSession } from "./LiveTheaterModal";

interface DialogueEditorProps {
  bundle: ContentBundle;
  onSaved: () => Promise<void>;
  onOpenTheater: (session: TheaterSession) => void;
  onQuickNote: (targetType: "dialogue", targetId: string, label: string, deepLink?: string) => void;
}

type WriteMode = "en" | "de" | "gsw" | "de_gsw";

const MOODS: { value: DialogueNode["mood"]; label: string }[] = [
  { value: "neutral", label: "🙂 Neutral" },
  { value: "happy", label: "😊 Happy" },
  { value: "curious", label: "🤔 Curious" },
  { value: "worried", label: "😟 Worried" },
  { value: "secret", label: "✨ Secret" },
];

function summarizeEffect(eff: Effect, bundle: ContentBundle): string {
  switch (eff.type) {
    case "start_quest": {
      const q = bundle.quests.find((x) => x.id === eff.questId);
      return `📜 Starts quest: ${q ? resolveText(bundle, "en", q.titleKey) : eff.questId}`;
    }
    case "advance_quest":
      return `📜 Advances quest`;
    case "complete_quest": {
      const q = bundle.quests.find((x) => x.id === eff.questId);
      return `🏆 Completes quest: ${q ? resolveText(bundle, "en", q.titleKey) : eff.questId}`;
    }
    case "give_item": {
      const item = bundle.items.find((x) => x.id === eff.itemId);
      return `🎁 Gives ${eff.qty}× ${item ? resolveText(bundle, "en", item.nameKey) : eff.itemId}`;
    }
    case "remove_item": {
      const item = bundle.items.find((x) => x.id === eff.itemId);
      return `🎒 Uses ${eff.qty}× ${item ? resolveText(bundle, "en", item.nameKey) : eff.itemId}`;
    }
    case "enter_interior": {
      const intr = bundle.interiors.find((x) => x.id === eff.interiorId);
      return `🚪 Enters: ${intr ? resolveText(bundle, "en", intr.nameKey) : eff.interiorId}`;
    }
    case "add_chf":
      return `🪙 ${eff.amount >= 0 ? "+" : ""}${eff.amount} CHF`;
    case "set_time":
      return `🕒 Sets time to ${eff.slice}`;
    case "set_weather":
      return `🌦️ Sets weather to ${eff.weather}`;
    case "set_flag":
      return `🚩 Story milestone`;
  }
}

export const DialogueEditor: React.FC<DialogueEditorProps> = ({
  bundle,
  onSaved,
  onOpenTheater,
  onQuickNote,
}) => {
  const [selectedId, setSelectedId] = useState<string>(bundle.dialogues[0]?.id ?? "");
  const [writeMode, setWriteMode] = useState<WriteMode>("de_gsw");
  const [draft, setDraft] = useState<DialogueDef | null>(null);
  const [enStrings, setEnStrings] = useState<Record<string, string>>(() => ({ ...bundle.locales.en }));
  const [deStrings, setDeStrings] = useState<Record<string, string>>(() => ({ ...bundle.locales.de }));
  const [gswStrings, setGswStrings] = useState<Record<string, string>>(() => ({ ...bundle.locales.gsw }));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; msg: string } | null>(null);

  const selectedSource = useMemo(
    () => bundle.dialogues.find((d) => d.id === selectedId) ?? bundle.dialogues[0] ?? null,
    [bundle.dialogues, selectedId]
  );

  useEffect(() => {
    if (selectedSource) {
      setSelectedId(selectedSource.id);
      setDraft(JSON.parse(JSON.stringify(selectedSource)) as DialogueDef);
      setEnStrings({ ...bundle.locales.en });
      setDeStrings({ ...bundle.locales.de });
      setGswStrings({ ...bundle.locales.gsw });
      setDirty(false);
      setStatus(null);
    }
  }, [selectedSource, bundle.locales]);

  const getLocaleText = (loc: LocaleCode, key: string): string => {
    if (loc === "en") return enStrings[key] ?? "";
    if (loc === "de") return deStrings[key] ?? "";
    return gswStrings[key] ?? "";
  };

  const setLocaleText = (loc: LocaleCode, key: string, val: string) => {
    setDirty(true);
    if (loc === "en") setEnStrings((p) => ({ ...p, [key]: val }));
    else if (loc === "de") setDeStrings((p) => ({ ...p, [key]: val }));
    else setGswStrings((p) => ({ ...p, [key]: val }));
  };

  const updateDraft = (updater: (prev: DialogueDef) => DialogueDef) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
  };

  const getSpeakerInfo = (npcId?: string) => {
    if (!npcId) return { emoji: "📖", name: "Narrator" };
    const npc = bundle.npcs.find((n) => n.id === npcId);
    if (!npc) return { emoji: "🧑", name: npcId };
    return {
      emoji: npc.appearance.portraitEmoji,
      name: resolveText(bundle, "en", npc.nameKey),
    };
  };

  const nodeLabel = (node: DialogueNode, idx: number) => {
    const previewLoc: LocaleCode = writeMode === "en" ? "en" : "de";
    const text = getLocaleText(previewLoc, node.textKey) || getLocaleText("en", node.textKey) || "(empty line)";
    const snippet = text.length > 42 ? `${text.slice(0, 42)}…` : text;
    return `Line ${idx + 1}: "${snippet}"`;
  };

  const handleAddNode = () => {
    if (!draft) return;
    const nextNum = draft.nodes.length + 1;
    let id = `n${nextNum}`;
    while (draft.nodes.some((n) => n.id === id)) {
      id = `n${Math.floor(Math.random() * 900 + 100)}`;
    }
    const slug = draft.id.replace(/^dlg_/, "");
    const textKey = `dlg.${slug}.${id}`;
    const lastSpeaker = draft.nodes[draft.nodes.length - 1]?.speakerNpcId ?? bundle.npcs[0]?.id;
    const newNode: DialogueNode = {
      id,
      speakerNpcId: lastSpeaker,
      mood: "neutral",
      textKey,
      nextNodeId: null,
    };
    setEnStrings((p) => ({ ...p, [textKey]: "" }));
    setDeStrings((p) => ({ ...p, [textKey]: "" }));
    updateDraft((d) => ({ ...d, nodes: [...d.nodes, newNode] }));
  };

  const handleDeleteNode = (nodeId: string) => {
    if (!draft || draft.nodes.length <= 1) return;
    if (!window.confirm("Remove this speech bubble from the conversation?")) return;
    updateDraft((d) => {
      const remaining = d.nodes.filter((n) => n.id !== nodeId).map((n) => ({
        ...n,
        nextNodeId: n.nextNodeId === nodeId ? null : n.nextNodeId,
        choices: n.choices?.map((c) => (c.nextNodeId === nodeId ? { ...c, nextNodeId: null } : c)),
      }));
      return {
        ...d,
        startNodeId: d.startNodeId === nodeId ? remaining[0].id : d.startNodeId,
        nodes: remaining,
      };
    });
  };

  const handleAddChoice = (nodeId: string) => {
    if (!draft) return;
    const node = draft.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const slug = draft.id.replace(/^dlg_/, "");
    const cId = `c_${Date.now().toString(36).slice(-4)}`;
    const textKey = `dlg.${slug}.${cId}`;
    const newChoice: DialogueChoice = {
      id: cId,
      textKey,
      nextNodeId: null,
    };
    setEnStrings((p) => ({ ...p, [textKey]: "" }));
    setDeStrings((p) => ({ ...p, [textKey]: "" }));
    updateDraft((d) => ({
      ...d,
      nodes: d.nodes.map((n) =>
        n.id === nodeId
          ? { ...n, nextNodeId: undefined, choices: [...(n.choices ?? []), newChoice] }
          : n
      ),
    }));
  };

  const handleRemoveChoice = (nodeId: string, choiceId: string) => {
    updateDraft((d) => ({
      ...d,
      nodes: d.nodes.map((n) => {
        if (n.id !== nodeId) return n;
        const nextChoices = (n.choices ?? []).filter((c) => c.id !== choiceId);
        return {
          ...n,
          choices: nextChoices.length > 0 ? nextChoices : undefined,
          nextNodeId: nextChoices.length > 0 ? undefined : null,
        };
      }),
    }));
  };

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    setStatus(null);
    try {
      const entityRes = await saveEntity("dialogues", draft.id, draft);
      if (!entityRes.ok) {
        setStatus({ kind: "err", msg: entityRes.error ?? "Could not save conversation." });
        return;
      }

      // Clean empty strings from GSW so fallback GSW -> DE -> EN works cleanly
      const cleanedGsw: Record<string, string> = {};
      for (const [k, v] of Object.entries(gswStrings)) {
        if (v.trim() !== "") cleanedGsw[k] = v;
      }

      const [rEn, rDe, rGsw] = await Promise.all([
        saveLocaleTable("en", enStrings),
        saveLocaleTable("de", deStrings),
        saveLocaleTable("gsw", cleanedGsw),
      ]);

      if (!rEn.ok || !rDe.ok || !rGsw.ok) {
        setStatus({
          kind: "err",
          msg: rEn.error ?? rDe.error ?? rGsw.error ?? "Failed to save translated lines.",
        });
        return;
      }

      setDirty(false);
      setStatus({ kind: "ok", msg: "Saved conversation & translations!" });
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  const previewLocale: LocaleCode = writeMode === "de_gsw" ? "gsw" : writeMode;

  const launchPreview = (nodeId?: string) => {
    if (!draft) return;
    const url = buildDeepLinkUrl({
      dialog: draft.id,
      node: nodeId,
      time: "day",
      weather: "clear",
      locale: previewLocale,
    });
    onOpenTheater({
      title: `💬 ${draft.title}`,
      subtitle: nodeId ? "Line Preview" : "Conversation Preview",
      url,
      targetType: "dialogue",
      targetId: draft.id,
      time: "day",
      weather: "clear",
      locale: previewLocale,
    });
  };

  if (!draft) {
    return (
      <div className="studio-container">
        <div className="st-card st-muted">No conversations found yet.</div>
      </div>
    );
  }

  return (
    <div className="studio-container">
      <div className="st-header">
        <div>
          <h1>💬 Dialogues</h1>
          <p className="st-subtitle">
            Polish what Zug&apos;s characters say and how players reply — directly in English, German, or Schwiizerdütsch.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div className="st-seg">
            {(
              [
                ["en", "EN"],
                ["de", "DE"],
                ["gsw", "🇨🇭 GSW"],
                ["de_gsw", "DE + 🇨🇭 GSW"],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                className={`st-seg-btn ${writeMode === mode ? "active" : ""}`}
                onClick={() => setWriteMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>

          <button className="st-btn teal" onClick={() => launchPreview()}>
            ▶ Preview in 3D
          </button>

          <button
            className={`st-btn ${dirty ? "primary" : ""}`}
            disabled={saving || !dirty}
            onClick={handleSave}
          >
            {saving ? "Saving…" : dirty ? "💾 Save Changes" : "✓ Saved"}
          </button>
        </div>
      </div>

      {status && (
        <div className={`st-status-banner ${status.kind}`}>
          <span>{status.kind === "ok" ? "✅ " : "⚠️ "}{status.msg}</span>
        </div>
      )}

      <div className="st-dlg-layout">
        {/* Left Conversation Picker */}
        <div className="st-dlg-list">
          {bundle.dialogues.map((d) => {
            const firstSpeaker = getSpeakerInfo(d.nodes[0]?.speakerNpcId);
            const isSelected = d.id === draft.id;
            return (
              <button
                key={d.id}
                className={`st-dlg-list-item ${isSelected ? "active" : ""}`}
                onClick={() => {
                  if (dirty && !window.confirm("You have unsaved changes. Switch conversation anyway?")) return;
                  setSelectedId(d.id);
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="st-avatar-chip">{firstSpeaker.emoji}</span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: 13.5, lineHeight: 1.25 }}>{d.title}</div>
                    <div className="st-muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                      {firstSpeaker.name} · {d.nodes.length} {d.nodes.length === 1 ? "line" : "lines"}
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Right Speech-Bubble Script */}
        <div>
          <div className="st-card" style={{ padding: "14px 18px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div className="st-loc-col-label">Conversation Title</div>
              <input
                className="st-input"
                style={{ fontWeight: 800, fontSize: 15 }}
                value={draft.title}
                onChange={(e) => updateDraft((d) => ({ ...d, title: e.target.value }))}
              />
            </div>
            <button
              className="st-btn soft sm"
              onClick={() =>
                onQuickNote(
                  "dialogue",
                  draft.id,
                  `Dialogue · ${draft.title}`,
                  buildDeepLinkUrl({ dialog: draft.id, locale: previewLocale })
                )
              }
            >
              💬 Leave Note
            </button>
          </div>

          {draft.nodes.map((node, idx) => {
            const speaker = getSpeakerInfo(node.speakerNpcId);
            const isStart = node.id === draft.startNodeId;
            const choices = node.choices ?? [];

            return (
              <div key={node.id} className={`st-bubble-card ${isStart ? "is-start" : ""}`}>
                {/* Bubble Header */}
                <div className="st-bubble-header">
                  <div className="st-bubble-speaker">
                    <span className="st-avatar-chip">{speaker.emoji}</span>
                    <span className={`st-tag ${isStart ? "gold" : ""}`}>
                      {isStart ? "★ Opening Line" : `Line ${idx + 1}`}
                    </span>

                    <select
                      className="st-select"
                      style={{ width: "auto", padding: "5px 10px", fontSize: 12.5, fontWeight: 700 }}
                      value={node.speakerNpcId ?? ""}
                      onChange={(e) =>
                        updateDraft((d) => ({
                          ...d,
                          nodes: d.nodes.map((n) =>
                            n.id === node.id
                              ? { ...n, speakerNpcId: e.target.value || undefined }
                              : n
                          ),
                        }))
                      }
                    >
                      <option value="">📖 Narrator</option>
                      {bundle.npcs.map((npc) => (
                        <option key={npc.id} value={npc.id}>
                          {npc.appearance.portraitEmoji} {resolveText(bundle, "en", npc.nameKey)}
                        </option>
                      ))}
                    </select>

                    <select
                      className="st-select"
                      style={{ width: "auto", padding: "5px 10px", fontSize: 12.5 }}
                      value={node.mood}
                      onChange={(e) =>
                        updateDraft((d) => ({
                          ...d,
                          nodes: d.nodes.map((n) =>
                            n.id === node.id
                              ? { ...n, mood: e.target.value as DialogueNode["mood"] }
                              : n
                          ),
                        }))
                      }
                    >
                      {MOODS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      className="st-btn sm soft"
                      onClick={() => launchPreview(node.id)}
                      title="See this exact speech bubble in 3D"
                    >
                      ▶ See in 3D
                    </button>
                    {draft.nodes.length > 1 && (
                      <button
                        className="st-btn sm danger"
                        onClick={() => handleDeleteNode(node.id)}
                        title="Remove line"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>

                {/* Speech Bubble Text Input(s) */}
                {writeMode === "de_gsw" ? (
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                    <div>
                      <div className="st-loc-col-label">Deutsch</div>
                      <textarea
                        className="st-textarea"
                        rows={4}
                        placeholder="German line…"
                        value={getLocaleText("de", node.textKey)}
                        onChange={(e) => setLocaleText("de", node.textKey, e.target.value)}
                      />
                    </div>
                    <div>
                      <div className="st-loc-col-label" style={{ color: "var(--cz-green)" }}>
                        🇨🇭 Schwiizerdütsch
                      </div>
                      <textarea
                        className="st-textarea"
                        rows={4}
                        style={{
                          borderColor: getLocaleText("gsw", node.textKey).trim()
                            ? "var(--cz-green-border)"
                            : undefined,
                          background: getLocaleText("gsw", node.textKey).trim()
                            ? "#f5fcf8"
                            : undefined,
                        }}
                        placeholder="Write Swiss-German here (falls back to German if blank)…"
                        value={getLocaleText("gsw", node.textKey)}
                        onChange={(e) => setLocaleText("gsw", node.textKey, e.target.value)}
                      />
                    </div>
                  </div>
                ) : (
                  <div>
                    {writeMode === "gsw" && getLocaleText("de", node.textKey) && (
                      <div
                        className="st-muted"
                        style={{
                          marginBottom: 6,
                          padding: "6px 10px",
                          background: "#faf5eb",
                          borderRadius: 8,
                          fontSize: 12.5,
                        }}
                      >
                        <strong>DE reference:</strong> {getLocaleText("de", node.textKey)}
                      </div>
                    )}
                    <textarea
                      className="st-textarea"
                      rows={3}
                      style={
                        writeMode === "gsw" && getLocaleText("gsw", node.textKey).trim()
                          ? { borderColor: "var(--cz-green-border)", background: "#f5fcf8" }
                          : undefined
                      }
                      placeholder={
                        writeMode === "gsw"
                          ? "Write Swiss-German here (falls back to German if blank)…"
                          : "What does this character say?"
                      }
                      value={getLocaleText(writeMode, node.textKey)}
                      onChange={(e) => setLocaleText(writeMode, node.textKey, e.target.value)}
                    />
                  </div>
                )}

                {/* Read-only Game Effects Badges */}
                {node.effects && node.effects.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
                    {node.effects.map((eff, ei) => (
                      <span key={ei} className="st-tag teal">
                        {summarizeEffect(eff, bundle)}
                      </span>
                    ))}
                  </div>
                )}

                {/* Replies / Flow */}
                <div style={{ marginTop: 12 }}>
                  {choices.length > 0 ? (
                    <div className="st-choice-box">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span className="st-loc-col-label" style={{ marginBottom: 0 }}>
                          Player Reply Choices
                        </span>
                        <button className="st-btn sm" onClick={() => handleAddChoice(node.id)}>
                          + Add Reply
                        </button>
                      </div>

                      {choices.map((ch) => (
                        <div
                          key={ch.id}
                          style={{
                            background: "var(--cz-surface)",
                            border: "1px solid var(--cz-border)",
                            borderRadius: 10,
                            padding: "10px 12px",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          {writeMode === "de_gsw" ? (
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                              <input
                                className="st-input"
                                placeholder="Deutsch reply…"
                                value={getLocaleText("de", ch.textKey)}
                                onChange={(e) => setLocaleText("de", ch.textKey, e.target.value)}
                              />
                              <input
                                className="st-input"
                                style={
                                  getLocaleText("gsw", ch.textKey).trim()
                                    ? { borderColor: "var(--cz-green-border)", background: "#f5fcf8" }
                                    : undefined
                                }
                                placeholder="🇨🇭 Schwiizerdütsch reply…"
                                value={getLocaleText("gsw", ch.textKey)}
                                onChange={(e) => setLocaleText("gsw", ch.textKey, e.target.value)}
                              />
                            </div>
                          ) : (
                            <input
                              className="st-input"
                              placeholder={
                                writeMode === "gsw"
                                  ? `🇨🇭 GSW (DE: ${getLocaleText("de", ch.textKey) || "…"})`
                                  : "Player reply text…"
                              }
                              value={getLocaleText(writeMode, ch.textKey)}
                              onChange={(e) => setLocaleText(writeMode, ch.textKey, e.target.value)}
                            />
                          )}

                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <select
                              className="st-select"
                              style={{ fontSize: 12, padding: "5px 10px", maxWidth: 360 }}
                              value={ch.nextNodeId ?? ""}
                              onChange={(e) =>
                                updateDraft((d) => ({
                                  ...d,
                                  nodes: d.nodes.map((n) =>
                                    n.id === node.id
                                      ? {
                                          ...n,
                                          choices: (n.choices ?? []).map((c) =>
                                            c.id === ch.id
                                              ? { ...c, nextNodeId: e.target.value || null }
                                              : c
                                          ),
                                        }
                                      : n
                                  ),
                                }))
                              }
                            >
                              <option value="">→ End conversation</option>
                              {draft.nodes.map((target, tIdx) => (
                                <option key={target.id} value={target.id}>
                                  → {nodeLabel(target, tIdx)}
                                </option>
                              ))}
                            </select>

                            <button
                              className="st-btn sm danger"
                              onClick={() => handleRemoveChoice(node.id, ch.id)}
                              title="Remove reply"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        flexWrap: "wrap",
                        paddingTop: 8,
                        borderTop: "1px dashed var(--cz-border)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span className="st-muted" style={{ fontWeight: 700 }}>Next:</span>
                        <select
                          className="st-select"
                          style={{ width: "auto", minWidth: 220, padding: "5px 10px", fontSize: 12.5 }}
                          value={node.nextNodeId ?? ""}
                          onChange={(e) =>
                            updateDraft((d) => ({
                              ...d,
                              nodes: d.nodes.map((n) =>
                                n.id === node.id
                                  ? { ...n, nextNodeId: e.target.value || null }
                                  : n
                              ),
                            }))
                          }
                        >
                          <option value="">End conversation</option>
                          {draft.nodes
                            .filter((t) => t.id !== node.id)
                            .map((target) => {
                              const tIdx = draft.nodes.findIndex((x) => x.id === target.id);
                              return (
                                <option key={target.id} value={target.id}>
                                  {nodeLabel(target, tIdx)}
                                </option>
                              );
                            })}
                        </select>
                      </div>

                      <button className="st-btn sm soft" onClick={() => handleAddChoice(node.id)}>
                        + Add Player Choices
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12 }}>
            <button className="st-btn" onClick={handleAddNode}>
              + Add Speech Bubble
            </button>
            <button
              className={`st-btn ${dirty ? "primary" : ""}`}
              disabled={saving || !dirty}
              onClick={handleSave}
            >
              {saving ? "Saving…" : dirty ? "💾 Save Changes" : "✓ All Saved"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
