interface NavigatorKeyboard {
  lock?: (keyCodes?: string[]) => Promise<void>;
  unlock?: () => void;
}

const LOCKED_GAME_KEYS = [
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "KeyQ",
  "KeyE",
  "KeyF",
  "KeyC",
  "KeyX",
  "KeyV",
  "Space",
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
];

const ALWAYS_PREVENT_CODES = new Set([
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  "Tab",
  "Backspace",
  "AltLeft",
  "AltRight",
  "Slash",
  "Quote",
  "F1",
  "F3",
  "F6",
  "F7",
]);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

/**
 * Prevents browser hotkeys, zoom gestures, and right-click context menus from interrupting gameplay.
 * Also integrates Fullscreen + Chromium Keyboard Lock API so even Ctrl+W / Ctrl+T / Ctrl+N
 * stay captured in fullscreen, with a smart beforeunload safety net when not in fullscreen.
 */
export async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  } catch {
    // Ignore fullscreen rejection
  }
}

export function installGameInputGuard(onFullscreenChange?: (inFullscreen: boolean) => void) {
  let ctrlHeld = false;
  let lastCtrlTime = 0;

  window.addEventListener(
    "keydown",
    (e) => {
      if (isEditableTarget(e.target)) return;

      const code = e.code;
      if (e.ctrlKey || code === "ControlLeft" || code === "ControlRight") {
        ctrlHeld = true;
        lastCtrlTime = performance.now();
      }

      // Keep DevTools (F12 / Ctrl+Shift+I/J/C), Refresh (F5), and native Fullscreen (F11) accessible
      if (code === "F12" || code === "F5" || code === "F11") return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (code === "KeyI" || code === "KeyJ" || code === "KeyC")) {
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey || ALWAYS_PREVENT_CODES.has(code)) {
        e.preventDefault();
      }
    },
    { capture: true }
  );

  window.addEventListener(
    "keyup",
    (e) => {
      if (e.code === "ControlLeft" || e.code === "ControlRight" || !e.ctrlKey) {
        ctrlHeld = false;
      }
      // Prevent Windows/Edge/Firefox from focusing the browser menu bar on Alt keyup
      if (e.code === "AltLeft" || e.code === "AltRight") {
        e.preventDefault();
      }
    },
    { capture: true }
  );

  window.addEventListener("blur", () => {
    ctrlHeld = false;
  });

  // Block right-click context menu everywhere (canvas + HUD overlays)
  window.addEventListener(
    "contextmenu",
    (e) => {
      e.preventDefault();
    },
    { capture: true }
  );

  // Block middle-click autoscroll circle
  window.addEventListener(
    "mousedown",
    (e) => {
      if (e.button === 1) {
        e.preventDefault();
      }
    },
    { capture: true }
  );

  // Block browser page zoom on Ctrl/Cmd + Scroll anywhere in the window
  window.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    },
    { passive: false, capture: true }
  );

  // Outside fullscreen, browsers ignore keydown.preventDefault() for Ctrl+W.
  // Guard tab closure if Ctrl was just pressed/held (normal clicking the tab X closes immediately).
  window.addEventListener("beforeunload", (e) => {
    if (ctrlHeld || performance.now() - lastCtrlTime < 1500) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  // Fullscreen + Keyboard Lock API (locks Ctrl+W / Ctrl+T / Ctrl+D / etc. in Chromium)
  const navKeyboard = (navigator as Navigator & { keyboard?: NavigatorKeyboard }).keyboard;

  const syncFullscreenState = async () => {
    const inFullscreen = Boolean(document.fullscreenElement);
    onFullscreenChange?.(inFullscreen);
    if (inFullscreen) {
      try {
        await navKeyboard?.lock?.(LOCKED_GAME_KEYS);
      } catch {
        // Unsupported or denied; capture-phase keydown + beforeunload still active
      }
    } else {
      try {
        navKeyboard?.unlock?.();
      } catch {
        // Ignore
      }
    }
  };

  document.addEventListener("fullscreenchange", () => {
    void syncFullscreenState();
  });


}
