/**
 * Garden hedges and bushes (habitat map), placed offline by data_pipeline/tlm_layers/bake_hedges.py.
 *
 * About 57,000 on the Zug map, so nothing is built up front: the file stays packed (8 bytes a bush) and
 * a 500 m cell becomes one instanced mesh only while the player is near it, one cell per frame at most.
 * Far bushes are a pixel or two high and are not drawn. Visual only: the player walks through them.
 */
import * as THREE from "three";
import type { WorldLayer } from "./index";
import type { GlobalTerrainSampler } from "../types";
import { createBushGeometry } from "../foliage";
import { hudLive } from "../../ui/hud/hudBridge";
import { dataUrl } from "../../maps";
import { groundY, hash01, tlmLayerDisabled } from "./tlmShared";

const CELL = 500;
/** Distances from the player to the nearest point of a cell (m). */
const VIEW = 260;
const DROP = 600;
const SHADOW = 60;

const GREENS = ["#4f9f45", "#5fb04a", "#458f45", "#74bd50", "#3d8348", "#86c456"].map((c) => new THREE.Color(c));
/** Now and then one in flower or with red leaves. */
const ACCENTS = ["#f3a9c4", "#fbe3ec", "#c9a2e0", "#a8546a", "#f4dd6b"].map((c) => new THREE.Color(c));

interface Cell {
  x0: number;
  z0: number;
  offset: number;
  count: number;
  mesh: THREE.InstancedMesh | null;
}

const group = new THREE.Group();
let cells: Cell[] = [];
let data: DataView | null = null;
let terrain: GlobalTerrainSampler | null = null;
let geometry: THREE.BufferGeometry;
let material: THREE.MeshStandardMaterial;
let pending = false;
let lastX = Number.NaN;
let lastZ = Number.NaN;

function buildCell(c: Cell): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, c.count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const color = new THREE.Color();
  for (let i = 0; i < c.count; i++) {
    const o = c.offset + i * 8;
    const x = c.x0 + (data!.getUint16(o, true) / 65535) * CELL;
    const z = c.z0 + (data!.getUint16(o + 2, true) / 65535) * CELL;
    const tall = data!.getUint8(o + 6) / 50;
    pos.set(x, groundY(terrain!, x, z) - 0.06 * tall, z);
    q.setFromAxisAngle(up, (data!.getUint8(o + 7) / 256) * Math.PI);
    scale.set(data!.getUint8(o + 4) / 20, tall, data!.getUint8(o + 5) / 20);
    mesh.setMatrixAt(i, m.compose(pos, q, scale));
    const h = hash01(x * 3.1 + z * 7.7);
    const list = h > 0.955 ? ACCENTS : GREENS;
    mesh.setColorAt(i, color.copy(list[Math.floor(h * 997) % list.length]).multiplyScalar(0.88 + 0.2 * hash01(z - x)));
  }
  mesh.name = "hedge";
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

const layer: WorldLayer = {
  name: "hedges",
  async install({ sampler }) {
    if (tlmLayerDisabled("hedges")) return;
    const res = await fetch(dataUrl("tlm/hedges.bin"));
    if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/html")) return; // not baked for this map
    data = new DataView(await res.arrayBuffer());
    const n = data.getUint32(0, true);
    let offset = 4 + n * 12;
    cells = [];
    for (let i = 0; i < n; i++) {
      const o = 4 + i * 12;
      const count = data.getUint32(o + 8, true);
      cells.push({ x0: data.getInt32(o, true) * CELL, z0: data.getInt32(o + 4, true) * CELL, offset, count, mesh: null });
      offset += count * 8;
    }
    terrain = sampler;
    geometry = createBushGeometry();
    material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.02 });
    pending = true;
    return group;
  },
  update() {
    if (!data) return;
    const px = hudLive.x;
    const pz = hudLive.z;
    if (!pending && Math.abs(px - lastX) < 8 && Math.abs(pz - lastZ) < 8) return;
    lastX = px;
    lastZ = pz;
    pending = false;
    let built = false;
    for (const c of cells) {
      const d = Math.hypot(Math.max(0, Math.abs(px - c.x0 - CELL / 2) - CELL / 2), Math.max(0, Math.abs(pz - c.z0 - CELL / 2) - CELL / 2));
      if (!c.mesh) {
        if (d > VIEW) continue;
        if (built) {
          pending = true; // the next cell gets the next frame
          continue;
        }
        group.add((c.mesh = buildCell(c)));
        built = true;
      } else if (d > DROP) {
        group.remove(c.mesh);
        c.mesh.dispose();
        c.mesh = null;
        continue;
      }
      c.mesh.visible = d < VIEW;
      c.mesh.castShadow = d < SHADOW;
    }
  },
};

export default layer;
