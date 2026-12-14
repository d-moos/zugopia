/**
 * Dashed centre lines on the wider swissTLM3D roads, as flat strips draped on the drawn terrain.
 * Segments are chosen offline by `data_pipeline/tlm_layers/bake_ground_detail.py`.
 */
import * as THREE from "three";
import type { WorldLayer } from "./index";

const HALF_WIDTH = 0.08;
const LIFT = 0.05;
const STEPS = 3;

const layer: WorldLayer = {
  name: "road-markings",
  async install({ manifest, sampler }) {
    const res = await fetch("/data/v4/tlm/roadmarks.json");
    if (!res.ok) return;
    const { dashes } = (await res.json()) as { dashes: [number, number, number, number][] };
    const size = manifest.meta.chunkSize;
    const crossings = manifest.props.crosswalks ?? [];
    const cells = new Map<string, number[]>();

    for (const [x1, z1, x2, z2] of dashes) {
      const mx = (x1 + x2) / 2;
      const mz = (z1 + z2) / 2;
      if (crossings.some((c) => Math.abs(c.x - mx) < 5 && Math.abs(c.z - mz) < 5)) continue;
      const len = Math.hypot(x2 - x1, z2 - z1) || 1;
      const nx = (-(z2 - z1) / len) * HALF_WIDTH;
      const nz = ((x2 - x1) / len) * HALF_WIDTH;
      const key = `${Math.floor(mx / size)}_${Math.floor(mz / size)}`;
      let pos = cells.get(key);
      if (!pos) cells.set(key, (pos = []));
      const at = (t: number, side: number): [number, number, number] => {
        const x = x1 + (x2 - x1) * t + nx * side;
        const z = z1 + (z2 - z1) * t + nz * side;
        return [x, sampler.sampleRenderedMesh(x, z, size) + LIFT, z];
      };
      for (let s = 0; s < STEPS; s++) {
        const a = at(s / STEPS, 1);
        const b = at(s / STEPS, -1);
        const c = at((s + 1) / STEPS, -1);
        const d = at((s + 1) / STEPS, 1);
        pos.push(...a, ...d, ...c, ...a, ...c, ...b);
      }
    }

    const material = new THREE.MeshStandardMaterial({
      color: "#f4f1e6",
      roughness: 0.6,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const group = new THREE.Group();
    for (const [key, pos] of cells) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      const normals = new Float32Array(pos.length);
      for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
      geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, material);
      mesh.name = `road-markings:${key}`;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  },
};

export default layer;
