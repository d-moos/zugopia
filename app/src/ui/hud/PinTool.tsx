import React, { useEffect, useState } from "react";
import { buildDeepLinkUrl } from "../../rpg/core/scenario";
import { useRpgStore } from "../../rpg/core/store";
import type { FeedbackItem } from "../../rpg/schema";
import { saveFeedbackQueue } from "../../studio/api";
import { usePinStore, type PinDraft } from "./pinStore";
import "./pinTool.css";

const f1 = (v: number) => v.toFixed(1);

/** Relative URL that restores the camera view and shows the marker again. */
function viewLink(d: PinDraft): string {
  const st = useRpgStore.getState();
  return buildDeepLinkUrl({
    x: d.player.x,
    z: d.player.z,
    camDistance: d.camDistance,
    camYaw: d.camYaw,
    time: st.timeSlice,
    weather: st.weather,
    pin: d.point,
  });
}

function report(d: PinDraft, note: string): string {
  const b = d.building ? ` · building footprint centre ${f1(d.building.x)}, ${f1(d.building.z)}` : "";
  return [
    `PIN: ${note}`,
    `target: ${d.kind} at x=${f1(d.point.x)} y=${f1(d.point.y)} z=${f1(d.point.z)} · chunk ${d.chunk} · hit ${d.hit}${b}`,
    `view: ${window.location.origin}${viewLink(d)}`,
    `mode: ${d.mode}`,
    `lookup: python data_pipeline\\where_is.py ${f1(d.point.x)} ${f1(d.point.z)}`,
  ].join("\n");
}

/** Appends the pin to the Studio notes (content/feedback.json). Only the dev server can write it. */
async function saveNote(d: PinDraft, note: string): Promise<boolean> {
  try {
    const resp = await fetch("/__studio/api/bundle", { cache: "no-store" });
    if (!resp.ok) return false;
    const existing = ((await resp.json()) as { feedback?: FeedbackItem[] }).feedback ?? [];
    const entry: FeedbackItem = {
      id: `fb_${Date.now().toString(36)}`,
      createdAt: new Date().toISOString(),
      targetType: "world",
      targetId: `${d.kind} @ ${f1(d.point.x)}, ${f1(d.point.z)} (${d.hit})`,
      status: "open",
      note,
      deepLink: viewLink(d),
    };
    return (await saveFeedbackQueue([entry, ...existing])).ok;
  } catch {
    return false;
  }
}

const NoteBox: React.FC<{ draft: PinDraft; onDone: (message: string) => void }> = ({ draft, onDone }) => {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const close = () => usePinStore.getState().setDraft(null);

  const submit = async () => {
    const text = note.trim();
    if (!text || busy) return;
    setBusy(true);
    // Copy first: the clipboard is only writable right after the key press / click
    const copied = await navigator.clipboard?.writeText(report(draft, text)).then(
      () => true,
      () => false
    );
    const saved = await saveNote(draft, text);
    onDone(
      saved && copied
        ? "Saved to notes and copied"
        : saved
          ? "Saved to notes (could not copy)"
          : copied
            ? "Copied (not saved to notes)"
            : "Could not save or copy"
    );
    if (saved || copied) close();
    else setBusy(false);
  };

  return (
    <div className="hud-pin-box" role="dialog" aria-label="Pin note">
      <div className="hud-pin-target">
        <b>{draft.kind}</b> at {f1(draft.point.x)}, {f1(draft.point.z)}
      </div>
      <textarea
        autoFocus
        rows={3}
        value={note}
        placeholder="What's wrong here?"
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void submit();
          } else if (e.key === "Escape") {
            close();
          }
        }}
      />
      <div className="hud-pin-row">
        <span>Enter saves · Esc cancels</span>
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button type="button" className="hud-pin-primary" disabled={busy || !note.trim()} onClick={() => void submit()}>
          Save pin
        </button>
      </div>
    </div>
  );
};

/** Click-to-pin feedback overlay. P toggles it; see RpgHud for the hotkeys. */
export const PinTool: React.FC = () => {
  const active = usePinStore((s) => s.active);
  const draft = usePinStore((s) => s.draft);
  const [message, setMessage] = useState("");

  useEffect(() => {
    document.body.classList.toggle("pin-mode", active);
    if (!active) setMessage("");
  }, [active]);

  useEffect(() => {
    if (!message) return;
    const t = window.setTimeout(() => setMessage(""), 2500);
    return () => window.clearTimeout(t);
  }, [message]);

  if (!active) return null;
  return (
    <>
      <div className="hud-pin-banner" aria-live="polite">
        {message || "Pin mode: click what's wrong · drag to turn · P or Esc to leave"}
      </div>
      {draft && <NoteBox key={`${draft.point.x}_${draft.point.z}`} draft={draft} onDone={setMessage} />}
    </>
  );
};
