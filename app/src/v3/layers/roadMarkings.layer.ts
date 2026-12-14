/**
 * Road paint, as flat strips draped on the drawn terrain: dashed centre lines on the wider
 * swissTLM3D roads and yellow zebra crossings. Both are placed offline by
 * `data_pipeline/tlm_layers/bake_ground_detail.py`; a crossing arrives as centre, traffic
 * direction and kerb-to-kerb length, so its bars always fill the road it lies on.
 */
import * as THREE from "three";
import type { WorldLayer } from "./index";
import { dataUrl } from "../../maps";

const HALF_WIDTH = 0.08;
const LIFT = 0.05;
const STEPS = 3;
// Swiss zebra: 0.5 m bars and gaps, 4 m deep.
const BAR = 0.5;
const BAR_PITCH = 1.0;
const ZEBRA_DEPTH = 4.0;
const ZEBRA_STEPS = 2;

const layer: WorldLayer = {
  name: "road-markings",
  async install({ manifest, sampler }) {
    const res = await fetch(dataUrl("tlm/roadmarks.json"));
    if (!res.ok) return;
    const { dashes, crossings = [] } = (await res.json()) as {
      dashes: [number, number, number, number][];
      crossings?: [number, number, number, number][];
    };
    const size = manifest.meta.chunkSize;
    const cells = new Map<string, number[]>();
    const zebraCells = new Map<string, number[]>();
    const cellOf = (map: Map<string, number[]>, x: number, z: number): number[] => {
      const key = `${Math.floor(x / size)}_${Math.floor(z / size)}`;
      let pos = map.get(key);
      if (!pos) map.set(key, (pos = []));
      return pos;
    };
    const ground = (x: number, z: number): [number, number, number] => [
      x,
      sampler.sampleRenderedMesh(x, z, size) + LIFT,
      z,
    ];

    for (const [cx, cz, yaw, w] of crossings) {
      // t: along the traffic, n: across the road.
      const tx = Math.sin(yaw);
      const tz = Math.cos(yaw);
      const nx = tz;
      const nz = -tx;
      const count = Math.max(1, Math.floor((w + (BAR_PITCH - BAR)) / BAR_PITCH));
      const pos = cellOf(zebraCells, cx, cz);
      for (let i = 0; i < count; i++) {
        const u = (i - (count - 1) / 2) * BAR_PITCH;
        const at = (v: number, side: number) =>
          ground(cx + nx * (u + side * BAR * 0.5) + tx * v, cz + nz * (u + side * BAR * 0.5) + tz * v);
        for (let s = 0; s < ZEBRA_STEPS; s++) {
          const v0 = (s / ZEBRA_STEPS - 0.5) * ZEBRA_DEPTH;
          const v1 = ((s + 1) / ZEBRA_STEPS - 0.5) * ZEBRA_DEPTH;
          const a = at(v0, 1);
          const b = at(v0, -1);
          const c = at(v1, -1);
          const d = at(v1, 1);
          pos.push(...a, ...d, ...c, ...a, ...c, ...b);
        }
      }
    }

    for (const [x1, z1, x2, z2] of dashes) {
      const mx = (x1 + x2) / 2;
      const mz = (z1 + z2) / 2;
      if (crossings.some((c) => Math.hypot(c[0] - mx, c[1] - mz) < Math.max(5, c[3] / 2 + 2))) continue;
      const len = Math.hypot(x2 - x1, z2 - z1) || 1;
      const nx = (-(z2 - z1) / len) * HALF_WIDTH;
      const nz = ((x2 - x1) / len) * HALF_WIDTH;
      const pos = cellOf(cells, mx, mz);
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

    const paint = (color: string) =>
      new THREE.MeshStandardMaterial({
        color,
        roughness: 0.6,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
    const group = new THREE.Group();
    const addCells = (map: Map<string, number[]>, material: THREE.Material, name: string) => {
      for (const [key, pos] of map) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        const normals = new Float32Array(pos.length);
        for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
        geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, material);
        mesh.name = `${name}:${key}`;
        mesh.receiveShadow = true;
        group.add(mesh);
      }
    };
    addCells(cells, paint("#f4f1e6"), "road-markings");
    addCells(zebraCells, paint("#f6c71a"), "crosswalks");
    return group;
  },
};

export default layer;
