import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GlobalTerrainSampler, TERRAIN_CHUNK_SEGS, WorldManifest } from "./types";
import { applyOcclusionCutoutToObject } from "./occlusionCutout";
import { buildStreams } from "./streams";
import { createClockFaceTexture, createPlasterTexture, createZytturmRoofTexture } from "../textures";
import { dataUrl, MAP } from "../maps";

/**
 * Merges all static child Meshes of a hero landmark group by shared Material,
 * cutting ~150 individual landmark draw calls down to ~15 without changing a single pixel!
 */
function batchStaticLandmarkGroup(src: THREE.Group): THREE.Group {
  const out = new THREE.Group();
  out.position.copy(src.position);
  out.rotation.copy(src.rotation);
  out.scale.copy(src.scale);

  src.position.set(0, 0, 0);
  src.rotation.set(0, 0, 0);
  src.scale.set(1, 1, 1);
  src.updateMatrixWorld(true);

  const buckets = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; cast: boolean; recv: boolean }>();
  src.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry && !Array.isArray(obj.material)) {
      const g = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
      g.applyMatrix4(obj.matrixWorld);
      // Ensure uniform attributes (position + normal + uv) for mergeGeometries
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) {
        g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      }
      for (const k of Object.keys(g.attributes)) {
        if (k !== "position" && k !== "normal" && k !== "uv") g.deleteAttribute(k);
      }
      let b = buckets.get(obj.material);
      if (!b) {
        b = { geos: [], cast: false, recv: false };
        buckets.set(obj.material, b);
      }
      b.geos.push(g);
      b.cast = b.cast || obj.castShadow;
      b.recv = b.recv || obj.receiveShadow;
    }
  });

  for (const [mat, b] of buckets.entries()) {
    const merged = mergeGeometries(b.geos, false);
    b.geos.forEach((g) => g.dispose());
    if (merged) {
      merged.computeBoundingSphere();
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = b.cast;
      m.receiveShadow = b.recv;
      out.add(m);
    }
  }
  // Hero landmarks are tall enough to hide the player too
  applyOcclusionCutoutToObject(out);
  return out;
}

export interface GlobalBackdrop {
  group: THREE.Group;
  setNightFactor: (f: number) => void;
  update: (elapsed: number) => void;
}

function buildZytturmHero(cx: number, baseY: number, cz: number): THREE.Group {
  const zg = new THREE.Group();
  zg.position.set(cx, baseY, cz);

  const creamMat = new THREE.MeshPhysicalMaterial({
    color: "#fff8eb",
    map: createPlasterTexture(),
    roughness: 0.52,
    clearcoat: 0.15,
  });
  const stoneMat = new THREE.MeshStandardMaterial({ color: "#cfc8bc", roughness: 0.72 });
  const goldMat = new THREE.MeshPhysicalMaterial({
    color: "#f7c948",
    roughness: 0.2,
    metalness: 0.75,
    clearcoat: 0.5,
  });
  const zytturmRoofMat = new THREE.MeshPhysicalMaterial({
    map: createZytturmRoofTexture(),
    roughness: 0.22,
    metalness: 0.05,
    clearcoat: 0.65, // iconic glazed ceramic Swiss roof tile shine!
    clearcoatRoughness: 0.18,
  });
  const clockMat = new THREE.MeshStandardMaterial({
    map: createClockFaceTexture(),
    roughness: 0.26,
    metalness: 0.25,
    emissive: "#ffe494",
    emissiveIntensity: 0.18,
  });

  const w = 7.4;
  const towerH = 21.0;

  const base = new THREE.Mesh(new THREE.BoxGeometry(w + 0.8, 9.0, w + 0.8), stoneMat);
  base.position.y = -0.3;
  base.castShadow = true;
  base.receiveShadow = true;
  zg.add(base);

  const arch = new THREE.Mesh(
    new THREE.BoxGeometry(2.8, 3.8, w + 1.0),
    new THREE.MeshStandardMaterial({ color: "#2c2926", roughness: 0.9 })
  );
  arch.position.y = 1.9;
  zg.add(arch);

  const shaft = new THREE.Mesh(new THREE.BoxGeometry(w, towerH, w), creamMat);
  shaft.position.y = 4.2 + towerH * 0.5;
  shaft.castShadow = true;
  shaft.receiveShadow = true;
  zg.add(shaft);

  const blueBand = new THREE.Mesh(
    new THREE.BoxGeometry(w + 0.3, 0.8, w + 0.3),
    new THREE.MeshPhysicalMaterial({ color: "#2d68c4", roughness: 0.32, clearcoat: 0.4 })
  );
  blueBand.position.y = 4.2 + towerH - 0.6;
  zg.add(blueBand);

  const clockGeo = new THREE.CylinderGeometry(2.25, 2.25, 0.32, 28);
  clockGeo.rotateX(Math.PI / 2);
  const clockY = 4.2 + towerH - 4.4;
  for (const [ox, oz, ry] of [
    [0, w * 0.5 + 0.08, 0],
    [0, -(w * 0.5 + 0.08), Math.PI],
    [w * 0.5 + 0.08, 0, Math.PI / 2],
    [-(w * 0.5 + 0.08), 0, -Math.PI / 2],
  ] as [number, number, number][]) {
    const c = new THREE.Mesh(clockGeo, clockMat);
    c.position.set(ox, clockY, oz);
    c.rotation.y = ry;
    zg.add(c);
  }

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const tur = new THREE.Mesh(new THREE.CylinderGeometry(0.88, 0.78, 2.5, 12), creamMat);
      tur.position.set(sx * (w * 0.5), 4.2 + towerH + 0.4, sz * (w * 0.5));
      tur.castShadow = true;
      zg.add(tur);

      const cap = new THREE.Mesh(new THREE.ConeGeometry(1.12, 2.6, 12), zytturmRoofMat);
      cap.position.set(sx * (w * 0.5), 4.2 + towerH + 2.8, sz * (w * 0.5));
      cap.castShadow = true;
      zg.add(cap);
    }
  }

  const spireH = 13.2;
  const spire = new THREE.Mesh(new THREE.ConeGeometry(w * 0.8, spireH, 4), zytturmRoofMat);
  spire.position.y = 4.2 + towerH + spireH * 0.5;
  spire.rotation.y = Math.PI / 4;
  spire.castShadow = true;
  zg.add(spire);

  const orb = new THREE.Mesh(new THREE.SphereGeometry(0.72, 16, 14), goldMat);
  orb.position.y = 4.2 + towerH + spireH + 0.32;
  zg.add(orb);

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 2.6, 8), goldMat);
  pole.position.y = 4.2 + towerH + spireH + 1.55;
  zg.add(pole);

  return zg;
}

/**
 * Bespoke Hero Medieval Half-Timbered Burg Zug Castle Keep & Courtyard (KGS_NR7325, EGID 322322):
 * - Battered limestone fortress lower keep + arched oak gate & timber entrance bridge
 * - Overhanging white-stucco & dark-oak Fachwerk (half-timbered) upper stories with diagonal X-braces
 * - Red-and-white Zug heraldic shutters, steep terracotta hipped roof, corner turret & golden finials
 * - Medieval courtyard stone well with shingle roof & blooming castle rose planters
 */
function buildBurgZugHero(cx: number, baseY: number, cz: number): THREE.Group {
  const bg = new THREE.Group();
  bg.position.set(cx, baseY, cz);

  const stoneKeepMat = new THREE.MeshStandardMaterial({
    color: "#d9d1c2",
    map: createPlasterTexture(),
    roughness: 0.78,
  });
  const cornerQuoinMat = new THREE.MeshStandardMaterial({ color: "#bfb6a4", roughness: 0.74 });
  const stuccoMat = new THREE.MeshStandardMaterial({
    color: "#fff7e8",
    map: createPlasterTexture(),
    roughness: 0.62,
  });
  const darkTimberMat = new THREE.MeshStandardMaterial({ color: "#52321c", roughness: 0.76 });
  const clayRoofMat = new THREE.MeshStandardMaterial({ color: "#b8442e", roughness: 0.44 });
  const slateMat = new THREE.MeshStandardMaterial({ color: "#3d4652", roughness: 0.48 });
  const heraldRedMat = new THREE.MeshStandardMaterial({ color: "#d6382e", roughness: 0.45 });
  const goldMat = new THREE.MeshStandardMaterial({ color: "#f5c542", roughness: 0.25, metalness: 0.72 });
  const winGlassMat = new THREE.MeshStandardMaterial({
    color: "#2b4b68",
    roughness: 0.18,
    metalness: 0.35,
    emissive: "#ffe49c",
    emissiveIntensity: 0.24,
  });

  // 1. Stone Lower Fortress Keep (13.6m x 12.2m, height 10.8m) + North-West Wing
  const kw = 13.6;
  const kd = 12.2;
  const stoneH = 10.8;
  const lowerKeep = new THREE.Mesh(new THREE.BoxGeometry(kw, stoneH, kd), stoneKeepMat);
  lowerKeep.position.y = stoneH * 0.5 - 0.4;
  lowerKeep.castShadow = true;
  lowerKeep.receiveShadow = true;
  bg.add(lowerKeep);

  // Corner stone quoins
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const q = new THREE.Mesh(new THREE.BoxGeometry(1.1, stoneH, 1.1), cornerQuoinMat);
      q.position.set(sx * (kw * 0.5 - 0.35), stoneH * 0.5 - 0.4, sz * (kd * 0.5 - 0.35));
      bg.add(q);
    }
  }

  // Adjoining stone museum wing (east side)
  const wing = new THREE.Mesh(new THREE.BoxGeometry(8.2, 11.6, 10.4), stuccoMat);
  wing.position.set(8.6, 5.4, 0.8);
  wing.castShadow = true;
  wing.receiveShadow = true;
  const wingRoof = new THREE.Mesh(new THREE.ConeGeometry(7.2, 6.2, 4), clayRoofMat);
  wingRoof.position.set(8.6, 14.3, 0.8);
  wingRoof.rotation.y = Math.PI / 4;
  wingRoof.castShadow = true;
  bg.add(wing, wingRoof);

  // Arched oak castle keep portal & wooden entrance bridge on south-west courtyard face
  const archDoor = new THREE.Mesh(new THREE.BoxGeometry(2.3, 3.3, 0.5), darkTimberMat);
  archDoor.position.set(-1.5, 1.8, kd * 0.5 + 0.08);
  const ramp = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.45, 3.6), darkTimberMat);
  ramp.position.set(-1.5, 0.22, kd * 0.5 + 1.8);
  bg.add(archDoor, ramp);

  // 2. Overhanging Half-Timbered (Fachwerk) Upper Castle Residence (15.0m x 13.6m, y = 10.4..18.4m)
  const fw = kw + 1.5;
  const fd = kd + 1.5;
  const fh = 8.0;
  const fy = stoneH - 0.4 + fh * 0.5;
  const upperBox = new THREE.Mesh(new THREE.BoxGeometry(fw, fh, fd), stuccoMat);
  upperBox.position.y = fy;
  upperBox.castShadow = true;
  upperBox.receiveShadow = true;
  bg.add(upperBox);

  // Supporting timber corbel brackets under the overhang
  for (let i = -2; i <= 2; i++) {
    for (const sz of [-1, 1]) {
      const cb = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.1, 0.85), darkTimberMat);
      cb.position.set(i * 3.1, stoneH - 0.65, sz * (kd * 0.5 + 0.28));
      bg.add(cb);
    }
  }

  // Crisp Dark-Oak Fachwerk Timber Grid + Diagonal X-Bracing + Heraldic Red/White Shuttered Windows on all 4 faces!
  const addFachwerkFace = (width: number, normalAxis: "z" | "x", sign: number) => {
    const faceGroup = new THREE.Group();
    if (normalAxis === "z") {
      faceGroup.position.set(0, fy, sign * (fd * 0.5 + 0.07));
      if (sign < 0) faceGroup.rotation.y = Math.PI;
    } else {
      faceGroup.position.set(sign * (fw * 0.5 + 0.07), fy, 0);
      faceGroup.rotation.y = sign > 0 ? Math.PI / 2 : -Math.PI / 2;
    }

    // 3 horizontal timber beams (sill, mid-story belt, eaves plate)
    for (const hy of [-fh * 0.48, 0.0, fh * 0.48]) {
      const hBeam = new THREE.Mesh(new THREE.BoxGeometry(width + 0.16, 0.28, 0.16), darkTimberMat);
      hBeam.position.y = hy;
      faceGroup.add(hBeam);
    }

    // Vertical timber posts
    const bays = 4;
    for (let b = 0; b <= bays; b++) {
      const bx = -width * 0.5 + (b / bays) * width;
      const vPost = new THREE.Mesh(new THREE.BoxGeometry(0.26, fh, 0.16), darkTimberMat);
      vPost.position.x = bx;
      faceGroup.add(vPost);
    }

    // Diagonal corner Fachwerk braces on outer bays + heraldic shuttered windows on inner bays
    for (const storyY of [-fh * 0.24, fh * 0.24]) {
      for (const side of [-1, 1]) {
        const outerX = side * (width * 0.375);
        const diag = new THREE.Mesh(new THREE.BoxGeometry(0.2, fh * 0.52, 0.15), darkTimberMat);
        diag.position.set(outerX, storyY, 0);
        diag.rotation.z = side * 0.58;
        faceGroup.add(diag);
      }
      for (const wx of [-width * 0.13, width * 0.13]) {
        const glass = new THREE.Mesh(new THREE.BoxGeometry(1.05, 1.35, 0.14), winGlassMat);
        glass.position.set(wx, storyY, 0);
        const shL = new THREE.Mesh(new THREE.BoxGeometry(0.38, 1.32, 0.16), heraldRedMat);
        shL.position.set(wx - 0.74, storyY, 0.02);
        const shR = new THREE.Mesh(new THREE.BoxGeometry(0.38, 1.32, 0.16), heraldRedMat);
        shR.position.set(wx + 0.74, storyY, 0.02);
        faceGroup.add(glass, shL, shR);
      }
    }
    bg.add(faceGroup);
  };

  addFachwerkFace(fw, "z", 1);
  addFachwerkFace(fw, "z", -1);
  addFachwerkFace(fd, "x", 1);
  addFachwerkFace(fd, "x", -1);

  // 3. Steep Hipped Red-Clay Castle Roof + Corner Medieval Bartizan Turret + Golden Weathervanes!
  const roofBaseY = stoneH - 0.4 + fh;
  const roofH = 7.8;
  const mainRoof = new THREE.Mesh(new THREE.ConeGeometry(fw * 0.78, roofH, 4), clayRoofMat);
  mainRoof.position.y = roofBaseY + roofH * 0.5 - 0.15;
  mainRoof.rotation.y = Math.PI / 4;
  mainRoof.scale.set(1.04, 1.0, fd / fw);
  mainRoof.castShadow = true;
  bg.add(mainRoof);

  // Corner Bartizan Round Watch-Turret (SW courtyard corner!)
  const turX = -fw * 0.5 - 0.2;
  const turZ = fd * 0.5 + 0.2;
  const turShaft = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.4, 7.2, 12), stuccoMat);
  turShaft.position.set(turX, roofBaseY - 2.0, turZ);
  turShaft.castShadow = true;
  const turBase = new THREE.Mesh(new THREE.ConeGeometry(1.5, 2.2, 12), cornerQuoinMat);
  turBase.rotation.x = Math.PI;
  turBase.position.set(turX, roofBaseY - 6.4, turZ);
  const turSpire = new THREE.Mesh(new THREE.ConeGeometry(1.95, 4.8, 12), slateMat);
  turSpire.position.set(turX, roofBaseY + 3.9, turZ);
  turSpire.castShadow = true;
  const turOrb = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), goldMat);
  turOrb.position.set(turX, roofBaseY + 6.4, turZ);
  bg.add(turShaft, turBase, turSpire, turOrb);

  // Golden Keep Roof Crest Finial
  const keepOrb = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 10), goldMat);
  keepOrb.position.set(0, roofBaseY + roofH - 0.1, 0);
  const keepPole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 2.0, 6), goldMat);
  keepPole.position.set(0, roofBaseY + roofH + 0.9, 0);
  bg.add(keepOrb, keepPole);

  // 4. Cozy Castle Courtyard Stone Well & Blooming Rose Garden Planters (south-west courtyard forecourt)
  const wellX = -8.5;
  const wellZ = 9.2;
  const wellRim = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.55, 1.05, 10), cornerQuoinMat);
  wellRim.position.set(wellX, 0.35, wellZ);
  wellRim.castShadow = true;
  const wellWater = new THREE.Mesh(
    new THREE.CylinderGeometry(1.18, 1.18, 0.15, 10),
    new THREE.MeshStandardMaterial({ color: "#4cc9db", roughness: 0.15 })
  );
  wellWater.position.set(wellX, 0.84, wellZ);
  const wellRoof = new THREE.Mesh(new THREE.ConeGeometry(1.85, 1.4, 8), clayRoofMat);
  wellRoof.position.set(wellX, 2.75, wellZ);
  wellRoof.castShadow = true;
  for (const sx of [-1.15, 1.15]) {
    const wp = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 2.1, 6), darkTimberMat);
    wp.position.set(wellX + sx, 1.45, wellZ);
    bg.add(wp);
  }
  bg.add(wellRim, wellWater, wellRoof);

  return bg;
}

/**
 * Late-Gothic St. Oswald Church Bell-Tower Clocks, Gilded Cross & Rose Window Accents (KGS_NR7326)
 * + Landsgemeindeplatz Lakeside Pavilion Gazebo!
 */
function buildLandmarkAccents(
  stOswald: { cx: number; cz: number; baseY: number; h: number } | null | undefined,
  sampler: GlobalTerrainSampler
): THREE.Group {
  const lg = new THREE.Group();
  const goldMat = new THREE.MeshStandardMaterial({ color: "#f7c948", roughness: 0.22, metalness: 0.78 });

  if (stOswald) {
    // Gilded spire cross & finial atop St. Oswald's real 57m CityGML Gothic spire!
    const topY = stOswald.baseY + stOswald.h;
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.62, 12, 10), goldMat);
    orb.position.set(stOswald.cx, topY + 0.35, stOswald.cz);
    const vBar = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 3.2, 7), goldMat);
    vBar.position.set(stOswald.cx, topY + 1.9, stOswald.cz);
    const hBar = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.22, 0.22), goldMat);
    hBar.position.set(stOswald.cx, topY + 2.45, stOswald.cz);
    lg.add(orb, vBar, hBar);
  }

  // Landsgemeindeplatz Historic Lakeside Musikpavillon firmly on the dry upper-right flagstone square!
  if (!MAP.pavilion) return lg;
  let gx = MAP.pavilion[0];
  const gz = MAP.pavilion[1];
  while (sampler.sample(gx, gz) < 1.35 && gx < MAP.pavilion[0] + 54) {
    gx += 4;
  }
  const gy = sampler.standY(gx, gz, 0.55);
  const pav = new THREE.Group();
  pav.position.set(gx, gy, gz);
  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(4.0, 4.3, 0.52, 8),
    new THREE.MeshStandardMaterial({ color: "#e4ddd0", roughness: 0.7 })
  );
  plinth.position.y = 0.26;
  plinth.receiveShadow = true;
  const copperRoof = new THREE.Mesh(
    new THREE.ConeGeometry(4.4, 2.4, 8),
    new THREE.MeshStandardMaterial({ color: "#4aa38e", roughness: 0.36, metalness: 0.28 })
  );
  copperRoof.position.y = 4.35;
  copperRoof.castShadow = true;
  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), goldMat);
  finial.position.y = 5.65;
  const ironColMat = new THREE.MeshStandardMaterial({ color: "#35444f", roughness: 0.38, metalness: 0.55 });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.13, 2.95, 7), ironColMat);
    col.position.set(Math.cos(a) * 3.35, 1.95, Math.sin(a) * 3.35);
    col.castShadow = true;
    pav.add(col);
  }
  pav.add(plinth, copperRoof, finial);
  lg.add(pav);

  // Ornamental Seepromenade stone flower planters with blooming geraniums around Landsgemeindeplatz!
  const planterStoneMat = new THREE.MeshStandardMaterial({ color: "#dfd7c8", roughness: 0.72 });
  const hedgeMat = new THREE.MeshStandardMaterial({ color: "#58b847", roughness: 0.55 });
  const bloomCols = ["#ff6b7a", "#ffd147", "#ff8f52", "#f57eb6"];
  [
    [-489, -585],
    [-488, -607],
    [-476, -586],
    [-475, -608],
  ].forEach(([px, pz], idx) => {
    if (sampler.standOnDrawn(px, pz, -9) < 0.24) return; // no ground there, only water
    const py = sampler.standY(px, pz, 0.45);
    const box = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.65, 2.1), planterStoneMat);
    box.position.set(px, py + 0.32, pz);
    box.castShadow = true;
    const bush = new THREE.Mesh(new THREE.DodecahedronGeometry(0.88, 0), hedgeMat);
    bush.scale.set(1.1, 0.62, 1.1);
    bush.position.set(px, py + 0.82, pz);
    const fl = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.42, 0),
      new THREE.MeshStandardMaterial({ color: bloomCols[idx % bloomCols.length], roughness: 0.42 })
    );
    fl.scale.set(1.4, 0.65, 1.4);
    fl.position.set(px, py + 1.15, pz);
    lg.add(box, bush, fl);
  });

  return lg;
}

/** How far (m) the coarse backdrop has to stay below the drawn ground. */
const BACKDROP_CLEARANCE = 1.0;

/**
 * The backdrop's ~30 m triangles bridge gullies and cuttings and would poke through the chunk
 * terrain as flat green patches. Check every heightmap sample and lower only the corners of
 * triangles that rise above the ground there, so open slopes keep their height.
 */
function keepBackdropUnderTerrain(
  pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  segX: number,
  segZ: number,
  sampler: GlobalTerrainSampler,
  chunkSize: number
) {
  const stepX = (sampler.maxX - sampler.minX) / segX;
  const stepZ = (sampler.maxZ - sampler.minZ) / segZ;
  const row = segX + 1;
  for (let z = sampler.minZ; z <= sampler.maxZ; z += sampler.step) {
    for (let x = sampler.minX; x <= sampler.maxX; x += sampler.step) {
      const h = sampler.sample(x, z);
      if (sampler.isLakeAt(x, z)) continue; // lake: the water covers whatever is below it
      const limit = Math.min(h, sampler.sampleRenderedMesh(x, z, chunkSize)) - BACKDROP_CLEARANCE;
      const ix = Math.min(segX - 1, Math.floor((x - sampler.minX) / stepX));
      const iz = Math.min(segZ - 1, Math.floor((z - sampler.minZ) / stepZ));
      const u = (x - sampler.minX) / stepX - ix;
      const v = (z - sampler.minZ) / stepZ - iz;
      // Same diagonal as PlaneGeometry: (x0, z1) - (x1, z0)
      const i00 = iz * row + ix;
      const i10 = i00 + 1;
      const i01 = i00 + row;
      const i11 = i01 + 1;
      const [ids, weights] =
        u + v <= 1 ? [[i00, i10, i01], [1 - u - v, u, v]] : [[i11, i01, i10], [u + v - 1, 1 - u, 1 - v]];
      const excess = ids.reduce((sum, id, k) => sum + pos.getY(id) * weights[k], 0) - limit;
      if (excess > 0) for (const id of ids) pos.setY(id, pos.getY(id) - excess);
    }
  }
}

/**
 * Builds a Float32 heightmap texture from our exact 10m swissALTI3D grid
 * so the Lake Zug water shader knows exact water depth at every pixel -> real shoreline foam!
 */
function createWaterDepthTexture(sampler: GlobalTerrainSampler): THREE.DataTexture {
  const cols = sampler.cols;
  const rows = sampler.rows;
  const rg = new Uint8Array(cols * rows * 2);
  // Maps with land below the lake: 2 = cells within 8 m of a lake cell, 1 = within 16 m (elsewhere low
  // ground is dry)
  let nearLake: Uint8Array | null = null;
  if (sampler.hasLowland) {
    nearLake = new Uint8Array(cols * rows);
    const lake = new Uint8Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (sampler.isLakeAt(sampler.minX + c * sampler.step, sampler.minZ + r * sampler.step)) lake[r * cols + c] = 1;
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (!lake[i]) continue;
        nearLake[i] = 2;
        if (r > 0 && lake[i - cols] && lake[i + cols] && lake[i - 1] && lake[i + 1]) continue; // open lake
        for (let dr = -4; dr <= 4; dr++) {
          for (let dc = -4; dc <= 4; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            if (rr < 0 || rr >= rows || cc < 0 || cc >= cols) continue;
            const n = rr * cols + cc;
            nearLake[n] = Math.max(nearLake[n], Math.abs(dr) <= 2 && Math.abs(dc) <= 2 ? 2 : 1);
          }
        }
      }
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const wx = sampler.minX + c * sampler.step;
      const wz = sampler.minZ + r * sampler.step;
      const h0 = sampler.sample(wx, wz);
      // Dry ground at or below the lake level away from the lake (a valley past the outlet): written
      // as dry, and flagged in G so the shader draws no water over it although the plane lies above it.
      // Higher ground is flagged too, a little farther off: the flag is interpolated between the cells,
      // and on the slope down into a cutting the plane would show in slivers.
      const near = nearLake === null ? 2 : nearLake[r * cols + c];
      const lowland = near === 0 || (near === 1 && h0 <= 0.6);
      const h = lowland ? Math.max(1.0, h0) : h0;
      // Encode elevation around waterline [-2m .. +6m] into [0..255] with high shoreline precision!
      const norm = Math.max(0, Math.min(1, (h + 2.0) / 8.0));
      const v = Math.round(norm * 255);
      const idx = (r * cols + c) * 2;
      rg[idx] = v;
      rg[idx + 1] = lowland ? 0 : 255;
    }
  }
  const tex = new THREE.DataTexture(rg, cols, rows, THREE.RGFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Corner heights of the ground mesh as it is drawn (8 m quads, lake corners sunk), one texel per corner:
 * the lake shader works out from them how deep the drawn ground lies under each pixel. `x0`, `z0` = first corner.
 */
function createDrawnGroundTexture(sampler: GlobalTerrainSampler, chunkSize: number): { tex: THREE.DataTexture; step: number; x0: number; z0: number } {
  const step = chunkSize / TERRAIN_CHUNK_SEGS;
  const x0 = Math.floor(sampler.minX / step);
  const z0 = Math.floor(sampler.minZ / step);
  const cols = Math.ceil(sampler.maxX / step) - x0 + 1;
  const rows = Math.ceil(sampler.maxZ / step) - z0 + 1;
  const half = new Uint16Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      half[r * cols + c] = THREE.DataUtils.toHalfFloat(sampler.meshVertexHeight((x0 + c) * 2, (z0 + r) * 2, chunkSize));
    }
  }
  const tex = new THREE.DataTexture(half, cols, rows, THREE.RedFormat, THREE.HalfFloatType); // (read with texelFetch)
  tex.needsUpdate = true;
  return { tex, step, x0, z0 };
}

/** Sidecar of `tlm/lake_depth.bin`, baked by `data_pipeline/tlm_layers/bake_lake_bathymetry.py`. */
interface LakeDepthMeta {
  cols: number;
  rows: number;
  step: number;
  minX: number;
  minZ: number;
  depthOffset: number;
  depthScale: number;
}

/**
 * Loads the swissBATHY3D lake depth grid (Uint16, depth = v * scale + offset metres below lake level)
 * as a single-channel half-float texture with linear filtering. Resolves null when the asset is missing
 * or malformed (Vite's dev server answers a missing file with index.html), so the caller keeps the
 * old terrain-only water.
 */
async function loadLakeDepthTexture(): Promise<{ tex: THREE.DataTexture; meta: LakeDepthMeta } | null> {
  try {
    const base = dataUrl("tlm/");
    const metaRes = await fetch(`${base}lake_depth.json`);
    if (!metaRes.ok) return null;
    const meta = (await metaRes.json()) as LakeDepthMeta;
    if (!(meta.cols > 1 && meta.rows > 1 && meta.step > 0)) return null;
    const binRes = await fetch(`${base}lake_depth.bin`);
    if (!binRes.ok) return null;
    const buf = await binRes.arrayBuffer();
    if (buf.byteLength !== meta.cols * meta.rows * 2) return null;
    const raw = new Uint16Array(buf);
    const half = new Uint16Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      // v == 0 is "no data" (the bake fills those already); treat as deep open water just in case
      const d = raw[i] === 0 ? 40.0 : raw[i] * meta.depthScale + meta.depthOffset;
      half[i] = THREE.DataUtils.toHalfFloat(d);
    }
    const tex = new THREE.DataTexture(half, meta.cols, meta.rows, THREE.RedFormat, THREE.HalfFloatType);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return { tex, meta };
  } catch {
    return null;
  }
}

/**
 * Global backdrop + Link's Awakening Depth-Based Shoreline Foam Lake Zug water + streams + Alps!
 */
export function buildGlobalBackdrop(manifest: WorldManifest, sampler: GlobalTerrainSampler): GlobalBackdrop {
  const group = new THREE.Group();
  const b = manifest.meta.bounds;
  const width = b.maxX - b.minX;
  const depth = b.maxZ - b.minZ;

  // 1. Global Low-Res Mountain & Valley Backdrop Mesh (1 draw call, centered on manifest bounds!)
  // ~14 m x 16 m on a 3 x 4.5 km map (halves how far gullies pull the surface down), same density on
  // larger maps up to ~19 m on a 9 x 12.5 km one
  const segX = Math.min(480, Math.max(220, Math.round((220 * width) / 3000)));
  const segZ = Math.min(640, Math.max(280, Math.round((280 * depth) / 4500)));
  const bgGeo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  bgGeo.rotateX(-Math.PI / 2);
  bgGeo.translate((b.minX + b.maxX) * 0.5, 0, (b.minZ + b.maxZ) * 0.5);
  const pos = bgGeo.attributes.position;
  const cols = new Float32Array(pos.count * 3);
  const cValley = new THREE.Color("#8fd458");
  const cAlpine = new THREE.Color("#5aa844");
  const cSummit = new THREE.Color("#68b84c");
  const cLakebed = new THREE.Color("#7dc4c9");
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i);
    const wz = pos.getZ(i);
    const h = sampler.sample(wx, wz);
    const lake = sampler.isLakeAt(wx, wz);
    pos.setY(i, lake ? -3.5 : h - 2.2);

    if (lake) tmp.copy(cLakebed);
    else if (h < 180) tmp.copy(cValley).lerp(cAlpine, h / 180);
    else tmp.copy(cAlpine).lerp(cSummit, Math.min(1, (h - 180) / 380));

    cols[i * 3] = tmp.r;
    cols[i * 3 + 1] = tmp.g;
    cols[i * 3 + 2] = tmp.b;
  }
  keepBackdropUnderTerrain(pos, segX, segZ, sampler, manifest.meta.chunkSize);
  bgGeo.setAttribute("color", new THREE.BufferAttribute(cols, 3));
  bgGeo.computeVertexNormals();

  group.add(
    new THREE.Mesh(bgGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.02 }))
  );

  // 2. Link's Awakening Depth-Based Shoreline Foam Lake Zug Water Shader!
  const heightTex = createWaterDepthTexture(sampler);
  const drawn = createDrawnGroundTexture(sampler, manifest.meta.chunkSize);
  const waterUniforms = {
    uTime: { value: 0 },
    uHeightTex: { value: heightTex },
    uDrawnTex: { value: drawn.tex },
    uDrawnGrid: { value: new THREE.Vector3(drawn.x0, drawn.z0, drawn.step) },
    uBounds: { value: new THREE.Vector4(b.minX, b.minZ, width, depth) },
    uShallow: { value: new THREE.Color("#52ede8") },
    uMid: { value: new THREE.Color("#29b6e6") },
    uDeep: { value: new THREE.Color("#1f7ec9") },
    uFoam: { value: new THREE.Color("#ffffff") },
    // swissBATHY3D real lake depth (uHasBathy stays 0 -> the old terrain-only water, until the asset loads)
    uHasBathy: { value: 0 },
    uBathyTex: { value: new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1) as THREE.Texture },
    uBathyMin: { value: new THREE.Vector2(0, 0) },
    uBathyStep: { value: 8 },
    uBathySize: { value: new THREE.Vector2(1, 1) },
    uBed: { value: new THREE.Color("#d9cf9c") },
  };
  waterUniforms.uBathyTex.value.needsUpdate = true;
  void loadLakeDepthTexture().then((res) => {
    if (!res) return;
    waterUniforms.uBathyTex.value = res.tex;
    waterUniforms.uBathyMin.value.set(res.meta.minX, res.meta.minZ);
    waterUniforms.uBathyStep.value = res.meta.step;
    waterUniforms.uBathySize.value.set(res.meta.cols, res.meta.rows);
    waterUniforms.uHasBathy.value = 1;
  });

  const waterMat = new THREE.ShaderMaterial({
    uniforms: waterUniforms,
    // Lowest point of the swell (0.24 m minus 0.19 m) and the depth over which the edge fades, in m
    defines: { SHORE_LEVEL: "0.04", SHORE_FADE: "0.12" },
    transparent: true,
    vertexShader: `
      uniform float uTime;
      varying vec3 vWorldPos;
      void main() {
        vec3 p = position;
        p.y += sin(p.x * 0.05 + uTime * 1.4) * 0.10 + cos(p.z * 0.05 + uTime * 1.15) * 0.09;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform sampler2D uHeightTex;
      uniform sampler2D uDrawnTex;
      uniform vec3 uDrawnGrid;
      uniform vec4 uBounds;
      uniform vec3 uShallow;
      uniform vec3 uMid;
      uniform vec3 uDeep;
      uniform vec3 uFoam;
      uniform float uHasBathy;
      uniform sampler2D uBathyTex;
      uniform vec2 uBathyMin;
      uniform float uBathyStep;
      uniform vec2 uBathySize;
      uniform vec3 uBed;
      varying vec3 vWorldPos;

      float bathyDepth(vec2 xz) {
        vec2 uv = ((xz - uBathyMin) / uBathyStep + 0.5) / uBathySize;
        return texture2D(uBathyTex, clamp(uv, 0.0, 1.0)).r;
      }

      // Height of the ground mesh under this pixel (two triangles per quad, cut like PlaneGeometry does)
      float drawnGround(vec2 xz) {
        vec2 q = xz / uDrawnGrid.z - uDrawnGrid.xy;
        ivec2 i = ivec2(floor(q));
        vec2 f = q - floor(q);
        float b = texelFetch(uDrawnTex, i + ivec2(0, 1), 0).r;
        float d = texelFetch(uDrawnTex, i + ivec2(1, 0), 0).r;
        bool first = f.x + f.y <= 1.0;
        float a = texelFetch(uDrawnTex, first ? i : i + ivec2(1, 1), 0).r;
        return first ? a + (d - a) * f.x + (b - a) * f.y : a + (b - a) * (1.0 - f.x) + (d - a) * (1.0 - f.y);
      }

      void main() {
        // Sample exact 10m terrain elevation underneath this water pixel!
        vec2 hUv = (vWorldPos.xz - uBounds.xy) / uBounds.zw;
        float inMap = step(0.0, hUv.x) * step(hUv.x, 1.0) * step(0.0, hUv.y) * step(hUv.y, 1.0);
        vec4 hTexel = texture2D(uHeightTex, clamp(hUv, 0.0, 1.0));
        float hEncoded = hTexel.r;
        // Dry land lying below the lake level: this plane passes over it, there is no water
        if (inMap > 0.5 && hTexel.g < 0.5) discard;
        float terrainH = mix(-2.0, hEncoded * 8.0 - 2.0, inMap);

        // The water fades out where the drawn ground comes up to SHORE_LEVEL, which is just under the lowest
        // point of the swell. So the surface is never seen cutting through the ground: two nearly level
        // faces crossing shimmer, and flat shore land was flooded and freed again in steps of 8 m.
        // A slow swash and small scallops keep the edge alive and hide the straight sides of the triangles.
        float cover = 1.0;
        if (inMap > 0.5) {
          float swash = 0.05 + 0.05 * sin(vWorldPos.x * 0.11 + vWorldPos.z * 0.09 + uTime * 1.2);
          float scallop = 0.05 + 0.05 * sin(vWorldPos.x * 0.9 + sin(vWorldPos.z * 0.7) * 1.6) * cos(vWorldPos.z * 0.8);
          cover = smoothstep(0.0, SHORE_FADE, SHORE_LEVEL - swash - scallop - drawnGround(vWorldPos.xz));
          if (cover <= 0.0) discard;
        }

        // Animated toy caustic web
        float r1 = sin(vWorldPos.x * 0.22 + uTime * 1.35 + sin(vWorldPos.z * 0.16));
        float r2 = cos(vWorldPos.z * 0.24 - uTime * 1.05 + cos(vWorldPos.x * 0.18));
        float caustic = smoothstep(0.52, 0.94, (r1 * r2) * 0.5 + 0.5);

        if (uHasBathy > 0.5) {
          // --- swissBATHY3D: real depth below 413.72 m (8 m grid, half-float, bilinear) ---
          float depth = bathyDepth(vWorldPos.xz);
          // Is there real lake within ~10 m? Surveyed land far from it is no shore: it only shows
          // this plane where the drawn ground dips below lake level (carved beds near the shore).
          float nearby = depth;
          for (int i = 0; i < 8; i++) {
            float a = float(i) * 0.785398;
            nearby = max(nearby, bathyDepth(vWorldPos.xz + vec2(cos(a), sin(a)) * 10.0));
          }
          float shore = smoothstep(-0.3, 0.1, nearby);
          // Surveyed land all round: no water here, the drawn ground shows (also under hills)
          if (shore <= 0.0 && inMap > 0.5) discard;
          // No land is drawn outside the world: never show shallows there. Beyond a lake edge of the
          // world fade to >= 25 m over 150 m; beyond a land edge (clamped terrain sample is dry) go
          // straight to deep so no shore band or foam lip wraps the outside of the world.
          vec2 lo = uBounds.xy - vWorldPos.xz;
          vec2 hi = vWorldPos.xz - (uBounds.xy + uBounds.zw);
          float outside = max(max(lo.x, lo.y), max(hi.x, hi.y));
          float edgeIsLand = step(0.0, outside) * smoothstep(0.08, 0.25, hEncoded * 8.0 - 2.0);
          depth = mix(depth, max(depth, 25.0), max(edgeIsLand, smoothstep(0.0, 150.0, outside)));

          // The drawn shore is where the terrain mesh rises through the water (one 4 m texel ramp);
          // there the bathy depth is still ~1.4 m (median), so ramp the depth to 0 at that edge:
          // colour and foam then meet the visible shore without a seam or a detached ring.
          float edge = inMap * smoothstep(0.02, 0.30, terrainH);
          float d = max(depth, 0.0) * (1.0 - edge);

          // Turquoise shallows -> azure -> deep cobalt by true depth (saturating by ~35 m)
          float deepT = 1.0 - exp(-d / 9.0);
          vec3 col = mix(uShallow, uMid, smoothstep(0.0, 0.5, deepT));
          col = mix(col, uDeep, smoothstep(0.5, 0.97, deepT));

          // Lake floor shimmering through the first few metres (sand + caustic light)
          float bedVis = exp(-d / 1.6);
          vec3 bedCol = uBed * (0.82 + 0.35 * caustic);
          col = mix(col, mix(bedCol, uShallow, 0.35), bedVis * 0.55);

          // Soft glossy caustics, stronger over shallow water
          col = mix(col, uFoam, caustic * mix(0.10, 0.22, exp(-d / 6.0)));

          // Link's Awakening foam: rings running in along the real isobaths of the shallows
          // + a crisp white lip where the water meets the drawn shore (or surveyed land, depth <= 0)
          float shallow = 1.0 - smoothstep(0.0, 1.6, d);
          float waveRing = sin(d * 7.5 + uTime * 2.8 + r1 * 1.2);
          float foamBand = smoothstep(0.55, 0.9, waveRing) * smoothstep(0.0, 0.6, shallow) * 0.6;
          float lip = max(smoothstep(0.35, 0.95, edge), 1.0 - smoothstep(0.0, 0.35, depth));
          float totalFoam = clamp(foamBand + lip * 0.95, 0.0, 1.0) * shore;
          col = mix(col, uFoam, totalFoam);

          float spark = smoothstep(0.92, 0.995, sin(vWorldPos.x * 0.42 + uTime * 2.3) * cos(vWorldPos.z * 0.38 - uTime * 1.9) * 0.5 + 0.5);
          col += vec3(0.85, 0.88, 0.92) * spark * 0.75;

          float alpha = mix(0.95, 0.76, (1.0 - smoothstep(0.0, 4.0, d)) * (1.0 - totalFoam));
          gl_FragColor = vec4(col, alpha * cover);
          // Does the output conversion when drawn straight to the screen; nothing when the post passes do it
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          return;
        }

        // --- Fallback (no bathymetry asset): the original terrain-only water ---
        // Distance from waterline (0 at exact shore -> positive offshore)
        float shoreProx = clamp(1.0 - max(0.0, 0.35 - terrainH) / 1.45, 0.0, 1.0) * inMap;

        // Rich turquoise shallows -> vibrant Lake Zug azure -> deep alpine cobalt
        float farOffshore = clamp((vWorldPos.x + 1700.0) / 1300.0, 0.0, 1.0);
        vec3 col = mix(uDeep, uMid, farOffshore * 0.8);
        col = mix(col, uShallow, shoreProx * 0.78);

        // Soft glossy caustics
        col = mix(col, uFoam, caustic * 0.22);

        // Animated Link's Awakening pulsing white shoreline foam rings!
        float waveRing = sin(shoreProx * 22.0 - uTime * 2.8 + r1 * 1.6);
        float foamBand = smoothstep(0.45, 0.85, waveRing) * smoothstep(0.28, 0.88, shoreProx);
        float edgeFoam = smoothstep(0.76, 0.96, shoreProx);
        float totalFoam = clamp(foamBand * 0.65 + edgeFoam * 0.95, 0.0, 1.0);
        col = mix(col, uFoam, totalFoam);

        // Sunlit specular sparkles (bright enough to catch subtle UnrealBloom!)
        float spark = smoothstep(0.92, 0.995, sin(vWorldPos.x * 0.42 + uTime * 2.3) * cos(vWorldPos.z * 0.38 - uTime * 1.9) * 0.5 + 0.5);
        col += vec3(0.85, 0.88, 0.92) * spark * 0.75;

        // Slightly more translucent in crystal-clear shallows
        float alpha = mix(0.94, 0.78, shoreProx * (1.0 - totalFoam));
        gl_FragColor = vec4(col, alpha * cover);
        // Does the output conversion when drawn straight to the screen; nothing when the post passes do it
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  // The plane reaches ~5 km beyond the map on every side (hand-set west shift on the first map kept)
  const waterShiftX = MAP.ambience?.quay ? -2200 - (b.minX + b.maxX) * 0.5 : 0;
  const waterGeo = new THREE.PlaneGeometry(Math.max(14000, width + 10000), Math.max(16000, depth + 10000), 90, 90);
  waterGeo.rotateX(-Math.PI / 2);
  // A map without a lake stands on a plain of meadow instead of in the water
  const waterMesh = new THREE.Mesh(
    waterGeo,
    manifest.meta.lake === null ? new THREE.MeshStandardMaterial({ color: "#a5d873", roughness: 0.95, metalness: 0 }) : waterMat
  );
  waterMesh.position.set((b.minX + b.maxX) * 0.5 + waterShiftX, 0.24, (b.minZ + b.maxZ) * 0.5);
  waterMesh.name = manifest.meta.lake === null ? "surround" : "lake";
  group.add(waterMesh);

  // 3. Streams: smooth flowing ribbons with banks (shares the lake's colours and clock)
  group.add(buildStreams(manifest, sampler, waterUniforms));

  // 4. Bespoke Hero Zytturm Clock Tower, Half-Timbered Burg Zug Keep, St. Oswald Gilded Cross & Seepromenade Pavilion (Batched!)
  if (manifest.zytturm) {
    const z = manifest.zytturm;
    const zy = Math.max(z.baseY, sampler.sample(z.cx, z.cz));
    const tower = batchStaticLandmarkGroup(buildZytturmHero(z.cx, zy, z.cz));
    tower.name = "zytturm";
    group.add(tower);
  }
  if (manifest.burgZug) {
    const bz = manifest.burgZug;
    const by = Math.max(bz.baseY, sampler.sample(bz.cx, bz.cz));
    const keep = batchStaticLandmarkGroup(buildBurgZugHero(bz.cx, by, bz.cz));
    keep.name = "burg-zug";
    group.add(keep);
  }
  const accents = batchStaticLandmarkGroup(buildLandmarkAccents(manifest.stOswald, sampler));
  accents.name = "landmark-accents";
  group.add(accents);

  // 5. Distant Stylized Swiss Alps + Floating Toy Clouds
  const peakMat = new THREE.MeshStandardMaterial({ color: "#8fb7d9", roughness: 0.85 });
  const snowMat = new THREE.MeshStandardMaterial({ color: "#f6fbff", roughness: 0.55 });
  // Laid out around a 3 x 4.5 km map (x -1500..1500, z -2000..2500) and kept that far outside any map's
  // edge: on a larger map the same coordinates would stand in the middle of the playable ground.
  const beyond = (v: number, oldMin: number, oldMax: number, min: number, max: number) =>
    v < oldMin ? min + (v - oldMin) : v > oldMax ? max + (v - oldMax) : min + ((v - oldMin) / (oldMax - oldMin)) * (max - min);
  const peaks = [
    { x: -4600, z: 3800, r: 1400, h: 1100 },
    { x: -5800, z: 1200, r: 1600, h: 1350 },
    { x: -1200, z: 6200, r: 1700, h: 1250 },
    { x: 3200, z: 6400, r: 1500, h: 1200 },
    { x: 5600, z: 2400, r: 1400, h: 980 },
  ];
  for (const pk of peaks) {
    const pg = new THREE.Group();
    const cone = new THREE.Mesh(new THREE.ConeGeometry(pk.r, pk.h, 7), peakMat);
    cone.position.y = pk.h * 0.45;
    const cap = new THREE.Mesh(new THREE.ConeGeometry(pk.r * 0.36, pk.h * 0.36, 7), snowMat);
    cap.position.y = pk.h * 0.78;
    pg.add(cone, cap);
    pg.position.set(beyond(pk.x, -1500, 1500, b.minX, b.maxX), -20, beyond(pk.z, -2000, 2500, b.minZ, b.maxZ));
    group.add(pg);
  }

  const cloudMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    roughness: 0.5,
    emissive: "#eef8ff",
    emissiveIntensity: 0.2,
  });
  // Seen from far up, a cloud can hang right in front of the camera, where it would hide the town and the near plane
  // (up to 180 m out, depthRange.ts) would cut it open: each puff shrinks away before it comes that close.
  cloudMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      transformed *= smoothstep(330.0, 600.0, distance(cameraPosition, modelMatrix[3].xyz));`
    );
  };
  const clouds: THREE.Group[] = [];
  for (let i = 0; i < 24; i++) {
    const cg = new THREE.Group();
    const puffs = 3 + (i % 3);
    for (let j = 0; j < puffs; j++) {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(48 + ((i + j) % 3) * 18, 10, 8), cloudMat);
      puff.position.set((j - puffs / 2) * 48, (j % 2) * 14, ((j * 7) % 15) - 6);
      puff.scale.set(1.25, 0.7, 0.9);
      cg.add(puff);
    }
    const ang = (i / 24) * Math.PI * 2;
    const dist = 2400 + (i % 4) * 900;
    cg.position.set(Math.cos(ang) * dist, 760 + (i % 4) * 85, Math.sin(ang) * dist);
    group.add(cg);
    clouds.push(cg);
  }

  return {
    group,
    setNightFactor: (f: number) => {
      waterUniforms.uShallow.value.copy(new THREE.Color("#52ede8")).lerp(new THREE.Color("#1f6e8c"), f * 0.85);
      waterUniforms.uMid.value.copy(new THREE.Color("#29b6e6")).lerp(new THREE.Color("#154675"), f * 0.88);
      waterUniforms.uDeep.value.copy(new THREE.Color("#1f7ec9")).lerp(new THREE.Color("#0d294d"), f * 0.9);
      waterUniforms.uFoam.value.copy(new THREE.Color("#ffffff")).lerp(new THREE.Color("#bfd9ff"), f * 0.45);
      waterUniforms.uBed.value.copy(new THREE.Color("#d9cf9c")).lerp(new THREE.Color("#2a4a5c"), f * 0.85);
    },
    update: (elapsed: number) => {
      waterUniforms.uTime.value = elapsed;
      for (let i = 0; i < clouds.length; i++) {
        clouds[i].position.x += Math.sin(elapsed * 0.04 + i) * 0.15;
      }
    },
  };
}
