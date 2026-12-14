/**
 * swissTLM3D land-use & leisure areas (TLM_NUTZUNGSAREAL / TLM_FREIZEITAREAL):
 * orchard rows, vine rows down the slope, cemetery headstones, allotment beds & sheds, park flower
 * beds (+ benches where a park has fewer than two), and lake-bath rafts, diving platforms and cabins.
 * Asset: /data/v4/tlm/areas.json from data_pipeline/tlm_layers/tlm_areas.py.
 */
import * as THREE from "three";
import type { WorldLayer } from "./index";
import {
  SectorBuilder, SectorGroup, boxAt, decalMaterial, gableAt, groundY, hash01, loadTlmJson, makeProto,
  propMaterial, tlmLayerDisabled, upTri,
} from "./tlmShared";

interface AreasJson {
  fruitTrees: [number, number, number, number][];
  vineRows: [number, number][][];
  graves: [number, number, number, number][];
  beds: [number, number, number, number, number][];
  sheds: [number, number, number][];
  flowerBeds: [number, number, number][];
  benches: [number, number, number][];
  rafts: [number, number, number][];
  divers: [number, number, number][];
  cabins: [number, number, number, number][];
}

const WATER_Y = 0.24;

let sectors: SectorGroup | null = null;
let raftMesh: THREE.InstancedMesh | null = null;
let rafts: [number, number, number][] = [];
const dummy = new THREE.Object3D();

function cyl(rt: number, rb: number, h: number, seg: number, x = 0, y0 = 0, z = 0): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  g.translate(x, y0 + h / 2, z);
  return g;
}

function ball(r: number, x: number, y: number, z: number, sy = 1, detail = 0): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(r, detail);
  g.scale(1, sy, 1);
  g.translate(x, y, z);
  return g;
}

/** Half-disc on top of a headstone (axis along z). */
function roundTop(r: number, t: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, t, 10, 1, false, -Math.PI / 2, Math.PI);
  g.rotateX(-Math.PI / 2); // keeps the upper half (theta -90..90 deg is the +z half before rotating)
  g.translate(0, y, z);
  return g;
}

const layer: WorldLayer = {
  name: "tlmAreas",
  async install({ sampler, chunkManager }) {
    if (tlmLayerDisabled("areas")) return;
    const data = await loadTlmJson<AreasJson>("areas.json");
    if (!data) return;
    const tlm = chunkManager.tlm;
    const sb = new SectorBuilder();
    const P = "props";
    const D = "decal";
    const H = "hedge"; // hand-built vine quads: double-sided

    // ---- fruit trees: 4 variants (apple, pear, cherry blossom, plain) ----
    const fruit = (fruitCol: string | null, crown: string) => {
      const parts: [THREE.BufferGeometry, THREE.ColorRepresentation][] = [
        [cyl(0.11, 0.16, 1.5, 5), "#8a5a3a"],
        [ball(1.25, 0, 2.15, 0, 0.82, 1), crown],
      ];
      if (fruitCol) {
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + 0.4;
          parts.push([ball(0.15, Math.cos(a) * 1.08, 2.0 + (i % 2) * 0.45, Math.sin(a) * 1.08), fruitCol]);
        }
      }
      return makeProto(parts);
    };
    const fruitProtos = [fruit("#e8473f", "#6cbf4a"), fruit("#f2cf4a", "#7ccc55"), fruit(null, "#f6b8d2"), fruit(null, "#5fb447")];
    for (const [x, z, s, v] of data.fruitTrees) {
      sb.addProto(P, fruitProtos[v % 4], x, groundY(sampler, x, z) - 0.05, z, hash01(x * 3.1 + z) * 6.28, s);
      tlm.addGrassCircle(x, z, 0.38 * s);
      tlm.addSolidCircle(x, z, 0.22 * s);
    }

    // ---- vine rows: a leafy hedge strip + wooden posts, following the terrain ----
    const leaf = new THREE.Color("#5aa63c");
    const leafTop = new THREE.Color("#7cc457");
    const soil = new THREE.Color("#8a6a44");
    const postProto = makeProto([[boxAt(0.09, 1.55, 0.09), "#a77b52"]]);
    for (const row of data.vineRows) {
      tlm.addGrassPolyline(row, 0.8);
      tlm.addSolidPolyline(row, 0.24, { lowWall: true });
      const pts = row.map(([x, z]) => [x, groundY(sampler, x, z), z]);
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        let dx = b[0] - a[0], dz = b[2] - a[2];
        const l = Math.hypot(dx, dz) || 1;
        dx /= l; dz /= l;
        const nx = -dz * 0.24, nz = dx * 0.24;
        const y0a = a[1] + 0.25, y0b = b[1] + 0.25, y1a = a[1] + 1.25, y1b = b[1] + 1.25;
        const la0 = [a[0] + nx, y0a, a[2] + nz], lb0 = [b[0] + nx, y0b, b[2] + nz];
        const la1 = [a[0] + nx, y1a, a[2] + nz], lb1 = [b[0] + nx, y1b, b[2] + nz];
        const ra0 = [a[0] - nx, y0a, a[2] - nz], rb0 = [b[0] - nx, y0b, b[2] - nz];
        const ra1 = [a[0] - nx, y1a, a[2] - nz], rb1 = [b[0] - nx, y1b, b[2] - nz];
        sb.addQuad(H, la0, lb0, lb1, la1, leaf);
        sb.addQuad(H, rb0, ra0, ra1, rb1, leaf);
        sb.addQuad(H, la1, lb1, rb1, ra1, leafTop);
        // bare soil strip under the row
        const s0 = [a[0] + nx * 3, a[1] + 0.06, a[2] + nz * 3], s1 = [b[0] + nx * 3, b[1] + 0.06, b[2] + nz * 3];
        const s2 = [b[0] - nx * 3, b[1] + 0.06, b[2] - nz * 3], s3 = [a[0] - nx * 3, a[1] + 0.06, a[2] - nz * 3];
        upTri(sb, D, s0, s1, s2, soil);
        upTri(sb, D, s0, s2, s3, soil);
        if (i % 3 === 0) sb.addProto(P, postProto, a[0], a[1] - 0.1, a[2]);
      }
      // cap the row ends
      const e = pts[pts.length - 1];
      sb.addProto(P, postProto, e[0], e[1] - 0.1, e[2]);
    }

    // ---- graves: headstone + planted bed (4 variants) ----
    const graveProtos = [
      makeProto([[boxAt(0.62, 0.72, 0.14, 0, 0, -0.55), "#b8b6b0"], [roundTop(0.31, 0.14, 0.72, -0.55), "#b8b6b0"], [boxAt(0.6, 0.12, 1.0, 0, 0, 0.05), "#5f9e47"], [ball(0.12, -0.15, 0.17, 0.2), "#f0a0c0"], [ball(0.12, 0.17, 0.17, 0.35), "#f5e070"]]),
      makeProto([[boxAt(0.7, 0.88, 0.16, 0, 0, -0.55), "#6e6f73"], [boxAt(0.62, 0.1, 1.0, 0, 0, 0.05), "#6aa84f"], [ball(0.13, 0, 0.18, 0.25), "#e8553f"]]),
      makeProto([[boxAt(0.55, 0.6, 0.13, 0, 0, -0.55), "#d9d2c2"], [boxAt(0.6, 0.12, 1.0, 0, 0, 0.05), "#77b356"], [ball(0.12, 0.12, 0.17, 0.1), "#ffffff"], [ball(0.12, -0.15, 0.17, 0.35), "#c99ae6"]]),
      makeProto([[boxAt(0.09, 1.0, 0.09, 0, 0, -0.55), "#7b5236"], [boxAt(0.5, 0.09, 0.09, 0, 0.68, -0.55), "#7b5236"], [boxAt(0.6, 0.12, 1.0, 0, 0, 0.05), "#5f9e47"], [ball(0.13, 0, 0.18, 0.2), "#f3c24a"]]),
    ];
    for (const [x, z, yaw, v] of data.graves) {
      sb.addProto(P, graveProtos[v % 4], x, groundY(sampler, x, z) - 0.04, z, yaw);
      tlm.addGrassObb(x, z, yaw, 0.68, 0.95, 0, -0.05);
      tlm.addSolidObb(x, z, yaw, 0.32, 0.09, 0, -0.55, { lowWall: true });
    }

    // ---- allotments: raised beds with crop rows, little sheds ----
    const bedProto = makeProto([
      [boxAt(1, 0.26, 1), "#7a5236"],
      [boxAt(0.92, 0.12, 0.12, 0, 0.26, -0.3), "#62b04a"],
      [boxAt(0.92, 0.12, 0.12, 0, 0.26, 0.0), "#8cc951"],
      [boxAt(0.92, 0.12, 0.12, 0, 0.26, 0.3), "#62b04a"],
    ]);
    for (const [x, z, yaw, len, wid] of data.beds) {
      sb.addProto(P, bedProto, x, groundY(sampler, x, z) - 0.08, z, yaw, [len, 1, wid]);
      tlm.addGrassObb(x, z, yaw, len / 2 + 0.42, wid / 2 + 0.42);
      tlm.addSolidObb(x, z, yaw, len / 2, wid / 2, 0, 0, { lowWall: true });
    }
    const shedColours = ["#c8935a", "#8fb8d8", "#e6c26e", "#9bc98a"];
    const shedProto = makeProto([
      [boxAt(2.0, 1.9, 1.6), "#ffffff"],
      [gableAt(2.3, 1.95, 0.8, 1.9), "#d0574a"],
      [boxAt(0.7, 1.4, 0.06, 0.4, 0, 0.81), "#6b4a2e"],
    ]);
    data.sheds.forEach(([x, z, yaw], i) => {
      sb.addProto(P, shedProto, x, groundY(sampler, x, z) - 0.1, z, yaw, 1, shedColours[i % shedColours.length]);
      tlm.addGrassObb(x, z, yaw, 1.45, 1.25);
      tlm.addSolidObb(x, z, yaw, 1.05, 0.85);
    });

    // ---- park flower beds ----
    const flowerCols = ["#ff7aa8", "#ffd84d", "#ff5a4f", "#ffffff", "#b48cff", "#ff9c3d"];
    for (const [x, z, r] of data.flowerBeds) {
      tlm.addGrassCircle(x, z, r + 0.42);
      tlm.addSolidCircle(x, z, r + 0.04, { lowWall: true });
      const parts: [THREE.BufferGeometry, THREE.ColorRepresentation][] = [
        [cyl(r, r + 0.05, 0.38, 14), "#e6ddcc"],
        [cyl(r - 0.14, r - 0.14, 0.42, 14), "#6b4a2e"],
      ];
      const n = Math.round(r * r * 7);
      for (let i = 0; i < n; i++) {
        const a = hash01(x + i * 7.7) * Math.PI * 2;
        const d = Math.sqrt(hash01(z + i * 3.3)) * (r - 0.3);
        const fx = Math.cos(a) * d, fz = Math.sin(a) * d;
        parts.push([ball(0.2, fx, 0.55, fz, 0.7), "#5aa847"]);
        parts.push([ball(0.13, fx, 0.74, fz), flowerCols[i % flowerCols.length]]);
      }
      sb.addProto(P, makeProto(parts), x, groundY(sampler, x, z) - 0.1, z);
    }

    // ---- benches (same build as the core benches: seat faces local +X, back at +0.26) ----
    const benchProto = makeProto([[boxAt(0.62, 0.14, 2.0, 0, 0.48), "#c48a55"], [boxAt(0.12, 0.52, 2.0, 0.26, 0.6), "#8a5a3a"],
      [boxAt(0.5, 0.48, 0.1, 0, 0, -0.85), "#4a4f55"], [boxAt(0.5, 0.48, 0.1, 0, 0, 0.85), "#4a4f55"]]);
    for (const [x, z, yaw] of data.benches) {
      sb.addProto(P, benchProto, x, groundY(sampler, x, z) - 0.03, z, yaw);
      tlm.addGrassObb(x, z, yaw, 0.68, 1.35);
      tlm.addSolidObb(x, z, yaw, 0.33, 1.02, 0, 0, { lowWall: true });
    }

    // ---- lake baths: diving platforms + changing cabins (rafts are instanced and bob) ----
    const diveProto = makeProto([
      ...[-0.9, 0.9].flatMap((px) => [-0.9, 0.9].map((pz) => [boxAt(0.18, 6.3, 0.18, px, -3.0, pz), "#8a6a4a"] as [THREE.BufferGeometry, string])),
      [boxAt(2.2, 0.18, 2.2, 0, 1.0), "#c89058"],
      [boxAt(2.2, 0.16, 2.2, 0, 3.1), "#c89058"],
      [boxAt(0.6, 0.1, 3.2, 0, 3.15, 2.4), "#f4f1e8"],
      [boxAt(0.08, 0.9, 2.2, -1.06, 3.26), "#e8473f"],
      [boxAt(0.08, 0.9, 2.2, 1.06, 3.26), "#e8473f"],
      [boxAt(2.2, 0.9, 0.08, 0, 3.26, -1.06), "#e8473f"],
      [boxAt(0.5, 3.0, 0.06, 0, 0.0, -1.12), "#d8d8d8"],
    ]);
    for (const [x, z, yaw] of data.divers) {
      sb.addProto(P, diveProto, x, WATER_Y, z, yaw);
      tlm.addSolidObb(x, z, yaw, 1.15, 1.15, 0, 0, { waterSolid: true });
    }
    const cabinCols = ["#f28c8c", "#8cc8f2", "#f2d98c", "#9be0a6"];
    const cabinProto = makeProto([[boxAt(1.4, 2.2, 1.4), "#ffffff"], [boxAt(1.55, 0.14, 1.55, 0, 2.2), "#f7f4ec"], [boxAt(0.7, 1.7, 0.05, 0, 0.1, 0.71), "#7a5a3c"]]);
    for (const [x, z, yaw, n] of data.cabins) {
      const sx = Math.cos(yaw), sz = -Math.sin(yaw);
      for (let i = 0; i < n; i++) {
        const o = (i - (n - 1) / 2) * 3.0;
        const cx = x + sx * o, cz = z + sz * o;
        sb.addProto(P, cabinProto, cx, groundY(sampler, cx, cz) - 0.15, cz, yaw, 1, cabinCols[i % cabinCols.length]);
        tlm.addGrassObb(cx, cz, yaw, 1.18, 1.18);
        tlm.addSolidObb(cx, cz, yaw, 0.75, 0.75);
      }
    }

    for (const [x, z, yaw] of data.rafts) {
      tlm.addSolidObb(x, z, yaw, 1.72, 1.72, 0, 0, { waterSolid: true });
    }
    tlm.notifyGroundChanged();

    sectors = sb.build("tlmAreas", {
      props: { mat: propMaterial(), castShadow: true, viewDist: 650 },
      decal: { mat: decalMaterial(), viewDist: 650 },
      hedge: { mat: Object.assign(propMaterial(), { side: THREE.DoubleSide }), castShadow: true, viewDist: 650 },
    });
    sectors.update();

    // Rafts: one instanced mesh, gently bobbing
    rafts = data.rafts;
    if (rafts.length) {
      const raftProto = makeProto([
        [boxAt(3.4, 0.22, 3.4, 0, 0.18), "#c89058"],
        ...[-1.3, 1.3].flatMap((px) => [-1.3, 1.3].map((pz) => [cyl(0.32, 0.32, 0.4, 8, px, -0.12, pz), "#f4f1e8"] as [THREE.BufferGeometry, string])),
        [boxAt(0.5, 0.9, 0.06, 0, -0.5, 1.72), "#d8d8d8"],
      ]);
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(raftProto.pos, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(raftProto.nrm, 3));
      g.setAttribute("color", new THREE.BufferAttribute(raftProto.col, 3));
      raftMesh = new THREE.InstancedMesh(g, propMaterial(), rafts.length);
      raftMesh.name = "tlmAreas:rafts";
      raftMesh.receiveShadow = true;
      layer.update?.(0, 0);
      raftMesh.computeBoundingSphere();
      sectors.group.add(raftMesh);
    }
    console.info(`[tlmAreas] ${data.fruitTrees.length} fruit trees, ${data.vineRows.length} vine rows, ${data.graves.length} graves, ` +
      `${data.beds.length} beds, ${data.sheds.length} sheds, ${data.flowerBeds.length} flower beds, ${data.benches.length} benches, ` +
      `${data.rafts.length} rafts, ${data.divers.length} diving platforms, ${data.cabins.length} cabin rows; ${sectors.meshCount} cell meshes`);
    return sectors.group;
  },
  update(elapsed) {
    sectors?.update();
    if (raftMesh) {
      rafts.forEach(([x, z, yaw], i) => {
        dummy.position.set(x, WATER_Y + Math.sin(elapsed * 1.3 + i * 2.1) * 0.05, z);
        dummy.rotation.set(Math.sin(elapsed * 0.9 + i) * 0.025, yaw, Math.cos(elapsed * 1.1 + i) * 0.025);
        dummy.updateMatrix();
        raftMesh!.setMatrixAt(i, dummy.matrix);
      });
      raftMesh.instanceMatrix.needsUpdate = true;
    }
  },
};

export default layer;
