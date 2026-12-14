import React, { useState } from "react";
import { resolveText } from "../rpg/core/i18n";
import type { ContentBundle, LocaleCode } from "../rpg/schema";
import type { WorldManifest } from "../v3/types";

interface MapExplorerProps {
  bundle: ContentBundle;
  manifest: WorldManifest | null;
  locale: LocaleCode;
  onLaunchCoords: (title: string, x: number, z: number) => void;
  onLaunchInterior: (interiorId: string) => void;
  onLaunchNpc: (npcId: string) => void;
}

const LANDMARKS = [
  { name: "Seepromenade", x: -496, z: -592 },
  { name: "Zytturm & Altstadt", x: -380, z: -465 },
  { name: "Zug Bahnhof", x: -354, z: -1324 },
  { name: "Burg Zug", x: -257, z: -358 },
  { name: "Schönegg (ZBB)", x: 88, z: 1184 },
  { name: "Zugerberg Top", x: 1008, z: 1938 },
];

export const MapExplorer: React.FC<MapExplorerProps> = ({
  bundle,
  manifest,
  locale,
  onLaunchCoords,
  onLaunchInterior,
  onLaunchNpc,
}) => {
  const [picked, setPicked] = useState<{ x: number; z: number } | null>(null);

  const minX = -1500;
  const maxX = 1500;
  const minZ = -2000;
  const maxZ = 2500;
  const width = 600;
  const height = 900;

  const toSvgX = (x: number) => ((x - minX) / (maxX - minX)) * width;
  const toSvgY = (z: number) => ((z - minZ) / (maxZ - minZ)) * height;

  const handleMapClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const x = Math.round(minX + nx * (maxX - minX));
    const z = Math.round(minZ + ny * (maxZ - minZ));
    setPicked({ x, z });
  };

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(320px, 440px) minmax(0, 1fr)", gap: 20, alignItems: "start" }}>
      <div className="st-map-wrap">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          style={{ width: "100%", height: "auto", display: "block", cursor: "pointer" }}
          onClick={handleMapClick}
        >
          {/* Warm pastel land & Lake Zug basin */}
          <rect x={0} y={0} width={width} height={height} fill="#e8e2cf" />
          <path
            d={`M 0 0 L ${toSvgX(-520)} 0 L ${toSvgX(-515)} ${toSvgY(-590)} L ${toSvgX(-980)} ${toSvgY(1445)} L ${toSvgX(-780)} ${height} L 0 ${height} Z`}
            fill="#a7d4de"
          />

          {/* Subtle map grid */}
          {[-1000, -500, 0, 500, 1000].map((gx) => (
            <line key={`gx-${gx}`} x1={toSvgX(gx)} y1={0} x2={toSvgX(gx)} y2={height} stroke="rgba(110,95,72,0.12)" strokeWidth={1} />
          ))}
          {[-1500, -1000, -500, 0, 500, 1000, 1500, 2000].map((gz) => (
            <line key={`gz-${gz}`} x1={0} y1={toSvgY(gz)} x2={width} y2={toSvgY(gz)} stroke="rgba(110,95,72,0.12)" strokeWidth={1} />
          ))}

          {/* Real SBB & Funicular Rail Tracks */}
          {manifest?.railTracks.map((rt, idx) => (
            <polyline
              key={`rt-${idx}`}
              fill="none"
              stroke={rt.kind === "funicular" ? "#c94a3d" : "#9c8d79"}
              strokeWidth={rt.kind === "funicular" ? 3.5 : 1.6}
              points={rt.pts.map(([x, , z]) => `${toSvgX(x)},${toSvgY(z)}`).join(" ")}
            />
          ))}

          {/* MS Zug Ship route */}
          {manifest?.shipRoute && manifest.shipRoute.length > 1 && (
            <polyline
              fill="none"
              stroke="#2a7c8c"
              strokeDasharray="7 6"
              strokeWidth={2.5}
              points={manifest.shipRoute.map(([x, , z]) => `${toSvgX(x)},${toSvgY(z)}`).join(" ")}
            />
          )}

          {/* Landmarks */}
          {LANDMARKS.map((lm) => {
            const alignRight = lm.x > 600;
            return (
              <g
                key={lm.name}
                style={{ cursor: "pointer" }}
                onClick={(e) => {
                  e.stopPropagation();
                  onLaunchCoords(lm.name, lm.x, lm.z);
                }}
              >
                <circle cx={toSvgX(lm.x)} cy={toSvgY(lm.z)} r={5.5} fill="#756758" stroke="#fffdf8" strokeWidth={2} />
                <text
                  x={alignRight ? toSvgX(lm.x) - 10 : toSvgX(lm.x) + 10}
                  y={toSvgY(lm.z) + 4}
                  textAnchor={alignRight ? "end" : "start"}
                  fill="#3a2f24"
                  fontSize={13.5}
                  fontWeight={800}
                >
                  {lm.name}
                </text>
              </g>
            );
          })}

          {/* Interior Doors */}
          {bundle.interiors.map((intr) => (
            <g
              key={intr.id}
              style={{ cursor: "pointer" }}
              onClick={(e) => {
                e.stopPropagation();
                onLaunchInterior(intr.id);
              }}
            >
              <rect
                x={toSvgX(intr.overworldDoor.x) - 7}
                y={toSvgY(intr.overworldDoor.z) - 7}
                width={14}
                height={14}
                rx={4}
                fill="#d9831a"
                stroke="#fffdf8"
                strokeWidth={2.2}
              />
            </g>
          ))}

          {/* Overworld NPCs */}
          {bundle.npcs.map((npc) => {
            const slot = npc.schedule.find((s) => s.location.kind === "overworld");
            if (!slot || slot.location.kind !== "overworld") return null;
            return (
              <g
                key={npc.id}
                style={{ cursor: "pointer" }}
                onClick={(e) => {
                  e.stopPropagation();
                  onLaunchNpc(npc.id);
                }}
              >
                <circle
                  cx={toSvgX(slot.location.x)}
                  cy={toSvgY(slot.location.z)}
                  r={8.5}
                  fill={npc.appearance.emissiveSpirit ? "#2a9db3" : "#2d8a56"}
                  stroke="#fffdf8"
                  strokeWidth={2.2}
                />
              </g>
            );
          })}

          {/* Clicked Map Pin */}
          {picked && (
            <g>
              <circle cx={toSvgX(picked.x)} cy={toSvgY(picked.z)} r={12} fill="rgba(217,131,26,0.22)" stroke="#d9831a" strokeWidth={2.5} />
              <circle cx={toSvgX(picked.x)} cy={toSvgY(picked.z)} r={4} fill="#d9831a" />
            </g>
          )}
        </svg>
      </div>

      <div>
        {picked && (
          <div className="st-card" style={{ borderColor: "var(--cz-gold)", background: "#fffaf0" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <div>
                <h3 style={{ marginBottom: 2 }}>📍 Map Pin Dropped</h3>
                <div className="st-muted">Ready to step into this exact spot in 3D.</div>
              </div>
              <button
                className="st-btn primary"
                onClick={() => onLaunchCoords("Custom Map Spot", picked.x, picked.z)}
              >
                ▶ Jump Here in 3D
              </button>
            </div>
          </div>
        )}

        <div className="st-card">
          <h3>🗺️ Quick Jump to Landmarks</h3>
          <p className="st-muted" style={{ marginBottom: 12 }}>
            Click any landmark, green character pin, or golden doorway on the map to visit it in 3D.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {LANDMARKS.map((lm) => (
              <button key={lm.name} className="st-btn" onClick={() => onLaunchCoords(lm.name, lm.x, lm.z)}>
                📍 {lm.name}
              </button>
            ))}
          </div>
        </div>

        <div className="st-card">
          <h3>🏠 Interiors on the Map</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {bundle.interiors.map((intr) => (
              <div
                key={intr.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "8px 0",
                  borderBottom: "1px solid #f0e7d8",
                }}
              >
                <div>
                  <strong style={{ fontSize: 13.5 }}>🟧 {resolveText(bundle, locale, intr.nameKey)}</strong>
                  <div className="st-muted">{intr.props.length} props · {intr.style}</div>
                </div>
                <button className="st-btn sm teal" onClick={() => onLaunchInterior(intr.id)}>
                  🚪 Step Inside
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="st-card">
          <h3>🧑 Characters in Zug</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {bundle.npcs.map((npc) => (
              <div
                key={npc.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "8px 0",
                  borderBottom: "1px solid #f0e7d8",
                }}
              >
                <div>
                  <strong style={{ fontSize: 13.5 }}>
                    {npc.appearance.portraitEmoji} {resolveText(bundle, locale, npc.nameKey)}
                  </strong>
                  <div className="st-muted">{resolveText(bundle, locale, npc.roleKey)}</div>
                </div>
                <button className="st-btn sm" onClick={() => onLaunchNpc(npc.id)}>
                  ▶ Visit in 3D
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
