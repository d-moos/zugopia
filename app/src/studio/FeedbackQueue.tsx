import React, { useState } from "react";
import type { FeedbackItem } from "../rpg/schema";
import { saveFeedbackQueue } from "./api";

export interface QuickNoteContext {
  targetType: FeedbackItem["targetType"];
  targetId: string;
  label: string;
  deepLink?: string;
}

interface QuickNotePopoverProps {
  context: QuickNoteContext;
  existingItems: FeedbackItem[];
  onSaved: () => Promise<void>;
  onClose: () => void;
}

export const QuickNotePopover: React.FC<QuickNotePopoverProps> = ({
  context,
  existingItems,
  onSaved,
  onClose,
}) => {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSubmit = async () => {
    const trimmed = note.trim();
    if (!trimmed) return;
    setSaving(true);
    setErr(null);
    const entry: FeedbackItem = {
      id: `fb_${Date.now().toString(36)}`,
      createdAt: new Date().toISOString(),
      targetType: context.targetType,
      targetId: context.label || context.targetId,
      status: "open",
      note: trimmed,
      deepLink: context.deepLink,
    };
    const res = await saveFeedbackQueue([entry, ...existingItems]);
    setSaving(false);
    if (res.ok) {
      await onSaved();
      onClose();
    } else {
      setErr(res.error ?? "Could not save note.");
    }
  };

  return (
    <div className="st-note-popover" onClick={(e) => e.stopPropagation()}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <strong style={{ fontSize: 14 }}>💬 Leave a Quick Note</strong>
        <button className="st-btn sm soft" onClick={onClose}>
          ✕
        </button>
      </div>

      <div style={{ marginBottom: 10 }}>
        <span className="st-tag gold">{context.label}</span>
      </div>

      <textarea
        className="st-textarea"
        rows={3}
        autoFocus
        placeholder="e.g. 'Dialogue box feels a bit too tall — let's try warmer paper and a softer border'…"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            handleSubmit();
          }
        }}
      />

      {err && <div className="st-status-banner err" style={{ marginTop: 8, marginBottom: 0 }}>{err}</div>}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 10 }}>
        <span className="st-muted" style={{ fontSize: 11.5 }}>Saved for your next chat with me</span>
        <button
          className="st-btn primary sm"
          disabled={saving || !note.trim()}
          onClick={handleSubmit}
        >
          {saving ? "Saving…" : "Save Note"}
        </button>
      </div>
    </div>
  );
};

interface FeedbackQueueProps {
  items: FeedbackItem[];
  onSaved: () => Promise<void>;
  onOpenDeepLink: (title: string, url: string) => void;
}

const TARGET_TYPE_LABELS: Record<FeedbackItem["targetType"], string> = {
  component: "UI / Visual",
  scenario: "Scene",
  dialogue: "Dialogue",
  quest: "Quest",
  npc: "Character",
  interior: "Interior",
  world: "Map pin",
  general: "General",
};

export const FeedbackQueue: React.FC<FeedbackQueueProps> = ({
  items,
  onSaved,
  onOpenDeepLink,
}) => {
  const [targetType, setTargetType] = useState<FeedbackItem["targetType"]>("component");
  const [topic, setTopic] = useState("");
  const [note, setNote] = useState("");
  const [filter, setFilter] = useState<"open" | "resolved" | "all">("open");
  const [status, setStatus] = useState<{ kind: "ok" | "err"; msg: string } | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const persist = async (next: FeedbackItem[], okMsg: string) => {
    const res = await saveFeedbackQueue(next);
    if (res.ok) {
      setStatus({ kind: "ok", msg: okMsg });
      await onSaved();
    } else {
      setStatus({ kind: "err", msg: res.error ?? "Failed to save note." });
    }
  };

  const handleAdd = async () => {
    const trimmed = note.trim();
    if (!trimmed) return;
    const entry: FeedbackItem = {
      id: `fb_${Date.now().toString(36)}`,
      createdAt: new Date().toISOString(),
      targetType,
      targetId: topic.trim() || TARGET_TYPE_LABELS[targetType],
      status: "open",
      note: trimmed,
    };
    setNote("");
    setTopic("");
    await persist([entry, ...items], "Note saved!");
  };

  const handleToggle = async (id: string) => {
    const next: FeedbackItem[] = items.map((it) =>
      it.id === id ? { ...it, status: it.status === "open" ? "resolved" : "open" } : it
    );
    await persist(next, "Updated note.");
  };

  const handleDelete = async (id: string) => {
    const next = items.filter((it) => it.id !== id);
    await persist(next, "Removed note.");
  };

  const openItems = items.filter((i) => i.status === "open");
  const visibleItems = items.filter((i) => (filter === "all" ? true : i.status === filter));

  const copyForChat = () => {
    const lines = [
      "Here are my open Studio notes to iterate on:",
      ...openItems.map(
        (i, idx) =>
          `${idx + 1}. [${TARGET_TYPE_LABELS[i.targetType]} · ${i.targetId}] ${i.note}`
      ),
    ];
    navigator.clipboard?.writeText(lines.join("\n")).catch(() => {});
    setCopiedPrompt(true);
    setTimeout(() => setCopiedPrompt(false), 2200);
  };

  return (
    <div className="studio-container">
      <div className="st-header">
        <div>
          <h1>📝 Notes</h1>
          <p className="st-subtitle">
            Jot ideas while browsing scenes, interiors, or UI. Copy them into chat or just tell me{" "}
            <em>&ldquo;check my Studio notes&rdquo;</em> whenever you want to iterate together.
          </p>
        </div>
        <button className="st-btn primary" onClick={copyForChat} disabled={openItems.length === 0}>
          {copiedPrompt ? "✅ Copied for Chat!" : `📋 Copy ${openItems.length} Open Notes`}
        </button>
      </div>

      {status && (
        <div className={`st-status-banner ${status.kind}`}>
          <span>{status.kind === "ok" ? "✅ " : "⚠️ "}{status.msg}</span>
        </div>
      )}

      {/* Quick Compose Card */}
      <div className="st-card">
        <h3>✍️ New Note</h3>
        <div style={{ display: "grid", gridTemplateColumns: "180px 1fr", gap: 10, marginBottom: 10 }}>
          <select
            className="st-select"
            value={targetType}
            onChange={(e) => setTargetType(e.target.value as FeedbackItem["targetType"])}
          >
            {(Object.keys(TARGET_TYPE_LABELS) as FeedbackItem["targetType"][]).map((k) => (
              <option key={k} value={k}>
                {TARGET_TYPE_LABELS[k]}
              </option>
            ))}
          </select>
          <input
            className="st-input"
            placeholder="What is this about? (e.g. Dialogue box, Bakery interior, Master Kaspar)"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
          />
        </div>
        <textarea
          className="st-textarea"
          rows={3}
          placeholder="Describe what feels off or what you want to try next…"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <div style={{ marginTop: 10, display: "flex", justifyContent: "flex-end" }}>
          <button className="st-btn primary" disabled={!note.trim()} onClick={handleAdd}>
            💬 Save Note
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div style={{ marginBottom: 14 }}>
        <div className="st-seg">
          <button className={`st-seg-btn ${filter === "open" ? "active" : ""}`} onClick={() => setFilter("open")}>
            Open ({openItems.length})
          </button>
          <button className={`st-seg-btn ${filter === "resolved" ? "active" : ""}`} onClick={() => setFilter("resolved")}>
            Done ({items.length - openItems.length})
          </button>
          <button className={`st-seg-btn ${filter === "all" ? "active" : ""}`} onClick={() => setFilter("all")}>
            All ({items.length})
          </button>
        </div>
      </div>

      {visibleItems.length === 0 ? (
        <div className="st-card st-muted" style={{ textAlign: "center", padding: 32 }}>
          {filter === "open"
            ? "No open notes right now — browse Showcase or UI Gallery and hit 💬 Leave Note anytime."
            : "No notes in this view yet."}
        </div>
      ) : (
        visibleItems.map((it) => (
          <div
            key={it.id}
            className="st-card"
            style={{
              opacity: it.status === "resolved" ? 0.72 : 1,
              borderLeft: it.status === "open" ? "4px solid var(--cz-gold)" : "4px solid var(--cz-green)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="st-tag">{TARGET_TYPE_LABELS[it.targetType]}</span>
                <strong style={{ fontSize: 13.5 }}>{it.targetId}</strong>
                <span className="st-muted" style={{ fontSize: 11.5 }}>
                  {new Date(it.createdAt).toLocaleDateString()} ·{" "}
                  {new Date(it.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                {it.deepLink && (
                  <button
                    className="st-btn sm teal"
                    onClick={() => onOpenDeepLink(it.targetId, it.deepLink!)}
                  >
                    ▶ Open Scene
                  </button>
                )}
                <button className="st-btn sm" onClick={() => handleToggle(it.id)}>
                  {it.status === "open" ? "✅ Mark Done" : "↺ Reopen"}
                </button>
                <button className="st-btn sm danger" onClick={() => handleDelete(it.id)} title="Delete note">
                  ✕
                </button>
              </div>
            </div>
            <p style={{ marginTop: 10, fontSize: 14, lineHeight: 1.55, color: "var(--cz-ink)" }}>
              {it.note}
            </p>
          </div>
        ))
      )}
    </div>
  );
};
