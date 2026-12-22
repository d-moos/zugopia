import React, { useEffect, useMemo, useRef } from "react";
import { useRpgStore } from "../../rpg/core/store";
import { blurAfterClick, hudLive, useHudStore } from "./hudBridge";
import { LANDMARKS } from "./landmarks";
import {
  ARROW_PATH,
  camYawToScreenAngle,
  getMapImage,
  getTransitStops,
  headingToScreenAngle,
  loadMapImage,
  loadTransitStops,
  MAP_MPP,
  useNarrowViewport,
  worldToMap,
} from "./mapData";
import { getPlaceNames, loadPlaceNames } from "./placeNames";
import { getTrackedQuest } from "./questSelectors";
import "./map.css";
import { IS_TOUCH } from "../../device";

/** World radius shown from the centre of the disc to its inner edge, in metres. */
const RADIUS_M = 170;

const COL = {
  ink: "#3b2a1e",
  red: "#d8473a",
  gold: "#f2b632",
  stop: "#2f80ed",
  bg: "#cfe6a8",
  paper: "#fff6e0",
};

let arrowPath: Path2D | null = null;

interface RadarMarkers {
  goal: { x: number; z: number } | null;
  waypoint: { x: number; z: number } | null;
}

function drawDiamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r * 0.82, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r * 0.82, y);
  ctx.closePath();
  ctx.fillStyle = COL.gold;
  ctx.fill();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = COL.ink;
  ctx.stroke();
}

function drawWaypoint(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // flag on a short pole, planted at (x, y)
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x, y + 1);
  ctx.lineTo(x, y - 13);
  ctx.lineWidth = 2;
  ctx.strokeStyle = COL.ink;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x, y - 13);
  ctx.lineTo(x + 9, y - 9.5);
  ctx.lineTo(x, y - 6);
  ctx.closePath();
  ctx.fillStyle = COL.red;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y + 1, 2.4, 0, Math.PI * 2);
  ctx.fillStyle = COL.paper;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.stroke();
}

/** Round north-up minimap, top right. Click opens the map page. */
export const Radar: React.FC = () => {
  const mode = useRpgStore((s) => s.mode);
  const interior = useRpgStore((s) => s.activeInteriorId);
  const openBook = useRpgStore((s) => s.openBook);
  const bundle = useRpgStore((s) => s.bundle);
  const locale = useRpgStore((s) => s.locale);
  const activeQuests = useRpgStore((s) => s.activeQuests);
  const waypoint = useRpgStore((s) => s.waypoint);
  const narrow = useNarrowViewport();

  const visible = mode === "EXPLORE" && !interior;
  const areaName = useHudStore((s) => s.areaName);
  const areaShort = LANDMARKS.find((l) => l.name === areaName)?.short ?? areaName;
  const running = visible && (!narrow || IS_TOUCH);

  const tracked = useMemo(() => getTrackedQuest({ bundle, locale, activeQuests }), [bundle, locale, activeQuests]);
  const goal = tracked?.marker ?? null;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const markersRef = useRef<RadarMarkers>({ goal: null, waypoint: null });
  const versionRef = useRef(0);

  // Marker changes only bump a version number; the rAF loop picks them up.
  useEffect(() => {
    markersRef.current = {
      goal: goal ? { x: goal.x, z: goal.z } : null,
      waypoint: waypoint ? { x: waypoint.x, z: waypoint.z } : null,
    };
    versionRef.current++;
  }, [goal, waypoint]);

  useEffect(() => {
    let alive = true;
    loadMapImage()
      .then(() => alive && versionRef.current++)
      .catch((err) => console.warn("[radar]", err));
    loadTransitStops().then(() => alive && versionRef.current++);
    loadPlaceNames().then(() => alive && versionRef.current++);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let lastKey = "";
    let cssSize = 0;
    let dpr = 0;

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);

      // keep the backing store in sync with layout size and devicePixelRatio
      const size = canvas.clientWidth;
      const ratio = Math.min(window.devicePixelRatio || 1, 3);
      if (size <= 0) return;
      if (size !== cssSize || ratio !== dpr) {
        cssSize = size;
        dpr = ratio;
        canvas.width = Math.round(size * dpr);
        canvas.height = Math.round(size * dpr);
        lastKey = "";
      }

      const { x, z, heading, camYaw } = hudLive;
      const m = markersRef.current;
      // 15-step pulse for the quest goal (~12 redraws/s while a goal exists, none otherwise)
      const pulseStep = m.goal ? Math.floor(now / 80) % 15 : 0;
      const key = `${Math.round(x * 4)}|${Math.round(z * 4)}|${Math.round(heading * 90)}|${Math.round(
        camYaw * 90
      )}|${versionRef.current}|${pulseStep}|${cssSize}|${dpr}`;
      if (key === lastKey) return;
      lastKey = key;

      const half = cssSize / 2;
      const pxPerM = half / RADIUS_M; // css px per world metre
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssSize, cssSize);

      ctx.save();
      ctx.beginPath();
      ctx.arc(half, half, half, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = COL.bg;
      ctx.fillRect(0, 0, cssSize, cssSize);

      // basemap: whole image under a transform, the clip does the cropping
      const img = getMapImage();
      if (img) {
        const p = worldToMap(x, z);
        const k = pxPerM * MAP_MPP; // css px per basemap px
        ctx.save();
        ctx.translate(half, half);
        ctx.scale(k, k);
        ctx.translate(-p.px, -p.py);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(img, 0, 0);
        ctx.restore();
      }

      // camera view cone
      ctx.save();
      ctx.translate(half, half);
      ctx.rotate(camYawToScreenAngle(camYaw));
      const g = ctx.createRadialGradient(0, 0, 4, 0, 0, half * 0.62);
      g.addColorStop(0, "rgba(255,255,255,0.42)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, half * 0.62, -Math.PI / 2 - 0.6, -Math.PI / 2 + 0.6);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // transit stops (only those inside the disc)
      const stops = getTransitStops();
      if (stops) {
        ctx.lineWidth = 1.3;
        ctx.strokeStyle = COL.ink;
        ctx.fillStyle = COL.stop;
        const r2 = (half - 4) * (half - 4);
        for (const s of stops) {
          const sx = (s.x - x) * pxPerM;
          const sy = (s.z - z) * pxPerM;
          if (sx * sx + sy * sy > r2) continue;
          ctx.beginPath();
          ctx.arc(half + sx, half + sy, s.mode === "bus" ? 3 : 3.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      // official place names inside the disc (most important first, no overlaps, at most 4)
      const names = getPlaceNames();
      if (names) {
        ctx.font = `700 9.5px "Fredoka", "Nunito", system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.lineJoin = "round";
        ctx.lineWidth = 3;
        ctx.strokeStyle = COL.paper;
        ctx.fillStyle = COL.ink;
        const lim = (half - 16) * (half - 16);
        const boxes: [number, number, number, number][] = [[half - 12, half - 12, half + 12, half + 12]];
        let drawn = 0;
        for (const p of names.places) {
          // places are sorted by importance in names.json
          if (drawn >= 4) break;
          if (p.kind === "lake" || p.kind === "municipality" || (p.kind === "town" && p.imp >= 5)) continue;
          const sx = (p.x - x) * pxPerM;
          const sy = (p.z - z) * pxPerM;
          if (sx * sx + sy * sy > lim) continue;
          const w = ctx.measureText(p.name).width + 4;
          const b: [number, number, number, number] = [half + sx - w / 2, half + sy - 7, half + sx + w / 2, half + sy + 7];
          if (b[0] < 6 || b[2] > cssSize - 6) continue;
          if (boxes.some((o) => b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3])) continue;
          boxes.push(b);
          ctx.strokeText(p.name, half + sx, half + sy);
          ctx.fillText(p.name, half + sx, half + sy);
          drawn++;
        }
      }

      // waypoint and quest goal, clamped to the rim as direction pointers
      const edge = half - 11;
      const place = (tx: number, tz: number) => {
        let sx = (tx - x) * pxPerM;
        let sy = (tz - z) * pxPerM;
        const d = Math.hypot(sx, sy);
        if (d > edge) {
          sx = (sx / d) * edge;
          sy = (sy / d) * edge;
        }
        return { sx: half + sx, sy: half + sy };
      };
      if (m.waypoint) {
        const w = place(m.waypoint.x, m.waypoint.z);
        drawWaypoint(ctx, w.sx, w.sy + 5);
      }
      if (m.goal) {
        const q = place(m.goal.x, m.goal.z);
        const pulse = 1 + 0.32 * (0.5 - 0.5 * Math.cos((pulseStep / 15) * Math.PI * 2));
        drawDiamond(ctx, q.sx, q.sy, 6.2 * pulse);
      }

      // player arrow
      ctx.save();
      ctx.translate(half, half);
      ctx.rotate(headingToScreenAngle(heading));
      ctx.lineJoin = "round";
      ctx.lineWidth = 2;
      ctx.strokeStyle = COL.ink;
      ctx.fillStyle = COL.red;
      const arrow = (arrowPath ??= new Path2D(ARROW_PATH));
      ctx.fill(arrow);
      ctx.stroke(arrow);
      ctx.restore();

      ctx.restore();
    };

    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [running]);

  const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    blurAfterClick(e);
    openBook("map");
  };

  return (
    <div className={`hud-radar hud-fx${visible ? "" : " hud-hidden hud-radar-out"}`} aria-hidden={!visible}>
      <button
        type="button"
        className="hud-radar-disc"
        onClick={onClick}
        tabIndex={visible ? 0 : -1}
        aria-label="Open map (M)"
        title="Open map (M)"
      >
        <canvas ref={canvasRef} className="hud-radar-canvas" />
      </button>
      <div className="hud-radar-n" aria-hidden="true">
        N
      </div>
      {areaShort && (
        <div className="hud-radar-place" title={areaName}>
          {areaShort}
        </div>
      )}
      <span className="hud-key hud-radar-mkey" aria-hidden="true">
        M
      </span>
    </div>
  );
};
