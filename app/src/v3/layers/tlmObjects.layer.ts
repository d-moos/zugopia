/**
 * swissTLM3D car parks (TLM_VERKEHRSAREAL) and small objects (TLM_EINZELOBJEKT, TLM_VERSORGUNGSBAUTE_PKT):
 * painted parking bays with a few toy cars, wayside shrines, a monument, water-reservoir portals and
 * small antenna masts (on roofs where TLM puts them there). The TLM_LEITUNG high-voltage line lies
 * outside the world, so there are no pylons to draw.
 * Asset: /data/v4/tlm/objects.json from data_pipeline/tlm_layers/tlm_objects.py.
 */
import * as THREE from "three";
import type { WorldLayer } from "./index";
import {
  SectorBuilder, SectorGroup, boxAt, decalMaterial, drapeLine, gableAt, groundY, loadTlmJson, makeProto,
  propMaterial, tlmLayerDisabled, type Proto,
} from "./tlmShared";

interface ObjectsJson {
  bays: [number, number, number][];
  cars: [number, number, number, number][];
  /** the fourth value names a model of its own, where a photo shows the real one */
  shrines: [number, number, number, string?][];
  monuments: [number, number, number, string?][];
  reservoirs: [number, number, number][];
  antennas: [number, number, number | null, number][];
}

let sectors: SectorGroup | null = null;

function cylAt(rt: number, rb: number, h: number, seg: number, x = 0, y0 = 0, z = 0): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  g.translate(x, y0 + h / 2, z);
  return g;
}

const layer: WorldLayer = {
  name: "tlmObjects",
  async install({ sampler, chunkManager }) {
    if (tlmLayerDisabled("objects")) return;
    const data = await loadTlmJson<ObjectsJson>("objects.json");
    if (!data) return;
    const tlm = chunkManager.tlm;
    const sb = new SectorBuilder();
    const P = "props";
    const D = "decal";

    // ---- parking bays: two side stripes per 2.5 x 5 m bay ----
    const paint = new THREE.Color("#f2f0e6");
    for (const [x, z, yaw] of data.bays) {
      tlm.addGrassObb(x, z, yaw, 1.68, 2.92);
      const lx = Math.cos(yaw), lz = -Math.sin(yaw); // local +X
      const fx = Math.sin(yaw), fz = Math.cos(yaw); // local +Z (bay depth)
      for (const s of [-1.25, 1.25]) {
        const a: [number, number] = [x + lx * s - fx * 2.5, z + lz * s - fz * 2.5];
        const b: [number, number] = [x + lx * s + fx * 2.5, z + lz * s + fz * 2.5];
        drapeLine(sb, D, sampler, [a, b], 0.12, 0.09, 1.25, paint);
      }
    }

    // ---- toy cars (6 colours) ----
    const wheel = (x: number, z: number) => {
      const g = new THREE.CylinderGeometry(0.32, 0.32, 0.24, 8);
      g.rotateZ(Math.PI / 2);
      g.translate(x, 0.32, z);
      return g;
    };
    const carProto = (body: string) => makeProto([
      [boxAt(1.72, 0.6, 3.9, 0, 0.28), body],
      [boxAt(1.48, 0.55, 2.0, 0, 0.88, -0.2), "#cfe9f5"],
      [boxAt(1.52, 0.08, 2.04, 0, 1.43, -0.2), body],
      [boxAt(0.3, 0.12, 0.04, -0.55, 0.62, 1.95), "#fff6c8"],
      [boxAt(0.3, 0.12, 0.04, 0.55, 0.62, 1.95), "#fff6c8"],
      [wheel(-0.82, 1.25), "#2e3236"], [wheel(0.82, 1.25), "#2e3236"],
      [wheel(-0.82, -1.25), "#2e3236"], [wheel(0.82, -1.25), "#2e3236"],
    ]);
    const cars = ["#e05a4f", "#4f8de0", "#f2c94c", "#6fcf97", "#f4f4f4", "#f2994a"].map(carProto);
    for (const [x, z, yaw, c] of data.cars) {
      // nose toward the aisle (cars reverse in): rotate 180 deg
      sb.addProto(P, cars[c % cars.length], x, groundY(sampler, x, z) + 0.02, z, yaw + Math.PI);
      tlm.addGrassObb(x, z, yaw, 1.32, 2.38);
      tlm.addSolidObb(x, z, yaw, 0.8, 1.92);
    }

    // ---- wayside shrines (Bildstock): niche faces downhill (+Z) ----
    const shrine = makeProto([
      [boxAt(0.95, 0.3, 0.95), "#b9b4a8"],
      [boxAt(0.62, 1.55, 0.52, 0, 0.3), "#efe9dc"],
      [boxAt(0.38, 0.48, 0.06, 0, 1.05, 0.25), "#3b4a7a"],
      [boxAt(0.12, 0.2, 0.05, 0, 1.18, 0.28), "#f2cf4a"],
      [gableAt(0.82, 0.8, 0.42, 1.85), "#a4503c"],
    ]);
    const looks: Record<string, Proto> = {
      // crucifix of the Vorstadt at Postplatz: a tall stone cross with clover ends on a moulded base
      stone_cross: makeProto([
        [boxAt(1.7, 0.35, 1.5), "#c9c4b6"], [boxAt(1.3, 0.95, 1.1, 0, 0.35), "#d9d4c6"], [boxAt(1.55, 0.16, 1.35, 0, 1.3), "#c9c4b6"], [boxAt(0.7, 0.35, 0.6, 0, 1.46), "#d9d4c6"],
        [boxAt(0.26, 3.5, 0.24, 0, 1.8), "#dedace"], [boxAt(1.55, 0.25, 0.22, 0, 4.45), "#dedace"],
        ...[[0, 5.35], [-0.85, 4.57], [0.85, 4.57]].map(([a, b]): [THREE.BufferGeometry, string] => [new THREE.IcosahedronGeometry(0.2, 1).translate(a, b, 0), "#dedace"]),
        [boxAt(0.2, 0.85, 0.14, 0, 3.75, 0.18), "#f0ece1"], [boxAt(0.17, 0.75, 0.12, 0, 3.0, 0.17), "#f0ece1"], [boxAt(1.05, 0.1, 0.1, 0, 4.5, 0.17), "#f0ece1"],
        [new THREE.IcosahedronGeometry(0.13, 1).translate(0.03, 4.72, 0.2), "#e6dfd0"],
      ]),
      // Milchsuppenstein (1529): a tapering stone with a shield, stone benches round it
      milchsuppenstein: makeProto([
        [boxAt(0.62, 1.0, 0.5, 0, -0.1), "#a5a399"], [boxAt(0.86, 0.75, 0.52, 0, 0.85), "#aeaca2"], [boxAt(0.8, 0.28, 0.6, 0, 1.55), "#bbb9ae"],
        [boxAt(0.6, 0.5, 0.08, 0, 1.0, 0.28), "#c6c4ba"], [boxAt(0.6, 0.12, 0.1, 0, 1.18, 0.28), "#918f86"],
        ...[-1, 1].flatMap((s): [THREE.BufferGeometry, string][] => [[boxAt(2.4, 0.12, 0.45, 0, 0.4).rotateY(s * 0.9).translate(s * 2.3, 0, -1.2), "#a5a399"],
          ...[-0.8, 0.8].map((k): [THREE.BufferGeometry, string] => [boxAt(0.3, 0.45, 0.35, k, -0.05).rotateY(s * 0.9).translate(s * 2.3, 0, -1.2), "#99978d"])]),
      ]),
    };
    for (const [x, z, yaw, look] of data.shrines) {
      sb.addProto(P, looks[look ?? ""] ?? shrine, x, groundY(sampler, x, z) - 0.15, z, yaw);
      tlm.addGrassObb(x, z, yaw, 0.92, 0.92);
      tlm.addSolidObb(x, z, yaw, 0.5, 0.5);
    }

    // ---- monument (Denkmal) ----
    const monument = makeProto([
      [boxAt(2.6, 0.35, 2.6), "#c9c3b6"],
      [boxAt(1.9, 0.35, 1.9, 0, 0.35), "#d8d2c5"],
      [boxAt(0.85, 2.6, 0.85, 0, 0.7), "#e7e1d4"],
      [boxAt(1.05, 0.18, 1.05, 0, 3.3), "#d8d2c5"],
      [new THREE.IcosahedronGeometry(0.42, 1).translate(0, 3.9, 0), "#b08a4a"],
    ]);
    for (const [x, z, yaw, look] of data.monuments) {
      sb.addProto(P, looks[look ?? ""] ?? monument, x, groundY(sampler, x, z) - 0.15, z, yaw);
      tlm.addGrassObb(x, z, yaw, 1.75, 1.75);
      tlm.addSolidObb(x, z, yaw, 1.32, 1.32);
    }

    // ---- water reservoirs: concrete portal facing downhill, grassy mound behind ----
    const mound = new THREE.IcosahedronGeometry(1, 1);
    mound.scale(3.4, 2.1, 4.2);
    mound.translate(0, 0.2, -3.6);
    const reservoir = makeProto([
      [mound, "#78c255"],
      [boxAt(5.2, 2.9, 0.6, 0, -0.4), "#d6d2c8"],
      [boxAt(5.5, 0.22, 0.9, 0, 2.5), "#bdb8ac"],
      [boxAt(1.2, 1.95, 0.06, 0, 0, 0.31), "#3f5b4a"],
      [boxAt(0.9, 0.2, 0.05, 0, 2.05, 0.31), "#2f6fb5"],
    ]);
    for (const [x, z, yaw] of data.reservoirs) {
      sb.addProto(P, reservoir, x, groundY(sampler, x, z) - 0.1, z, yaw);
      tlm.addGrassObb(x, z, yaw, 3.6, 4.3, 0, -3.4);
      tlm.addSolidObb(x, z, yaw, 2.68, 0.38);
      tlm.addSolidObb(x, z, yaw, 3.05, 3.75, 0, -3.6);
    }

    // ---- antenna masts ----
    for (const [x, z, baseY, h] of data.antennas) {
      const y0 = baseY ?? groundY(sampler, x, z) - 0.2;
      if (baseY === null) {
        tlm.addGrassObb(x, z, 0, 0.95, 0.95);
        tlm.addSolidObb(x, z, 0, 0.52, 0.52);
      }
      const parts: [THREE.BufferGeometry, THREE.ColorRepresentation][] = [
        [boxAt(1.0, 0.25, 1.0), "#9a9a9a"],
        [cylAt(0.09, 0.16, h, 6, 0, 0.25), "#e9ecef"],
        [cylAt(0.1, 0.1, Math.min(1.2, h * 0.12), 6, 0, h * 0.86), "#e8473f"],
      ];
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2;
        const g = boxAt(0.32, Math.min(1.4, h * 0.2), 0.12, 0, h * 0.62);
        g.translate(0, 0, 0.26);
        g.rotateY(a);
        parts.push([g, "#f4f4f4"]);
      }
      if (h > 12) parts.push([cylAt(0.7, 0.7, 0.12, 8, 0, h * 0.55), "#9aa0a6"]);
      sb.addProto(P, makeProto(parts), x, y0, z, 0);
    }

    tlm.notifyGroundChanged();

    const tris = sb.triangleCount;
    sectors = sb.build("tlmObjects", {
      decal: { mat: decalMaterial(), viewDist: 600 },
      props: { mat: propMaterial(), castShadow: true, viewDist: 650 },
    });
    sectors.update();
    console.info(`[tlmObjects] ${data.bays.length} bays, ${data.cars.length} cars, ${data.shrines.length} shrines, ${data.monuments.length} monument(s), ` +
      `${data.reservoirs.length} reservoirs, ${data.antennas.length} antennas; ${tris} tris in ${sectors.meshCount} cell meshes`);
    return sectors.group;
  },
  update() {
    sectors?.update();
  },
};

export default layer;
