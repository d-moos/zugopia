import React, { useEffect, useMemo, useState } from "react";
import { resolveText } from "../rpg/core/i18n";
import type { ContentBundle } from "../rpg/schema";
import { saveLocaleTable } from "./api";

interface LocalizationDeskProps {
  bundle: ContentBundle;
  onSaved: () => Promise<void>;
  onPreviewGsw: () => void;
}

type LocCategory = "all" | "dialogues" | "npcs" | "quests" | "items" | "places";

interface FriendlyKeyMeta {
  category: Exclude<LocCategory, "all">;
  badge: string;
  label: string;
}

function buildFriendlyKeyMap(bundle: ContentBundle): Record<string, FriendlyKeyMeta> {
  const map: Record<string, FriendlyKeyMeta> = {};

  for (const npc of bundle.npcs) {
    const name = resolveText(bundle, "en", npc.nameKey);
    map[npc.nameKey] = {
      category: "npcs",
      badge: `${npc.appearance.portraitEmoji} Character`,
      label: `${name} · Name`,
    };
    map[npc.roleKey] = {
      category: "npcs",
      badge: `${npc.appearance.portraitEmoji} Character`,
      label: `${name} · Role`,
    };
  }

  for (const dlg of bundle.dialogues) {
    dlg.nodes.forEach((node, idx) => {
      const npc = bundle.npcs.find((n) => n.id === node.speakerNpcId);
      const speaker = npc ? `${npc.appearance.portraitEmoji} ${resolveText(bundle, "en", npc.nameKey)}` : "📖 Narrator";
      map[node.textKey] = {
        category: "dialogues",
        badge: "💬 Dialogue",
        label: `${speaker} · ${dlg.title} (Line ${idx + 1})`,
      };
      node.choices?.forEach((ch, cIdx) => {
        map[ch.textKey] = {
          category: "dialogues",
          badge: "💬 Player Reply",
          label: `${dlg.title} · Choice ${cIdx + 1}`,
        };
      });
    });
  }

  for (const q of bundle.quests) {
    const qTitle = resolveText(bundle, "en", q.titleKey);
    map[q.titleKey] = { category: "quests", badge: "📜 Quest", label: `${qTitle} · Title` };
    map[q.summaryKey] = { category: "quests", badge: "📜 Quest", label: `${qTitle} · Summary` };
    q.stages.forEach((st, idx) => {
      map[st.titleKey] = { category: "quests", badge: "📜 Quest", label: `${qTitle} · Step ${idx + 1} Title` };
      map[st.descriptionKey] = { category: "quests", badge: "📜 Quest", label: `${qTitle} · Step ${idx + 1} Description` };
      st.objectives.forEach((o, oIdx) => {
        map[o.textKey] = {
          category: "quests",
          badge: "📜 Quest",
          label: `${qTitle} · Step ${idx + 1} Goal ${oIdx + 1}`,
        };
      });
    });
  }

  for (const item of bundle.items) {
    const name = resolveText(bundle, "en", item.nameKey);
    map[item.nameKey] = { category: "items", badge: `${item.icon} Item`, label: `${name} · Name` };
    map[item.descKey] = { category: "items", badge: `${item.icon} Item`, label: `${name} · Description` };
  }

  for (const intr of bundle.interiors) {
    const name = resolveText(bundle, "en", intr.nameKey);
    map[intr.nameKey] = { category: "places", badge: "🏠 Place", label: `${name} · Room Name` };
    map[intr.overworldDoor.labelKey] = {
      category: "places",
      badge: "🏠 Place",
      label: `${name} · Door Prompt`,
    };
  }

  return map;
}

function inferFallbackMeta(key: string): FriendlyKeyMeta {
  if (key.startsWith("dlg.")) return { category: "dialogues", badge: "💬 Dialogue", label: key.replace(/^dlg\./, "").replace(/\./g, " · ") };
  if (key.startsWith("npc.")) return { category: "npcs", badge: "🧑 Character", label: key.replace(/^npc\./, "").replace(/\./g, " · ") };
  if (key.startsWith("quest.")) return { category: "quests", badge: "📜 Quest", label: key.replace(/^quest\./, "").replace(/\./g, " · ") };
  if (key.startsWith("item.")) return { category: "items", badge: "🎒 Item", label: key.replace(/^item\./, "").replace(/\./g, " · ") };
  return { category: "places", badge: "🏠 Place / UI", label: key.replace(/\./g, " · ") };
}

export const LocalizationDesk: React.FC<LocalizationDeskProps> = ({
  bundle,
  onSaved,
  onPreviewGsw,
}) => {
  const [enDraft, setEnDraft] = useState<Record<string, string>>(() => ({ ...bundle.locales.en }));
  const [deDraft, setDeDraft] = useState<Record<string, string>>(() => ({ ...bundle.locales.de }));
  const [gswDraft, setGswDraft] = useState<Record<string, string>>(() => ({ ...bundle.locales.gsw }));
  const [category, setCategory] = useState<LocCategory>("all");
  const [search, setSearch] = useState("");
  const [onlyMissingGsw, setOnlyMissingGsw] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; msg: string } | null>(null);

  useEffect(() => {
    setEnDraft({ ...bundle.locales.en });
    setDeDraft({ ...bundle.locales.de });
    setGswDraft({ ...bundle.locales.gsw });
    setDirty(false);
  }, [bundle.locales]);

  const friendlyMap = useMemo(() => buildFriendlyKeyMap(bundle), [bundle]);

  const allKeys = useMemo(() => {
    const keys = new Set([
      ...Object.keys(enDraft),
      ...Object.keys(deDraft),
      ...Object.keys(gswDraft),
    ]);
    return Array.from(keys).sort();
  }, [enDraft, deDraft, gswDraft]);

  const translatedGswCount = useMemo(
    () => allKeys.filter((k) => Boolean(gswDraft[k]?.trim())).length,
    [allKeys, gswDraft]
  );

  const gswPercent = allKeys.length > 0 ? Math.round((translatedGswCount / allKeys.length) * 100) : 0;

  const filteredKeys = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allKeys.filter((k) => {
      const meta = friendlyMap[k] ?? inferFallbackMeta(k);
      if (category !== "all" && meta.category !== category) return false;
      if (onlyMissingGsw && gswDraft[k]?.trim()) return false;
      if (!q) return true;
      return (
        meta.label.toLowerCase().includes(q) ||
        (enDraft[k] ?? "").toLowerCase().includes(q) ||
        (deDraft[k] ?? "").toLowerCase().includes(q) ||
        (gswDraft[k] ?? "").toLowerCase().includes(q)
      );
    });
  }, [allKeys, friendlyMap, category, search, onlyMissingGsw, enDraft, deDraft, gswDraft]);

  const handleSaveAll = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const cleanedGsw: Record<string, string> = {};
      for (const [k, v] of Object.entries(gswDraft)) {
        if (v.trim() !== "") cleanedGsw[k] = v;
      }

      const [rEn, rDe, rGsw] = await Promise.all([
        saveLocaleTable("en", enDraft),
        saveLocaleTable("de", deDraft),
        saveLocaleTable("gsw", cleanedGsw),
      ]);

      if (rEn.ok && rDe.ok && rGsw.ok) {
        setDirty(false);
        setStatus({
          kind: "ok",
          msg: `Saved all translations! (${Object.keys(cleanedGsw).length} lines in Schwiizerdütsch)`,
        });
        await onSaved();
      } else {
        setStatus({
          kind: "err",
          msg: rGsw.error ?? rDe.error ?? rEn.error ?? "Failed to save translations.",
        });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="studio-container">
      <div className="st-header">
        <div>
          <h1>🇨🇭 Translations</h1>
          <p className="st-subtitle">
            Write authentic Schwiizerdütsch or polish English and German copy. Any blank Swiss-German line automatically falls back to German in-game.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button className="st-btn teal" onClick={onPreviewGsw}>
            ▶ Test in Swiss-German
          </button>
          <button
            className={`st-btn ${dirty ? "primary" : ""}`}
            disabled={saving || !dirty}
            onClick={handleSaveAll}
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

      {/* Progress & Filter Card */}
      <div className="st-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 240 }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6, fontSize: 13 }}>
              <strong>🇨🇭 Schwiizerdütsch Progress</strong>
              <span className="st-muted">
                <strong>{translatedGswCount}</strong> of {allKeys.length} lines ({gswPercent}%)
              </span>
            </div>
            <div className="st-progress-track">
              <div className="st-progress-fill" style={{ width: `${gswPercent}%` }} />
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
          <div className="st-seg">
            {(
              [
                ["all", "All"],
                ["dialogues", "💬 Dialogues"],
                ["npcs", "🧑 Characters"],
                ["quests", "📜 Quests"],
                ["items", "🎒 Items"],
                ["places", "🏠 Places"],
              ] as const
            ).map(([cat, label]) => (
              <button
                key={cat}
                className={`st-seg-btn ${category === cat ? "active" : ""}`}
                onClick={() => setCategory(cat)}
              >
                {label}
              </button>
            ))}
          </div>

          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <input
              className="st-input"
              style={{ width: 230 }}
              placeholder="Search text…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer", fontWeight: 700, color: "var(--cz-ink-soft)" }}>
              <input
                type="checkbox"
                checked={onlyMissingGsw}
                onChange={(e) => setOnlyMissingGsw(e.target.checked)}
              />
              Needs Schwiizerdütsch ({allKeys.length - translatedGswCount})
            </label>
          </div>
        </div>
      </div>

      {/* Friendly Translation Cards */}
      {filteredKeys.length === 0 ? (
        <div className="st-card st-muted" style={{ textAlign: "center", padding: 32 }}>
          No lines match your current filter.
        </div>
      ) : (
        filteredKeys.map((key) => {
          const meta = friendlyMap[key] ?? inferFallbackMeta(key);
          const hasGsw = Boolean(gswDraft[key]?.trim());
          return (
            <div key={key} className={`st-loc-row ${hasGsw ? "translated" : ""}`}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="st-tag">{meta.badge}</span>
                  <strong style={{ fontSize: 13.5, color: "var(--cz-ink)" }}>{meta.label}</strong>
                </div>
                {hasGsw && <span className="st-tag green">✓ Schwiizerdütsch</span>}
              </div>

              <div className="st-loc-cols">
                <div>
                  <div className="st-loc-col-label">English</div>
                  <textarea
                    className="st-input"
                    rows={2}
                    value={enDraft[key] ?? ""}
                    onChange={(e) => {
                      setDirty(true);
                      setEnDraft((p) => ({ ...p, [key]: e.target.value }));
                    }}
                  />
                </div>
                <div>
                  <div className="st-loc-col-label">Deutsch</div>
                  <textarea
                    className="st-input"
                    rows={2}
                    value={deDraft[key] ?? ""}
                    onChange={(e) => {
                      setDirty(true);
                      setDeDraft((p) => ({ ...p, [key]: e.target.value }));
                    }}
                  />
                </div>
                <div>
                  <div className="st-loc-col-label" style={{ color: "var(--cz-green)" }}>
                    🇨🇭 Schwiizerdütsch
                  </div>
                  <textarea
                    className="st-input"
                    rows={2}
                    style={
                      hasGsw
                        ? { borderColor: "var(--cz-green-border)", background: "#f5fcf8" }
                        : undefined
                    }
                    placeholder="Write Swiss-German here (blank = uses German)…"
                    value={gswDraft[key] ?? ""}
                    onChange={(e) => {
                      setDirty(true);
                      setGswDraft((p) => ({ ...p, [key]: e.target.value }));
                    }}
                  />
                </div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
};
