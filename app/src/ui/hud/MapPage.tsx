import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRpgStore } from "../../rpg/core/store";
import { blurAfterClick, hudActions, hudLive, useHudStore } from "./hudBridge";
import { DISCOVER_RADIUS, LANDMARKS, type Landmark, nearestHandLandmark } from "./landmarks";
import {
  ARROW_PATH,
  clampToWorld,
  formatDistance,
  getTransitStops,
  headingToScreenAngle,
  loadTransitStops,
  MAP_H,
  MAP_IMAGE_URL,
  MAP_MPP,
  MAP_W,
  mapToWorld,
  type MapStop,
  STOP_MODE_LABEL,
  useNarrowViewport,
  worldToMap,
} from "./mapData";
import { layoutMapLabels } from "./mapLabels";
import { getPlaceNames, loadPlaceNames, type NamesData } from "./placeNames";
import { describeBearing, getTrackedQuest } from "./questSelectors";
import "./map.css";
import { MAP } from "../../maps";
import { IS_TOUCH } from "../../device";

/** screen = basemapPixel * s + (tx, ty), in panel CSS pixels. */
interface View {
  s: number;
  tx: number;
  ty: number;
}

type Selection =
  | { kind: "landmark"; id: string }
  | { kind: "goal" }
  | { kind: "me" }
  | { kind: "waypoint" }
  | { kind: "stop"; idx: number };

const MAX_SCALE = (3 * MAP_MPP) / 2.5; // css px per image px: the same closest zoom in metres on any map
const DRAG_THRESHOLD = 4;
/** Below this distance the player counts as already standing at a fast-travel point. */
const HERE_RADIUS = 40;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const minScaleFor = (w: number, h: number) => Math.min(w / MAP_W, h / MAP_H);

function clampView(v: View, w: number, h: number): View {
  const s = clamp(v.s, minScaleFor(w, h), MAX_SCALE);
  const iw = MAP_W * s;
  const ih = MAP_H * s;
  return {
    s,
    tx: iw <= w ? (w - iw) / 2 : clamp(v.tx, w - iw, 0),
    ty: ih <= h ? (h - ih) / 2 : clamp(v.ty, h - ih, 0),
  };
}

function centredOn(x: number, z: number, s: number, w: number, h: number): View {
  const p = worldToMap(x, z);
  return clampView({ s, tx: w / 2 - p.px * s, ty: h / 2 - p.py * s }, w, h);
}

function defaultSelection(): Selection {
  const tracked = getTrackedQuest(useRpgStore.getState());
  const ref = tracked?.marker ?? { x: hudLive.x, z: hudLive.z };
  return { kind: "landmark", id: nearestHandLandmark(ref.x, ref.z).id };
}

const IconPlus = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
  </svg>
);
const IconMinus = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path d="M3 8h10" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
  </svg>
);
const IconLocate = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <circle cx="8" cy="8" r="4.2" fill="none" stroke="currentColor" strokeWidth="2" />
    <circle cx="8" cy="8" r="1.6" fill="currentColor" />
    <path d="M8 1v2.6M8 12.4V15M1 8h2.6M12.4 8H15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
);
const GoalGlyph = ({ size = 18 }: { size?: number }) => (
  <svg viewBox="-10 -10 20 20" width={size} height={size} aria-hidden="true">
    <path d="M0 -8L6.6 0L0 8L-6.6 0Z" fill="#f2b632" stroke="#3b2a1e" strokeWidth="2" strokeLinejoin="round" />
  </svg>
);
const FlagGlyph = ({ size = 22 }: { size?: number }) => (
  <svg viewBox="-4 -16 16 20" width={size * 0.8} height={size} aria-hidden="true">
    <path d="M0 2V-14" stroke="#3b2a1e" strokeWidth="2.2" strokeLinecap="round" />
    <path d="M0 -14L10 -10L0 -6Z" fill="#d8473a" stroke="#3b2a1e" strokeWidth="1.6" strokeLinejoin="round" />
    <circle cx="0" cy="2" r="2.4" fill="#fff6e0" stroke="#3b2a1e" strokeWidth="1.4" />
  </svg>
);
const ArrowGlyph = ({ size = 18 }: { size?: number }) => (
  <svg viewBox="-10 -10 20 20" width={size} height={size} aria-hidden="true">
    <path d={ARROW_PATH} fill="#d8473a" stroke="#3b2a1e" strokeWidth="2" strokeLinejoin="round" />
  </svg>
);

/** Full map page shown inside the Book overlay. */
export const MapPage: React.FC = () => {
  const open = useRpgStore((s) => s.journalOpen && s.bookTab === "map");
  const bundle = useRpgStore((s) => s.bundle);
  const locale = useRpgStore((s) => s.locale);
  const activeQuests = useRpgStore((s) => s.activeQuests);
  const waypoint = useRpgStore((s) => s.waypoint);
  const discovered = useRpgStore((s) => s.discoveredLandmarks);
  const setWaypoint = useRpgStore((s) => s.setWaypoint);
  const setJournalOpen = useRpgStore((s) => s.setJournalOpen);
  const locationName = useHudStore((s) => s.locationName);
  const altitude = useHudStore((s) => s.altitude);
  const narrow = useNarrowViewport();

  const tracked = useMemo(() => getTrackedQuest({ bundle, locale, activeQuests }), [bundle, locale, activeQuests]);
  const goal = tracked?.marker ?? null;

  // Player position snapshot (the world is paused-ish while the book is open); the arrow itself moves in rAF.
  const [me, setMe] = useState(() => ({ x: hudLive.x, z: hudLive.z }));
  const [sel, setSel] = useState<Selection>(defaultSelection);
  const [stops, setStops] = useState<MapStop[]>(() => getTransitStops() ?? []);
  const [stopsOn, setStopsOn] = useState(true);
  const [names, setNames] = useState<NamesData | null>(() => getPlaceNames());

  const rootRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<HTMLDivElement | null>(null);
  const playerArrowRef = useRef<HTMLDivElement | null>(null);

  const [rootSize, setRootSize] = useState({ w: 0, h: 0 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const sizeRef = useRef(size);
  const [view, setView] = useState<View | null>(null);
  const viewRef = useRef<View | null>(view);
  viewRef.current = view;
  const needInit = useRef(true);
  const [initTick, setInitTick] = useState(0);

  useEffect(() => {
    let alive = true;
    loadTransitStops().then((s) => alive && setStops(s));
    loadPlaceNames().then((d) => alive && d && setNames(d));
    return () => {
      alive = false;
    };
  }, []);

  // Every time the map page is (re)opened: fresh player snapshot, default selection, re-fit.
  useEffect(() => {
    if (!open) return;
    setMe({ x: hudLive.x, z: hudLive.z });
    setSel(defaultSelection());
    needInit.current = true;
    setInitTick((t) => t + 1);
  }, [open]);

  // Layout observers: the root (to size the portrait panel) and the map viewport (for the view).
  useLayoutEffect(() => {
    const root = rootRef.current;
    const vp = viewportRef.current;
    if (!root || !vp || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const r = root.getBoundingClientRect();
      setRootSize((p) => (p.w === r.width && p.h === r.height ? p : { w: r.width, h: r.height }));
      const w = vp.clientWidth;
      const h = vp.clientHeight;
      if (w !== sizeRef.current.w || h !== sizeRef.current.h) {
        sizeRef.current = { w, h };
        setSize({ w, h });
      }
    });
    ro.observe(root);
    ro.observe(vp);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const { w, h } = size;
    if (w <= 0 || h <= 0) return;
    if (needInit.current) {
      needInit.current = false;
      // fitted to the panel height, centred on the player
      // (a phone held sideways: to its width, or the map would be a narrow strip)
      setView(centredOn(hudLive.x, hudLive.z, IS_TOUCH ? Math.max(h / MAP_H, w / MAP_W) : h / MAP_H, w, h));
    } else {
      setView((v) => (v ? clampView(v, w, h) : v));
    }
  }, [size, initTick]);

  const zoomAt = useCallback((factor: number, ax: number, ay: number) => {
    const { w, h } = sizeRef.current;
    if (w <= 0 || h <= 0) return;
    setView((v) => {
      if (!v) return v;
      const s = clamp(v.s * factor, minScaleFor(w, h), MAX_SCALE);
      const f = s / v.s;
      return clampView({ s, tx: ax - (ax - v.tx) * f, ty: ay - (ay - v.ty) * f }, w, h);
    });
  }, []);

  // Wheel zoom: native non-passive listener so the page and the engine camera don't also scroll.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const r = el.getBoundingClientRect();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomAt(Math.exp(clamp(-dy, -300, 300) * 0.0018), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // Player arrow: positioned imperatively from hudLive while the page is open.
  const placePlayer = useCallback(() => {
    const v = viewRef.current;
    const el = playerRef.current;
    const arrow = playerArrowRef.current;
    if (!v || !el || !arrow) return "";
    const p = worldToMap(hudLive.x, hudLive.z);
    const sx = p.px * v.s + v.tx;
    const sy = p.py * v.s + v.ty;
    const deg = (headingToScreenAngle(hudLive.heading) * 180) / Math.PI;
    el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
    arrow.style.transform = `rotate(${deg.toFixed(1)}deg)`;
    return `${sx.toFixed(1)}|${sy.toFixed(1)}|${deg.toFixed(1)}`;
  }, []);

  useLayoutEffect(() => {
    placePlayer();
  }, [view, placePlayer]);

  useEffect(() => {
    if (!open) return;
    let raf = 0;
    let last = "";
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const v = viewRef.current;
      if (!v) return;
      const key = `${hudLive.x.toFixed(1)}|${hudLive.z.toFixed(1)}|${hudLive.heading.toFixed(2)}|${v.s}|${v.tx}|${v.ty}`;
      if (key === last) return;
      last = key;
      placePlayer();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, placePlayer]);

  // ---- pointer: drag to pan, click empty map to drop a waypoint
  const drag = useRef<{ id: number; x0: number; y0: number; tx0: number; ty0: number; active: boolean } | null>(null);
  const justDragged = useRef(false);

  /** Fingers on the map (touch only): the second one turns the drag into a pinch. */
  const fingers = useRef(new Map<number, { x: number; y: number }>());

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !viewRef.current) return;
    if ((e.target as HTMLElement).closest(".hud-map-ctrl")) return;
    if (e.pointerType === "touch") {
      if (e.isPrimary) fingers.current.clear();
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.current.size > 1) {
        drag.current = null;
        justDragged.current = true;
        return;
      }
    }
    justDragged.current = false;
    drag.current = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      tx0: viewRef.current.tx,
      ty0: viewRef.current.ty,
      active: false,
    };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const f = fingers.current.get(e.pointerId);
    if (f && fingers.current.size === 2) {
      const other = [...fingers.current].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(f.x - other.x, f.y - other.y);
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      const r = e.currentTarget.getBoundingClientRect();
      if (before > 12 && after > 12) {
        zoomAt(after / before, (e.clientX + other.x) / 2 - r.left, (e.clientY + other.y) / 2 - r.top);
      }
    }
    if (f) fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (!d.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      d.active = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    const { w, h } = sizeRef.current;
    setView((v) => (v ? clampView({ s: v.s, tx: d.tx0 + dx, ty: d.ty0 + dy }, w, h) : v));
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    fingers.current.delete(e.pointerId);
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (d.active) justDragged.current = true;
    drag.current = null;
  };
  const consumeDrag = () => {
    if (justDragged.current) {
      justDragged.current = false;
      return true;
    }
    return false;
  };

  const onMapClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (consumeDrag()) return;
    const v = viewRef.current;
    const el = viewportRef.current;
    if (!v || !el) return;
    if ((e.target as HTMLElement).closest(".hud-map-ctrl, .hud-map-marker")) return;
    const r = el.getBoundingClientRect();
    const w = mapToWorld((e.clientX - r.left - v.tx) / v.s, (e.clientY - r.top - v.ty) / v.s);
    const c = clampToWorld(w.x, w.z);
    setWaypoint({ x: Math.round(c.x), z: Math.round(c.z), label: "Waypoint" });
    setSel({ kind: "waypoint" });
  };

  const pick = (s: Selection) => (e: React.MouseEvent) => {
    e.stopPropagation();
    if (consumeDrag()) return;
    setSel(s);
  };

  // ---- derived side-panel content
  const isDiscovered = (l: Landmark) => discovered.includes(l.name);
  const effective: Selection = (() => {
    if (sel.kind === "goal" && !goal) return defaultSelection();
    if (sel.kind === "waypoint" && !waypoint) return defaultSelection();
    if (sel.kind === "stop" && !stops[sel.idx]) return defaultSelection();
    if (sel.kind === "landmark" && !LANDMARKS.some((l) => l.id === sel.id)) return defaultSelection();
    return sel;
  })();

  let kicker = "";
  let title = "";
  let subtitle = "";
  let blurb = "";
  let target: { x: number; z: number } | null = null;
  let travel: { x: number; z: number } | null = null;
  let wpLabel = "Waypoint";
  const distTo = (x: number, z: number) => Math.hypot(x - me.x, z - me.z);

  if (effective.kind === "landmark") {
    const l = LANDMARKS.find((it) => it.id === effective.id) ?? LANDMARKS[0];
    const disc = isDiscovered(l);
    const d = distTo(l.x, l.z);
    target = { x: l.x, z: l.z };
    if (disc) {
      kicker = d < DISCOVER_RADIUS ? "Landmark · You are here" : `Landmark · ${formatDistance(d)}`;
      title = l.short;
      subtitle = l.name !== l.short ? l.name : "";
      blurb = l.blurb;
      wpLabel = l.short;
      if (l.travel && distTo(l.travel.x, l.travel.z) > HERE_RADIUS) travel = l.travel;
    } else {
      kicker = `Not yet discovered · ${formatDistance(d)}`;
      title = "???";
      blurb = "Walk there once to put it on your map.";
    }
  } else if (effective.kind === "goal" && goal && tracked) {
    kicker = `Quest goal · ${formatDistance(distTo(goal.x, goal.z))}`;
    title = tracked.title;
    blurb = tracked.objectiveText;
    target = goal;
    wpLabel = tracked.title;
  } else if (effective.kind === "waypoint" && waypoint) {
    kicker = `Waypoint · ${formatDistance(distTo(waypoint.x, waypoint.z))}`;
    title = waypoint.label || "Waypoint";
    blurb = "Your own marker. The radar points the way while it is out of sight.";
    target = waypoint;
  } else if (effective.kind === "stop" && stops[effective.idx]) {
    const s = stops[effective.idx];
    kicker = `${STOP_MODE_LABEL[s.mode]} · ${formatDistance(distTo(s.x, s.z))}`;
    title = s.name;
    blurb = "Public transport stop.";
    target = { x: s.x, z: s.z };
    wpLabel = s.name;
  } else {
    kicker = "You are here";
    title = locationName || MAP.label;
    blurb = `${altitude} m above sea level.`;
  }

  const waypointHere =
    !!waypoint && !!target && Math.hypot(waypoint.x - target.x, waypoint.z - target.z) < 1;

  const onTravel = (e: React.MouseEvent<HTMLButtonElement>) => {
    blurAfterClick(e);
    if (!travel) return;
    hudActions.travelTo(travel.x, travel.z);
    setJournalOpen(false);
  };
  const onWaypointBtn = (e: React.MouseEvent<HTMLButtonElement>) => {
    blurAfterClick(e);
    if (effective.kind === "waypoint" || waypointHere) {
      setWaypoint(null);
      if (effective.kind === "waypoint") setSel(defaultSelection());
    } else if (target) {
      setWaypoint({ x: Math.round(target.x), z: Math.round(target.z), label: wpLabel });
    }
  };

  const ctrlZoom = (factor: number) => (e: React.MouseEvent<HTMLButtonElement>) => {
    blurAfterClick(e);
    const { w, h } = sizeRef.current;
    zoomAt(factor, w / 2, h / 2);
  };
  const onLocate = (e: React.MouseEvent<HTMLButtonElement>) => {
    blurAfterClick(e);
    const { w, h } = sizeRef.current;
    const v = viewRef.current;
    if (!v || w <= 0) return;
    const fit = minScaleFor(w, h);
    setView(centredOn(hudLive.x, hudLive.z, v.s < fit * 1.5 ? Math.min(MAX_SCALE, fit * 3) : v.s, w, h));
    setSel({ kind: "me" });
  };

  // ---- marker placement
  const v = view;
  const toScreen = (x: number, z: number) => {
    const p = worldToMap(x, z);
    return v ? { sx: p.px * v.s + v.tx, sy: p.py * v.s + v.ty } : { sx: -9999, sy: -9999 };
  };
  const at = (x: number, z: number): React.CSSProperties => {
    const p = toScreen(x, z);
    return { transform: `translate(${p.sx.toFixed(1)}px, ${p.sy.toFixed(1)}px)` };
  };
  const inView = (x: number, z: number, pad = 40) => {
    const p = toScreen(x, z);
    return p.sx > -pad && p.sy > -pad && p.sx < size.w + pad && p.sy < size.h + pad;
  };
  const zoomedIn = !!v && v.s >= minScaleFor(size.w, size.h) * 1.8;

  // Official place-name labels: laid out per zoom level (not per pan), so they don't flicker while dragging.
  const scale = v?.s ?? 0;
  const nameLabels = useMemo(
    () =>
      names
        ? layoutMapLabels(
            names.places,
            scale,
            minScaleFor(size.w, size.h),
            LANDMARKS.map((l) => ({ l, label: discovered.includes(l.name) ? l.short : "???" }))
          )
        : [],
    [names, scale, size.w, size.h, discovered]
  );

  const panelStyle: React.CSSProperties | undefined =
    !narrow && rootSize.h > 0
      ? { width: IS_TOUCH ? rootSize.w * 0.56 : Math.max(160, Math.min((rootSize.h * MAP_W) / MAP_H, rootSize.w * 0.58)) }
      : undefined;

  return (
    <div className="hud-map-page" ref={rootRef}>
      <div className="hud-map-panel" style={panelStyle}>
        <div
          className="hud-map-viewport"
          ref={viewportRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClick={onMapClick}
          aria-label="Map. Drag to pan, scroll to zoom, click to place a waypoint."
          role="application"
        >
          {v && (
            <img
              className="hud-map-image"
              src={MAP_IMAGE_URL}
              alt=""
              draggable={false}
              style={{
                width: MAP_W,
                height: MAP_H,
                transform: `translate(${v.tx}px, ${v.ty}px) scale(${v.s})`,
              }}
            />
          )}

          {v && nameLabels.length > 0 && (
            <div className="hud-map-names" aria-hidden="true">
              {nameLabels.map((l) => {
                const sx = l.mx + v.tx;
                const sy = l.my + v.ty;
                if (sx < -160 || sy < -30 || sx > size.w + 160 || sy > size.h + 30) return null;
                return (
                  <span
                    key={l.key}
                    className={`hud-map-name is-${l.style}`}
                    style={{ fontSize: l.size, transform: `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -50%)` }}
                  >
                    {l.text}
                  </span>
                );
              })}
            </div>
          )}

          {v && stopsOn &&
            stops.map((s, i) =>
              inView(s.x, s.z, 10) ? (
                <button
                  key={`${s.name}-${i}`}
                  type="button"
                  tabIndex={-1}
                  className={`hud-map-marker hud-map-stop is-${s.mode}${zoomedIn ? " is-big" : ""}${
                    effective.kind === "stop" && effective.idx === i ? " is-selected" : ""
                  }`}
                  style={at(s.x, s.z)}
                  onClick={pick({ kind: "stop", idx: i })}
                  title={s.name}
                  aria-label={`${STOP_MODE_LABEL[s.mode]}: ${s.name}`}
                />
              ) : null
            )}

          {v &&
            LANDMARKS.map((l) => {
              const disc = isDiscovered(l);
              const selected = effective.kind === "landmark" && effective.id === l.id;
              return (
                <button
                  key={l.id}
                  type="button"
                  className={`hud-map-marker hud-map-pin${disc ? "" : " is-unknown"}${selected ? " is-selected" : ""}`}
                  style={at(l.x, l.z)}
                  onClick={pick({ kind: "landmark", id: l.id })}
                  aria-label={disc ? l.short : "Undiscovered place"}
                >
                  <span className="hud-map-pin-dot">{disc ? "" : "?"}</span>
                  <span className="hud-map-pin-label">{disc ? l.short : "???"}</span>
                </button>
              );
            })}

          {v && waypoint && (
            <button
              type="button"
              className={`hud-map-marker hud-map-flag${effective.kind === "waypoint" ? " is-selected" : ""}`}
              style={at(waypoint.x, waypoint.z)}
              onClick={pick({ kind: "waypoint" })}
              aria-label="Waypoint"
            >
              <FlagGlyph size={26} />
            </button>
          )}

          {v && goal && (
            <button
              type="button"
              className={`hud-map-marker hud-map-goal${effective.kind === "goal" ? " is-selected" : ""}`}
              style={at(goal.x, goal.z)}
              onClick={pick({ kind: "goal" })}
              aria-label="Quest goal"
            >
              <span className="hud-map-goal-pulse" />
              <GoalGlyph size={22} />
            </button>
          )}

          <div
            ref={playerRef}
            className={`hud-map-marker hud-map-player${v ? "" : " hud-map-off"}`}
            onClick={pick({ kind: "me" })}
            role="button"
            aria-label="You"
          >
            <span className="hud-map-player-pulse" />
            <div ref={playerArrowRef} className="hud-map-player-arrow">
              <ArrowGlyph size={24} />
            </div>
          </div>

          <svg className="hud-map-compass" viewBox="-17 -22 34 40" width="40" height="47" aria-hidden="true">
            <text y="-14.5" textAnchor="middle" className="hud-map-compass-n">
              N
            </text>
            <circle r="13" fill="#fff6e0" stroke="#3b2a1e" strokeWidth="2" />
            <path d="M0-10l3.6 10h-7.2z" fill="#d8473a" stroke="#3b2a1e" strokeWidth="1" strokeLinejoin="round" />
            <path d="M0 10l3.6-10h-7.2z" fill="#6b5443" stroke="#3b2a1e" strokeWidth="1" strokeLinejoin="round" />
          </svg>

          <div className="hud-map-ctrl hud-map-zoom">
            <button type="button" className="hud-map-ctrl-btn" onClick={ctrlZoom(1.5)} aria-label="Zoom in" title="Zoom in">
              <IconPlus />
            </button>
            <button type="button" className="hud-map-ctrl-btn" onClick={ctrlZoom(1 / 1.5)} aria-label="Zoom out" title="Zoom out">
              <IconMinus />
            </button>
            <button type="button" className="hud-map-ctrl-btn" onClick={onLocate} aria-label="Centre on me" title="Centre on me">
              <IconLocate />
            </button>
          </div>
        </div>
      </div>

      <div className="hud-map-side">
        <div>
          <div className="hud-label">{kicker}</div>
          <h2 className="hud-map-title">{title}</h2>
          {subtitle && <div className="hud-map-subtitle">{subtitle}</div>}
        </div>
        <p className="hud-map-blurb">{blurb}</p>
        <div className="hud-map-actions">
          {travel && (
            <button type="button" className="hud-btn" onClick={onTravel}>
              Travel here
            </button>
          )}
          {(target || effective.kind === "waypoint") && (
            <button type="button" className="hud-btn ghost" onClick={onWaypointBtn}>
              {effective.kind === "waypoint" || waypointHere ? "Clear waypoint" : "Set waypoint"}
            </button>
          )}
        </div>

        {tracked && (
          <div className="hud-card hud-map-quest">
            <div className="hud-label">Active quest</div>
            <div className="hud-map-quest-title">{tracked.title}</div>
            <div className="hud-map-quest-obj">
              <span className="hud-map-quest-box" aria-hidden="true" />
              <span>{tracked.objectiveText}</span>
            </div>
            {goal && (
              <button type="button" className="hud-map-quest-dist" onClick={() => setSel({ kind: "goal" })}>
                <GoalGlyph size={14} />
                {describeBearing(me.x, me.z, goal.x, goal.z)}
              </button>
            )}
          </div>
        )}

        <div className="hud-card hud-map-legend">
          <span>
            <ArrowGlyph size={16} />
            You
          </span>
          <span>
            <GoalGlyph size={15} />
            Quest goal
          </span>
          <span>
            <i className="hud-map-legend-dot is-visited" />
            Visited landmark
          </span>
          <span>
            <i className="hud-map-legend-dot is-unknown" />
            Not yet discovered
          </span>
          <span>
            <FlagGlyph size={17} />
            Waypoint
          </span>
          <span>
            <i className="hud-map-legend-border" />
            Municipal border
          </span>
          <button
            type="button"
            className={`hud-map-legend-toggle${stopsOn ? " is-on" : ""}`}
            aria-pressed={stopsOn}
            onClick={(e) => {
              blurAfterClick(e);
              setStopsOn((on) => !on);
            }}
            title={stopsOn ? "Hide stops" : "Show stops"}
          >
            <i className="hud-map-legend-dot is-stop" />
            Bus, train and boat stops
            <span className="hud-map-switch" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
};
