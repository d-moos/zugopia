/**
 * swissTLM3D small water surfaces: `Wasserbecken` (TLM_STAUBAUTE, mostly garden pools) as raised
 * basins with a stone coping, and the small ponds of TLM_STEHENDES_GEWAESSER (Lake Zug excluded).
 * Asset: /data/v4/tlm/water.json from data_pipeline/tlm_layers/tlm_water.py.
 */
import * as THREE from "three";
import type { WorldLayer } from "./index";
import { SectorBuilder, SectorGroup, groundY, loadTlmJson, propMaterial, tlmLayerDisabled, upTri } from "./tlmShared";

interface WaterJson {
  basins: { ring: [number, number][]; area: number }[];
  ponds: { ring: [number, number][]; y: number; area: number }[];
}

let sectors: SectorGroup | null = null;
let waterMat: THREE.MeshStandardMaterial | null = null;

function makeWaterMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.12, metalness: 0.05 });
  // gentle animated sparkle so the small pools read as water, not paint
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = { value: 0 };
    m.userData.shader = shader;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vTlmW;")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvTlmW = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;\nvarying vec3 vTlmW;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float rip = sin(vTlmW.x * 1.7 + uTime * 1.6) * sin(vTlmW.z * 1.9 - uTime * 1.3);
        diffuseColor.rgb *= 0.94 + 0.1 * rip;
        diffuseColor.rgb += vec3(0.08) * smoothstep(0.82, 0.98, rip);`,
      );
  };
  return m;
}

function pointInRing(ring: [number, number][], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function shapeTris(ring: [number, number][]): number[][] {
  const contour = ring.map(([x, z]) => new THREE.Vector2(x, z));
  return THREE.ShapeUtils.triangulateShape(contour, []);
}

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
    for (const { ring, y } of data.ponds) {
      tlm.addGrassPolygon(ring, 0.48);
      tlm.addSolidPolygon(ring, 0);
      // The pond bed in the 4 m DEM is flat at about the surveyed level, but the drawn 8 m terrain mesh
      // bulges above it, so lift the water to the 85th percentile of the drawn ground inside the outline.
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of ring) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      const hs: number[] = [];
      for (let x = minX + 1; x < maxX; x += 2) {
        for (let z = minZ + 1; z < maxZ; z += 2) {
          if (pointInRing(ring, x, z)) hs.push(groundY(sampler, x, z));
        }
      }
      hs.sort((a, b) => a - b);
      const p85 = hs.length ? hs[Math.floor(hs.length * 0.85)] : y;
      const level = Math.max(y, p85) + 0.1;
      addSurface(ring, level, pondCol);
      // low grassy bank from the water edge down into the ground, so an edge above the shore never floats
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const a = ring[i], b = ring[(i + 1) % n];
        const ga = groundY(sampler, a[0], a[1]) - 0.3, gb = groundY(sampler, b[0], b[1]) - 0.3;
        sb.addQuad("props", [a[0], level, a[1]], [a[0], Math.min(ga, level - 0.3), a[1]], [b[0], Math.min(gb, level - 0.3), b[1]], [b[0], level, b[1]], bank);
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
    const sh = waterMat?.userData.shader as { uniforms: { uTime: { value: number } } } | undefined;
    if (sh) sh.uniforms.uTime.value = elapsed;
  },
};

export default layer;
