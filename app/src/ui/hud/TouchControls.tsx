import React, { useEffect, useRef } from "react";
import { useRpgStore } from "../../rpg/core/store";
import { setStickListener, STICK_RADIUS, touchInput } from "../../v3/touchInput";
import { hudActions, useHudStore } from "./hudBridge";
import "./touch.css";

const Chevron: React.FC<{ up?: boolean }> = ({ up }) => (
  <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
    <path
      d={up ? "M5 15.5l7-7 7 7" : "M5 8.5l7 7 7-7"}
      fill="none"
      stroke="currentColor"
      strokeWidth="3.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** A button that acts while the finger is down. Losing the finger any way (call, menu, unmount) lets go. */
const HoldButton: React.FC<{ label: string; flag: "up" | "down"; children: React.ReactNode }> = ({ label, flag, children }) => {
  useEffect(
    () => () => {
      touchInput[flag] = false;
    },
    [flag]
  );
  const letGo = () => {
    touchInput[flag] = false;
  };
  return (
    <button
      type="button"
      className="hud-panel hud-touch-btn"
      aria-label={label}
      onPointerDown={() => {
        touchInput[flag] = true;
      }}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onPointerLeave={letGo}
    >
      {children}
    </button>
  );
};

/** Phone / tablet only: draws the walking stick and the jump or climb buttons (input: v3/touchInput.ts). */
export const TouchControls: React.FC = () => {
  const explore = useRpgStore((s) => s.mode === "EXPLORE");
  const inInterior = useRpgStore((s) => s.activeInteriorId !== null);
  const vehicle = useHudStore((s) => s.vehicleMode);
  const stickRef = useRef<HTMLDivElement | null>(null);
  const knobRef = useRef<HTMLDivElement | null>(null);

  // Moved directly, not through React: it follows the thumb at the full event rate
  useEffect(() => {
    setStickListener((v) => {
      const el = stickRef.current;
      const knob = knobRef.current;
      const parent = el?.offsetParent;
      if (!el || !knob || !parent) return;
      el.classList.toggle("hud-touch-stick-on", v.active);
      el.classList.toggle("hud-touch-stick-turbo", v.turbo);
      if (v.active) {
        const box = parent.getBoundingClientRect();
        el.style.left = `${v.x - box.left}px`;
        el.style.top = `${v.y - box.top}px`;
      } else {
        el.style.left = "";
        el.style.top = "";
      }
      const len = Math.hypot(v.dx, v.dy);
      const k = len > STICK_RADIUS ? STICK_RADIUS / len : 1;
      knob.style.transform = `translate(${v.dx * k}px, ${v.dy * k}px)`;
    });
    return () => setStickListener(null);
  }, []);

  return (
    <div className={`hud-touch-layer hud-fx${explore ? "" : " hud-hidden"}`}>
      <div ref={stickRef} className="hud-touch-stick" aria-hidden="true">
        <div ref={knobRef} className="hud-touch-knob" />
      </div>
      {explore && !inInterior && (
        <div className="hud-touch-actions">
          {vehicle === "heli" ? (
            <>
              <HoldButton label="Fly up" flag="up">
                <Chevron up />
              </HoldButton>
              <HoldButton label="Fly down" flag="down">
                <Chevron />
              </HoldButton>
            </>
          ) : vehicle === "boat" ? null : (
            <button type="button" className="hud-panel hud-touch-btn" onPointerDown={() => hudActions.hop()}>
              Jump
            </button>
          )}
        </div>
      )}
    </div>
  );
};
