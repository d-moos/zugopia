import * as THREE from "three";
import { touchInput } from "./touchInput";
import { GlobalTerrainSampler } from "./types";
import { ChunkManager } from "./chunkManager";

export type TravelMode = "walk" | "bike" | "boat" | "heli";

/**
 * Playable Swiss Chibi Explorer with 4 travel modes across the 48 km² Zug + Baar + Zugerberg world:
 * - Walk (WASD + Shift sprint + Space hop)
 * - Swiss Bicycle (Press C -> 5x speed on land!)
 * - Lake Zug Boat (Press X near Lake Zug -> launches a chunky Zug toy boat with V-wake!)
 * - Swiss REGA Helicopter (Press V anywhere -> fly freely over Zug, Baar & Zugerberg!)
 */
export class ChibiExplorerV3 {
  public readonly group = new THREE.Group();
  public readonly position = new THREE.Vector3();
  public mode: TravelMode = "walk";
  public nearLake = false;
  public inputEnabled = true;

  public onModeChange?: (mode: TravelMode) => void;
  public onLakePromptChange?: (canLaunch: boolean, mode: TravelMode) => void;

  private bodyRoot = new THREE.Group();
  private riderGroup = new THREE.Group();
  private bikeGroup = new THREE.Group();
  private boatGroup = new THREE.Group();
  private heliGroup = new THREE.Group();
  private mainRotor = new THREE.Group();
  private tailRotor = new THREE.Group();
  private groundShadow = new THREE.Mesh();
  private wakeGroup = new THREE.Group();
  private wakePuffs: { mesh: THREE.Mesh; life: number; vx: number; vz: number }[] = [];
  private frontWheel = new THREE.Group();
  private rearWheel = new THREE.Group();
  private head = new THREE.Group();
  private leftArm = new THREE.Mesh();
  private rightArm = new THREE.Mesh();
  private leftLeg = new THREE.Mesh();
  private rightLeg = new THREE.Mesh();
  private leftEye = new THREE.Mesh();
  private rightEye = new THREE.Mesh();

  private keys = new Set<string>();
  private yaw = 0;

  /** Facing in radians (0 = +z / south), for the HUD radar. */
  public get heading(): number {
    return this.yaw;
  }
  private walkCycle = 0;
  private wheelSpin = 0;
  private hopVel = 0;
  private hopOffset = 0;
  private blinkTimer = 2.5;
  private wakeTimer = 0;
  private lakeCheckTimer = 0;
  private heliAlt = 28; // desired world Y while flying

  private sampler: GlobalTerrainSampler;
  private chunks: ChunkManager;

  constructor(
    spawn: [number, number],
    sampler: GlobalTerrainSampler,
    chunks: ChunkManager
  ) {
    this.sampler = sampler;
    this.chunks = chunks;

    this.buildModel();
    this.teleport(spawn[0], spawn[1]);

    window.addEventListener("keydown", (e) => {
      if (!this.inputEnabled) return;
      const k = e.code;
      if (
        k === "Space" ||
        k === "ArrowUp" ||
        k === "ArrowDown" ||
        k === "ArrowLeft" ||
        k === "ArrowRight"
      ) {
        e.preventDefault();
      }
      this.keys.add(k);

      if (k === "KeyC" && !e.repeat) {
        this.toggleBike();
      }
      if (k === "KeyX" && !e.repeat) {
        this.toggleBoat();
      }
      if (k === "KeyV" && !e.repeat) {
        this.toggleHeli();
      }
      if (k === "Space") this.hop();
    });

    window.addEventListener("keyup", (e) => {
      this.keys.delete(e.code);
    });

    const clearKeys = () => this.keys.clear();
    window.addEventListener("blur", clearKeys);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) clearKeys();
    });
  }

  public setInputEnabled(enabled: boolean) {
    this.inputEnabled = enabled;
    if (!enabled) {
      this.keys.clear();
    }
  }

  /** Small jump on foot or by bike. */
  public hop() {
    if (this.inputEnabled && this.mode !== "boat" && this.mode !== "heli" && this.hopOffset <= 0.01) {
      this.hopVel = this.mode === "bike" ? 8.5 : 7.4;
    }
  }

  public toggleBike(): TravelMode {
    if (this.mode === "heli") {
      this.toggleHeli();
    }
    if (this.mode === "boat") {
      const shore = this.sampler.findNearbyShore(this.position.x, this.position.z, 90);
      if (!shore) return this.mode;
      this.standAt(shore[0], shore[1], 0.4);
      this.setMode("bike");
      return this.mode;
    }
    this.setMode(this.mode === "bike" ? "walk" : "bike");
    if (this.hopOffset <= 0.05) this.hopVel = 4.8;
    return this.mode;
  }

  public toggleBoat(): boolean {
    if (this.mode === "heli") {
      const waterPt = this.sampler.findNearbyWater(this.position.x, this.position.z, 60);
      if (!waterPt) return false;
      this.position.set(waterPt[0], 0.24, waterPt[1]);
      this.setMode("boat");
      return true;
    }
    if (this.mode === "boat") {
      const shore = this.sampler.findNearbyShore(this.position.x, this.position.z, 650);
      if (shore) {
        this.standAt(shore[0], shore[1], 0.4);
        this.setMode("walk");
        this.hopVel = 5.0;
        return true;
      }
      return false;
    }

    const waterPt = this.sampler.findNearbyWater(this.position.x, this.position.z, 42);
    if (!waterPt) return false;
    let wx = waterPt[0];
    let wz = waterPt[1];
    if (this.sampler.isLakeAt(wx - 6, wz, 0.16)) wx -= 6;
    this.position.set(wx, 0.24, wz);
    this.setMode("boat");
    return true;
  }

  public toggleHeli(): boolean {
    if (this.mode === "heli") {
      // Land cleanly on ground below (or launch boat if hovering right over Lake Zug!)
      const gnd = this.sampler.sample(this.position.x, this.position.z);
      if (gnd <= 0.22 && this.sampler.isLakeAt(this.position.x, this.position.z, 0.22)) {
        this.position.y = 0.24;
        this.setMode("boat");
        return false;
      }
      this.standAt(this.position.x, this.position.z, 0.35);
      // Push out if landing directly on top of a building footprint
      if (this.chunks.hitsSolid(this.position.x, this.position.z, ChibiExplorerV3.BODY_RADIUS, this.clearsLowWalls())) {
        this.teleport(this.position.x, this.position.z);
      }
      this.setMode("walk");
      return false;
    }

    // Take off into a smooth hover +24m above current elevation!
    const baseH = this.sampler.standY(this.position.x, this.position.z, 0.3);
    this.heliAlt = Math.max(this.position.y + 18, baseH + 24);
    this.hopOffset = 0;
    this.hopVel = 0;
    this.setMode("heli");
    return true;
  }

  private setMode(next: TravelMode) {
    this.mode = next;
    this.bikeGroup.visible = next === "bike";
    this.boatGroup.visible = next === "boat";
    this.heliGroup.visible = next === "heli";
    this.onModeChange?.(next);
    this.onLakePromptChange?.(this.nearLake, next);
  }

  private buildBikeModel() {
    const frameMat = new THREE.MeshStandardMaterial({ color: "#e03b3b", roughness: 0.3, metalness: 0.25 });
    const chromeMat = new THREE.MeshStandardMaterial({ color: "#e5edf2", roughness: 0.2, metalness: 0.75 });
    const tireMat = new THREE.MeshStandardMaterial({ color: "#2a2e33", roughness: 0.8 });
    const leatherMat = new THREE.MeshStandardMaterial({ color: "#7a4929", roughness: 0.65 });
    const basketMat = new THREE.MeshStandardMaterial({ color: "#d6a465", roughness: 0.78 });
    const lampMat = new THREE.MeshStandardMaterial({ color: "#fff8c7", emissive: "#ffe078", emissiveIntensity: 0.8 });

    const makeWheel = () => {
      const wg = new THREE.Group();
      const tire = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.09, 10, 20), tireMat);
      tire.rotation.y = Math.PI / 2;
      tire.castShadow = true;
      wg.add(tire);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.035, 8, 18), chromeMat);
      rim.rotation.y = Math.PI / 2;
      wg.add(rim);
      for (let i = 0; i < 4; i++) {
        const spoke = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.68, 5), chromeMat);
        spoke.rotation.x = (i / 4) * Math.PI;
        wg.add(spoke);
      }
      return wg;
    };

    this.rearWheel = makeWheel();
    this.rearWheel.position.set(0, 0.44, -0.62);
    this.frontWheel = makeWheel();
    this.frontWheel.position.set(0, 0.44, 0.64);
    this.bikeGroup.add(this.rearWheel, this.frontWheel);

    const seatTube = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.78, 8), frameMat);
    seatTube.position.set(0, 0.76, -0.2);
    seatTube.rotation.x = -0.28;
    const topTube = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.78, 8), frameMat);
    topTube.position.set(0, 0.88, 0.12);
    topTube.rotation.x = Math.PI / 2 + 0.12;
    const downTube = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.82, 8), frameMat);
    downTube.position.set(0, 0.66, 0.18);
    downTube.rotation.x = Math.PI / 2 - 0.45;
    const fork = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.84, 8), frameMat);
    fork.position.set(0, 0.82, 0.54);
    fork.rotation.x = -0.24;
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.86, 8), chromeMat);
    bar.rotation.z = Math.PI / 2;
    bar.position.set(0, 1.2, 0.44);
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.1, 0.36), leatherMat);
    saddle.position.set(0, 1.12, -0.3);
    const basket = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.28, 0.3), basketMat);
    basket.position.set(0, 1.04, 0.72);
    const headlight = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 8), lampMat);
    headlight.position.set(0, 1.02, 0.9);

    this.bikeGroup.add(seatTube, topTube, downTube, fork, bar, saddle, basket, headlight);
    this.bikeGroup.visible = false;
    this.bodyRoot.add(this.bikeGroup);
  }

  private buildBoatModel() {
    // Cozy Pokopia / Link's Awakening Swiss Lake Zug wooden cruiser boat (facing +Z)
    const hullWhiteMat = new THREE.MeshStandardMaterial({ color: "#f8fafc", roughness: 0.28 });
    const hullBlueMat = new THREE.MeshStandardMaterial({ color: "#2874c7", roughness: 0.3 }); // Zug blue stripe!
    const woodDeckMat = new THREE.MeshStandardMaterial({ color: "#c98f55", roughness: 0.62 });
    const glassMat = new THREE.MeshStandardMaterial({ color: "#7ad6f5", roughness: 0.15, metalness: 0.3, transparent: true, opacity: 0.75 });
    const flagMat = new THREE.MeshStandardMaterial({ color: "#e03535", roughness: 0.45 });

    // Chunky toy hull + tapered bow
    const hull = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.62, 2.7), hullWhiteMat);
    hull.position.set(0, 0.26, -0.1);
    hull.castShadow = true;
    const bow = new THREE.Mesh(new THREE.ConeGeometry(1.1, 1.25, 4), hullWhiteMat);
    bow.rotation.x = Math.PI / 2;
    bow.rotation.y = Math.PI / 4;
    bow.scale.set(1.0, 1.0, 0.44);
    bow.position.set(0, 0.26, 1.78);
    bow.castShadow = true;

    // Zug blue racing stripe
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.18, 2.74), hullBlueMat);
    stripe.position.set(0, 0.36, -0.1);

    // Warm wooden deck & seating bench
    const deck = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.12, 2.5), woodDeckMat);
    deck.position.set(0, 0.56, -0.1);
    const bench = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.22, 0.52), woodDeckMat);
    bench.position.set(0, 0.7, -0.35);

    // Cute curved windshield & wooden steering wheel
    const shield = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.48, 0.08), glassMat);
    shield.position.set(0, 0.9, 0.72);
    shield.rotation.x = -0.38;
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.035, 6, 14), woodDeckMat);
    wheel.position.set(0, 0.92, 0.46);
    wheel.rotation.x = 0.45;

    // Tiny Swiss flag waving at the stern + outboard motor
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.15, 6), hullWhiteMat);
    pole.position.set(0.48, 1.12, -1.32);
    const flag = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.34, 0.52), flagMat);
    flag.position.set(0.48, 1.52, -1.56);
    const motor = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.55, 0.38),
      new THREE.MeshStandardMaterial({ color: "#3d4752", roughness: 0.4 })
    );
    motor.position.set(0, 0.35, -1.55);

    this.boatGroup.add(hull, bow, stripe, deck, bench, shield, wheel, pole, flag, motor);
    this.boatGroup.visible = false;
    this.bodyRoot.add(this.boatGroup);

    // Pre-allocate white foam wake puffs in world space (added to group root!)
    const puffGeo = new THREE.SphereGeometry(0.45, 7, 6);
    const puffMat = new THREE.MeshBasicMaterial({ color: "#f5feff", transparent: true, opacity: 0.7 });
    for (let i = 0; i < 18; i++) {
      const m = new THREE.Mesh(puffGeo, puffMat.clone());
      m.visible = false;
      this.wakeGroup.add(m);
      this.wakePuffs.push({ mesh: m, life: 0, vx: 0, vz: 0 });
    }
  }

  private buildHeliModel() {
    // Cozy Toy Swiss REGA Red-and-White Rescue Helicopter (facing +Z)
    const redMat = new THREE.MeshStandardMaterial({ color: "#e03131", roughness: 0.28, metalness: 0.12 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: "#f7f9fc", roughness: 0.3 });
    const darkMat = new THREE.MeshStandardMaterial({ color: "#2d343c", roughness: 0.45, metalness: 0.4 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: "#8ce0ff",
      roughness: 0.12,
      metalness: 0.25,
      transparent: true,
      opacity: 0.62,
    });
    const rotorBlurMat = new THREE.MeshBasicMaterial({
      color: "#eef6ff",
      transparent: true,
      opacity: 0.26,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    // Main bulbous toy cabin body
    const cabin = new THREE.Mesh(new THREE.CapsuleGeometry(0.82, 0.95, 10, 16), redMat);
    cabin.rotation.x = Math.PI / 2;
    cabin.scale.set(1.05, 1.0, 0.95);
    cabin.position.set(0, 1.08, 0.05);
    cabin.castShadow = true;

    // White belly stripe + Swiss cross emblem on both sides
    const belly = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.26, 1.65), whiteMat);
    belly.position.set(0, 0.72, 0.05);

    for (const side of [-0.87, 0.87]) {
      const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.34, 0.12), whiteMat);
      c1.position.set(side, 1.05, -0.35);
      const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, 0.34), whiteMat);
      c2.position.set(side, 1.05, -0.35);
      this.heliGroup.add(c1, c2);
    }

    // Curved bubble cockpit canopy at front (chibi sits visible inside!)
    const bubble = new THREE.Mesh(
      new THREE.SphereGeometry(0.84, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.58),
      glassMat
    );
    bubble.rotation.x = Math.PI / 2 - 0.15;
    bubble.position.set(0, 1.12, 0.58);

    // Tail boom & vertical stabilizer fin
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.26, 2.3, 10), redMat);
    boom.rotation.x = Math.PI / 2;
    boom.position.set(0, 1.18, -1.75);
    boom.castShadow = true;

    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.85, 0.55), whiteMat);
    fin.position.set(0, 1.5, -2.75);
    fin.rotation.x = -0.25;
    fin.castShadow = true;

    const hStab = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.08, 0.32), redMat);
    hStab.position.set(0, 1.18, -2.35);

    // Twin landing skids
    for (const sx of [-0.72, 0.72]) {
      const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 2.3, 8), darkMat);
      skid.rotation.x = Math.PI / 2;
      skid.position.set(sx, 0.12, 0.15);
      skid.castShadow = true;
      this.heliGroup.add(skid);

      for (const sz of [-0.45, 0.65]) {
        const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.65, 6), darkMat);
        strut.position.set(sx * 0.82, 0.42, sz);
        strut.rotation.z = sx > 0 ? 0.35 : -0.35;
        this.heliGroup.add(strut);
      }
    }

    // Rotor mast + fast-spinning 4-blade main rotor + translucent blur disc!
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.16, 0.52, 8), darkMat);
    mast.position.set(0, 2.02, 0.0);

    this.mainRotor.position.set(0, 2.28, 0.0);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.14, 10), darkMat);
    this.mainRotor.add(hub);
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.04, 2.45), darkMat);
      blade.rotation.y = (i / 4) * Math.PI * 2;
      blade.position.set(Math.sin(blade.rotation.y) * 1.22, 0, Math.cos(blade.rotation.y) * 1.22);
      this.mainRotor.add(blade);
    }
    const blurDisc = new THREE.Mesh(new THREE.CircleGeometry(2.48, 28), rotorBlurMat);
    blurDisc.rotation.x = -Math.PI / 2;
    this.mainRotor.add(blurDisc);

    // Spinning tail rotor
    this.tailRotor.position.set(0.14, 1.52, -2.75);
    for (let i = 0; i < 2; i++) {
      const tb = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.68, 0.1), whiteMat);
      tb.rotation.x = (i / 2) * Math.PI;
      this.tailRotor.add(tb);
    }

    this.heliGroup.add(cabin, belly, bubble, boom, fin, hStab, mast, this.mainRotor, this.tailRotor);
    this.heliGroup.visible = false;
    this.bodyRoot.add(this.heliGroup);
  }

  public getWakeGroup(): THREE.Group {
    return this.wakeGroup;
  }

  private buildModel() {
    this.bodyRoot.scale.setScalar(1.55);
    this.group.add(this.bodyRoot);
    this.bodyRoot.add(this.riderGroup);
    this.buildBikeModel();
    this.buildBoatModel();
    this.buildHeliModel();

    const skinMat = new THREE.MeshStandardMaterial({ color: "#ffe1c6", roughness: 0.48 });
    const tunicMat = new THREE.MeshStandardMaterial({ color: "#3d8be0", roughness: 0.5 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: "#3b4c5e", roughness: 0.65 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: "#c94c38", roughness: 0.45 });
    const hairMat = new THREE.MeshStandardMaterial({ color: "#69442e", roughness: 0.55 });
    const hatMat = new THREE.MeshStandardMaterial({ color: "#e03e36", roughness: 0.45 });
    const packMat = new THREE.MeshStandardMaterial({ color: "#5fb865", roughness: 0.55 });
    const eyeMat = new THREE.MeshStandardMaterial({ color: "#1f2429", roughness: 0.2 });
    const cheekMat = new THREE.MeshStandardMaterial({ color: "#ff9ea8", roughness: 0.6 });

    this.groundShadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.75, 16),
      new THREE.MeshBasicMaterial({ color: "#1d2b36", transparent: true, opacity: 0.25, depthWrite: false })
    );
    this.groundShadow.rotation.x = -Math.PI / 2;
    this.groundShadow.position.y = 0.08;
    this.group.add(this.groundShadow);

    const legGeo = new THREE.CapsuleGeometry(0.15, 0.28, 6, 10);
    this.leftLeg = new THREE.Mesh(legGeo, pantsMat);
    this.leftLeg.position.set(-0.18, 0.34, 0);
    this.leftLeg.castShadow = true;
    const lShoe = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), shoeMat);
    lShoe.scale.set(1.0, 0.72, 1.3);
    lShoe.position.set(0, -0.22, 0.06);
    this.leftLeg.add(lShoe);
    this.rightLeg = this.leftLeg.clone();
    this.rightLeg.position.x = 0.18;
    this.riderGroup.add(this.leftLeg, this.rightLeg);

    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.34, 8, 14), tunicMat);
    torso.position.y = 0.85;
    torso.castShadow = true;
    this.riderGroup.add(torso);

    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.48, 0.24), packMat);
    pack.position.set(0, 0.88, -0.34);
    pack.castShadow = true;
    this.riderGroup.add(pack);

    const scarf = new THREE.Mesh(
      new THREE.TorusGeometry(0.28, 0.09, 8, 16),
      new THREE.MeshStandardMaterial({ color: "#fff2cc", roughness: 0.65 })
    );
    scarf.rotation.x = Math.PI / 2;
    scarf.position.set(0, 1.18, 0);
    this.riderGroup.add(scarf);

    const armGeo = new THREE.CapsuleGeometry(0.12, 0.28, 6, 10);
    this.leftArm = new THREE.Mesh(armGeo, tunicMat);
    this.leftArm.position.set(-0.42, 0.92, 0);
    this.leftArm.rotation.z = 0.28;
    this.leftArm.castShadow = true;
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), skinMat);
    hand.position.y = -0.22;
    this.leftArm.add(hand);
    this.rightArm = this.leftArm.clone();
    this.rightArm.position.x = 0.42;
    this.rightArm.rotation.z = -0.28;
    this.riderGroup.add(this.leftArm, this.rightArm);

    this.head.position.set(0, 1.58, 0);
    const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.46, 18, 16), skinMat);
    cranium.scale.set(1.04, 0.98, 1.0);
    cranium.castShadow = true;
    this.head.add(cranium);

    const eyeGeo = new THREE.SphereGeometry(0.055, 8, 8);
    this.leftEye = new THREE.Mesh(eyeGeo, eyeMat);
    this.leftEye.position.set(-0.15, 0.02, 0.42);
    this.rightEye = new THREE.Mesh(eyeGeo, eyeMat);
    this.rightEye.position.set(0.15, 0.02, 0.42);
    this.head.add(this.leftEye, this.rightEye);

    const cheekGeo = new THREE.SphereGeometry(0.07, 8, 8);
    const lCheek = new THREE.Mesh(cheekGeo, cheekMat);
    lCheek.scale.set(1.2, 0.7, 0.5);
    lCheek.position.set(-0.25, -0.07, 0.39);
    const rCheek = lCheek.clone();
    rCheek.position.x = 0.25;
    this.head.add(lCheek, rCheek);

    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 1.4 + Math.PI * 0.8;
      const puff = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), hairMat);
      puff.position.set(Math.cos(a) * 0.36, 0.1 + (i % 2) * 0.08, Math.sin(a) * 0.36);
      this.head.add(puff);
    }

    const hat = new THREE.Mesh(new THREE.SphereGeometry(0.48, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.56), hatMat);
    hat.position.set(0, 0.08, -0.02);
    hat.rotation.x = -0.18;
    hat.castShadow = true;
    this.head.add(hat);

    const whiteMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.4 });
    const cross1 = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.06, 0.06), whiteMat);
    cross1.position.set(0, 0.36, 0.34);
    const cross2 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.18, 0.06), whiteMat);
    cross2.position.set(0, 0.36, 0.34);
    this.head.add(cross1, cross2);

    this.riderGroup.add(this.head);
  }

  public teleport(x: number, z: number) {
    if (this.mode === "boat" || this.mode === "heli") {
      this.setMode("walk");
    }
    let tx = x;
    let tz = z;
    if (this.isLandBlocked(tx, tz)) {
      for (let r = 4; r <= 72; r += 4) {
        let found = false;
        for (let a = 0; a < 12; a++) {
          const ang = (a / 12) * Math.PI * 2;
          const cx = x + Math.cos(ang) * r;
          const cz = z + Math.sin(ang) * r;
          if (!this.isLandBlocked(cx, cz)) {
            tx = cx;
            tz = cz;
            found = true;
            break;
          }
        }
        if (found) break;
      }
    }
    this.standAt(tx, tz, 0.35);
    this.group.position.copy(this.position);
  }

  /** How much of the height of the feet is a stair, quay or pier on top of the ground (m). */
  private stepped = 0;
  /** The feet rise onto such a step, or drop off it, no faster than this (m/s), or the figure would jump. */
  private static readonly STEP_SPEED = 5;

  private standAt(x: number, z: number, min: number): void {
    this.position.set(x, this.sampler.footY(x, z, min), z);
    this.stepped = this.position.y - this.sampler.standOnDrawn(x, z, min);
  }

  private inBounds(x: number, z: number): boolean {
    return (
      x > this.sampler.minX + 18 &&
      x < this.sampler.maxX - 18 &&
      z > this.sampler.minZ + 18 &&
      z < this.sampler.maxZ - 18
    );
  }

  /** Body radius used against building footprints (walk & bike), so walls are never clipped into. */
  private static readonly BODY_RADIUS = 0.4;
  private readonly pushOut = { x: 0, z: 0 };

  /** Mid-hop and high enough to clear a surveyed low wall (they stand 0.5-0.9 m above ground). */
  private clearsLowWalls(): boolean {
    return this.hopOffset > 0.6;
  }

  private isTerrainBlocked(x: number, z: number): boolean {
    if (!this.inBounds(x, z)) return true;
    return this.sampler.isLakeAt(x, z, 0.2399); // stay dry on land
  }

  private isLandBlocked(x: number, z: number): boolean {
    if (this.isTerrainBlocked(x, z)) return true;
    return this.chunks.hitsSolid(x, z, ChibiExplorerV3.BODY_RADIUS, this.clearsLowWalls());
  }

  private isBoatBlocked(x: number, z: number): boolean {
    if (!this.inBounds(x, z)) return true;
    // Boat navigates Lake Zug smoothly; stops at shoreline and offshore bath structures!
    if (!this.sampler.isLakeAt(x, z, 0.32)) return true;
    if (this.chunks.tlm.hitsWaterSolid(this.position.x, this.position.z, 1.1)) return false;
    return this.chunks.tlm.hitsWaterSolid(x, z, 1.1);
  }

  public update(dt: number, elapsed: number, cameraYaw: number) {
    let inputX = 0;
    let inputZ = 0;
    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) inputZ -= 1;
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) inputZ += 1;
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) inputX -= 1;
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) inputX += 1;

    // Touch stick: a half pushed stick walks slowly (keys always give full speed)
    const touch = this.inputEnabled ? touchInput : null;
    let effort = 1;
    if (touch && inputX === 0 && inputZ === 0) {
      inputX = touch.x;
      inputZ = touch.z;
      effort = Math.max(0.3, Math.min(1, Math.hypot(inputX, inputZ)));
    }

    const moving = inputX !== 0 || inputZ !== 0;
    const sprinting = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") || !!touch?.turbo;

    const speed =
      effort *
      (      this.mode === "heli"
        ? sprinting
          ? 165.0
          : 92.0
        : this.mode === "boat"
        ? sprinting
          ? 74.0
          : 48.0
        : this.mode === "bike"
        ? sprinting
          ? 78.0
          : 55.0
        : sprinting
        ? 19.0
        : 11.0);

    let turnDelta = 0;
    const isBlocked = (x: number, z: number) =>
      this.mode === "heli"
        ? !this.inBounds(x, z)
        : this.mode === "boat"
        ? this.isBoatBlocked(x, z)
        : this.isLandBlocked(x, z);

    if (moving) {
      const len = Math.hypot(inputX, inputZ);
      inputX /= len;
      inputZ /= len;

      const sinY = Math.sin(cameraYaw);
      const cosY = Math.cos(cameraYaw);
      const moveX = inputX * cosY + inputZ * sinY;
      const moveZ = -inputX * sinY + inputZ * cosY;

      const totalDist = speed * dt;
      if (this.mode === "heli") {
        const nextX = this.position.x + moveX * totalDist;
        const nextZ = this.position.z + moveZ * totalDist;
        if (this.inBounds(nextX, this.position.z)) this.position.x = nextX;
        if (this.inBounds(this.position.x, nextZ)) this.position.z = nextZ;
      } else {
        const onLand = this.mode !== "boat";
        // Sub-steps no longer than the body radius, so thin walls can never be tunnelled through
        const steps = Math.max(1, Math.ceil(totalDist / (onLand ? ChibiExplorerV3.BODY_RADIUS * 0.75 : 1.5)));
        const stepX = (moveX * totalDist) / steps;
        const stepZ = (moveZ * totalDist) / steps;

        // Never trap the player: if we somehow start inside a footprint (chunk streamed in late,
        // teleport, landing), ignore buildings until we have walked back out.
        // What we escape from depends on what we are standing in:
        //   2 = inside a building / trunk -> ignore all obstacles until out
        //   1 = on a low wall only (landed there after a hop) -> ignore low walls, buildings still block
        const R = ChibiExplorerV3.BODY_RADIUS;
        const air = this.clearsLowWalls();
        const escapeLevel = (): number =>
          !onLand
            ? 0
            : this.chunks.hitsSolid(this.position.x, this.position.z, R, true)
            ? 2
            : !air && this.chunks.hitsSolid(this.position.x, this.position.z, R, false)
            ? 1
            : 0;
        let escaping = escapeLevel();
        const blocked = (x: number, z: number) =>
          escaping === 2
            ? this.isTerrainBlocked(x, z)
            : escaping === 1
            ? this.isTerrainBlocked(x, z) || this.chunks.hitsSolid(x, z, R, true)
            : isBlocked(x, z);

        for (let s = 0; s < steps; s++) {
          if (escaping !== 0 && s > 0) escaping = escapeLevel();
          const nextX = this.position.x + stepX;
          const nextZ = this.position.z + stepZ;
          if (!blocked(nextX, nextZ)) {
            this.position.x = nextX;
            this.position.z = nextZ;
          } else if (
            onLand &&
            escaping !== 2 &&
            this.chunks.pushOutOfSolid(nextX, nextZ, R, air || escaping === 1, this.pushOut) &&
            !blocked(this.pushOut.x, this.pushOut.z)
          ) {
            // Slide along the wall at any angle (footprints are no longer axis-aligned boxes)
            this.position.x = this.pushOut.x;
            this.position.z = this.pushOut.z;
          } else if (!blocked(nextX, this.position.z)) {
            this.position.x = nextX;
          } else if (!blocked(this.position.x, nextZ)) {
            this.position.z = nextZ;
          } else {
            break;
          }
        }
      }

      const targetYaw = Math.atan2(moveX, moveZ);
      let diff = targetYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      turnDelta = diff;
      this.yaw += diff * Math.min(1, dt * (this.mode === "heli" ? 5.5 : this.mode === "boat" ? 6.5 : this.mode === "bike" ? 11 : 14));

      this.walkCycle += dt * (this.mode === "bike" ? 18 : sprinting ? 16 : 11) * (0.4 + 0.6 * effort);
      if (this.mode === "bike") {
        this.wheelSpin += totalDist / 0.65;
      }
    } else {
      this.walkCycle = 0;
    }

    // Hop physics (walk & bike only)
    if (this.mode !== "boat" && this.mode !== "heli" && (this.hopOffset > 0 || this.hopVel !== 0)) {
      this.hopOffset += this.hopVel * dt;
      this.hopVel -= 22.0 * dt;
      if (this.hopOffset <= 0) {
        this.hopOffset = 0;
        this.hopVel = 0;
      }
    }

    // Vertical height update: Heli climb/descend, Boat wave surface, or Land terrain
    const groundBelow = this.sampler.standY(this.position.x, this.position.z, 0.24);
    if (this.mode === "heli") {
      const climbSpeed = sprinting ? 85.0 : 52.0;
      if (this.keys.has("Space") || touch?.up) this.heliAlt += climbSpeed * dt;
      if (this.keys.has("KeyF") || this.keys.has("ControlLeft") || this.keys.has("ControlRight") || touch?.down) {
        this.heliAlt -= climbSpeed * dt;
      }
      // Keep helicopter safely above terrain/water (even climbing up the Zugerberg!) and below 860m ceiling
      const minAlt = groundBelow + 4.5;
      this.heliAlt = Math.max(minAlt, Math.min(860, this.heliAlt));
      const hoverBob = Math.sin(elapsed * 2.8) * 0.22;
      this.position.y += (this.heliAlt + hoverBob - this.position.y) * Math.min(1, dt * 8);
    } else if (this.mode === "boat") {
      const bob = Math.sin(elapsed * 2.4) * 0.12;
      this.position.y = 0.24 + bob;
    } else {
      const { x, z } = this.position;
      const groundY = this.sampler.standOnDrawn(x, z, 0.32);
      const from = this.position.y - this.stepped;
      const step = this.sampler.footY(x, z, 0.32) - groundY - this.stepped;
      const most = ChibiExplorerV3.STEP_SPEED * dt;
      this.stepped += Math.max(-most, Math.min(most, step));
      this.position.y = from + (groundY - from) * Math.min(1, dt * 18) + this.stepped;
    }

    this.group.position.copy(this.position);
    this.bodyRoot.rotation.y = this.yaw;

    // Keep contact shadow projected onto ground/water below!
    if (this.mode === "heli") {
      const agl = Math.max(0, this.position.y - groundBelow);
      this.groundShadow.position.y = -(agl - 0.15);
      const s = Math.max(0.9, 2.2 - agl * 0.008);
      this.groundShadow.scale.set(s, s, 1);
      (this.groundShadow.material as THREE.MeshBasicMaterial).opacity = Math.max(0.06, 0.26 - agl * 0.0018);
    } else {
      this.groundShadow.position.y = 0.08;
      this.groundShadow.scale.set(1, 1, 1);
      (this.groundShadow.material as THREE.MeshBasicMaterial).opacity = 0.25;
    }

    const swing = moving ? Math.sin(this.walkCycle) : 0;

    if (this.mode === "heli") {
      // Chibi pilot seated inside the bubble cockpit!
      this.riderGroup.position.set(0, 0.36, 0.42);
      this.riderGroup.rotation.x = 0.1;
      this.bodyRoot.position.y = 0;

      // Smooth helicopter pitch forward when cruising + roll bank on turns!
      const targetPitch = moving ? (sprinting ? 0.2 : 0.14) : 0.0;
      const targetBank = Math.max(-0.28, Math.min(0.28, -turnDelta * 0.55));
      this.bodyRoot.rotation.x += (targetPitch - this.bodyRoot.rotation.x) * Math.min(1, dt * 6);
      this.bodyRoot.rotation.z += (targetBank - this.bodyRoot.rotation.z) * Math.min(1, dt * 7);

      // Spin main & tail rotors fast!
      this.mainRotor.rotation.y += dt * 28.0;
      this.tailRotor.rotation.x += dt * 36.0;

      this.leftArm.rotation.x = -0.9;
      this.rightArm.rotation.x = -0.9;
      this.leftLeg.rotation.x = -0.9;
      this.rightLeg.rotation.x = -0.9;
    } else if (this.mode === "boat") {
      // Chibi seated happily in the boat helm
      this.riderGroup.position.set(0, 0.42, -0.25);
      this.riderGroup.rotation.x = 0.08;
      this.bodyRoot.position.y = 0;
      const targetBank = Math.max(-0.22, Math.min(0.22, -turnDelta * 0.45));
      this.bodyRoot.rotation.z += (targetBank - this.bodyRoot.rotation.z) * Math.min(1, dt * 8);
      this.bodyRoot.rotation.x = moving ? -0.07 : Math.sin(elapsed * 1.8) * 0.03;

      this.leftArm.rotation.x = -0.95;
      this.rightArm.rotation.x = -0.95;
      this.leftLeg.rotation.x = -0.85;
      this.rightLeg.rotation.x = -0.85;

      // Spawn foam V-wake puffs behind the boat when moving!
      if (moving) {
        this.wakeTimer += dt;
        if (this.wakeTimer > 0.045) {
          this.wakeTimer = 0;
          const puff = this.wakePuffs.find((p) => p.life <= 0);
          if (puff) {
            const backX = -Math.sin(this.yaw) * 2.4;
            const backZ = -Math.cos(this.yaw) * 2.4;
            const side = (Math.random() - 0.5) * 1.6;
            puff.mesh.position.set(
              this.position.x + backX + Math.cos(this.yaw) * side,
              0.28,
              this.position.z + backZ - Math.sin(this.yaw) * side
            );
            puff.mesh.scale.set(0.8, 0.35, 0.8);
            puff.mesh.visible = true;
            puff.life = 0.75;
            puff.vx = Math.cos(this.yaw) * side * 1.5;
            puff.vz = -Math.sin(this.yaw) * side * 1.5;
          }
        }
      }
    } else if (this.mode === "bike") {
      this.riderGroup.position.set(0, 0.56, -0.22);
      this.riderGroup.rotation.x = 0.22;
      this.bodyRoot.rotation.x = 0;
      this.bodyRoot.position.y = this.hopOffset + (moving ? Math.abs(Math.sin(this.walkCycle * 0.5)) * 0.05 : 0);
      const targetBank = Math.max(-0.24, Math.min(0.24, -turnDelta * 0.45));
      this.bodyRoot.rotation.z += (targetBank - this.bodyRoot.rotation.z) * Math.min(1, dt * 10);

      this.frontWheel.rotation.x = this.wheelSpin;
      this.rearWheel.rotation.x = this.wheelSpin;
      this.leftArm.rotation.x = -1.05;
      this.rightArm.rotation.x = -1.05;
      this.leftLeg.rotation.x = -0.35 + swing * 0.55;
      this.rightLeg.rotation.x = -0.35 - swing * 0.55;
    } else {
      this.riderGroup.position.set(0, 0, 0);
      this.riderGroup.rotation.x = 0;
      this.bodyRoot.rotation.x = 0;
      const bounce = moving ? Math.abs(Math.sin(this.walkCycle)) * 0.24 : 0;
      this.bodyRoot.position.y = bounce + this.hopOffset;
      this.bodyRoot.rotation.z = moving ? Math.sin(this.walkCycle) * 0.06 : 0;

      this.leftLeg.rotation.x = swing * 0.65;
      this.rightLeg.rotation.x = -swing * 0.65;
      this.leftArm.rotation.x = -swing * 0.55;
      this.rightArm.rotation.x = swing * 0.55;
    }

    // Update foam wake puffs
    for (const puff of this.wakePuffs) {
      if (puff.life > 0) {
        puff.life -= dt;
        puff.mesh.position.x += puff.vx * dt;
        puff.mesh.position.z += puff.vz * dt;
        const s = 0.8 + (0.75 - puff.life) * 2.4;
        puff.mesh.scale.set(s, 0.3, s);
        (puff.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, puff.life * 0.85);
        if (puff.life <= 0) puff.mesh.visible = false;
      }
    }

    // Periodic check for Lake Zug proximity so HUD shows the 'Press X to launch boat!' banner
    this.lakeCheckTimer += dt;
    if (this.lakeCheckTimer > 0.2) {
      this.lakeCheckTimer = 0;
      const near = this.mode === "boat" || this.sampler.findNearbyWater(this.position.x, this.position.z, 42) !== null;
      if (near !== this.nearLake) {
        this.nearLake = near;
        this.onLakePromptChange?.(this.nearLake, this.mode);
      }
    }

    // Periodic blinking
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) {
      this.leftEye.scale.y = 0.15;
      this.rightEye.scale.y = 0.15;
      if (this.blinkTimer < -0.12) {
        this.leftEye.scale.y = 1;
        this.rightEye.scale.y = 1;
        this.blinkTimer = 2.4 + Math.random() * 2.5;
      }
    }
  }
}
