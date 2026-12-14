import * as THREE from "three";
import { GlobalTerrainSampler, TransitStop, WorldManifest } from "./types";

export interface TransitSystem {
  group: THREE.Group;
  markersGroup: THREE.Group;
  setMarkersVisible: (v: boolean) => void;
  setNightFactor: (f: number) => void;
  update: (elapsed: number) => void;
  findNearestStop: (x: number, z: number) => { stop: TransitStop; dist: number } | null;
}

/** Exact arc-length parameterized piecewise polyline sampler so trains ride the EXACT rails! */
class ExactTrackPath {
  private pts: THREE.Vector3[] = [];
  private cumLen: number[] = [];
  public readonly totalLength: number = 0;

  constructor(
    rawPts: [number, number, number][],
    yOffset = 0.55,
    groundY?: (x: number, z: number) => number
  ) {
    if (rawPts.length < 2) return;
    let acc = 0;
    for (let i = 0; i < rawPts.length; i++) {
      // groundY keeps vehicles on rails that were raised to clear the drawn terrain mesh.
      const baseY = groundY ? Math.max(rawPts[i][1], groundY(rawPts[i][0], rawPts[i][2])) : rawPts[i][1];
      const p = new THREE.Vector3(rawPts[i][0], baseY + yOffset, rawPts[i][2]);
      if (i > 0) acc += p.distanceTo(this.pts[i - 1]);
      this.pts.push(p);
      this.cumLen.push(acc);
    }
    this.totalLength = acc;
  }

  public sampleAtDist(dist: number, outPos: THREE.Vector3, outDir: THREE.Vector3) {
    if (this.pts.length < 2 || this.totalLength <= 0) return;
    const d = Math.max(0, Math.min(this.totalLength, dist));
    // Binary search segment
    let lo = 0;
    let hi = this.cumLen.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.cumLen[mid] <= d) lo = mid;
      else hi = mid - 1;
    }
    const segStart = this.cumLen[lo];
    const segLen = Math.max(1e-4, this.cumLen[lo + 1] - segStart);
    const t = (d - segStart) / segLen;
    outPos.lerpVectors(this.pts[lo], this.pts[lo + 1], t);
    outDir.subVectors(this.pts[lo + 1], this.pts[lo]).normalize();
  }
}

/**
 * True Carved-Bed Railway & Aligned Public Transport System for City of Zug + Zugerberg:
 * - Every ballast bed, wooden sleeper & steel rail sits flush on the carved 4m DEM (zero underground clipping!)
 * - Animated 3-car SBB train & Zugerbergbahn funicular ride the EXACT stitched real rail vertices!
 * - All BAV Bus Shelters & Train Platforms align cleanly to their real road/rail tangent yaw!
 */
export function buildTransitSystem(
  manifest: WorldManifest,
  sampler: GlobalTerrainSampler
): TransitSystem {
  const group = new THREE.Group();
  const markersGroup = new THREE.Group();
  group.add(markersGroup);

  const ballastPos: number[] = [];
  const ballastNorm: number[] = [];
  const railPos: number[] = [];
  const railNorm: number[] = [];
  const sleeperTransforms: { x: number; y: number; z: number; yaw: number; pitch: number }[] = [];
  const pierTransforms: { x: number; y: number; z: number; yaw: number }[] = [];
  const deckPos: number[] = [];
  const deckNorm: number[] = [];

  /** Vertical concrete fascia hanging below a bridge deck edge. */
  const pushFascia = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    nx: number, nz: number,
    depth: number
  ) => {
    deckPos.push(
      x0, y0, z0, x1, y1, z1, x0, y0 - depth, z0,
      x1, y1, z1, x1, y1 - depth, z1, x0, y0 - depth, z0
    );
    for (let k = 0; k < 6; k++) deckNorm.push(nx, 0, nz);
  };

  const pushRibbon = (
    positions: number[],
    normals: number[],
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    nx: number, nz: number,
    halfW: number
  ) => {
    positions.push(
      x0 + nx * halfW, y0, z0 + nz * halfW,
      x0 - nx * halfW, y0, z0 - nz * halfW,
      x1 + nx * halfW, y1, z1 + nz * halfW,
      x0 - nx * halfW, y0, z0 - nz * halfW,
      x1 - nx * halfW, y1, z1 - nz * halfW,
      x1 + nx * halfW, y1, z1 + nz * halfW
    );
    for (let k = 0; k < 6; k++) normals.push(0, 1, 0);
  };

  const chunkSize = manifest.meta.chunkSize;
  for (const track of manifest.railTracks) {
    if (track.pts.length < 2) continue;
    // The drawn terrain is ~8 m triangles, coarser than the 4 m carved bed, so on steep or curving
    // stretches it can rise above a ribbon that only follows the heightmap. Tracks are
    // resampled to <= 3 m and each vertex is kept above the drawn mesh across the full bed width.
    // Bridge pieces carry the real rail level (the ground under them is left uncarved), so the same
    // rule is harmless there and keeps them flush with the surface pieces they join.
    let pts = track.pts;
    {
      const halfBed = track.kind === "funicular" ? 1.85 : 2.35;
      const dense: [number, number, number][] = [];
      for (let i = 0; i < track.pts.length - 1; i++) {
        const [ax, ay, az] = track.pts[i];
        const [bx, by, bz] = track.pts[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.4) continue;
        const sx = (-(bz - az) / len) * halfBed;
        const sz = ((bx - ax) / len) * halfBed;
        const n = Math.max(1, Math.ceil(len / 3));
        const last = i === track.pts.length - 2;
        for (let k = 0; k < (last ? n + 1 : n); k++) {
          const t = k / n;
          const x = ax + (bx - ax) * t;
          const z = az + (bz - az) * t;
          const y = Math.max(
            ay + (by - ay) * t,
            sampler.sampleRenderedMesh(x, z, chunkSize),
            sampler.sampleRenderedMesh(x + sx, z + sz, chunkSize),
            sampler.sampleRenderedMesh(x - sx, z - sz, chunkSize)
          );
          dense.push([x, y, z]);
        }
      }
      if (dense.length < 2) continue;
      pts = dense;
    }
    const isFunicular = track.kind === "funicular";
    const ballastHalfW = isFunicular ? 1.85 : 2.35;
    const gaugeHalf = isFunicular ? 0.65 : 0.85;
    // Track sits cleanly above our carved 4m rail bed (+0.38m ballast, +0.56m steel rails) -> NEVER clips under terrain!
    // Bridges use the same lift: their heights are the surveyed rail level, so deck and embankment meet flush.
    const yLift = 0.38;

    // Piers only under long viaducts (every ~30 m, clear of both abutments). Short spans such as a
    // road underpass stay open: a row of piers there would stand in the road.
    let bridgeLen = 0;
    if (track.bridge) {
      for (let i = 0; i < pts.length - 1; i++) {
        bridgeLen += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2]);
      }
    }
    const pierCount = bridgeLen > 60 ? Math.floor(bridgeLen / 30) : 0;
    const pierStep = pierCount > 0 ? bridgeLen / (pierCount + 1) : 0;
    let nextPierAt = pierStep;
    let bridgeAcc = 0;

    let sleeperAcc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, py0, z0] = pts[i];
      const [x1, py1, z1] = pts[i + 1];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 0.4) continue;

      const y0 = Math.max(py0, sampler.sample(x0, z0)) + yLift;
      const y1 = Math.max(py1, sampler.sample(x1, z1)) + yLift;
      const nx = -dz / segLen;
      const nz = dx / segLen;

      pushRibbon(ballastPos, ballastNorm, x0, y0, z0, x1, y1, z1, nx, nz, ballastHalfW);

      for (const side of [-gaugeHalf, gaugeHalf]) {
        const ox = nx * side;
        const oz = nz * side;
        pushRibbon(
          railPos, railNorm,
          x0 + ox, y0 + 0.18, z0 + oz,
          x1 + ox, y1 + 0.18, z1 + oz,
          nx, nz, 0.14
        );
      }

      const yaw = Math.atan2(dx, dz);
      const pitch = -Math.atan2(y1 - y0, segLen);
      sleeperAcc += segLen;
      const step = 2.4;
      if (sleeperAcc >= step) {
        const count = Math.floor(sleeperAcc / step);
        for (let k = 0; k < count; k++) {
          const t = (k + 0.5) / count;
          sleeperTransforms.push({
            x: x0 + dx * t,
            y: y0 + (y1 - y0) * t + 0.09,
            z: z0 + dz * t,
            yaw,
            pitch,
          });
        }
        sleeperAcc %= step;
      }

      if (track.bridge) {
        // Side steel bridge girders along elevated rail viaducts!
        for (const gSide of [-ballastHalfW - 0.18, ballastHalfW + 0.18]) {
          const gx0 = x0 + nx * gSide;
          const gz0 = z0 + nz * gSide;
          const gx1 = x1 + nx * gSide;
          const gz1 = z1 + nz * gSide;
          pushRibbon(railPos, railNorm, gx0, y0 + 0.65, gz0, gx1, y1 + 0.65, gz1, nx, nz, 0.16);
        }
        // Deck edges: a 1.1 m concrete fascia on both sides so the span reads as a slab, not a sheet.
        for (const fSide of [-1, 1]) {
          const fo = fSide * ballastHalfW;
          pushFascia(
            x0 + nx * fo, y0, z0 + nz * fo,
            x1 + nx * fo, y1, z1 + nz * fo,
            nx * fSide, nz * fSide, 1.1
          );
        }
        while (pierCount > 0 && nextPierAt <= bridgeAcc + segLen && nextPierAt < bridgeLen - 1) {
          const t = (nextPierAt - bridgeAcc) / segLen;
          pierTransforms.push({ x: x0 + dx * t, y: y0 + (y1 - y0) * t, z: z0 + dz * t, yaw });
          nextPierAt += pierStep;
        }
        bridgeAcc += segLen;
      }
    }
  }

  if (ballastPos.length > 0) {
    const bGeo = new THREE.BufferGeometry();
    bGeo.setAttribute("position", new THREE.Float32BufferAttribute(ballastPos, 3));
    bGeo.setAttribute("normal", new THREE.Float32BufferAttribute(ballastNorm, 3));
    const bMesh = new THREE.Mesh(
      bGeo,
      new THREE.MeshStandardMaterial({ color: "#8c867d", roughness: 0.9, side: THREE.DoubleSide })
    );
    bMesh.receiveShadow = true;
    group.add(bMesh);
  }

  if (railPos.length > 0) {
    const rGeo = new THREE.BufferGeometry();
    rGeo.setAttribute("position", new THREE.Float32BufferAttribute(railPos, 3));
    rGeo.setAttribute("normal", new THREE.Float32BufferAttribute(railNorm, 3));
    group.add(
      new THREE.Mesh(
        rGeo,
        new THREE.MeshStandardMaterial({ color: "#dae2ea", roughness: 0.22, metalness: 0.85, side: THREE.DoubleSide })
      )
    );
  }

  if (deckPos.length > 0) {
    const dGeo = new THREE.BufferGeometry();
    dGeo.setAttribute("position", new THREE.Float32BufferAttribute(deckPos, 3));
    dGeo.setAttribute("normal", new THREE.Float32BufferAttribute(deckNorm, 3));
    const dMesh = new THREE.Mesh(
      dGeo,
      new THREE.MeshStandardMaterial({ color: "#bdb6aa", roughness: 0.78, side: THREE.DoubleSide })
    );
    dMesh.receiveShadow = true;
    group.add(dMesh);
  }

  const dummy = new THREE.Object3D();
  if (sleeperTransforms.length > 0) {
    const sGeo = new THREE.BoxGeometry(2.45, 0.14, 0.38);
    const sMat = new THREE.MeshStandardMaterial({ color: "#6b4933", roughness: 0.85 });
    const sInst = new THREE.InstancedMesh(sGeo, sMat, sleeperTransforms.length);
    sleeperTransforms.forEach((s, i) => {
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(s.pitch, s.yaw, 0, "YXZ");
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      sInst.setMatrixAt(i, dummy.matrix);
    });
    sInst.instanceMatrix.needsUpdate = true;
    group.add(sInst);
  }

  if (pierTransforms.length > 0) {
    const pGeo = new THREE.BoxGeometry(3.2, 7.5, 1.6);
    pGeo.translate(0, -3.75, 0);
    const pMat = new THREE.MeshStandardMaterial({ color: "#bdb6aa", roughness: 0.78 });
    const pInst = new THREE.InstancedMesh(pGeo, pMat, pierTransforms.length);
    pierTransforms.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pInst.setMatrixAt(i, dummy.matrix);
    });
    pInst.instanceMatrix.needsUpdate = true;
    group.add(pInst);
  }

  // --- 2. Road/Rail-Aligned Official BAV Public Transport Stops ---
  const busStops = manifest.transitStops.filter((s) => s.mode === "bus");
  const trainStops = manifest.transitStops.filter((s) => s.mode === "train");
  const funStops = manifest.transitStops.filter((s) => s.mode === "funicular");
  const shipStops = manifest.transitStops.filter((s) => s.mode === "ship");

  const blueTransitMat = new THREE.MeshStandardMaterial({ color: "#1d5fa8", roughness: 0.35 });
  const redSbbMat = new THREE.MeshStandardMaterial({ color: "#d92b2b", roughness: 0.35 });
  const yellowHMat = new THREE.MeshStandardMaterial({ color: "#f5c738", roughness: 0.4 });
  const glassShelterMat = new THREE.MeshStandardMaterial({
    color: "#bce6fa",
    roughness: 0.18,
    metalness: 0.15,
    transparent: true,
    opacity: 0.65,
  });
  const woodMat = new THREE.MeshStandardMaterial({ color: "#c48d59", roughness: 0.68 });
  const darkWoodMat = new THREE.MeshStandardMaterial({ color: "#7d5130", roughness: 0.76 });

  // 2a. Bus Shelters aligned parallel to real road tangent!
  if (busStops.length > 0) {
    const roofGeo = new THREE.BoxGeometry(1.5, 0.18, 3.4);
    roofGeo.translate(0, 2.75, 0);
    const backGeo = new THREE.BoxGeometry(0.12, 2.3, 3.2);
    backGeo.translate(-0.62, 1.4, 0);
    const poleGeo = new THREE.CylinderGeometry(0.08, 0.08, 3.1, 6);
    poleGeo.translate(0, 1.55, 2.05);
    const signGeo = new THREE.BoxGeometry(0.14, 0.65, 0.55);
    signGeo.translate(0, 2.85, 2.05);

    const roofInst = new THREE.InstancedMesh(roofGeo, blueTransitMat, busStops.length);
    const backInst = new THREE.InstancedMesh(backGeo, glassShelterMat, busStops.length);
    const poleInst = new THREE.InstancedMesh(poleGeo, blueTransitMat, busStops.length);
    const signInst = new THREE.InstancedMesh(signGeo, yellowHMat, busStops.length);
    roofInst.castShadow = true;

    busStops.forEach((s, i) => {
      const sy = Math.max(0.4, sampler.sample(s.x, s.z));
      // Offset 2.6m to the side of the road centerline so shelters sit neatly on the sidewalk!
      const sideX = -Math.cos(s.yaw) * 2.6;
      const sideZ = Math.sin(s.yaw) * 2.6;
      dummy.position.set(s.x + sideX, sy, s.z + sideZ);
      dummy.rotation.set(0, s.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      roofInst.setMatrixAt(i, dummy.matrix);
      backInst.setMatrixAt(i, dummy.matrix);
      poleInst.setMatrixAt(i, dummy.matrix);
      signInst.setMatrixAt(i, dummy.matrix);
    });
    roofInst.instanceMatrix.needsUpdate = true;
    backInst.instanceMatrix.needsUpdate = true;
    poleInst.instanceMatrix.needsUpdate = true;
    signInst.instanceMatrix.needsUpdate = true;
    group.add(roofInst, backInst, poleInst, signInst);
  }

  // 2b. SBB platforms, shelters and name boards are surveyed swissTLM3D `Perron` outlines now:
  //     see layers/tlmPerrons.layer.ts (asset tlm/perrons.json).

  // 2c. Zugerbergbahn Funicular Boarding Canopies aligned BESIDE the track (never blocking rails or player!)
  for (const s of funStops) {
    const sy = Math.max(0.4, sampler.sample(s.x, s.z));
    const fg = new THREE.Group();
    const sideX = -Math.cos(s.yaw) * 4.2;
    const sideZ = Math.sin(s.yaw) * 4.2;
    fg.position.set(s.x + sideX, sy, s.z + sideZ);
    fg.rotation.y = s.yaw;

    const plat = new THREE.Mesh(
      new THREE.BoxGeometry(3.4, 0.55, 10.5),
      new THREE.MeshStandardMaterial({ color: "#dfd8cc", roughness: 0.78 })
    );
    plat.position.y = 0.28;
    plat.receiveShadow = true;

    const roof = new THREE.Mesh(
      new THREE.BoxGeometry(3.8, 0.28, 10.8),
      new THREE.MeshStandardMaterial({ color: "#b84a32", roughness: 0.48 })
    );
    roof.position.y = 3.85;
    roof.castShadow = true;

    for (const oz of [-4.2, 0, 4.2]) {
      for (const ox of [-1.3, 1.3]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 3.6, 7), darkWoodMat);
        post.position.set(ox, 1.95, oz);
        fg.add(post);
      }
    }
    const zbbSign = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.7, 3.8), blueTransitMat);
    zbbSign.position.set(1.65, 4.2, 0);
    fg.add(plat, roof, zbbSign);
    group.add(fg);
  }

  // 2e. Open-Frame Glass & Steel Zug Bahnhof Hall + Platform Canopies (replaces solid CityGML blocks!)
  const steelMat = new THREE.MeshStandardMaterial({ color: "#364654", roughness: 0.36, metalness: 0.62 });
  const canopyGlassMat = new THREE.MeshStandardMaterial({
    color: "#bfe9ff",
    roughness: 0.14,
    metalness: 0.18,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
  });
  const turrellGlowMat = new THREE.MeshStandardMaterial({
    color: "#ffd6c9",
    emissive: "#ff7c5c",
    emissiveIntensity: 0.55,
    roughness: 0.25,
    transparent: true,
    opacity: 0.72,
  });
  const concretePlatMat = new THREE.MeshStandardMaterial({ color: "#ded9cf", roughness: 0.76 });

  for (const c of manifest.stationCanopies || []) {
    const cx = 0.5 * (c.minX + c.maxX);
    const cz = 0.5 * (c.minZ + c.maxZ);
    const w = Math.max(6, c.maxX - c.minX);
    const d = Math.max(6, c.maxZ - c.minZ);
    const baseY = Math.max(0.45, sampler.sample(cx, cz));
    const clearH = Math.max(5.8, Math.min(11.5, c.roofY - baseY));
    const roofY = baseY + clearH;

    const cg = new THREE.Group();
    if (c.kind === "bahnhof_hall") {
      // Iconic Zug Bahnhof Overarching Glass & Steel Concourse (tracks & trains visible cleanly underneath!)
      const hallW = Math.min(w, 68);
      const hallD = Math.min(d, 168);

      const glassDeck = new THREE.Mesh(new THREE.BoxGeometry(hallW, 0.22, hallD), canopyGlassMat);
      glassDeck.position.set(cx, roofY, cz);
      cg.add(glassDeck);

      // Transverse steel roof trusses & perimeter columns batched into 2 InstancedMeshes (cuts ~180 draw calls -> 2!)
      const trussCount = Math.max(4, Math.floor(hallD / 14));
      const beamGeo = new THREE.BoxGeometry(hallW + 1.2, 0.52, 0.62);
      const beamInst = new THREE.InstancedMesh(beamGeo, steelMat, trussCount + 1);
      beamInst.castShadow = true;

      const colSpecs: { x: number; y: number; z: number; h: number }[] = [];
      for (let ti = 0; ti <= trussCount; ti++) {
        const tz = cz - hallD * 0.5 + (ti / trussCount) * hallD;
        dummy.position.set(cx, roofY + 0.26, tz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        beamInst.setMatrixAt(ti, dummy.matrix);

        if (ti % 2 === 0) {
          for (const sx of [-1, 1]) {
            const px = cx + sx * (hallW * 0.5 - 0.8);
            const py = Math.max(0.45, sampler.sample(px, tz));
            colSpecs.push({ x: px, y: py, z: tz, h: Math.max(2.0, roofY - py) });
          }
        }
      }
      beamInst.instanceMatrix.needsUpdate = true;
      beamInst.computeBoundingSphere();
      cg.add(beamInst);

      if (colSpecs.length > 0) {
        const unitColGeo = new THREE.CylinderGeometry(0.32, 0.38, 1.0, 8);
        const colInst = new THREE.InstancedMesh(unitColGeo, steelMat, colSpecs.length);
        colInst.castShadow = true;
        colSpecs.forEach((cs, idx) => {
          dummy.position.set(cs.x, cs.y + cs.h * 0.5, cs.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, cs.h, 1);
          dummy.updateMatrix();
          colInst.setMatrixAt(idx, dummy.matrix);
        });
        colInst.instanceMatrix.needsUpdate = true;
        colInst.computeBoundingSphere();
        cg.add(colInst);
      }

      // Longitudinal roof edge beams + James Turrell warm coral-sunset translucent light frieze!
      for (const sx of [-1, 1]) {
        const edgeX = cx + sx * (hallW * 0.5);
        const longBeam = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.75, hallD + 1.2), steelMat);
        longBeam.position.set(edgeX, roofY + 0.25, cz);
        cg.add(longBeam);

        const frieze = new THREE.Mesh(new THREE.BoxGeometry(0.24, 1.35, hallD), turrellGlowMat);
        frieze.position.set(edgeX + sx * 0.2, roofY - 0.72, cz);
        cg.add(frieze);
      }

      // Platform decks under the hall come from layers/tlmPerrons.layer.ts (surveyed outlines).

      // Iconic SBB Bahnhof Entrance Signboard & Swiss Station Clock facing Bahnhofplatz (east side)!
      const eastX = cx + hallW * 0.5 + 0.55;
      const signBoard = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.8, 12.5), blueTransitMat);
      signBoard.position.set(eastX, roofY + 1.1, cz + 14);
      const sbbBadge = new THREE.Mesh(new THREE.BoxGeometry(0.52, 1.5, 2.4), redSbbMat);
      sbbBadge.position.set(eastX + 0.05, roofY + 1.1, cz + 18.8);
      const clockFace = new THREE.Mesh(
        new THREE.CylinderGeometry(1.15, 1.15, 0.35, 18),
        new THREE.MeshStandardMaterial({ color: "#ffffff", emissive: "#fff6dc", emissiveIntensity: 0.45 })
      );
      clockFace.rotation.z = Math.PI / 2;
      clockFace.position.set(eastX + 0.22, roofY + 1.1, cz + 6.0);
      cg.add(signBoard, sbbBadge, clockFace);
    } else {
      // Skip small secondary canopies here -> we batch them into 2 global InstancedMeshes right below!
    }
    group.add(cg);
  }

  // Batch all 28 secondary open-air canopies into 3 InstancedMeshes (saves ~170 draw calls!)
  const secCanopies = (manifest.stationCanopies || []).filter((c) => c.kind !== "bahnhof_hall");
  if (secCanopies.length > 0) {
    const unitGlassGeo = new THREE.BoxGeometry(1, 0.2, 1);
    const glassInst = new THREE.InstancedMesh(unitGlassGeo, canopyGlassMat, secCanopies.length);
    const unitColGeo = new THREE.CylinderGeometry(0.18, 0.22, 1, 7);
    const colInst = new THREE.InstancedMesh(unitColGeo, steelMat, secCanopies.length * 4);
    let ci = 0;
    secCanopies.forEach((c, idx) => {
      const cx = 0.5 * (c.minX + c.maxX);
      const cz = 0.5 * (c.minZ + c.maxZ);
      const w = Math.max(4, c.maxX - c.minX);
      const d = Math.max(4, c.maxZ - c.minZ);
      const baseY = Math.max(0.45, sampler.sample(cx, cz));
      const roofY = baseY + Math.max(4.5, Math.min(9.5, c.roofY - baseY));

      dummy.position.set(cx, roofY, cz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(w, 1, d);
      dummy.updateMatrix();
      glassInst.setMatrixAt(idx, dummy.matrix);

      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const px = cx + sx * (w * 0.44);
          const pz = cz + sz * (d * 0.44);
          const py = Math.max(0.45, sampler.sample(px, pz));
          const ch = Math.max(2.5, roofY - py);
          dummy.position.set(px, py + ch * 0.5, pz);
          dummy.scale.set(1, ch, 1);
          dummy.updateMatrix();
          colInst.setMatrixAt(ci++, dummy.matrix);
        }
      }
    });
    glassInst.instanceMatrix.needsUpdate = true;
    colInst.instanceMatrix.needsUpdate = true;
    glassInst.computeBoundingSphere();
    colInst.computeBoundingSphere();
    group.add(glassInst, colInst);
  }

  // 2f. Overhead Swiss SBB Catenary Gantry Portals spaced neatly along the main SBB corridor!
  if (manifest.sbbTrainPath && manifest.sbbTrainPath.length >= 6) {
    const gantryPath = new ExactTrackPath(manifest.sbbTrainPath, 0.38);
    const gantryPos = new THREE.Vector3();
    const gantryDir = new THREE.Vector3();
    const gantryTransforms: { x: number; y: number; z: number; yaw: number }[] = [];
    for (let d = 35; d < gantryPath.totalLength - 35; d += 56) {
      gantryPath.sampleAtDist(d, gantryPos, gantryDir);
      // Skip gantries inside the Zug Bahnhof glass hall where roof trusses carry the wires
      if (gantryPos.x > -440 && gantryPos.x < -330 && gantryPos.z > -1435 && gantryPos.z < -1250) continue;
      gantryTransforms.push({
        x: gantryPos.x,
        y: gantryPos.y,
        z: gantryPos.z,
        yaw: Math.atan2(gantryDir.x, gantryDir.z),
      });
    }
    if (gantryTransforms.length > 0) {
      const mastGeo = new THREE.BoxGeometry(0.26, 6.4, 0.26);
      const leftMast = new THREE.InstancedMesh(mastGeo, steelMat, gantryTransforms.length);
      const rightMast = new THREE.InstancedMesh(mastGeo, steelMat, gantryTransforms.length);
      const beamGeo = new THREE.BoxGeometry(7.6, 0.28, 0.28);
      const crossBeam = new THREE.InstancedMesh(beamGeo, steelMat, gantryTransforms.length);

      gantryTransforms.forEach((g, idx) => {
        const nx = Math.cos(g.yaw);
        const nz = -Math.sin(g.yaw);
        dummy.rotation.set(0, g.yaw, 0);
        dummy.scale.set(1, 1, 1);

        dummy.position.set(g.x - nx * 3.6, g.y + 3.1, g.z - nz * 3.6);
        dummy.updateMatrix();
        leftMast.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(g.x + nx * 3.6, g.y + 3.1, g.z + nz * 3.6);
        dummy.updateMatrix();
        rightMast.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(g.x, g.y + 6.15, g.z);
        dummy.updateMatrix();
        crossBeam.setMatrixAt(idx, dummy.matrix);
      });
      leftMast.instanceMatrix.needsUpdate = true;
      rightMast.instanceMatrix.needsUpdate = true;
      crossBeam.instanceMatrix.needsUpdate = true;
      leftMast.computeBoundingSphere();
      rightMast.computeBoundingSphere();
      crossBeam.computeBoundingSphere();
      group.add(leftMast, rightMast, crossBeam);
    }
  }

  // 2g. 3D Arched Road & Footway Bridges (stone/asphalt deck + raised stone/timber parapets + piers!)
  const bridgeDeckPos: number[] = [];
  const bridgeDeckNorm: number[] = [];
  const bridgeParapetPos: number[] = [];
  const bridgeParapetNorm: number[] = [];
  const bridgePierPts: { x: number; y: number; z: number; w: number; h: number; yaw: number }[] = [];

  // Vertical double-sided wall strip between yLo and yHi (stream bank works).
  const pushWall = (
    positions: number[],
    normals: number[],
    x0: number, z0: number, x1: number, z1: number,
    y0Lo: number, y0Hi: number, y1Lo: number, y1Hi: number
  ) => {
    const len = Math.hypot(x1 - x0, z1 - z0) || 1;
    const nx = -(z1 - z0) / len;
    const nz = (x1 - x0) / len;
    positions.push(x0, y0Lo, z0, x0, y0Hi, z0, x1, y1Hi, z1, x0, y0Lo, z0, x1, y1Hi, z1, x1, y1Lo, z1);
    for (let k = 0; k < 6; k++) normals.push(nx, 0, nz);
  };

  for (const br of manifest.roadBridges || []) {
    const pts = br.pts;
    if (pts.length < 2) continue;
    // Surveyed (swissTLM3D) bridges carry their carriageway width; deck adds a narrow kerb each side.
    const halfW = br.w ? br.w * 0.5 + 0.4 : br.kind === "foot" ? 1.65 : 3.4;
    let sincePier = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0, z0] = pts[i];
      const [x1, y1, z1] = pts[i + 1];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 0.4) continue;
      const nx = -dz / len;
      const nz = dx / len;
      pushRibbon(bridgeDeckPos, bridgeDeckNorm, x0, y0, z0, x1, y1, z1, nx, nz, halfW);
      for (const side of [-halfW - 0.16, halfW + 0.16]) {
        pushRibbon(
          bridgeParapetPos,
          bridgeParapetNorm,
          x0 + nx * side,
          y0 + 0.55,
          z0 + nz * side,
          x1 + nx * side,
          y1 + 0.55,
          z1 + nz * side,
          nx,
          nz,
          0.2
        );
      }
      // Piers only where the deck clears the ground by > 1.5 m, at most every ~12 m, reaching the ground.
      sincePier += len;
      if (i > 0 && sincePier >= 12) {
        const clear = y0 - sampler.sample(x0, z0);
        if (clear > 1.5) {
          bridgePierPts.push({ x: x0, y: y0, z: z0, w: halfW * 1.35, h: clear + 0.6, yaw: Math.atan2(-nz, nx) });
          sincePier = 0;
        }
      }
    }
  }

  // swissTLM3D stream bank works (Gewaesserverbauung): low stone walls, drawn with the parapets.
  for (const wall of manifest.streamBankWalls || []) {
    for (let i = 0; i < wall.length - 1; i++) {
      const [x0, y0, z0] = wall[i];
      const [x1, y1, z1] = wall[i + 1];
      if (Math.hypot(x1 - x0, z1 - z0) < 0.3) continue;
      pushWall(bridgeParapetPos, bridgeParapetNorm, x0, z0, x1, z1, y0 - 1.4, y0 + 0.5, y1 - 1.4, y1 + 0.5);
    }
  }

  if (bridgeDeckPos.length > 0 || bridgeParapetPos.length > 0) {
    const bdGeo = new THREE.BufferGeometry();
    bdGeo.setAttribute("position", new THREE.Float32BufferAttribute(bridgeDeckPos, 3));
    bdGeo.setAttribute("normal", new THREE.Float32BufferAttribute(bridgeDeckNorm, 3));
    const bdMesh = new THREE.Mesh(
      bdGeo,
      new THREE.MeshStandardMaterial({ color: "#787e87", roughness: 0.82, side: THREE.DoubleSide })
    );
    bdMesh.castShadow = true;
    bdMesh.receiveShadow = true;
    group.add(bdMesh);

    const bpGeo = new THREE.BufferGeometry();
    bpGeo.setAttribute("position", new THREE.Float32BufferAttribute(bridgeParapetPos, 3));
    bpGeo.setAttribute("normal", new THREE.Float32BufferAttribute(bridgeParapetNorm, 3));
    const bpMesh = new THREE.Mesh(
      bpGeo,
      new THREE.MeshStandardMaterial({ color: "#d5cec0", roughness: 0.72, side: THREE.DoubleSide })
    );
    bpMesh.castShadow = true;
    group.add(bpMesh);
  }

  if (bridgePierPts.length > 0) {
    const rpGeo = new THREE.BoxGeometry(1.0, 5.5, 1.2);
    rpGeo.translate(0, -2.75, 0);
    const rpInst = new THREE.InstancedMesh(
      rpGeo,
      new THREE.MeshStandardMaterial({ color: "#c4bdb0", roughness: 0.76 }),
      bridgePierPts.length
    );
    bridgePierPts.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(p.w, p.h / 5.5, 1);
      dummy.updateMatrix();
      rpInst.setMatrixAt(i, dummy.matrix);
    });
    rpInst.instanceMatrix.needsUpdate = true;
    rpInst.computeBoundingSphere();
    group.add(rpInst);
  }

  // 2h. Sculpted Swiss Stone Horseshoe Tunnel Portals (where rails & roads enter mountain/underpass tunnels!)
  const portalStoneMat = new THREE.MeshStandardMaterial({ color: "#c9c1b2", roughness: 0.76 });
  const portalTrimMat = new THREE.MeshStandardMaterial({ color: "#e5dfd2", roughness: 0.65 });
  const portalDarkMat = new THREE.MeshStandardMaterial({ color: "#12161c", roughness: 0.95 });

  for (const tp of manifest.tunnelPortals || []) {
    const pg = new THREE.Group();
    // Portals sit at the surveyed road/rail level (swissTLM3D), not on the terrain.
    const py = Math.max(0.45, tp.y ?? sampler.sample(tp.x, tp.z));
    pg.position.set(tp.x, py, tp.z);
    pg.rotation.y = tp.yaw;

    const isRail = tp.kind === "rail";
    const boreW = tp.w ?? (isRail ? 5.6 : 6.4);
    const boreH = isRail ? 5.4 : boreW < 4.5 ? 3.0 : 4.8;

    // Stone headwall pillars + top lintel arch + capstone cornice + angled wing walls
    for (const sx of [-1, 1]) {
      const jamb = new THREE.Mesh(new THREE.BoxGeometry(2.0, boreH + 1.4, 2.2), portalStoneMat);
      jamb.position.set(sx * (boreW * 0.5 + 0.95), (boreH + 1.4) * 0.5 - 0.3, 0);
      jamb.castShadow = true;
      pg.add(jamb);

      const wing = new THREE.Mesh(new THREE.BoxGeometry(3.2, boreH * 0.72, 1.2), portalStoneMat);
      wing.position.set(sx * (boreW * 0.5 + 2.8), boreH * 0.32, -1.0);
      wing.rotation.y = -sx * 0.36;
      wing.castShadow = true;
      pg.add(wing);
    }

    const lintel = new THREE.Mesh(new THREE.BoxGeometry(boreW + 4.1, 2.1, 2.3), portalStoneMat);
    lintel.position.set(0, boreH + 1.2, 0);
    lintel.castShadow = true;

    const cornice = new THREE.Mesh(new THREE.BoxGeometry(boreW + 4.7, 0.45, 2.65), portalTrimMat);
    cornice.position.set(0, boreH + 2.35, 0);

    const archRing = new THREE.Mesh(
      new THREE.CylinderGeometry(boreW * 0.52, boreW * 0.52, 2.42, 14, 1, false, 0, Math.PI),
      portalTrimMat
    );
    archRing.rotation.z = -Math.PI / 2;
    archRing.rotation.y = Math.PI / 2;
    archRing.position.set(0, boreH * 0.62, 0);

    // Deep pitch-dark tunnel bore interior
    const boreBox = new THREE.Mesh(new THREE.BoxGeometry(boreW, boreH * 0.85, 2.8), portalDarkMat);
    boreBox.position.set(0, boreH * 0.42, 0.35);
    const boreArch = new THREE.Mesh(
      new THREE.CylinderGeometry(boreW * 0.48, boreW * 0.48, 2.8, 14),
      portalDarkMat
    );
    boreArch.rotation.x = Math.PI / 2;
    boreArch.position.set(0, boreH * 0.62, 0.35);

    pg.add(lintel, cornice, archRing, boreBox, boreArch);
    group.add(pg);
  }

  // 2d. Official SGZ Lake Zug Ship Docks
  for (const s of shipStops) {
    let shoreX = s.x;
    for (let x = s.x + 40; x >= s.x - 90; x -= 2) {
      if (sampler.sample(x, s.z) < 0.35) {
        shoreX = x;
        break;
      }
    }
    const pierLen = 26;
    const pier = new THREE.Group();
    const deck = new THREE.Mesh(new THREE.BoxGeometry(pierLen, 0.48, 5.4), woodMat);
    deck.position.set(shoreX - pierLen * 0.45, 0.92, s.z);
    deck.castShadow = true;
    deck.receiveShadow = true;
    pier.add(deck);
    for (let i = 0; i < 6; i++) {
      const px = shoreX + 1.5 - i * 4.6;
      for (const sz of [-2.3, 2.3]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 3.5, 8), darkWoodMat);
        post.position.set(px, 0.35, s.z + sz);
        post.castShadow = true;
        pier.add(post);
      }
    }
    const buoy = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.16, 8, 16), redSbbMat);
    buoy.position.set(shoreX - pierLen * 0.88, 1.35, s.z + 2.0);
    buoy.rotation.x = Math.PI / 2;
    pier.add(buoy);
    group.add(pier);
  }

  // --- 3. Toggleable Sleek Floating Transit Stop Badges (never collide with trains or canopies!) ---
  const allStops = manifest.transitStops;
  if (allStops.length > 0) {
    const beaconGeo = new THREE.CylinderGeometry(0.12, 0.12, 4.2, 6);
    beaconGeo.translate(0, 6.6, 0);
    const orbGeo = new THREE.OctahedronGeometry(0.95, 1);
    orbGeo.translate(0, 9.4, 0);

    const bInst = new THREE.InstancedMesh(
      beaconGeo,
      new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.55 }),
      allStops.length
    );
    const oInst = new THREE.InstancedMesh(orbGeo, new THREE.MeshBasicMaterial({ color: "#ffffff" }), allStops.length);

    const colTrain = new THREE.Color("#e83838");
    const colFun = new THREE.Color("#ff8c1a");
    const colShip = new THREE.Color("#1ec8e8");
    const colBus = new THREE.Color("#ffd22e");

    allStops.forEach((s, i) => {
      const sy = Math.max(0.4, sampler.sample(s.x, s.z));
      const sc = s.mode === "bus" ? 0.62 : 1.05;
      const sideX = s.mode === "ship" ? 0 : -Math.cos(s.yaw) * 3.2;
      const sideZ = s.mode === "ship" ? 0 : Math.sin(s.yaw) * 3.2;
      dummy.position.set(s.x + sideX, sy, s.z + sideZ);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      bInst.setMatrixAt(i, dummy.matrix);
      oInst.setMatrixAt(i, dummy.matrix);
      const c = s.mode === "train" ? colTrain : s.mode === "funicular" ? colFun : s.mode === "ship" ? colShip : colBus;
      bInst.setColorAt(i, c);
      oInst.setColorAt(i, c);
    });
    bInst.instanceMatrix.needsUpdate = true;
    oInst.instanceMatrix.needsUpdate = true;
    bInst.computeBoundingSphere();
    oInst.computeBoundingSphere();
    if (bInst.instanceColor) bInst.instanceColor.needsUpdate = true;
    if (oInst.instanceColor) oInst.instanceColor.needsUpdate = true;
    markersGroup.add(bInst, oInst);
  }

  // --- 4. EXACT Track-Following SBB Train, Zugerbergbahn Funicular, ZVB City Buses & SGZ MS Zug Lake Steamers! ---
  const vehicleWinMat = new THREE.MeshStandardMaterial({
    color: "#2b4a66",
    roughness: 0.15,
    metalness: 0.45,
    emissive: "#ffcf75",
    emissiveIntensity: 0.22,
  });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: "#fffbe6",
    emissive: "#ffe082",
    emissiveIntensity: 1.4,
    roughness: 0.2,
  });

  const buildTrainCar = (primaryHex: string, stripeHex: string, len = 11.2) => {
    const cg = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(2.75, 3.0, len),
      new THREE.MeshStandardMaterial({ color: primaryHex, roughness: 0.32 })
    );
    body.position.y = 1.95;
    body.castShadow = true;
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(2.84, 0.68, len + 0.08),
      new THREE.MeshStandardMaterial({ color: stripeHex, roughness: 0.3 })
    );
    stripe.position.y = 1.32;
    const winBand = new THREE.Mesh(new THREE.BoxGeometry(2.82, 1.0, len - 1.2), vehicleWinMat);
    winBand.position.y = 2.45;
    const roof = new THREE.Mesh(
      new THREE.BoxGeometry(2.5, 0.32, len - 0.3),
      new THREE.MeshStandardMaterial({ color: "#cfd6de", roughness: 0.4 })
    );
    roof.position.y = 3.6;
    cg.add(body, stripe, winBand, roof);
    return cg;
  };

  // Chunky Swiss ZVB (Zugerland Verkehrsbetriebe) white-and-blue electric city bus!
  const buildZvbBus = () => {
    const bg = new THREE.Group();
    const whiteMat = new THREE.MeshStandardMaterial({ color: "#f6f8fb", roughness: 0.32 });
    const zvbBlueMat = new THREE.MeshStandardMaterial({ color: "#1c63b8", roughness: 0.35 });
    const tireMat = new THREE.MeshStandardMaterial({ color: "#262b30", roughness: 0.85 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(2.55, 2.75, 10.6), whiteMat);
    body.position.y = 1.72;
    body.castShadow = true;
    const lowerSkirt = new THREE.Mesh(new THREE.BoxGeometry(2.61, 0.72, 10.66), zvbBlueMat);
    lowerSkirt.position.y = 0.85;
    const winBand = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.05, 9.6), vehicleWinMat);
    winBand.position.y = 2.15;
    const roofPack = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.34, 6.2), whiteMat);
    roofPack.position.y = 3.24;
    const headSign = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.32, 10.7), headlightMat);
    headSign.position.y = 2.86;
    bg.add(body, lowerSkirt, winBand, roofPack, headSign);

    const wheelGeo = new THREE.CylinderGeometry(0.46, 0.46, 2.72, 10);
    wheelGeo.rotateZ(Math.PI / 2);
    for (const wz of [-3.3, 3.3]) {
      const w = new THREE.Mesh(wheelGeo, tireMat);
      w.position.set(0, 0.46, wz);
      bg.add(w);
    }
    return bg;
  };

  // Official SGZ 2-Deck Lake Zug Passenger Steamer ('MS Zug') with Swiss stern flag & V-foam wake!
  const buildLakeSteamer = () => {
    const sg = new THREE.Group();
    const hullWhite = new THREE.MeshStandardMaterial({ color: "#f7f9fc", roughness: 0.28 });
    const navyStripe = new THREE.MeshStandardMaterial({ color: "#1a4d8c", roughness: 0.36 });
    const deckTeak = new THREE.MeshStandardMaterial({ color: "#c9925b", roughness: 0.65 });
    const swissRed = new THREE.MeshStandardMaterial({ color: "#e02424", roughness: 0.38 });
    const pureWhite = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.3 });

    // Main hull + tapered bow prism + navy SGZ stripe
    const hull = new THREE.Mesh(new THREE.BoxGeometry(5.2, 1.65, 16.5), hullWhite);
    hull.position.set(0, 0.78, -1.2);
    hull.castShadow = true;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(5.32, 0.42, 16.6), navyStripe);
    stripe.position.set(0, 0.42, -1.2);

    const bow = new THREE.Mesh(new THREE.ConeGeometry(3.68, 6.2, 4), hullWhite);
    bow.rotation.x = Math.PI / 2;
    bow.rotation.z = Math.PI / 4;
    bow.scale.set(1.0, 1.0, 0.45);
    bow.position.set(0, 0.78, 10.1);
    bow.castShadow = true;

    // Lower panoramic passenger salon
    const salon = new THREE.Mesh(new THREE.BoxGeometry(4.5, 1.75, 13.4), hullWhite);
    salon.position.set(0, 2.35, -1.0);
    salon.castShadow = true;
    const salonWin = new THREE.Mesh(new THREE.BoxGeometry(4.6, 1.05, 12.2), vehicleWinMat);
    salonWin.position.set(0, 2.45, -1.0);

    // Upper teak sun-deck + captain's wheelhouse bridge + blue/white canopy awning
    const sunDeck = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.22, 14.2), deckTeak);
    sunDeck.position.set(0, 3.32, -1.0);
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.55, 3.4), hullWhite);
    bridge.position.set(0, 4.15, 3.8);
    bridge.castShadow = true;
    const bridgeWin = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.78, 3.5), vehicleWinMat);
    bridgeWin.position.set(0, 4.3, 3.85);

    const awning = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.18, 8.6), navyStripe);
    awning.position.set(0, 4.82, -2.6);
    const awningTop = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.12, 8.4), pureWhite);
    awningTop.position.set(0, 4.94, -2.6);
    for (const sx of [-1.9, 1.9]) {
      for (const sz of [-6.2, -2.6, 1.0]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 1.45, 6), pureWhite);
        post.position.set(sx, 4.1, sz);
        sg.add(post);
      }
    }

    // Mast + radar + Swiss Red Flag with White Cross at the stern!
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 2.6, 6), pureWhite);
    mast.position.set(0, 5.9, 4.0);
    const flagPole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 2.4, 6), pureWhite);
    flagPole.position.set(0, 2.6, -9.4);
    flagPole.rotation.x = -0.25;
    const flag = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.05, 1.35), swissRed);
    flag.position.set(0, 3.45, -10.15);
    const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.22, 0.72), pureWhite);
    crossH.position.set(0, 3.45, -10.15);
    const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.72, 0.22), pureWhite);
    crossV.position.set(0, 3.45, -10.15);

    // Trailing white foam V-wake ribbons on the water surface (sleek miniature wake!)
    const wakeMat = new THREE.MeshBasicMaterial({
      color: "#ffffff",
      transparent: true,
      opacity: 0.46,
      side: THREE.DoubleSide,
    });
    for (const side of [-1, 1]) {
      const wakeArm = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 11.5), wakeMat);
      wakeArm.rotation.x = -Math.PI / 2;
      wakeArm.rotation.z = side * 0.24;
      wakeArm.position.set(side * 3.5, -0.02, -14.2);
      sg.add(wakeArm);
    }

    sg.add(
      hull, stripe, bow, salon, salonWin, sunDeck,
      bridge, bridgeWin, awning, awningTop,
      mast, flagPole, flag, crossH, crossV
    );
    return sg;
  };

  const drawnGroundY = (x: number, z: number) => sampler.sampleRenderedMesh(x, z, chunkSize);
  const sbbPath = new ExactTrackPath(manifest.sbbTrainPath, 0.56, drawnGroundY);
  const zbbPath = new ExactTrackPath(manifest.zbbFunicularPath, 0.56, drawnGroundY);

  const sbbCars = sbbPath.totalLength > 50
    ? [buildTrainCar("#f5f7fa", "#d92b2b", 11.2), buildTrainCar("#f5f7fa", "#d92b2b", 11.2), buildTrainCar("#f5f7fa", "#d92b2b", 11.2)]
    : [];
  sbbCars.forEach((c) => group.add(c));

  const zbbCar = zbbPath.totalLength > 50 ? buildTrainCar("#2c74c7", "#ffffff", 9.2) : null;
  if (zbbCar) group.add(zbbCar);

  // ZVB City Buses on real stitched Zug avenues!
  const zvbBuses: { mesh: THREE.Group; path: ExactTrackPath; speed: number; phase: number }[] = [];
  (manifest.busRoutes || []).forEach((rPts, idx) => {
    const bp = new ExactTrackPath(rPts, 0.22);
    if (bp.totalLength > 120) {
      const busMesh = buildZvbBus();
      group.add(busMesh);
      zvbBuses.push({ mesh: busMesh, path: bp, speed: 0.045 + idx * 0.008, phase: idx * 2.1 });
    }
  });

  // SGZ Lake Zug Passenger Steamers:
  // 1) 'MS Zug' gliding smoothly 17m offshore right across the center foreground Lake Zug water at Seepromenade!
  const harborPromenadeRoute: [number, number, number][] = [
    [-522, 0.24, -600],
    [-512, 0.24, -580],
    [-504, 0.24, -564],
  ];
  const msZugHarborPath = new ExactTrackPath(harborPromenadeRoute, 0.04);
  const msZugShip = buildLakeSteamer();
  group.add(msZugShip);

  // 2) 'MS Rigi' cruising the full official BAV SGZ Bahnhofsteg -> Landsgemeindeplatz -> Oberwil route!
  const fullShipPath = manifest.shipRoute && manifest.shipRoute.length >= 2
    ? new ExactTrackPath(manifest.shipRoute, 0.04)
    : null;
  const msRigiShip = fullShipPath && fullShipPath.totalLength > 100 ? buildLakeSteamer() : null;
  if (msRigiShip) group.add(msRigiShip);

  const tmpPos = new THREE.Vector3();
  const tmpDir = new THREE.Vector3();
  const tmpTarget = new THREE.Vector3();

  return {
    group,
    markersGroup,
    setMarkersVisible: (v: boolean) => {
      markersGroup.visible = v;
    },
    setNightFactor: (f: number) => {
      vehicleWinMat.emissiveIntensity = 0.22 + f * 1.45;
      headlightMat.emissiveIntensity = 1.2 + f * 1.3;
    },
    update: (elapsed: number) => {
      // SBB 3-car train follows the EXACT stitched SBB railway polyline millimeter-for-millimeter!
      if (sbbCars.length > 0 && sbbPath.totalLength > 50) {
        const margin = 24;
        const span = Math.max(10, sbbPath.totalLength - margin * 2);
        const centerDist = margin + (0.5 - 0.5 * Math.cos(elapsed * 0.065)) * span;
        for (let i = 0; i < sbbCars.length; i++) {
          const carDist = centerDist + (i - 1) * 12.2;
          sbbPath.sampleAtDist(carDist, tmpPos, tmpDir);
          sbbCars[i].position.copy(tmpPos);
          tmpTarget.copy(tmpPos).add(tmpDir);
          sbbCars[i].lookAt(tmpTarget);
        }
      }

      // Zugerbergbahn funicular follows the EXACT stitched funicular mountain track!
      if (zbbCar && zbbPath.totalLength > 50) {
        const margin = 12;
        const span = Math.max(10, zbbPath.totalLength - margin * 2);
        const dist = margin + (0.5 - 0.5 * Math.cos(elapsed * 0.09)) * span;
        zbbPath.sampleAtDist(dist, tmpPos, tmpDir);
        zbbCar.position.copy(tmpPos);
        tmpTarget.copy(tmpPos).add(tmpDir);
        zbbCar.lookAt(tmpTarget);
      }

      // ZVB Swiss City Buses gliding along real stitched Zug avenues!
      for (const b of zvbBuses) {
        const margin = 16;
        const span = Math.max(10, b.path.totalLength - margin * 2);
        const rawPhase = elapsed * b.speed + b.phase;
        const dist = margin + (0.5 - 0.5 * Math.cos(rawPhase)) * span;
        const forward = Math.sin(rawPhase) >= 0;
        b.path.sampleAtDist(dist, tmpPos, tmpDir);
        if (!forward) tmpDir.negate();
        b.mesh.position.copy(tmpPos);
        tmpTarget.copy(tmpPos).add(tmpDir);
        b.mesh.lookAt(tmpTarget);
      }

      // MS Zug gliding smoothly past Landsgemeindeplatz / Seepromenade pier!
      if (msZugHarborPath.totalLength > 20) {
        const ph = elapsed * 0.08 + 1.15; // starts right off Landsgemeindeplatz pier!
        const dist = (0.5 - 0.5 * Math.cos(ph)) * msZugHarborPath.totalLength;
        const fwd = Math.sin(ph) >= 0;
        msZugHarborPath.sampleAtDist(dist, tmpPos, tmpDir);
        if (!fwd) tmpDir.negate();
        msZugShip.position.set(tmpPos.x, tmpPos.y + Math.sin(elapsed * 1.6) * 0.08, tmpPos.z);
        tmpTarget.copy(msZugShip.position).add(tmpDir);
        msZugShip.lookAt(tmpTarget);
      }

      // MS Rigi cruising the full Lake Zug shipping lane (Bahnhofsteg -> Landsgemeindeplatz -> Oberwil)!
      if (msRigiShip && fullShipPath) {
        const ph = elapsed * 0.032 + 2.4;
        const dist = (0.5 - 0.5 * Math.cos(ph)) * fullShipPath.totalLength;
        const fwd = Math.sin(ph) >= 0;
        fullShipPath.sampleAtDist(dist, tmpPos, tmpDir);
        if (!fwd) tmpDir.negate();
        msRigiShip.position.set(tmpPos.x, tmpPos.y + Math.sin(elapsed * 1.5 + 1.2) * 0.09, tmpPos.z);
        tmpTarget.copy(msRigiShip.position).add(tmpDir);
        msRigiShip.lookAt(tmpTarget);
      }
    },
    findNearestStop: (x: number, z: number) => {
      let best: TransitStop | null = null;
      let bestD = Infinity;
      for (const s of allStops) {
        const d = Math.hypot(x - s.x, z - s.z);
        if (d < bestD) {
          bestD = d;
          best = s;
        }
      }
      return best ? { stop: best, dist: bestD } : null;
    },
  };
}
