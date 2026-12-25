import * as THREE from "three";
import { GlobalTerrainSampler, type WorldManifest } from "./types";
import { MAP, type MapOrbit } from "../maps";
import { createPBRFlagstones } from "../pbrTextures";
import { quayRuns, type QuaySection } from "./quay";
import { whenSurveyed } from "./surveyed";

export interface HeroZoneSystem {
  group: THREE.Group;
  update: (dt: number, elapsed: number, playerX: number, playerZ: number) => void;
}

/**
 * Dense Link's Awakening / Pokopia Hero Zug Waterfront & Living World Details:
 * - Crisp 3D beveled stone lakeside quay seawall + bollards + glowing vintage streetlamps (catches Bloom!)
 * - Drifting cozy chimney smoke puffs rising over Zug Altstadt
 * - Gliding white seagulls with flapping wings circling over Lake Zug & Zytturm
 * - Paddling white swans swimming gently near the Seepromenade piers
 * - Floating sunlit spring petals / fireflies drifting gently around the player
 */
/**
 * Where the living details go. A map with hand-placed `ambience` (regions.json) uses that; any other
 * map gets them from its own data: birds circle over its landmarks, swans paddle on the open water
 * next to its ship landings, chimney smoke rises over its town landmarks, and it has no quay wall.
 */
function ambienceFor(sampler: GlobalTerrainSampler, manifest: WorldManifest) {
  if (MAP.ambience) {
    return { quay: MAP.ambience.quay, smoke: MAP.ambience.smoke ?? [], birds: MAP.ambience.birds ?? [], swans: MAP.ambience.swans ?? [] };
  }
  const birds: MapOrbit[] = MAP.landmarks.map((l, i) => ({
    cx: l.x,
    cz: l.z,
    r: 80 + ((i * 37) % 40),
    alt: sampler.standY(l.x, l.z, 0) + (l.kind === "castle" || l.kind === "mountain" ? 62 : 46),
    speed: (i % 2 ? -1 : 1) * (0.24 + ((i * 13) % 10) * 0.01),
  }));
  const swans: MapOrbit[] = [];
  manifest.transitStops
    .filter((s) => s.mode === "ship")
    .forEach((s, i) => {
      // Open water nearest to the landing: first ring around it with lake under the whole swim circle
      for (const d of [22, 34, 48]) {
        let placed = false;
        for (let k = 0; k < 12 && !placed; k++) {
          const cx = s.x + Math.cos((k * Math.PI) / 6) * d;
          const cz = s.z + Math.sin((k * Math.PI) / 6) * d;
          const wet = [0, 1, 2, 3].every((q) => sampler.isLakeAt(cx + Math.cos(q * 1.57) * 15, cz + Math.sin(q * 1.57) * 15, 0.05));
          if (wet && sampler.isLakeAt(cx, cz, 0.05)) {
            swans.push({ cx, cz, r: 13 + (i % 3) * 2, speed: i % 2 ? -0.19 : 0.21 });
            placed = true;
          }
        }
        if (placed) break;
      }
    });
  const smoke: [number, number, number][] = MAP.landmarks
    .filter((l) => l.kind === "town")
    .flatMap((l, i) => [
      [l.x + 22 + i * 3, 15, l.z - 18] as [number, number, number],
      [l.x - 26, 17, l.z + 14 + i * 2] as [number, number, number],
    ]);
  return { quay: undefined, smoke, birds, swans };
}

export function buildHeroZone(sampler: GlobalTerrainSampler, manifest: WorldManifest): HeroZoneSystem {
  const group = new THREE.Group();
  const ambience = ambienceFor(sampler, manifest);
  const dummy = new THREE.Object3D();

  // 1. Crisp 3D Stone Lakeside Quay Wall, Bollards & Glowing Vintage Lantern Lamps (City of Zug waterfront!)
  const pbrStone = createPBRFlagstones();
  const quayMat = new THREE.MeshStandardMaterial({
    map: pbrStone.map,
    normalMap: pbrStone.normalMap,
    normalScale: new THREE.Vector2(0.95, 0.95),
    color: "#ece6da",
    roughness: 0.65,
    metalness: 0.04,
  });
  const ironMat = new THREE.MeshStandardMaterial({ color: "#36404a", roughness: 0.38, metalness: 0.55 });
  const lampGlowMat = new THREE.MeshStandardMaterial({
    color: "#fff8d6",
    emissive: "#ffd566",
    emissiveIntensity: 1.65, // > 0.95 bloom threshold in Ultra -> soft warm Nintendo lantern glow!
    roughness: 0.15,
  });

  const smoothQuayPts: QuaySection[] = [];
  const qPos: number[] = [];
  const qUv: number[] = [];
  const paving: number[] = []; // top faces only, for the player's feet

  const pushQ = (
    ax: number, ay: number, az: number, au: number, av: number,
    bx: number, by: number, bz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cu: number, cv: number,
    dx: number, dy: number, dz: number, du: number, dv: number
  ) => {
    qPos.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
    qUv.push(au, av, bu, bv, cu, cv, au, av, cu, cv, du, dv);
  };

  // Outer lake face -> top coping promenade slab -> inner lip, from section to section
  let runs: QuaySection[][] = [];
  if (ambience.quay) whenSurveyed((walls) => (runs = quayRuns(sampler, ambience.quay!, walls, manifest.meta.chunkSize)));
  for (const run of runs) {
    let arc = 0;
    const edge = (s: QuaySection, off: number): [number, number] => [s.x - s.nx * off, s.z - s.nz * off];
    const bot = -1.2;
    run.forEach((p0, i) => {
      smoothQuayPts.push(p0);
      const [ox0, oz0] = edge(p0, p0.outer);
      const [ix0, iz0] = edge(p0, p0.inner);
      const top0 = p0.top;
      const u0 = arc * 0.28;
      if (i === 0 || i === run.length - 1) {
        // End face
        const w = (p0.inner - p0.outer) * 0.28;
        pushQ(ox0, bot, oz0, 0, 0, ix0, bot, iz0, w, 0, ix0, top0, iz0, w, 0.7, ox0, top0, oz0, 0, 0.7);
      }
      if (i === run.length - 1) return;
      const p1 = run[i + 1];
      const [ox1, oz1] = edge(p1, p1.outer);
      const [ix1, iz1] = edge(p1, p1.inner);
      const top1 = p1.top;
      arc += Math.hypot(p1.x - p0.x, p1.z - p0.z);
      const u1 = arc * 0.28;
      // Top continuous coping promenade walk
      pushQ(ox0, top0, oz0, u0, 0, ox1, top1, oz1, u1, 0, ix1, top1, iz1, u1, 0.9, ix0, top0, iz0, u0, 0.9);
      paving.push(ox0, top0, oz0, ox1, top1, oz1, ix1, top1, iz1, ox0, top0, oz0, ix1, top1, iz1, ix0, top0, iz0);
      // Lake-facing vertical stone seawall
      pushQ(ox1, bot, oz1, u1, 0, ox0, bot, oz0, u0, 0, ox0, top0, oz0, u0, 0.7, ox1, top1, oz1, u1, 0.7);
    });
  }

  if (qPos.length > 0) {
    sampler.addFooting(paving);
    const qGeo = new THREE.BufferGeometry();
    qGeo.setAttribute("position", new THREE.Float32BufferAttribute(qPos, 3));
    qGeo.setAttribute("uv", new THREE.Float32BufferAttribute(qUv, 2));
    qGeo.computeVertexNormals();
    qGeo.computeBoundingSphere();
    const quayMatDS = quayMat.clone();
    quayMatDS.side = THREE.DoubleSide;
    const qMesh = new THREE.Mesh(qGeo, quayMatDS);
    qMesh.castShadow = true;
    qMesh.receiveShadow = true;
    group.add(qMesh);

    // (counted from row 2, which keeps the lamps of the start view); bollards only where the quay is the edge,
    // and not under a bank or in the foot of a lamp on a narrow strip
    const groundAt = (s: QuaySection, off: number) =>
      sampler.sampleRenderedMesh(s.x - s.nx * off, s.z - s.nz * off, manifest.meta.chunkSize);
    // Lamps stand near the inner edge, or further out where a bank covers the paving there
    const lampPts: { s: QuaySection; off: number }[] = [];
    for (const s of smoothQuayPts) {
      if (s.row % 7 !== 2) continue;
      let off = s.inner - 0.6;
      while (off > s.outer + 0.5 && groundAt(s, off) > s.top) off -= 0.2;
      if (off > s.outer + 0.5 || off === s.inner - 0.6) lampPts.push({ s, off });
    }
    const bollardPts = smoothQuayPts.filter(
      (s) =>
        s.row % 3 === 2 && !s.walled && groundAt(s, s.outer + 0.4) < s.top + 0.1 &&
        !lampPts.some((l) => l.s === s && l.off - s.outer < 1.4)
    );

    const bGeo = new THREE.CylinderGeometry(0.17, 0.21, 0.68, 8);
    bGeo.translate(0, 0.34, 0);
    const poleGeo = new THREE.CylinderGeometry(0.1, 0.16, 4.2, 7);
    poleGeo.translate(0, 2.1, 0);
    const globeGeo = new THREE.SphereGeometry(0.38, 10, 8);
    globeGeo.translate(0, 4.35, 0);
    const capGeo = new THREE.ConeGeometry(0.5, 0.38, 8);
    capGeo.translate(0, 4.72, 0);

    const bInst = new THREE.InstancedMesh(bGeo, ironMat, bollardPts.length);
    const pInst = new THREE.InstancedMesh(poleGeo, ironMat, lampPts.length);
    const gInst = new THREE.InstancedMesh(globeGeo, lampGlowMat, lampPts.length);
    const cInst = new THREE.InstancedMesh(capGeo, ironMat, lampPts.length);
    pInst.castShadow = true;

    bollardPts.forEach((pt, idx) => {
      dummy.position.set(pt.x - pt.nx * (pt.outer + 0.4), pt.top - 0.02, pt.z - pt.nz * (pt.outer + 0.4));
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      bInst.setMatrixAt(idx, dummy.matrix);
    });
    lampPts.forEach(({ s, off }, idx) => {
      dummy.position.set(s.x - s.nx * off, s.top - 0.06, s.z - s.nz * off);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pInst.setMatrixAt(idx, dummy.matrix);
      gInst.setMatrixAt(idx, dummy.matrix);
      cInst.setMatrixAt(idx, dummy.matrix);
    });
    bInst.instanceMatrix.needsUpdate = true;
    pInst.instanceMatrix.needsUpdate = true;
    gInst.instanceMatrix.needsUpdate = true;
    cInst.instanceMatrix.needsUpdate = true;
    bInst.computeBoundingSphere();
    pInst.computeBoundingSphere();
    gInst.computeBoundingSphere();
    cInst.computeBoundingSphere();
    group.add(bInst, pInst, gInst, cInst);
  }

  // 2. Drifting Cozy Chimney Smoke Puffs over Zug Altstadt (v4 ORIGIN_N = 1224000)!
  const smokeSources = ambience.smoke;
  const smokeGeo = new THREE.SphereGeometry(0.65, 8, 6);
  const smokeMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    roughness: 0.9,
    transparent: true,
    opacity: 0.55,
  });
  const smokePuffs: { mesh: THREE.Mesh; src: [number, number, number]; phase: number }[] = [];
  for (const src of smokeSources) {
    const baseY = sampler.sample(src[0], src[2]) + src[1];
    for (let k = 0; k < 4; k++) {
      const m = new THREE.Mesh(smokeGeo, smokeMat.clone());
      group.add(m);
      smokePuffs.push({ mesh: m, src: [src[0], baseY, src[2]], phase: k * 0.25 + Math.random() * 0.1 });
    }
  }

  // 3. Gliding White Seagulls with Flapping Wings circling over Lake Zug, Zytturm & Zugerberg!
  const birdMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.35, metalness: 0.05 });
  const beakMat = new THREE.MeshStandardMaterial({ color: "#f59f36", roughness: 0.4 });
  const birds: {
    root: THREE.Group;
    leftWing: THREE.Mesh;
    rightWing: THREE.Mesh;
    cx: number;
    cz: number;
    r: number;
    alt: number;
    speed: number;
    phase: number;
  }[] = [];

  const birdOrbits = ambience.birds.map((b) => ({ ...b, alt: b.alt ?? 46 }));

  birdOrbits.forEach((bo, idx) => {
    const root = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.72, 6, 8), birdMat);
    body.rotation.x = Math.PI / 2;
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.32, 6), beakMat);
    beak.rotation.x = Math.PI / 2;
    beak.position.set(0, 0, 0.56);

    const wGeo = new THREE.BoxGeometry(1.15, 0.08, 0.42);
    wGeo.translate(0.58, 0, 0);
    const leftWing = new THREE.Mesh(wGeo, birdMat);
    const rwGeo = new THREE.BoxGeometry(1.15, 0.08, 0.42);
    rwGeo.translate(-0.58, 0, 0);
    const rightWing = new THREE.Mesh(rwGeo, birdMat);

    root.add(body, beak, leftWing, rightWing);
    root.scale.setScalar(1.35);
    group.add(root);
    birds.push({ ...bo, root, leftWing, rightWing, phase: idx * 1.4 });
  });

  // 4. Paddling White Toy Swans swimming near the Zug Seepromenade piers (v4 ORIGIN_N = 1224000)!
  const swans: { root: THREE.Group; cx: number; cz: number; r: number; speed: number; phase: number }[] = [];
  const swanSpots = ambience.swans;
  swanSpots.forEach((sp, i) => {
    const root = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 10), birdMat);
    body.scale.set(0.85, 0.65, 1.35);
    body.position.y = 0.22;
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.85, 8), birdMat);
    neck.position.set(0, 0.68, 0.55);
    neck.rotation.x = 0.2;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), birdMat);
    head.position.set(0, 1.1, 0.64);
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.22, 6), beakMat);
    beak.rotation.x = Math.PI / 2;
    beak.position.set(0, 1.08, 0.84);
    root.add(body, neck, head, beak);
    root.scale.setScalar(1.35);
    group.add(root);
    swans.push({ ...sp, root, phase: i * 1.7 });
  });

  // 5. Floating Sunlit Spring Petals / Pollen drifting gently around the player!
  const petalCount = 70;
  const petalGeo = new THREE.PlaneGeometry(0.32, 0.22);
  const petalMat = new THREE.MeshBasicMaterial({
    color: "#fff4e0",
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.82,
  });
  const petalInst = new THREE.InstancedMesh(petalGeo, petalMat, petalCount);
  petalInst.frustumCulled = false;
  const petalOffsets = Array.from({ length: petalCount }, (_, i) => ({
    ox: ((i * 73) % 110) - 55,
    oy: 1.5 + ((i * 37) % 16),
    oz: ((i * 59) % 110) - 55,
    phase: i * 0.9,
  }));
  const pCols = [new THREE.Color("#ffd1df"), new THREE.Color("#fffbe0"), new THREE.Color("#ffffff")];
  for (let i = 0; i < petalCount; i++) petalInst.setColorAt(i, pCols[i % pCols.length]);
  if (petalInst.instanceColor) petalInst.instanceColor.needsUpdate = true;
  group.add(petalInst);

  return {
    group,
    update: (_dt: number, elapsed: number, playerX: number, playerZ: number) => {
      // Chimney smoke rising & drifting gently east
      for (const sp of smokePuffs) {
        const t = (elapsed * 0.14 + sp.phase) % 1.0;
        sp.mesh.position.set(
          sp.src[0] + t * 5.2 + Math.sin(elapsed * 1.4 + sp.phase * 6) * 0.6,
          sp.src[1] + t * 11.5,
          sp.src[2] + t * 2.1
        );
        const s = 0.45 + t * 2.1;
        sp.mesh.scale.setScalar(s);
        (sp.mesh.material as THREE.MeshStandardMaterial).opacity = Math.sin(t * Math.PI) * 0.48;
      }

      // Gliding & flapping seagulls
      for (const b of birds) {
        const a = elapsed * b.speed + b.phase;
        const x = b.cx + Math.cos(a) * b.r;
        const z = b.cz + Math.sin(a) * b.r;
        const y = b.alt + Math.sin(elapsed * 1.2 + b.phase) * 2.2;
        b.root.position.set(x, y, z);
        const nx = b.cx + Math.cos(a + 0.05 * Math.sign(b.speed)) * b.r;
        const nz = b.cz + Math.sin(a + 0.05 * Math.sign(b.speed)) * b.r;
        b.root.lookAt(nx, y, nz);
        const flap = Math.sin(elapsed * 7.5 + b.phase) * 0.48;
        b.leftWing.rotation.z = flap;
        b.rightWing.rotation.z = -flap;
      }

      // Paddling swans
      for (const sw of swans) {
        const a = elapsed * sw.speed + sw.phase;
        const x = sw.cx + Math.cos(a) * sw.r;
        const z = sw.cz + Math.sin(a) * sw.r;
        sw.root.position.set(x, 0.25 + Math.sin(elapsed * 2.2 + sw.phase) * 0.06, z);
        sw.root.lookAt(
          sw.cx + Math.cos(a + 0.08 * Math.sign(sw.speed)) * sw.r,
          0.25,
          sw.cz + Math.sin(a + 0.08 * Math.sign(sw.speed)) * sw.r
        );
      }

      // Floating sunlit petals drifting gently around the player
      const baseH = sampler.standY(playerX, playerZ, 0.4);
      for (let i = 0; i < petalCount; i++) {
        const p = petalOffsets[i];
        const px = playerX + p.ox + Math.sin(elapsed * 0.45 + p.phase) * 6.0;
        const pz = playerZ + p.oz + Math.cos(elapsed * 0.38 + p.phase) * 6.0;
        const py = baseH + p.oy + Math.sin(elapsed * 0.9 + p.phase) * 1.8;
        dummy.position.set(px, py, pz);
        dummy.rotation.set(elapsed * 0.8 + p.phase, elapsed * 1.1 + p.phase, elapsed * 0.5);
        dummy.scale.setScalar(1.0);
        dummy.updateMatrix();
        petalInst.setMatrixAt(i, dummy.matrix);
      }
      petalInst.instanceMatrix.needsUpdate = true;
    },
  };
}
