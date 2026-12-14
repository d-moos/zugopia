import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GlobalTerrainSampler, WorldManifest } from "./types";
import { createPBRFlagstones } from "../pbrTextures";

export interface WorldPropsSystem {
  group: THREE.Group;
  update: (elapsed: number) => void;
}

/**
 * Splits a flat triangle position array into a 3x3 spatial sector grid (1000m x 1500m)
 * with computed normals, planar UVs, and tight bounding spheres for automatic GPU frustum culling!
 */
function addSectoredTriMeshes(
  parent: THREE.Group,
  triFloats: Float32Array,
  mat: THREE.Material,
  uvScale: number,
  castShadow = false,
  name = ""
) {
  if (triFloats.length < 9) return;
  const buckets: number[][] = Array.from({ length: 9 }, () => []);
  for (let i = 0; i < triFloats.length; i += 9) {
    const cx = (triFloats[i] + triFloats[i + 3] + triFloats[i + 6]) / 3;
    const cz = (triFloats[i + 2] + triFloats[i + 5] + triFloats[i + 8]) / 3;
    const sx = Math.max(0, Math.min(2, Math.floor((cx + 1500) / 1000)));
    const sz = Math.max(0, Math.min(2, Math.floor((cz + 2000) / 1500)));
    const b = buckets[sz * 3 + sx];
    for (let k = 0; k < 9; k++) b.push(triFloats[i + k]);
  }

  for (const b of buckets) {
    if (b.length === 0) continue;
    const pos = new Float32Array(b);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    const norms = geo.attributes.normal;
    const count = pos.length / 3;
    const uvs = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const x = pos[i * 3];
      const y = pos[i * 3 + 1];
      const z = pos[i * 3 + 2];
      const ny = Math.abs(norms.getY(i));
      if (ny > 0.65) {
        uvs[i * 2] = x * uvScale;
        uvs[i * 2 + 1] = z * uvScale;
      } else {
        uvs[i * 2] = (x + z) * uvScale;
        uvs[i * 2 + 1] = y * uvScale;
      }
    }
    geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    parent.add(mesh);
  }
}

/**
 * GPU-Instanced real City of Zug Stadtmobiliar, Surveyed AV Einzelobjekte & Lake Zug ambient boats:
 * - 1,783 REAL surveyed retaining walls & stone courtyard walls (AV ms:SOSF 'Mauer')
 * - 714 REAL surveyed 3D stepped outdoor stone staircases & ramps (AV ms:SOSF 'wichtige_Treppe')
 * - 38 REAL surveyed Lake Zug wooden landing piers & jetties (AV ms:SOSF 'Landungssteg')
 * - 119 REAL surveyed pedestrian footbridges (AV ms:SOSF 'Bruecke_Passerelle')
 * - 80 REAL fountains, 594 oriented benches, 27 playgrounds, 214 café parasols & 393 vintage streetlamps
 */
export function buildWorldPropsV3(
  manifest: WorldManifest,
  sampler: GlobalTerrainSampler,
  avBuf?: ArrayBuffer
): WorldPropsSystem {
  const group = new THREE.Group();
  const p = manifest.props;
  const dummy = new THREE.Object3D();

  const stoneMat = new THREE.MeshStandardMaterial({ color: "#d6d0c4", roughness: 0.72 });
  const goldMat = new THREE.MeshStandardMaterial({ color: "#f0c24b", roughness: 0.28, metalness: 0.6 });
  const waterMat = new THREE.MeshStandardMaterial({
    color: "#57d9e8",
    roughness: 0.15,
    emissive: "#2ca8bd",
    emissiveIntensity: 0.15,
  });
  const woodMat = new THREE.MeshStandardMaterial({ color: "#c48d59", roughness: 0.68 });
  const darkWoodMat = new THREE.MeshStandardMaterial({ color: "#7d5130", roughness: 0.76 });

  // 0. Official Amtliche Vermessung (ms:SOSF) 3D Retaining Walls, Outdoor Staircases & Lake Zug Piers!
  if (avBuf && avBuf.byteLength >= 20) {
    const hdr = new Uint32Array(avBuf, 0, 5);
    const body = new Float32Array(avBuf, 20);
    let ptr = 0;
    const sliceF = (n: number) => {
      const s = body.subarray(ptr, ptr + n);
      ptr += n;
      return s;
    };
    const wallSides = sliceF(hdr[0]);
    const wallCaps = sliceF(hdr[1]);
    const stairTreads = sliceF(hdr[2]);
    const pierWood = sliceF(hdr[3]);
    const pierPosts = sliceF(hdr[4]);

    const pbrStone = createPBRFlagstones();
    const avWallSideMat = new THREE.MeshStandardMaterial({
      map: pbrStone.map,
      normalMap: pbrStone.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      color: "#c8c0b0",
      roughness: 0.78,
      side: THREE.DoubleSide,
    });
    const avWallCapMat = new THREE.MeshStandardMaterial({
      color: "#e6dfd2",
      roughness: 0.66,
      side: THREE.DoubleSide,
    });
    const avStairMat = new THREE.MeshStandardMaterial({
      map: pbrStone.map,
      normalMap: pbrStone.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      color: "#e6dccb",
      roughness: 0.72,
      side: THREE.DoubleSide,
    });
    const avPierMat = new THREE.MeshStandardMaterial({
      color: "#c89058",
      roughness: 0.64,
      side: THREE.DoubleSide,
    });

    addSectoredTriMeshes(group, wallSides, avWallSideMat, 0.35, true, "av-wall");
    addSectoredTriMeshes(group, wallCaps, avWallCapMat, 0.35, false, "av-wall-cap");
    addSectoredTriMeshes(group, stairTreads, avStairMat, 0.4, true, "av-stairs");
    addSectoredTriMeshes(group, pierWood, avPierMat, 0.35, true, "av-pier");

    const postCount = Math.floor(pierPosts.length / 3);
    if (postCount > 0) {
      const postGeo = new THREE.CylinderGeometry(0.18, 0.22, 2.4, 7);
      const postInst = new THREE.InstancedMesh(postGeo, darkWoodMat, postCount);
      for (let i = 0; i < postCount; i++) {
        dummy.position.set(pierPosts[i * 3], pierPosts[i * 3 + 1], pierPosts[i * 3 + 2]);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        postInst.setMatrixAt(i, dummy.matrix);
      }
      postInst.instanceMatrix.needsUpdate = true;
      postInst.computeBoundingSphere();
      group.add(postInst);
    }
  }

  // 1. ALL 90 REAL Zug Fountains (3 instanced draw calls!)
  if (p.fountains.length > 0) {
    const basinGeo = new THREE.CylinderGeometry(1.75, 1.55, 1.05, 8);
    basinGeo.translate(0, 0.52, 0);
    const waterGeo = new THREE.CylinderGeometry(1.45, 1.45, 0.14, 8);
    waterGeo.translate(0, 0.98, 0);
    const colGeo = new THREE.CylinderGeometry(0.28, 0.38, 2.8, 8);
    colGeo.translate(0, 1.65, 0);
    const orbGeo = new THREE.SphereGeometry(0.36, 10, 8);
    orbGeo.translate(0, 3.2, 0);

    const bInst = new THREE.InstancedMesh(basinGeo, stoneMat, p.fountains.length);
    const wInst = new THREE.InstancedMesh(waterGeo, waterMat, p.fountains.length);
    const cInst = new THREE.InstancedMesh(colGeo, stoneMat, p.fountains.length);
    const oInst = new THREE.InstancedMesh(orbGeo, goldMat, p.fountains.length);
    bInst.castShadow = true;

    p.fountains.forEach(([x, , z], i) => {
      const y = Math.max(0.35, sampler.sample(x, z));
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      bInst.setMatrixAt(i, dummy.matrix);
      wInst.setMatrixAt(i, dummy.matrix);
      cInst.setMatrixAt(i, dummy.matrix);
      oInst.setMatrixAt(i, dummy.matrix);
    });
    bInst.instanceMatrix.needsUpdate = true;
    wInst.instanceMatrix.needsUpdate = true;
    cInst.instanceMatrix.needsUpdate = true;
    oInst.instanceMatrix.needsUpdate = true;
    group.add(bInst, wInst, cInst, oInst);
  }

  // 2. Real Zug benches with a pipeline-derived orientation (2 instanced draw calls!)
  if (p.benches.length > 0) {
    const seatGeo = new THREE.BoxGeometry(0.62, 0.14, 2.0);
    seatGeo.translate(0, 0.55, 0);
    const backGeo = new THREE.BoxGeometry(0.12, 0.52, 2.0);
    backGeo.translate(0.26, 0.85, 0);

    const seatInst = new THREE.InstancedMesh(seatGeo, woodMat, p.benches.length);
    const backInst = new THREE.InstancedMesh(backGeo, darkWoodMat, p.benches.length);

    // Yaw comes from the pipeline (facing the lake or the nearest path); benches without one are not exported.
    p.benches.forEach(([x, , z, yaw], i) => {
      const y = Math.max(0.35, sampler.sample(x, z));
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      seatInst.setMatrixAt(i, dummy.matrix);
      backInst.setMatrixAt(i, dummy.matrix);
    });
    seatInst.instanceMatrix.needsUpdate = true;
    backInst.instanceMatrix.needsUpdate = true;
    seatInst.computeBoundingSphere();
    backInst.computeBoundingSphere();
    group.add(seatInst, backInst);
  }

  // 3. ALL 33 REAL Zug Playgrounds (Instanced!)
  if (p.playgrounds.length > 0) {
    const sandGeo = new THREE.BoxGeometry(5.0, 0.45, 4.0);
    sandGeo.translate(0, 0.22, 0);
    const towerGeo = new THREE.BoxGeometry(1.6, 2.8, 1.6);
    towerGeo.translate(-2.0, 1.4, -1.5);
    const roofGeo = new THREE.ConeGeometry(1.5, 1.3, 4);
    roofGeo.rotateY(Math.PI / 4);
    roofGeo.translate(-2.0, 3.4, -1.5);

    const sInst = new THREE.InstancedMesh(sandGeo, new THREE.MeshStandardMaterial({ color: "#f2dfa8", roughness: 0.9 }), p.playgrounds.length);
    const tInst = new THREE.InstancedMesh(towerGeo, woodMat, p.playgrounds.length);
    const rInst = new THREE.InstancedMesh(roofGeo, new THREE.MeshStandardMaterial({ color: "#e34f46", roughness: 0.4 }), p.playgrounds.length);
    tInst.castShadow = true;

    p.playgrounds.forEach(([x, , z], i) => {
      const y = Math.max(0.35, sampler.sample(x, z));
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      sInst.setMatrixAt(i, dummy.matrix);
      tInst.setMatrixAt(i, dummy.matrix);
      rInst.setMatrixAt(i, dummy.matrix);
    });
    sInst.instanceMatrix.needsUpdate = true;
    tInst.instanceMatrix.needsUpdate = true;
    rInst.instanceMatrix.needsUpdate = true;
    group.add(sInst, tInst, rInst);
  }

  // 4. REAL Zug Café Parasols (237 real cafés/restaurants — 2 instanced draw calls!)
  if (p.cafes.length > 0) {
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 2.5, 6);
    poleGeo.translate(0, 1.25, 0);
    const umbGeo = new THREE.ConeGeometry(1.65, 0.72, 8);
    umbGeo.translate(0, 2.45, 0);

    const pInst = new THREE.InstancedMesh(poleGeo, darkWoodMat, p.cafes.length);
    const uInst = new THREE.InstancedMesh(umbGeo, new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.45 }), p.cafes.length);
    const cols = [new THREE.Color("#e8564a"), new THREE.Color("#3c83c9"), new THREE.Color("#f0b840"), new THREE.Color("#4da36f")];

    p.cafes.forEach(([x, , z], i) => {
      const y = Math.max(0.35, sampler.sample(x, z));
      dummy.position.set(x + 2.5, y, z + 2.5);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pInst.setMatrixAt(i, dummy.matrix);
      uInst.setMatrixAt(i, dummy.matrix);
      uInst.setColorAt(i, cols[i % cols.length]);
    });
    pInst.instanceMatrix.needsUpdate = true;
    uInst.instanceMatrix.needsUpdate = true;
    if (uInst.instanceColor) uInst.instanceColor.needsUpdate = true;
    group.add(pInst, uInst);
  }

  // 4b. REAL Road-Edge Vintage Streetlamps (393 lamps across City of Zug — 3 instanced draw calls!)
  if (p.streetlamps && p.streetlamps.length > 0) {
    const ironMat = new THREE.MeshStandardMaterial({ color: "#36404a", roughness: 0.4, metalness: 0.55 });
    const glowMat = new THREE.MeshStandardMaterial({
      color: "#fff8d8",
      emissive: "#ffd566",
      emissiveIntensity: 1.45,
      roughness: 0.18,
    });
    const lpPoleGeo = new THREE.CylinderGeometry(0.08, 0.13, 3.8, 6);
    lpPoleGeo.translate(0, 1.9, 0);
    const lpGlobeGeo = new THREE.SphereGeometry(0.32, 8, 6);
    lpGlobeGeo.translate(0, 3.95, 0);
    const lpCapGeo = new THREE.ConeGeometry(0.44, 0.32, 6);
    lpCapGeo.translate(0, 4.26, 0);

    const lpPoleInst = new THREE.InstancedMesh(lpPoleGeo, ironMat, p.streetlamps.length);
    const lpGlobeInst = new THREE.InstancedMesh(lpGlobeGeo, glowMat, p.streetlamps.length);
    const lpCapInst = new THREE.InstancedMesh(lpCapGeo, ironMat, p.streetlamps.length);

    p.streetlamps.forEach(([x, , z], i) => {
      const y = Math.max(0.35, sampler.sample(x, z));
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      lpPoleInst.setMatrixAt(i, dummy.matrix);
      lpGlobeInst.setMatrixAt(i, dummy.matrix);
      lpCapInst.setMatrixAt(i, dummy.matrix);
    });
    lpPoleInst.instanceMatrix.needsUpdate = true;
    lpGlobeInst.instanceMatrix.needsUpdate = true;
    lpCapInst.instanceMatrix.needsUpdate = true;
    lpPoleInst.computeBoundingSphere();
    lpGlobeInst.computeBoundingSphere();
    lpCapInst.computeBoundingSphere();
    group.add(lpPoleInst, lpGlobeInst, lpCapInst);
  }

  // 4c. Official swisstopo Wanderwege Yellow Swiss Hiking Trail Signposts (Gelbe Wegweiser!)
  if (p.trailSigns && p.trailSigns.length > 0) {
    const postMat = new THREE.MeshStandardMaterial({ color: "#8c969e", roughness: 0.42, metalness: 0.55 });
    const yellowSignMat = new THREE.MeshStandardMaterial({ color: "#f6c619", roughness: 0.38 });
    const redTipMat = new THREE.MeshStandardMaterial({ color: "#d92b2b", roughness: 0.4 });

    const spPostGeo = new THREE.CylinderGeometry(0.07, 0.09, 2.75, 6);
    spPostGeo.translate(0, 1.375, 0);
    const spBlade1Geo = new THREE.BoxGeometry(1.25, 0.26, 0.08);
    spBlade1Geo.translate(0.42, 2.48, 0);
    const spBlade2Geo = new THREE.BoxGeometry(0.08, 0.24, 1.15);
    spBlade2Geo.translate(0, 2.18, 0.38);
    const spTipGeo = new THREE.BoxGeometry(0.28, 0.27, 0.09);
    spTipGeo.translate(0.92, 2.48, 0);

    const postInst = new THREE.InstancedMesh(spPostGeo, postMat, p.trailSigns.length);
    const b1Inst = new THREE.InstancedMesh(spBlade1Geo, yellowSignMat, p.trailSigns.length);
    const b2Inst = new THREE.InstancedMesh(spBlade2Geo, yellowSignMat, p.trailSigns.length);
    const tipInst = new THREE.InstancedMesh(spTipGeo, redTipMat, p.trailSigns.length);
    postInst.castShadow = true;

    p.trailSigns.forEach((ts, i) => {
      const y = Math.max(0.35, sampler.sample(ts.x, ts.z));
      dummy.position.set(ts.x, y, ts.z);
      dummy.rotation.set(0, ts.yaw, 0);
      dummy.scale.set(1.15, 1.15, 1.15);
      dummy.updateMatrix();
      postInst.setMatrixAt(i, dummy.matrix);
      b1Inst.setMatrixAt(i, dummy.matrix);
      b2Inst.setMatrixAt(i, dummy.matrix);
      tipInst.setMatrixAt(i, dummy.matrix);
    });
    postInst.instanceMatrix.needsUpdate = true;
    b1Inst.instanceMatrix.needsUpdate = true;
    b2Inst.instanceMatrix.needsUpdate = true;
    tipInst.instanceMatrix.needsUpdate = true;
    postInst.computeBoundingSphere();
    b1Inst.computeBoundingSphere();
    b2Inst.computeBoundingSphere();
    tipInst.computeBoundingSphere();
    group.add(postInst, b1Inst, b2Inst, tipInst);
  }

  // 4d. Rustic Swiss Alpine Split-Rail Timber Pasture Fences along Zugerberg Wanderwege!
  if (p.alpineFences && p.alpineFences.length > 0) {
    const fPostGeo = new THREE.CylinderGeometry(0.1, 0.12, 1.15, 6);
    fPostGeo.translate(0, 0.55, 0);
    const fRail1Geo = new THREE.BoxGeometry(0.09, 0.12, 3.8);
    fRail1Geo.translate(0, 0.88, 1.8);
    const fRail2Geo = new THREE.BoxGeometry(0.09, 0.12, 3.8);
    fRail2Geo.translate(0, 0.48, 1.8);

    const fpInst = new THREE.InstancedMesh(fPostGeo, darkWoodMat, p.alpineFences.length);
    const fr1Inst = new THREE.InstancedMesh(fRail1Geo, woodMat, p.alpineFences.length);
    const fr2Inst = new THREE.InstancedMesh(fRail2Geo, woodMat, p.alpineFences.length);

    p.alpineFences.forEach((fn, i) => {
      const y = Math.max(0.35, sampler.sample(fn.x, fn.z));
      dummy.position.set(fn.x, y, fn.z);
      dummy.rotation.set(0, fn.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      fpInst.setMatrixAt(i, dummy.matrix);
      fr1Inst.setMatrixAt(i, dummy.matrix);
      fr2Inst.setMatrixAt(i, dummy.matrix);
    });
    fpInst.instanceMatrix.needsUpdate = true;
    fr1Inst.instanceMatrix.needsUpdate = true;
    fr2Inst.instanceMatrix.needsUpdate = true;
    fpInst.computeBoundingSphere();
    fr1Inst.computeBoundingSphere();
    fr2Inst.computeBoundingSphere();
    group.add(fpInst, fr1Inst, fr2Inst);
  }

  // 4e. Authentic Swiss Golden-Yellow Pedestrian Zebra Crosswalks ('Gelbe Fussgängerstreifen' — 1 single draw call!)
  if (p.crosswalks && p.crosswalks.length > 0) {
    const bars: THREE.BufferGeometry[] = [];
    for (let b = -2; b <= 2; b++) {
      const bar = new THREE.BoxGeometry(0.95, 0.05, 3.4);
      bar.translate(b * 1.35, 0.08, 0);
      bars.push(bar);
    }
    const cwGeo = mergeGeometries(bars, false);
    bars.forEach((b) => b.dispose());
    const cwMat = new THREE.MeshStandardMaterial({ color: "#f6c71a", roughness: 0.55 });
    const cwInst = new THREE.InstancedMesh(cwGeo, cwMat, p.crosswalks.length);
    cwInst.receiveShadow = true;

    p.crosswalks.forEach((cw, i) => {
      const y = Math.max(0.35, sampler.sample(cw.x, cw.z));
      dummy.position.set(cw.x, y, cw.z);
      // Zebra bars run parallel to road traffic (along Z in local frame), laid side-by-side across the road width (X)!
      dummy.rotation.set(0, cw.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      cwInst.setMatrixAt(i, dummy.matrix);
    });
    cwInst.instanceMatrix.needsUpdate = true;
    cwInst.computeBoundingSphere();
    group.add(cwInst);
  }

  // 5. Ambient Bobbing Toy Sailboats scattered across Lake Zug (v4 ORIGIN_N = 1224000)
  const boats: { mesh: THREE.Group; baseY: number; phase: number; speed: number }[] = [];
  const hullColors = ["#f4f6f9", "#e85d56", "#3d85c6", "#f5be41", "#57b887", "#e8844c"];
  const sailMat = new THREE.MeshStandardMaterial({ color: "#fffcf4", roughness: 0.45, side: THREE.DoubleSide });
  const spots: [number, number][] = [
    [-760, -820], [-920, -480], [-690, -140], [-1120, 360], [-1320, 1080],
    [-1240, 1680], [-1180, -1280], [-1420, -860], [-1380, -120], [-1390, 820],
    [-1410, 1920], [-1080, -1620],
  ];
  spots.forEach(([bx, bz], i) => {
    if (sampler.sample(bx, bz) > 0.2) return;
    const bg = new THREE.Group();
    const hull = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 1.0, 6.8),
      new THREE.MeshStandardMaterial({ color: hullColors[i % hullColors.length], roughness: 0.32 })
    );
    hull.position.y = 0.28;
    hull.castShadow = true;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 6.8, 6), darkWoodMat);
    mast.position.set(0, 3.6, 0.1);
    const sailGeo = new THREE.ConeGeometry(2.4, 5.4, 3);
    sailGeo.scale(0.14, 1, 1);
    const sail = new THREE.Mesh(sailGeo, sailMat);
    sail.position.set(0, 3.8, -0.65);
    sail.castShadow = true;
    bg.add(hull, mast, sail);
    bg.position.set(bx, 0.32, bz);
    bg.rotation.y = (i * 1.15) % (Math.PI * 2);
    group.add(bg);
    boats.push({ mesh: bg, baseY: 0.32, phase: i * 1.3, speed: 1.2 + (i % 3) * 0.2 });
  });

  return {
    group,
    update: (elapsed: number) => {
      for (const b of boats) {
        b.mesh.position.y = b.baseY + Math.sin(elapsed * b.speed + b.phase) * 0.16;
        b.mesh.rotation.z = Math.sin(elapsed * b.speed * 0.8 + b.phase) * 0.06;
        b.mesh.rotation.x = Math.cos(elapsed * b.speed * 0.7 + b.phase) * 0.04;
      }
    },
  };
}
