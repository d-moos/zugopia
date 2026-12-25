import * as THREE from "three";
import type { WorldLayer } from "./index";
import { dataUrl } from "../../maps";
import { PathIndex, railBedTop } from "../bridges";

/**
 * Surveyed swissTLM3D 'Perron' station platforms (asset: /data/v4/tlm/perrons.json, written by
 * data_pipeline/tlm_layers/build_tlm_perrons.py).
 *
 * Each platform is its real outline: a raised asphalt slab at the surveyed height, a concrete skirt
 * down to the runtime terrain (capped at 1.3 m so decks over the Bahnhof underpass stay open below),
 * a light coping stone and a yellow tactile safety line along every track-facing edge, and at the
 * five small stations one glass shelter with a bench and an SBB-style blue station name board.
 * Draw calls: 4 merged platform meshes + 5 instanced shelter parts + 1 per name board.
 */

interface PerronShelter {
  x: number;
  z: number;
  yaw: number;
  len: number;
  w: number;
  back: [number, number];
}
interface Perron {
  name: string;
  ring: [number, number, number][];
  t: number[];
  hall: boolean;
  shelter: PerronShelter | null;
}

const COPING_W = 0.45;
const TACTILE_IN = 0.8;
const TACTILE_W = 0.14;
const MAX_SKIRT = 1.3;
/** The slab stands at least this far (m) over a ballast bed reaching under its edge. */
const OVER_BED = 0.1;

class TriBuf {
  pos: number[] = [];
  nrm: number[] = [];
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, up = false): void {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (up && n.y < 0) [b, c] = [c, b];
    if (up) n.set(0, 1, 0);
    else n.normalize();
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < 3; i++) this.nrm.push(n.x, n.y, n.z);
  }
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, up = false): void {
    this.tri(a, b, c, up);
    this.tri(a, c, d, up);
  }
  mesh(mat: THREE.Material): THREE.Mesh | null {
    if (this.pos.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nrm, 3));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    return m;
  }
}

/**
 * Lays the quad (corners in XZ) on the slab: cut at its triangles, `lift` m above each of them. The surveyed
 * corners differ in height, so a strip that only followed its own edge would run into the slab.
 */
function layOnSlab(buf: TriBuf, quad: [number, number][], slab: THREE.Vector3[][], lift: number): void {
  const x0 = Math.min(...quad.map((q) => q[0]));
  const x1 = Math.max(...quad.map((q) => q[0]));
  const z0 = Math.min(...quad.map((q) => q[1]));
  const z1 = Math.max(...quad.map((q) => q[1]));
  for (const [a, b, c] of slab) {
    if (Math.min(a.x, b.x, c.x) > x1 || Math.max(a.x, b.x, c.x) < x0 || Math.min(a.z, b.z, c.z) > z1 || Math.max(a.z, b.z, c.z) < z0) continue;
    const det = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z);
    if (Math.abs(det) < 1e-6) continue;
    let poly = quad;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const side = (v: [number, number]) => ((q.x - p.x) * (v[1] - p.z) - (q.z - p.z) * (v[0] - p.x)) * Math.sign(det);
      const cut: [number, number][] = [];
      poly.forEach((v, i) => {
        const w = poly[(i + 1) % poly.length];
        const sv = side(v);
        const sw = side(w);
        if (sv >= 0) cut.push(v);
        if (sv >= 0 !== sw >= 0) cut.push([v[0] + ((w[0] - v[0]) * sv) / (sv - sw), v[1] + ((w[1] - v[1]) * sv) / (sv - sw)]);
      });
      poly = cut;
      if (poly.length < 3) break;
    }
    if (poly.length < 3) continue;
    const on = poly.map(([x, z]) => {
      const u = ((x - a.x) * (c.z - a.z) - (c.x - a.x) * (z - a.z)) / det;
      const v = ((b.x - a.x) * (z - a.z) - (x - a.x) * (b.z - a.z)) / det;
      return new THREE.Vector3(x, a.y + (b.y - a.y) * u + (c.y - a.y) * v + lift, z);
    });
    for (let i = 1; i + 1 < on.length; i++) buf.tri(on[0], on[i], on[i + 1], true);
  }
}

function nameBoardTexture(name: string): THREE.CanvasTexture {
  const cv = document.createElement("canvas");
  cv.width = 512;
  cv.height = 96;
  const g = cv.getContext("2d")!;
  g.fillStyle = "#1f3d7a";
  g.fillRect(0, 0, cv.width, cv.height);
  g.strokeStyle = "#ffffff";
  g.lineWidth = 5;
  g.strokeRect(6, 6, cv.width - 12, cv.height - 12);
  g.fillStyle = "#ffffff";
  g.font = "bold 54px 'Helvetica Neue', Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(name, cv.width / 2, cv.height / 2 + 2, cv.width - 40);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const layer: WorldLayer = {
  name: "tlm-perrons",
  async install({ manifest, sampler, chunkManager }) {
    const res = await fetch(dataUrl("tlm/perrons.json"));
    if (!res.ok) return;
    const data = (await res.json()) as { platforms: Perron[] };
    const group = new THREE.Group();
    group.name = "layer:tlm-perrons";

    const deck = new TriBuf();
    const skirt = new TriBuf();
    const coping = new TriBuf();
    const tactile = new TriBuf();
    const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const tracks = new PathIndex(manifest.railTracks.map((t) => t.pts));

    for (const p of data.platforms) {
      const r = p.ring;
      const n = r.length;
      if (n < 3) continue;
      // A track bed can stand higher than surveyed (it stays above the drawn ground): the slab goes with it
      for (const v of r) v[2] = Math.max(v[2], railBedTop(manifest, tracks, sampler, v[0], v[1]) + OVER_BED);
      chunkManager.tlm.addGrassPolygon(
        r.map((v) => [v[0], v[1]] as const),
        0.38
      );

      // Top slab: triangulate the real (often concave) outline in the XZ plane.
      const contour = r.map((v) => new THREE.Vector2(v[0], v[1]));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      const slab = tris.map((t) => t.map((k) => V(r[k][0], r[k][2], r[k][1])));
      for (const [a, b, c] of slab) deck.tri(a, b, c, true);

      // Ring orientation -> outward edge normal (dz, -dx) for a positive signed area.
      let area2 = 0;
      for (let i = 0; i < n; i++) {
        const a = r[i];
        const b = r[(i + 1) % n];
        area2 += a[0] * b[1] - b[0] * a[1];
      }
      const sgn = area2 >= 0 ? 1 : -1;

      const bottom = r.map((v) => {
        const g = sampler.sample(v[0], v[1]);
        return Math.min(v[2] - 0.12, Math.max(g - 0.35, v[2] - MAX_SKIRT));
      });

      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = r[i];
        const b = r[j];
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 1e-3) continue;
        const ox = (sgn * dz) / len;
        const oz = (-sgn * dx) / len;

        // Skirt (outward facing)
        const ta = V(a[0], a[2], a[1]);
        const tb = V(b[0], b[2], b[1]);
        const ba = V(a[0], bottom[i], a[1]);
        const bb = V(b[0], bottom[j], b[1]);
        const sk = new THREE.Vector3(ox, 0, oz);
        const nn = new THREE.Vector3().subVectors(tb, ta).cross(new THREE.Vector3().subVectors(ba, ta));
        if (nn.dot(sk) >= 0) skirt.quad(ta, tb, bb, ba);
        else skirt.quad(ta, ba, bb, tb);

        if (!p.t[i]) continue;
        // Inward offsets for the coping stone and the tactile line (edge-local strips).
        const ix = -ox;
        const iz = -oz;
        const strip = (buf: TriBuf, d0: number, d1: number, lift: number) =>
          layOnSlab(
            buf,
            [
              [a[0] + ix * d0, a[1] + iz * d0],
              [b[0] + ix * d0, b[1] + iz * d0],
              [b[0] + ix * d1, b[1] + iz * d1],
              [a[0] + ix * d1, a[1] + iz * d1],
            ],
            slab,
            lift
          );
        strip(coping, 0, COPING_W, 0.025);
        strip(tactile, TACTILE_IN, TACTILE_IN + TACTILE_W, 0.035);
      }
    }

    sampler.addFooting(deck.pos); // one stands on the platforms

    const deckMat = new THREE.MeshStandardMaterial({ color: "#b9b4ab", roughness: 0.86 });
    const skirtMat = new THREE.MeshStandardMaterial({ color: "#d8d1c3", roughness: 0.8 });
    const copingMat = new THREE.MeshStandardMaterial({ color: "#eeebe3", roughness: 0.7 });
    const tactileMat = new THREE.MeshStandardMaterial({ color: "#f5c738", roughness: 0.5 });
    for (const [buf, mat] of [
      [deck, deckMat],
      [skirt, skirtMat],
      [coping, copingMat],
      [tactile, tactileMat],
    ] as [TriBuf, THREE.Material][]) {
      const m = buf.mesh(mat);
      if (m) group.add(m);
    }

    // --- Shelters: glass-backed steel canopies with a bench and a station name board ---
    const shelters = data.platforms.filter((p) => p.shelter);
    if (shelters.length > 0) {
      const steelMat = new THREE.MeshStandardMaterial({ color: "#46525e", roughness: 0.42, metalness: 0.45 });
      const roofMat = new THREE.MeshStandardMaterial({ color: "#eef2f6", roughness: 0.38 });
      const glassMat = new THREE.MeshStandardMaterial({
        color: "#bce6fa",
        roughness: 0.15,
        metalness: 0.12,
        transparent: true,
        opacity: 0.5,
      });
      const benchMat = new THREE.MeshStandardMaterial({ color: "#c48d59", roughness: 0.66 });
      const unitBox = new THREE.BoxGeometry(1, 1, 1);
      const unitPost = new THREE.CylinderGeometry(0.07, 0.08, 1, 8);
      const roofI = new THREE.InstancedMesh(unitBox, roofMat, shelters.length);
      const glassI = new THREE.InstancedMesh(unitBox, glassMat, shelters.length);
      const benchI = new THREE.InstancedMesh(unitBox, benchMat, shelters.length);
      const postI = new THREE.InstancedMesh(unitPost, steelMat, shelters.length * 6);
      roofI.castShadow = true;
      postI.castShadow = true;

      const dummy = new THREE.Object3D();
      const local = new THREE.Object3D();
      group.add(local);
      let pi = 0;
      const put = (inst: THREE.InstancedMesh, idx: number, lx: number, ly: number, lz: number, sx: number, sy: number, sz: number) => {
        dummy.position.set(lx, ly, lz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(sx, sy, sz);
        dummy.updateMatrix();
        dummy.matrix.premultiply(local.matrix);
        inst.setMatrixAt(idx, dummy.matrix);
      };

      shelters.forEach((p, si) => {
        const s = p.shelter!;
        // Height of the slab under the shelter: nearest surveyed ring vertex.
        let y = p.ring[0][2];
        let best = Infinity;
        for (const v of p.ring) {
          const d = (v[0] - s.x) ** 2 + (v[1] - s.z) ** 2;
          if (d < best) {
            best = d;
            y = v[2];
          }
        }
        local.position.set(s.x, y, s.z);
        local.rotation.set(0, s.yaw, 0);
        local.updateMatrix();
        // Local +X is (cos yaw, -sin yaw) in world; the back wall goes on the side away from the track.
        const side = Math.cos(s.yaw) * s.back[0] - Math.sin(s.yaw) * s.back[1] >= 0 ? 1 : -1;
        const hw = s.w * 0.5;
        const H = 2.75;

        put(roofI, si, side * 0.15, H + 0.09, 0, s.w + 0.6, 0.16, s.len + 0.6);
        put(glassI, si, side * (hw - 0.12), 0.25 + 1.1, 0, 0.05, 2.2, s.len - 0.5);
        put(benchI, si, side * (hw - 0.55), 0.24, 0, 0.42, 0.06, Math.min(3.2, s.len * 0.45));
        for (const lz of [-(s.len * 0.5 - 0.3), s.len * 0.5 - 0.3]) {
          put(postI, pi++, side * (hw - 0.12), H * 0.5, lz, 1, H, 1);
          put(postI, pi++, -side * (hw - 0.25), H * 0.5, lz, 1, H, 1);
        }
        // Name board on two posts beyond the shelter end, parallel to the track.
        const bz = s.len * 0.5 + 2.2;
        put(postI, pi++, 0, 1.4, bz - 1.5, 1, 2.8, 1);
        put(postI, pi++, 0, 1.4, bz + 1.5, 1, 2.8, 1);

        if (p.name) {
          const tex = nameBoardTexture(p.name);
          const face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 });
          const edge = new THREE.MeshStandardMaterial({ color: "#1f3d7a", roughness: 0.5 });
          // BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z
          const board = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.62, 3.3), [face, face, edge, edge, edge, edge]);
          board.position.set(0, 2.45, bz);
          board.castShadow = true;
          const holder = new THREE.Group();
          holder.position.copy(local.position);
          holder.rotation.copy(local.rotation);
          holder.add(board);
          group.add(holder);
        }
      });
      group.remove(local);
      for (const inst of [roofI, glassI, benchI, postI]) {
        inst.count = inst === postI ? pi : shelters.length;
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        group.add(inst);
      }
    }

    chunkManager.tlm.notifyGroundChanged();
    console.info(
      `[tlm-perrons] ${data.platforms.length} surveyed platforms, ${shelters.length} shelters`
    );
    return group;
  },
};

export default layer;
