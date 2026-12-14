import React, { useEffect, useMemo, useRef, useState } from "react";
import { resolveText } from "../../rpg/core/i18n";
import { useRpgStore, type ToastItem } from "../../rpg/core/store";
import type { TimeSlice, WeatherKind } from "../../rpg/schema";
import {
  IconBike,
  IconBoat,
  IconCoin,
  IconDiamond,
  IconHeli,
  IconMoon,
  IconRain,
  IconSun,
  IconSunrise,
  IconSunset,
} from "./HudIcons";
import { blurAfterClick, hudActions, useHudStore } from "./hudBridge";
import { LANDMARKS, placeCoveredByLandmark } from "./landmarks";
import { discoverablePlaces, getPlaceNames, isNearPlace, onPlaceNamesLoaded, placeKindLabel } from "./placeNames";
import { questFeed, useQuestFeed } from "./questFeed";
import { describeBearing, getTrackedQuest } from "./questSelectors";
import "./explore.css";
import { MAP, MAPS, switchMap } from "../../maps";

export interface ExploreHudProps {
  /** Triggers the nearby NPC / door interaction (same as pressing E). */
  onInteract: () => void;
}

type ClickEvt = React.MouseEvent<HTMLElement>;

/* ------------------------------------------------------------------------------------------ */
/* Presentational exports (no store access; used by the Studio component gallery)              */
/* ------------------------------------------------------------------------------------------ */

export interface QuestTrackerProps {
  title: string;
  objectiveText: string;
  /** Bearing line, e.g. "178 m south-east" or "Inside". */
  meta?: React.ReactNode;
  /** Brief gold pulse (after the quest banner folds into the tracker). */
  flash?: boolean;
  onOpen?: () => void;
}

export const QuestTracker: React.FC<QuestTrackerProps> = ({ title, objectiveText, meta, flash, onOpen }) => (
  <div
    className={`hud-panel hud-ex-tracker${flash ? " hud-ex-flash" : ""}${onOpen ? " hud-ex-clickable" : ""}`}
    onClick={onOpen}
    title={onOpen ? "Open journal" : undefined}
  >
    <div className="hud-label hud-ex-tracker-lbl">Quest</div>
    <div className="hud-ex-tracker-title">{title}</div>
    <div className="hud-ex-obj">
      <span className="hud-ex-box" aria-hidden="true" />
      <span>{objectiveText}</span>
    </div>
    {meta != null && meta !== "" && (
      <div className="hud-ex-dist">
        <IconDiamond size={13} />
        <span>{meta}</span>
      </div>
    )}
  </div>
);

export interface InteractPromptProps {
  keyHint?: string;
  label: string;
  sublabel?: string;
  onClick: () => void;
}

export const InteractPrompt: React.FC<InteractPromptProps> = ({ keyHint = "E", label, sublabel, onClick }) => (
  <button
    type="button"
    className="hud-panel hud-ex-prompt"
    onClick={(e) => {
      blurAfterClick(e);
      onClick();
    }}
  >
    <span className="hud-key">{keyHint}</span>
    <span className="hud-ex-prompt-text">
      <span>{label}</span>
      {sublabel && <span className="hud-ex-prompt-sub">{sublabel}</span>}
    </span>
  </button>
);

/* ------------------------------------------------------------------------------------------ */
/* Connected HUD                                                                               */
/* ------------------------------------------------------------------------------------------ */

/** Explore-mode HUD chrome: location chip, area title, quest tracker, vehicle + bag row, interact prompt, key hints, toasts. */
export const ExploreHud: React.FC<ExploreHudProps> = ({ onInteract }) => {
  const explore = useRpgStore((s) => s.mode === "EXPLORE");
  const inInterior = useRpgStore((s) => s.activeInteriorId !== null);

  return (
    <>
      <div className="hud-ex">
        <AreaTitle explore={explore} inInterior={inInterior} />
        <PlaceDiscovery />
        <LocationChip visible={explore} inInterior={inInterior} />
        <MapSwitcher visible={explore && !inInterior} />
        <TrackerSlot visible={explore} inInterior={inInterior} />
        <BottomRow visible={explore} inInterior={inInterior} />
        <PromptSlot visible={explore} inInterior={inInterior} onInteract={onInteract} />
        <KeyHints visible={explore} />
      </div>
      <Toasts />
    </>
  );
};

/* ---- 1. Location chip ---------------------------------------------------------------------- */

const TIME_LABEL: Record<TimeSlice, string> = {
  morning: "Morning",
  day: "Day",
  golden: "Golden hour",
  night: "Night",
};

const TimeBadge: React.FC<{ timeSlice: TimeSlice; weather: WeatherKind }> = ({ timeSlice, weather }) => {
  const tone = weather === "rain" ? "rain" : timeSlice;
  const icon =
    weather === "rain" ? (
      <IconRain size={24} />
    ) : timeSlice === "morning" ? (
      <IconSunrise size={24} />
    ) : timeSlice === "golden" ? (
      <IconSunset size={24} />
    ) : timeSlice === "night" ? (
      <IconMoon size={22} />
    ) : (
      <IconSun size={24} />
    );
  return <div className={`hud-ex-badge hud-ex-tod-${tone}`}>{icon}</div>;
};

const LocationChip: React.FC<{ visible: boolean; inInterior: boolean }> = ({ visible, inInterior }) => {
  const locationName = useHudStore((s) => s.locationName);
  const altitude = useHudStore((s) => s.altitude);
  const timeSlice = useRpgStore((s) => s.timeSlice);
  const weather = useRpgStore((s) => s.weather);
  const interiorName = useRpgStore((s) => {
    if (!s.activeInteriorId || !s.bundle) return null;
    const def = s.bundle.interiors.find((i) => i.id === s.activeInteriorId);
    return def ? resolveText(s.bundle, s.locale, def.nameKey) : null;
  });

  const timeText = `${TIME_LABEL[timeSlice]}${weather === "rain" ? " · Rain" : ""}`;
  const name = inInterior ? interiorName ?? "Indoors" : locationName;
  const sub = inInterior ? `Indoors · ${timeText}` : `${altitude} m · ${timeText}`;

  return (
    <div className={`hud-panel hud-ex-loc hud-fx${visible ? "" : " hud-hidden"}`}>
      <TimeBadge timeSlice={timeSlice} weather={weather} />
      <div className="hud-ex-loc-text">
        <div className="hud-ex-loc-name">{name}</div>
        <div className="hud-ex-loc-sub">{sub}</div>
      </div>
      {inInterior && (
        <button
          type="button"
          className="hud-btn hud-ex-exit"
          onClick={(e) => {
            blurAfterClick(e);
            useRpgStore.getState().exitInterior();
          }}
        >
          Exit
        </button>
      )}
    </div>
  );
};

/* ---- 1b. Map switcher ---------------------------------------------------------------------- */

/** Zug / Seengen / Lenzburg: loads another map (a page load, see maps.ts). Hidden when there is only one. */
export const MapSwitcher: React.FC<{ visible: boolean }> = ({ visible }) => {
  if (MAPS.length < 2) return null;
  return (
    <div className={`hud-panel hud-ex-maps hud-fx${visible ? "" : " hud-hidden"}`} role="group" aria-label="Map">
      {MAPS.map((m) => (
        <button
          key={m.id}
          type="button"
          className={`hud-ex-map${m.id === MAP.id ? " hud-ex-map-on" : ""}`}
          aria-pressed={m.id === MAP.id}
          title={m.id === MAP.id ? m.title : `Switch to ${m.title}`}
          onClick={(e) => {
            blurAfterClick(e);
            switchMap(m.id);
          }}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
};

/* ---- 2. Area title ------------------------------------------------------------------------- */

const AREA_FIRST_DELAY_MS = 1400;
const AREA_CHANGE_DELAY_MS = 450;
/** Don't re-announce the same area when the player wobbles across a border. */
const AREA_REPEAT_COOLDOWN_MS = 30000;
/** A change that could not be shown for this long (dialogue, menu, banners) is dropped. */
const AREA_STALE_MS = 15000;
const AREA_SHOW_MS = 3700;

interface PendingArea {
  name: string;
  createdAt: number;
  notBefore: number;
}

const AreaTitle: React.FC<{ explore: boolean; inInterior: boolean }> = ({ explore, inInterior }) => {
  const areaName = useHudStore((s) => s.areaName);
  const bannerBusy = useQuestFeed((s) => s.current !== null || s.queue.length > 0);
  const [pending, setPending] = useState<PendingArea | null>(null);
  const [shown, setShown] = useState<{ title: string; sub: string; seq: number } | null>(null);
  const prevAreaRef = useRef("");
  const firstRef = useRef(true);
  const lastShownRef = useRef<{ name: string; at: number } | null>(null);
  const seqRef = useRef(0);

  // Detect real changes only (the engine re-publishes every ~300 ms).
  useEffect(() => {
    if (!areaName || areaName === prevAreaRef.current) return;
    prevAreaRef.current = areaName;
    const now = performance.now();
    const delay = firstRef.current ? AREA_FIRST_DELAY_MS : AREA_CHANGE_DELAY_MS;
    firstRef.current = false;
    setPending({ name: areaName, createdAt: now, notBefore: now + delay });
  }, [areaName]);

  // Show when unblocked. Guards are set when the timer fires (StrictMode-safe).
  useEffect(() => {
    if (!pending || !explore || inInterior || bannerBusy) return;
    const wait = Math.max(350, pending.notBefore - performance.now());
    const t = window.setTimeout(() => {
      setPending(null);
      const now = performance.now();
      if (now - pending.createdAt > AREA_STALE_MS) return;
      const last = lastShownRef.current;
      if (last && last.name === pending.name && now - last.at < AREA_REPEAT_COOLDOWN_MS) return;
      // The discovery banner already announced this landmark.
      if (questFeed.isDiscoveryAnnounced(pending.name)) return;
      lastShownRef.current = { name: pending.name, at: now };
      const short = LANDMARKS.find((l) => l.name === pending.name)?.short ?? pending.name;
      const place = getPlaceNames()?.places.find((p) => p.name === pending.name);
      const alt = `${useHudStore.getState().altitude} m`;
      seqRef.current += 1;
      setShown({ title: short, sub: place ? `${placeKindLabel(place)} · ${alt}` : alt, seq: seqRef.current });
    }, wait);
    return () => window.clearTimeout(t);
  }, [pending, explore, inInterior, bannerBusy]);

  useEffect(() => {
    if (!shown) return;
    const t = window.setTimeout(() => setShown(null), AREA_SHOW_MS);
    return () => window.clearTimeout(t);
  }, [shown]);

  if (!shown) return null;
  return (
    <div key={shown.seq} className={`hud-ex-area${explore && !inInterior ? "" : " hud-ex-area-off"}`} aria-live="polite">
      <div className="hud-ex-area-title">{shown.title}</div>
      <div className="hud-ex-area-rule" />
      <div className="hud-ex-area-sub">{shown.sub}</div>
    </div>
  );
};

/* ---- 2b. Discovery of official swisstopo names --------------------------------------------- */

/**
 * Discovers official place names (placeNames.ts) that landmarks.ts does not already cover, using the
 * same store list and banner as the hand landmarks (main.ts discovers those). The key is the place
 * name, which is also the area name nearestLandmark() publishes, so the area title skips a duplicate.
 */
const PlaceDiscovery: React.FC = () => {
  useEffect(() => {
    // importance >= 2, plus field names (the countryside has little else); minor POIs are map labels only
    const pick = () =>
      discoverablePlaces().filter((p) => (p.imp >= 2 || p.kind === "field") && !placeCoveredByLandmark(p));
    let candidates = pick();
    const offLoad = onPlaceNamesLoaded(() => {
      candidates = pick();
    });
    const check = (x: number, z: number) => {
      const st = useRpgStore.getState();
      if (st.mode !== "EXPLORE" || st.activeInteriorId) return;
      for (const p of candidates) {
        if (isNearPlace(p, x, z) && !st.discoveredLandmarks.includes(p.name)) st.discoverLandmark(p.name);
      }
    };
    const offPos = useRpgStore.subscribe((s, prev) => {
      if (s.playerPos !== prev.playerPos) check(s.playerPos.x, s.playerPos.z);
    });
    return () => {
      offLoad();
      offPos();
    };
  }, []);
  return null;
};

/* ---- 3. Quest tracker ---------------------------------------------------------------------- */

/** Leaf component: the only part that re-renders on the 3×/s player position updates. */
const TrackerBearing: React.FC<{ x: number; z: number }> = ({ x, z }) => {
  const text = useRpgStore((s) => describeBearing(s.playerPos.x, s.playerPos.z, x, z));
  return <>{text}</>;
};

const FLASH_MS = 1500;

const TrackerSlot: React.FC<{ visible: boolean; inInterior: boolean }> = ({ visible, inInterior }) => {
  const bundle = useRpgStore((s) => s.bundle);
  const locale = useRpgStore((s) => s.locale);
  const activeQuests = useRpgStore((s) => s.activeQuests);
  const tracked = useMemo(() => getTrackedQuest({ bundle, locale, activeQuests }), [bundle, locale, activeQuests]);
  // Hidden while a quest notice is pending or on screen: it shares this slot and must not spoil it.
  const bannerBusy = useQuestFeed((s) => s.current !== null || s.queue.length > 0);
  const flashSeq = useQuestFeed((s) => s.flashSeq);

  const [flash, setFlash] = useState(false);
  const seenSeqRef = useRef(flashSeq);
  useEffect(() => {
    if (flashSeq === seenSeqRef.current) return;
    seenSeqRef.current = flashSeq;
    setFlash(true);
    const t = window.setTimeout(() => setFlash(false), FLASH_MS);
    return () => window.clearTimeout(t);
  }, [flashSeq]);

  // Keep the last quest's content while sliding out, so the panel doesn't go blank mid-animation,
  // and don't swap in the new objective until its banner has played (no spoiler during the fade).
  const [lastTracked, setLastTracked] = useState(tracked);
  if (tracked && tracked !== lastTracked && !bannerBusy) setLastTracked(tracked);
  const q = bannerBusy ? lastTracked ?? tracked : tracked ?? lastTracked;
  if (!q) return null;

  const hidden = !visible || !tracked || bannerBusy;
  const meta = q.marker ? (
    inInterior ? (
      "Inside"
    ) : (
      <TrackerBearing x={q.marker.x} z={q.marker.z} />
    )
  ) : undefined;

  return (
    <div className={`hud-ex-tracker-slot hud-fx${inInterior ? " hud-ex-indoor" : ""}${hidden ? " hud-hidden" : ""}`}>
      <QuestTracker
        key={flashSeq}
        title={q.title}
        objectiveText={q.objectiveText}
        meta={meta}
        flash={flash}
        onOpen={() => useRpgStore.getState().openBook("quests")}
      />
    </div>
  );
};

/* ---- 4. Vehicle + bag row ------------------------------------------------------------------ */

const MAX_BAG_SLOTS = 4;

const VehicleSlot: React.FC<{
  label: string;
  keyHint: string;
  on: boolean;
  icon: React.ReactNode;
  onToggle: () => void;
}> = ({ label, keyHint, on, icon, onToggle }) => (
  <button
    type="button"
    className={`hud-panel hud-ex-slot${on ? " hud-ex-on" : ""}`}
    title={`${label} (${keyHint})`}
    aria-label={label}
    aria-pressed={on}
    onClick={(e: ClickEvt) => {
      blurAfterClick(e);
      onToggle();
    }}
  >
    {icon}
    <span className="hud-key hud-ex-slot-key">{keyHint}</span>
  </button>
);

const KeyHintLine: React.FC<{ items: [string, string][] }> = ({ items }) => (
  <div className="hud-ex-vhint">
    {items.map(([k, label]) => (
      <span key={k} className="hud-ex-vhint-item">
        <span className="hud-key">{k}</span>
        {label}
      </span>
    ))}
  </div>
);

const BOAT_HINT: [string, string][] = [["X", "Dock"]];
const HELI_HINT: [string, string][] = [
  ["Space", "Climb"],
  ["F", "Descend"],
  ["Shift", "Turbo"],
  ["V", "Land"],
];

const BottomRow: React.FC<{ visible: boolean; inInterior: boolean }> = ({ visible, inInterior }) => {
  const vehicleMode = useHudStore((s) => s.vehicleMode);
  const canLaunchBoat = useHudStore((s) => s.canLaunchBoat);
  const chf = useRpgStore((s) => s.chf);
  const inventory = useRpgStore((s) => s.inventory);
  const bundle = useRpgStore((s) => s.bundle);
  const locale = useRpgStore((s) => s.locale);

  const items = useMemo(() => {
    if (!bundle) return [];
    const out: { id: string; icon: string; name: string; qty: number }[] = [];
    for (const [id, qty] of Object.entries(inventory)) {
      if (qty <= 0) continue;
      const def = bundle.items.find((i) => i.id === id);
      if (!def) continue;
      out.push({ id, icon: def.icon, name: resolveText(bundle, locale, def.nameKey), qty });
    }
    return out;
  }, [bundle, locale, inventory]);

  const openBag = (e: ClickEvt) => {
    blurAfterClick(e);
    useRpgStore.getState().openBook("quests");
  };

  const showVehicles = !inInterior;
  const shownItems = items.length > MAX_BAG_SLOTS ? items.slice(0, MAX_BAG_SLOTS - 1) : items;
  const overflow = items.length - shownItems.length;

  return (
    <div className={`hud-ex-row hud-fx${visible ? "" : " hud-hidden"}`}>
      {showVehicles && vehicleMode === "boat" && <KeyHintLine items={BOAT_HINT} />}
      {showVehicles && vehicleMode === "heli" && <KeyHintLine items={HELI_HINT} />}
      {showVehicles && (vehicleMode === "walk" || vehicleMode === "bike") && (
        <VehicleSlot
          label="Bike"
          keyHint="C"
          on={vehicleMode === "bike"}
          icon={<IconBike size={32} />}
          onToggle={() => hudActions.toggleBike()}
        />
      )}
      {showVehicles && (canLaunchBoat || vehicleMode === "boat") && (
        <VehicleSlot
          label="Boat"
          keyHint="X"
          on={vehicleMode === "boat"}
          icon={<IconBoat size={32} />}
          onToggle={() => hudActions.toggleBoat()}
        />
      )}
      {showVehicles && (
        <VehicleSlot
          label="Helicopter"
          keyHint="V"
          on={vehicleMode === "heli"}
          icon={<IconHeli size={32} />}
          onToggle={() => hudActions.toggleHeli()}
        />
      )}
      <div className="hud-panel hud-ex-chf" title="Swiss francs">
        <IconCoin size={20} />
        {chf}
        <small>CHF</small>
      </div>
      {shownItems.map((it) => (
        <button
          key={it.id}
          type="button"
          className="hud-panel hud-ex-slot hud-ex-item"
          title={it.name}
          aria-label={it.qty > 1 ? `${it.name} ×${it.qty}` : it.name}
          onClick={openBag}
        >
          <span className="hud-ex-item-icon">{it.icon}</span>
          {it.qty > 1 && <span className="hud-ex-qty">{it.qty}</span>}
        </button>
      ))}
      {overflow > 0 && (
        <button
          type="button"
          className="hud-panel hud-ex-slot hud-ex-item hud-ex-more"
          title={`${overflow} more in the bag`}
          onClick={openBag}
        >
          +{overflow}
        </button>
      )}
    </div>
  );
};

/* ---- 5. Interact prompt -------------------------------------------------------------------- */

interface PromptData {
  keyHint: string;
  label: string;
  sublabel?: string;
  action: "interact" | "boat";
}

const PromptSlot: React.FC<{ visible: boolean; inInterior: boolean; onInteract: () => void }> = ({
  visible,
  inInterior,
  onInteract,
}) => {
  const prompt = useRpgStore((s) => s.nearbyPrompt);
  const canLaunchBoat = useHudStore((s) => s.canLaunchBoat);
  const vehicleMode = useHudStore((s) => s.vehicleMode);

  let data: PromptData | null = null;
  if (prompt) {
    data = {
      keyHint: "E",
      label: prompt.kind === "npc" ? `Talk to ${prompt.label}` : prompt.label,
      sublabel: prompt.sublabel,
      action: "interact",
    };
  } else if (canLaunchBoat && !inInterior && vehicleMode !== "boat" && vehicleMode !== "heli") {
    data = { keyHint: "X", label: "Launch boat", action: "boat" };
  }

  // Keep the last prompt's content while it fades out.
  const [last, setLast] = useState<PromptData | null>(data);
  if (data && (data.label !== last?.label || data.sublabel !== last?.sublabel || data.action !== last?.action)) {
    setLast(data);
  }
  const shownData = data ?? last;
  if (!shownData) return null;

  return (
    <div className={`hud-ex-prompt-slot hud-fx${visible && data ? "" : " hud-hidden"}`}>
      <div className="hud-ex-float">
        <InteractPrompt
          key={`${shownData.action}:${shownData.label}`}
          keyHint={shownData.keyHint}
          label={shownData.label}
          sublabel={shownData.sublabel}
          onClick={shownData.action === "boat" ? () => hudActions.toggleBoat() : onInteract}
        />
      </div>
    </div>
  );
};

/* ---- 6. Key hints -------------------------------------------------------------------------- */

const KEY_HINTS: { key: string; label: string; tab: "map" | "quests" | "settings" }[] = [
  { key: "M", label: "Map", tab: "map" },
  { key: "Tab", label: "Journal", tab: "quests" },
  { key: "Esc", label: "Menu", tab: "settings" },
];

const KeyHints: React.FC<{ visible: boolean }> = ({ visible }) => (
  <div className={`hud-ex-hints hud-fx${visible ? "" : " hud-hidden"}`}>
    {KEY_HINTS.map((h) => (
      <button
        key={h.key}
        type="button"
        className="hud-ex-hint"
        onClick={(e) => {
          blurAfterClick(e);
          useRpgStore.getState().openBook(h.tab);
        }}
      >
        <span className="hud-key">{h.key}</span>
        {h.label}
      </button>
    ))}
  </div>
);

/* ---- 7. Toasts ----------------------------------------------------------------------------- */

const MAX_TOASTS = 3;

const ToastIcon: React.FC<{ icon: string }> = ({ icon }) =>
  icon === "🪙" ? <IconCoin size={18} /> : <span className="hud-ex-toast-emoji">{icon}</span>;

/** Own layer (above the book) so pickups and "Progress saved" stay readable in every mode. */
const Toasts: React.FC = () => {
  const toasts = useRpgStore((s) => s.toasts);
  const dialogue = useRpgStore((s) => s.mode === "DIALOGUE");
  if (toasts.length === 0) return null;
  const shown: ToastItem[] = toasts.slice(-MAX_TOASTS);
  return (
    <div className={`hud-ex-toasts${dialogue ? " hud-ex-toasts-low" : ""}`} role="status" aria-live="polite">
      {shown.map((t) => (
        <div key={t.id} className="hud-panel hud-ex-toast">
          <ToastIcon icon={t.icon} />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
};
