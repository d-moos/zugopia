import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { resolveText } from "../rpg/core/i18n";
import { buildChibiNpcModel } from "../rpg/scene/characterFactory";
import { buildPropMesh } from "../rpg/scene/interiorBuilder";
import type { ContentBundle, InteriorProp, LocaleCode, TimeSlice } from "../rpg/schema";

interface PrefabTurntableProps {
  bundle: ContentBundle;
  locale: LocaleCode;
  onQuickNote: (targetType: "component" | "npc", targetId: string, label: string) => void;
  onVisitNpc?: (npcId: string) => void;
}

const PROP_ITEMS: { kind: InteriorProp["kind"]; label: string; color: string }[] = [
  { kind: "pastry_case", label: "🍰 Pastry Display Case", color: "#c58b52" },
  { kind: "clock_gear", label: "⚙️ Zytturm Brass Gear", color: "#d4a443" },
  { kind: "counter", label: "🪵 Shop Counter", color: "#b77e48" },
  { kind: "workbench", label: "🔧 Clockmaker Workbench", color: "#9c6b3b" },
  { kind: "bookshelf", label: "📚 Bookshelf", color: "#8c5c34" },
  { kind: "table", label: "🍽️ Café Table", color: "#a97447" },
  { kind: "chair", label: "🪑 Wooden Chair", color: "#a97447" },
  { kind: "plant", label: "🪴 Potted Plant", color: "#5d8f4f" },
  { kind: "lantern", label: "🏮 Warm Lantern", color: "#ffd27d" },
  { kind: "rug", label: "🧶 Woven Rug", color: "#b65242" },
];

const LIGHTING_LABELS: Record<TimeSlice, string> = {
  morning: "🌅 Morning",
  day: "☀️ Day",
  golden: "🌇 Golden",
  night: "🌙 Night",
};

export const PrefabTurntable: React.FC<PrefabTurntableProps> = ({
  bundle,
  locale,
  onQuickNote,
  onVisitNpc,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [subject, setSubject] = useState<"npc" | "prop">("npc");
  const [selectedNpcId, setSelectedNpcId] = useState<string>(bundle.npcs[0]?.id ?? "");
  const [selectedPropKind, setSelectedPropKind] = useState<InteriorProp["kind"]>("pastry_case");
  const [lighting, setLighting] = useState<TimeSlice>("day");
  const [autoSpin, setAutoSpin] = useState(true);

  const autoSpinRef = useRef(autoSpin);
  autoSpinRef.current = autoSpin;

  const selectedNpc = bundle.npcs.find((n) => n.id === selectedNpcId) ?? bundle.npcs[0];
  const selectedProp = PROP_ITEMS.find((p) => p.kind === selectedPropKind) ?? PROP_ITEMS[0];

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 560;
    const height = container.clientHeight || 420;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const bgHex =
      lighting === "night"
        ? "#182844"
        : lighting === "golden"
        ? "#e7b98f"
        : lighting === "morning"
        ? "#cde4f2"
        : "#dceef7";
    scene.background = new THREE.Color(bgHex);

    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 60);
    let yaw = 0.45;
    let dist = 7.2;

    const hemi = new THREE.HemisphereLight(
      lighting === "night" ? "#8bb4f0" : "#fffaf0",
      "#6f5f4d",
      lighting === "night" ? 0.72 : 1.25
    );
    scene.add(hemi);

    const dir = new THREE.DirectionalLight(
      lighting === "golden" ? "#ffbe78" : lighting === "night" ? "#9cc0ff" : "#fff7e8",
      lighting === "night" ? 0.95 : 1.8
    );
    dir.position.set(5, 9, 6);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    scene.add(dir);

    // Diorama wooden display pedestal
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(2.35, 2.55, 0.36, 32),
      new THREE.MeshStandardMaterial({ color: "#9c6e44", roughness: 0.65 })
    );
    pedestal.position.y = -0.18;
    pedestal.receiveShadow = true;
    scene.add(pedestal);

    const topMat = new THREE.Mesh(
      new THREE.CylinderGeometry(2.2, 2.2, 0.05, 32),
      new THREE.MeshStandardMaterial({ color: "#7db05d", roughness: 0.85 })
    );
    topMat.position.y = 0.02;
    topMat.receiveShadow = true;
    scene.add(topMat);

    const stage = new THREE.Group();
    scene.add(stage);

    let gearObj: THREE.Object3D | null = null;
    if (subject === "npc" && selectedNpc) {
      const built = buildChibiNpcModel(selectedNpc.appearance);
      stage.add(built.root);
    } else {
      const propObj = buildPropMesh({
        id: "preview_prop",
        kind: selectedProp.kind,
        x: 0,
        z: 0,
        yaw: 0,
        color: selectedProp.color,
      });
      stage.add(propObj);
      if (selectedProp.kind === "clock_gear") gearObj = propObj;
    }

    let dragging = false;
    let lastX = 0;
    const onDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      yaw -= (e.clientX - lastX) * 0.012;
      lastX = e.clientX;
    };
    const onUp = () => {
      dragging = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      dist = Math.max(3.6, Math.min(13, dist * Math.exp(e.deltaY * 0.0012)));
    };

    renderer.domElement.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

    const clock = new THREE.Clock();
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, clock.getDelta());
      const elapsed = clock.elapsedTime;
      if (autoSpinRef.current && !dragging) {
        yaw += dt * 0.52;
      }
      if (gearObj) {
        gearObj.rotation.z = elapsed * 0.6;
      }
      camera.position.set(Math.sin(yaw) * dist, dist * 0.44 + 0.9, Math.cos(yaw) * dist);
      camera.lookAt(0, 1.4, 0);
      renderer.render(scene, camera);
    };
    tick();

    const ro = new ResizeObserver(() => {
      const w = container.clientWidth || 560;
      const h = container.clientHeight || 420;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("wheel", onWheel);
      renderer.dispose();
    };
  }, [subject, selectedNpc, selectedProp, lighting]);

  const activeName =
    subject === "npc" && selectedNpc
      ? `${selectedNpc.appearance.portraitEmoji} ${resolveText(bundle, locale, selectedNpc.nameKey)}`
      : selectedProp.label;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "280px minmax(0, 1fr)", gap: 18, alignItems: "start" }}>
      {/* Left Selection Column */}
      <div className="st-card" style={{ padding: 14, marginBottom: 0 }}>
        <div className="st-seg" style={{ width: "100%", marginBottom: 12 }}>
          <button
            className={`st-seg-btn ${subject === "npc" ? "active" : ""}`}
            style={{ flex: 1, justifyContent: "center" }}
            onClick={() => setSubject("npc")}
          >
            🧑 Characters
          </button>
          <button
            className={`st-seg-btn ${subject === "prop" ? "active" : ""}`}
            style={{ flex: 1, justifyContent: "center" }}
            onClick={() => setSubject("prop")}
          >
            🪑 Props
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 420, overflowY: "auto" }}>
          {subject === "npc"
            ? bundle.npcs.map((npc) => {
                const name = resolveText(bundle, locale, npc.nameKey);
                const role = resolveText(bundle, locale, npc.roleKey);
                return (
                  <button
                    key={npc.id}
                    className={`st-dlg-list-item ${selectedNpc?.id === npc.id ? "active" : ""}`}
                    style={{ padding: "10px 12px" }}
                    onClick={() => setSelectedNpcId(npc.id)}
                  >
                    <div style={{ fontWeight: 800, fontSize: 13.5 }}>
                      {npc.appearance.portraitEmoji} {name}
                    </div>
                    <div className="st-muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                      {role}
                    </div>
                  </button>
                );
              })
            : PROP_ITEMS.map((prop) => (
                <button
                  key={prop.kind}
                  className={`st-dlg-list-item ${selectedPropKind === prop.kind ? "active" : ""}`}
                  style={{ padding: "10px 12px" }}
                  onClick={() => setSelectedPropKind(prop.kind)}
                >
                  <div style={{ fontWeight: 700, fontSize: 13 }}>{prop.label}</div>
                </button>
              ))}
        </div>
      </div>

      {/* Right Turntable Stage */}
      <div className="st-card" style={{ padding: 16, marginBottom: 0 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
          <div>
            <h3 style={{ marginBottom: 2 }}>{activeName}</h3>
            {subject === "npc" && selectedNpc && (
              <div className="st-muted">
                {resolveText(bundle, locale, selectedNpc.roleKey)} · Drag to rotate · Scroll to zoom
              </div>
            )}
            {subject === "prop" && (
              <div className="st-muted">Interior prop preview · Drag to rotate · Scroll to zoom</div>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {subject === "npc" && selectedNpc && onVisitNpc && (
              <button className="st-btn teal sm" onClick={() => onVisitNpc(selectedNpc.id)}>
                ▶ Meet in Zug (3D)
              </button>
            )}
            <button
              className="st-btn primary sm"
              onClick={() =>
                subject === "npc" && selectedNpc
                  ? onQuickNote("npc", selectedNpc.id, `Character · ${resolveText(bundle, locale, selectedNpc.nameKey)}`)
                  : onQuickNote("component", `prop:${selectedProp.kind}`, `3D Prop · ${selectedProp.label}`)
              }
            >
              💬 Leave Note
            </button>
          </div>
        </div>

        <div
          ref={mountRef}
          style={{
            width: "100%",
            height: 410,
            borderRadius: 14,
            overflow: "hidden",
            border: "1px solid var(--cz-border)",
            cursor: "grab",
          }}
        />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, gap: 8, flexWrap: "wrap" }}>
          <div className="st-seg">
            {(["morning", "day", "golden", "night"] as TimeSlice[]).map((ts) => (
              <button
                key={ts}
                className={`st-seg-btn ${lighting === ts ? "active" : ""}`}
                onClick={() => setLighting(ts)}
              >
                {LIGHTING_LABELS[ts]}
              </button>
            ))}
          </div>

          <button className={`st-btn sm ${autoSpin ? "active" : ""}`} onClick={() => setAutoSpin((v) => !v)}>
            {autoSpin ? "⟳ Auto-Spin On" : "⏸ Paused"}
          </button>
        </div>
      </div>
    </div>
  );
};
