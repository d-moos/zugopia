import * as THREE from "three";
import type { WorldLayer } from "./index";
import { dataUrl } from "../../maps";

/**
 * swissTLM3D 'Hafensteg' harbour jetties that the AV 'Landungssteg' piers (av_structures.bin) do not
 * already cover (asset: /data/v4/tlm/hafenstege.json, written by
 * data_pipeline/tlm_layers/build_tlm_hafenstege.py, which also records the overlap per line).
 *
 * Drawn like the AV piers in worldProps.ts: a timber deck from y 0.22 to 0.94 (lifted where the
 * line starts on the shore) on dark wooden piles every ~3.5 m over the water.
 * Draw calls: 1 merged deck + 1 instanced pile mesh.
 */

interface JettyData {
  width: number;
  jetties: { pts: [number, number][] }[];
}

const DECK_TOP = 0.94;
const DECK_BOT = 0.22;
const STEP = 2.0;
const PILE_SPACING = 3.5;

const layer: WorldLayer = {
  name: "tlm-hafenstege",
  async install({ sampler, chunkManager }) {
    const res = await fetch(dataUrl("tlm/hafenstege.json"));
    if (!res.ok) return;
    const data = (await res.json()) as JettyData;
    if (!data.jetties.length) return;
    const hw = (data.width || 2.2) * 0.5;
    for (const j of data.jetties) {
      chunkManager.tlm.addGrassPolyline(j.pts, hw + 0.38);
    }
    chunkManager.tlm.notifyGroundChanged();

    const pos: number[] = [];
    const nrm: number[] = [];
    const piles: THREE.Vector3[] = [];
    const push = (a: number[], b: number[], c: number[], n: number[]) => {
      pos.push(...a, ...b, ...c);
      for (let i = 0; i < 3; i++) nrm.push(...n);
    };
    const quad = (a: number[], b: number[], c: number[], d: number[]) => {
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const l = Math.hypot(n[0], n[1], n[2]) || 1;
      const nn = [n[0] / l, n[1] / l, n[2] / l];
      push(a, b, c, nn);
      push(a, c, d, nn);
    };

    for (const j of data.jetties) {
      // Densify the centre line so the deck can follow the shore where it starts on land.
      const pts: { x: number; z: number }[] = [];
      for (let i = 0; i < j.pts.length - 1; i++) {
        const [x0, z0] = j.pts[i];
        const [x1, z1] = j.pts[i + 1];
        const k = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / STEP));
        for (let s = 0; s < k; s++) pts.push({ x: x0 + ((x1 - x0) * s) / k, z: z0 + ((z1 - z0) * s) / k });
      }
      const last = j.pts[j.pts.length - 1];
      pts.push({ x: last[0], z: last[1] });
      if (pts.length < 2) continue;

      const top = pts.map((p) => Math.max(DECK_TOP, sampler.sample(p.x, p.z) + 0.3));
      const sides = pts.map((p, i) => {
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(pts.length - 1, i + 1)];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const l = Math.hypot(dx, dz) || 1;
        return { nx: -dz / l, nz: dx / l };
      });
      const L = (i: number, y: number) => [pts[i].x + sides[i].nx * hw, y, pts[i].z + sides[i].nz * hw];
      const R = (i: number, y: number) => [pts[i].x - sides[i].nx * hw, y, pts[i].z - sides[i].nz * hw];

      let run = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const t0 = top[i];
        const t1 = top[i + 1];
        const b0 = t0 - (DECK_TOP - DECK_BOT);
        const b1 = t1 - (DECK_TOP - DECK_BOT);
        // top, left side, right side (DoubleSide material, so winding only drives the normal)
        const tq = [R(i, t0), R(i + 1, t1), L(i + 1, t1), L(i, t0)];
        quad(tq[0], tq[1], tq[2], tq[3]);
        quad(L(i, t0), L(i + 1, t1), L(i + 1, b1), L(i, b0));
        quad(R(i, b0), R(i + 1, b1), R(i + 1, t1), R(i, t0));

        const seg = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
        run += seg;
        if (run >= PILE_SPACING || i === 0) {
          if (i !== 0) run = 0;
          if (sampler.sample(pts[i].x, pts[i].z) < 0.6) {
            for (const sgn of [-1, 1]) {
              piles.push(
                new THREE.Vector3(pts[i].x + sides[i].nx * hw * 0.85 * sgn, t0, pts[i].z + sides[i].nz * hw * 0.85 * sgn)
              );
            }
          }
        }
      }
      // end cap
      const e = pts.length - 1;
      quad(L(e, top[e]), R(e, top[e]), R(e, top[e] - 0.72), L(e, top[e] - 0.72));
    }

    // Make every deck-top normal point up (the top quads are the only ones with |ny| > 0.5).
    for (let i = 0; i < nrm.length; i += 3) if (Math.abs(nrm[i + 1]) > 0.5) nrm[i + 1] = Math.abs(nrm[i + 1]);

    const group = new THREE.Group();
    group.name = "layer:tlm-hafenstege";
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
    geo.computeBoundingSphere();
    const deckMat = new THREE.MeshStandardMaterial({ color: "#c89058", roughness: 0.64, side: THREE.DoubleSide });
    const deck = new THREE.Mesh(geo, deckMat);
    deck.castShadow = true;
    deck.receiveShadow = true;
    group.add(deck);

    if (piles.length) {
      const pileGeo = new THREE.CylinderGeometry(0.16, 0.2, 2.6, 7);
      pileGeo.translate(0, -1.0, 0); // top 0.3 m above the deck surface
      const pileMat = new THREE.MeshStandardMaterial({ color: "#7d5130", roughness: 0.76 });
      const inst = new THREE.InstancedMesh(pileGeo, pileMat, piles.length);
      const dummy = new THREE.Object3D();
      piles.forEach((p, i) => {
        dummy.position.copy(p);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      inst.castShadow = true;
      group.add(inst);
    }
    console.info(`[tlm-hafenstege] ${data.jetties.length} jetties not covered by AV piers, ${piles.length} piles`);
    return group;
  },
};

export default layer;
