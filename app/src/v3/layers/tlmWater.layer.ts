/**
 * swissTLM3D small water surfaces: `Wasserbecken` (TLM_STAUBAUTE, mostly garden pools) as raised
 * basins with a stone coping, and the small ponds of TLM_STEHENDES_GEWAESSER (Lake Zug excluded).
 * Asset: /data/v4/tlm/water.json from data_pipeline/tlm_layers/tlm_water.py.
 */
import * as THREE from "three";
import type { WorldLayer } from "./index";
import {
  SectorBuilder, SectorGroup, cutToMesh, groundY, loadTlmJson, makeWaterMaterial, pointInRing, propMaterial, rippleWater, shapeTris, splitAtMesh, tlmLayerDisabled, upTri,
} from "./tlmShared";

interface WaterJson {
  basins: { ring: [number, number][]; area: number }[];
  ponds: { ring: [number, number][]; holes?: [number, number][][]; y: number; area: number }[];
}

/** Pond water stands this far (m) over the ground under it. */
const POND_LIFT = 0.1;

let sectors: SectorGroup | null = null;
let waterMat: THREE.MeshStandardMaterial | null = null;

const layer: WorldLayer = {
  name: "tlmWater",
  async install({ sampler, chunkManager }) {
    if (tlmLayerDisabled("water")) return;
    const data = await loadTlmJson<WaterJson>("water.json");
    if (!data) return;
    const tlm = chunkManager.tlm;
    const sb = new SectorBuilder();
    const poolCol = new THREE.Color("#46c9e8");
    const pondCol = new THREE.Color("#3f9fa8");
    const coping = new THREE.Color("#ece5d6");
    const skirt = new THREE.Color("#cfc6b4");

    const addSurface = (ring: [number, number][], y: number, col: THREE.Color) => {
      for (const [a, b, c] of shapeTris(ring)) {
        const A = [ring[a][0], y, ring[a][1]], B = [ring[b][0], y, ring[b][1]], Cc = [ring[c][0], y, ring[c][1]];
        upTri(sb, "water", A, B, Cc, col);
      }
    };

    for (const { ring } of data.basins) {
      tlm.addGrassPolygon(ring, 0.78);
      tlm.addSolidPolygon(ring, 0.35);
      // outward offset ring (0.35 m coping) — ring is CCW in (x, z) as written by the pipeline
      const n = ring.length;
      const out: [number, number][] = [];
      for (let i = 0; i < n; i++) {
        const p = ring[(i + n - 1) % n], c = ring[i], q = ring[(i + 1) % n];
        const e1 = [c[0] - p[0], c[1] - p[1]], e2 = [q[0] - c[0], q[1] - c[1]];
        const l1 = Math.hypot(e1[0], e1[1]) || 1, l2 = Math.hypot(e2[0], e2[1]) || 1;
        // for a CCW ring in (x, z) the outward normal of edge (dx, dz) is (dz, -dx)
        const n1 = [e1[1] / l1, -e1[0] / l1], n2 = [e2[1] / l2, -e2[0] / l2];
        let mx = n1[0] + n2[0], mz = n1[1] + n2[1];
        const ml = Math.hypot(mx, mz) || 1;
        mx /= ml; mz /= ml;
        const k = 0.35 / Math.max(0.35, mx * n1[0] + mz * n1[1]);
        out.push([c[0] + mx * k, c[1] + mz * k]);
      }
      // level: highest drawn ground under the basin + coping so it never sinks into the slope
      let top = -Infinity, bottom = Infinity;
      for (const [x, z] of [...ring, ...out]) {
        const g = groundY(sampler, x, z);
        top = Math.max(top, g);
        bottom = Math.min(bottom, g);
      }
      const cxz = ring.reduce((s, [x, z]) => [s[0] + x / n, s[1] + z / n], [0, 0]);
      top = Math.max(top, groundY(sampler, cxz[0], cxz[1]));
      const rimY = top + 0.22;
      const waterY = rimY - 0.08;
      addSurface(ring, waterY, poolCol);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ia = [ring[i][0], rimY, ring[i][1]], ib = [ring[j][0], rimY, ring[j][1]];
        const oa = [out[i][0], rimY, out[i][1]], ob = [out[j][0], rimY, out[j][1]];
        sb.addQuad("props", ia, oa, ob, ib, coping);
        // outer skirt down into the ground
        const oaL = [out[i][0], bottom - 0.3, out[i][1]], obL = [out[j][0], bottom - 0.3, out[j][1]];
        sb.addQuad("props", oa, oaL, obL, ob, skirt);
        // inner lip
        const iaL = [ring[i][0], waterY - 0.05, ring[i][1]], ibL = [ring[j][0], waterY - 0.05, ring[j][1]];
        sb.addQuad("props", ib, ibL, iaL, ia, skirt);
      }
    }

    const bank = new THREE.Color("#7aa35a");
    for (const { ring, holes = [], y } of data.ponds) {
      tlm.addGrassPolygon(ring, 0.48);
      tlm.addSolidPolygon(ring, 0);
      // The drawn 8 m ground mesh cuts across the shores of a pond. The water lies level at the height most
      // of the drawn ground inside the outline stays under, and follows the ground where that rises above:
      // so the shore is the surveyed outline all round, and no ground ever sticks out of the water.
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of ring) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      const hs: number[] = [];
      for (let x = minX + 1; x < maxX; x += 2) {
        for (let z = minZ + 1; z < maxZ; z += 2) {
          if (pointInRing(ring, x, z) && !holes.some((h) => pointInRing(h, x, z))) hs.push(groundY(sampler, x, z));
        }
      }
      hs.sort((a, b) => a - b);
      const level = (hs.length ? hs[Math.floor(hs.length * 0.7)] : y) + POND_LIFT;
      const at = ([x, z]: [number, number]) => [x, Math.max(level, groundY(sampler, x, z) + POND_LIFT), z];
      const pts = [ring, ...holes].flat();
      for (const [a, b, c] of shapeTris(ring, holes)) {
        for (const part of cutToMesh([pts[a], pts[b], pts[c]])) {
          const area = THREE.ShapeUtils.area(part.map(([x, z]) => new THREE.Vector2(x, z)));
          if (Math.abs(area) < 1e-4) continue;
          const p = part.map(at);
          if (area > 0) p.reverse(); // face up
          // Lit as level water, also where it follows the ground
          for (let i = 2; i < p.length; i++) sb.addTri("water", p[0], p[i - 1], p[i], pondCol, [0, 1, 0]);
        }
      }
      // low grassy bank from the water edge down into the ground, so an edge above the shore never floats
      for (const shore of [ring, ...holes]) {
        for (let i = 0; i < shore.length; i++) {
          const p = splitAtMesh(shore[i], shore[(i + 1) % shore.length]).map(at);
          const foot = p.map(([x, h, z]) => [x, Math.min(groundY(sampler, x, z), h) - 0.3, z]);
          for (let k = 1; k < p.length; k++) sb.addQuad("props", p[k - 1], foot[k - 1], foot[k], p[k], bank);
        }
      }
    }

    tlm.notifyGroundChanged();
    waterMat = makeWaterMaterial();
    sectors = sb.build("tlmWater", {
      water: { mat: waterMat, viewDist: 650 },
      // rim quads are wound either way: draw both sides (three flips the normal for back faces)
      props: { mat: Object.assign(propMaterial(), { side: THREE.DoubleSide }), viewDist: 650 },
    });
    sectors.update();
    console.info(`[tlmWater] ${data.basins.length} basins, ${data.ponds.length} ponds; ${sectors.meshCount} cell meshes`);
    return sectors.group;
  },
  update(elapsed) {
    sectors?.update();
    if (waterMat) rippleWater(waterMat, elapsed);
  },
};

export default layer;
