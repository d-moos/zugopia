import * as THREE from "three";
import { touchInput } from "../../v3/touchInput";
import type { InteriorDef, InteriorProp } from "../schema";
import { buildArenaInteriorScene } from "./arenaInterior";

export interface BuiltInteriorScene {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  playerGroup: THREE.Group;
  playerPos: THREE.Vector3;
  npcContainer: THREE.Group;
  animatedGears: THREE.Object3D[];
  exitPos: THREE.Vector3;
  def: InteriorDef;
  update: (dt: number, elapsed: number, keys: Set<string>, inputEnabled: boolean) => void;
  dispose: () => void;
}

export function buildPropMesh(prop: InteriorProp): THREE.Object3D {
  const group = new THREE.Group();
  const baseMat = new THREE.MeshStandardMaterial({
    color: prop.color ?? "#a47148",
    roughness: 0.55,
  });

  switch (prop.kind) {
    case "counter": {
      const base = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.05, 1.0), baseMat);
      base.position.y = 0.525;
      base.castShadow = true;
      base.receiveShadow = true;
      const top = new THREE.Mesh(
        new THREE.BoxGeometry(4.0, 0.14, 1.15),
        new THREE.MeshStandardMaterial({ color: "#f5ebd8", roughness: 0.3 })
      );
      top.position.y = 1.1;
      group.add(base, top);
      break;
    }
    case "pastry_case": {
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.9, 0.95), baseMat);
      base.position.y = 0.45;
      const glass = new THREE.Mesh(
        new THREE.BoxGeometry(1.62, 0.72, 0.88),
        new THREE.MeshStandardMaterial({
          color: "#dff6ff",
          roughness: 0.12,
          transparent: true,
          opacity: 0.48,
        })
      );
      glass.position.y = 1.24;
      // Miniature Zuger Kirschtorte inside!
      const cake = new THREE.Mesh(
        new THREE.CylinderGeometry(0.32, 0.34, 0.24, 16),
        new THREE.MeshStandardMaterial({ color: "#fff7ed", roughness: 0.35 })
      );
      cake.position.set(-0.32, 1.04, 0);
      const cherry = new THREE.Mesh(
        new THREE.SphereGeometry(0.08, 10, 10),
        new THREE.MeshStandardMaterial({ color: "#dc2626", roughness: 0.2 })
      );
      cherry.position.set(-0.32, 1.2, 0);
      const cake2 = cake.clone();
      cake2.position.set(0.36, 1.04, 0.08);
      group.add(base, glass, cake, cherry, cake2);
      break;
    }
    case "table": {
      const top = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 0.12, 18), baseMat);
      top.position.y = 0.86;
      top.castShadow = true;
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.22, 0.84, 10), baseMat);
      leg.position.y = 0.42;
      group.add(top, leg);
      break;
    }
    case "chair": {
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.1, 0.55), baseMat);
      seat.position.y = 0.48;
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.6, 0.1), baseMat);
      back.position.set(0, 0.78, -0.22);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, 0.46, 8), baseMat);
      leg.position.y = 0.23;
      group.add(seat, back, leg);
      break;
    }
    case "bookshelf": {
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.8, 2.5, 0.55), baseMat);
      frame.position.y = 1.25;
      frame.castShadow = true;
      group.add(frame);
      const colors = ["#c0392b", "#2980b9", "#27ae60", "#d4a438", "#8e44ad"];
      for (let row = 0; row < 3; row++) {
        for (let b = 0; b < 5; b++) {
          const book = new THREE.Mesh(
            new THREE.BoxGeometry(0.24, 0.42, 0.36),
            new THREE.MeshStandardMaterial({ color: colors[(row + b) % colors.length], roughness: 0.5 })
          );
          book.position.set(-0.62 + b * 0.31, 0.55 + row * 0.72, 0.12);
          group.add(book);
        }
      }
      break;
    }
    case "clock_gear": {
      const brassMat = new THREE.MeshStandardMaterial({
        color: prop.color ?? "#d4a438",
        roughness: 0.28,
        metalness: 0.65,
      });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.35, 0.16, 10, 24), brassMat);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.32, 14), brassMat);
      hub.rotation.x = Math.PI / 2;
      group.add(ring, hub);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.45, 0.2), brassMat);
        tooth.position.set(Math.cos(a) * 1.56, Math.sin(a) * 1.56, 0);
        tooth.rotation.z = a + Math.PI / 2;
        group.add(tooth);
        if (i % 2 === 0) {
          const spoke = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.14, 0.12), brassMat);
          spoke.rotation.z = a;
          group.add(spoke);
        }
      }
      group.position.y = 2.6;
      break;
    }
    case "workbench": {
      const top = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.18, 1.0), baseMat);
      top.position.y = 0.96;
      top.castShadow = true;
      for (const sx of [-1.0, 1.0]) {
        for (const sz of [-0.36, 0.36]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.92, 0.14), baseMat);
          leg.position.set(sx, 0.46, sz);
          group.add(leg);
        }
      }
      group.add(top);
      break;
    }
    case "rug": {
      const rug = new THREE.Mesh(
        new THREE.BoxGeometry(4.2, 0.04, 2.8),
        new THREE.MeshStandardMaterial({ color: prop.color ?? "#c94b4b", roughness: 0.85 })
      );
      rug.position.y = 0.025;
      rug.receiveShadow = true;
      group.add(rug);
      break;
    }
    case "plant": {
      const pot = new THREE.Mesh(
        new THREE.CylinderGeometry(0.36, 0.26, 0.52, 12),
        new THREE.MeshStandardMaterial({ color: "#b55d3c", roughness: 0.65 })
      );
      pot.position.y = 0.26;
      const leaves = new THREE.Mesh(
        new THREE.DodecahedronGeometry(0.55, 1),
        new THREE.MeshStandardMaterial({ color: prop.color ?? "#3d8b57", roughness: 0.55 })
      );
      leaves.position.y = 0.92;
      group.add(pot, leaves);
      break;
    }
    case "lantern": {
      const glowMat = new THREE.MeshBasicMaterial({ color: prop.color ?? "#ffd27d" });
      const orb = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 12), glowMat);
      orb.position.y = 3.1;
      const cord = new THREE.Mesh(
        new THREE.CylinderGeometry(0.03, 0.03, 1.4, 6),
        new THREE.MeshStandardMaterial({ color: "#2d3748" })
      );
      cord.position.y = 3.85;
      group.add(orb, cord);
      break;
    }
  }

  group.position.x = prop.x;
  group.position.z = prop.z;
  group.rotation.y = prop.yaw;
  return group;
}

export function buildMiniPlayerAvatar(): THREE.Group {
  const g = new THREE.Group();
  const redMat = new THREE.MeshStandardMaterial({ color: "#dc2626", roughness: 0.42 });
  const skinMat = new THREE.MeshStandardMaterial({ color: "#ffe0c4", roughness: 0.55 });
  const navyMat = new THREE.MeshStandardMaterial({ color: "#1e3a5f", roughness: 0.55 });
  const whiteMat = new THREE.MeshStandardMaterial({ color: "#f8fafc", roughness: 0.35 });

  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.75, 16),
    new THREE.MeshBasicMaterial({ color: "#1a1410", transparent: true, opacity: 0.28, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.04;
  g.add(shadow);

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.38, 0.52, 6, 12), redMat);
  torso.position.y = 0.92;
  torso.castShadow = true;
  const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.08, 0.06), whiteMat);
  crossH.position.set(0, 0.98, 0.37);
  const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.26, 0.06), whiteMat);
  crossV.position.set(0, 0.98, 0.37);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.5, 14, 12), skinMat);
  head.position.y = 1.82;
  head.castShadow = true;
  const cap = new THREE.Mesh(
    new THREE.SphereGeometry(0.52, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.52),
    navyMat
  );
  cap.position.y = 1.88;
  g.add(torso, crossH, crossV, head, cap);
  return g;
}

/**
 * Builds a self-contained, cozy Link's Awakening-style pocket diorama interior scene.
 */
export function buildPocketInteriorScene(
  def: InteriorDef,
  aspect: number
): BuiltInteriorScene {
  if (def.style === "arena") return buildArenaInteriorScene(def, aspect);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#141923");

  const camera = new THREE.PerspectiveCamera(34, aspect, 0.5, 120);
  camera.position.set(0, 14.5, def.depth * 1.32);
  camera.lookAt(0, 1.4, -0.4);

  const hemi = new THREE.HemisphereLight(def.ambientColor, "#5c4a38", 1.15);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight("#fff2d6", 1.55);
  keyLight.position.set(6, 14, 10);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.left = -14;
  keyLight.shadow.camera.right = 14;
  keyLight.shadow.camera.top = 14;
  keyLight.shadow.camera.bottom = -14;
  scene.add(keyLight);

  const warmPoint = new THREE.PointLight("#ffcf87", 1.4, 24);
  warmPoint.position.set(0, def.height - 0.8, -0.5);
  scene.add(warmPoint);

  // Room floor + thick diorama wooden plinth underneath
  const floorMat = new THREE.MeshStandardMaterial({ color: def.floorColor, roughness: 0.72 });
  const floor = new THREE.Mesh(new THREE.BoxGeometry(def.width, 0.45, def.depth), floorMat);
  floor.position.y = -0.225;
  floor.receiveShadow = true;
  scene.add(floor);

  const wallMat = new THREE.MeshStandardMaterial({ color: def.wallColor, roughness: 0.78 });
  const trimMat = new THREE.MeshStandardMaterial({ color: "#6c4b32", roughness: 0.65 });
  const wallT = 0.45;

  // Back wall + Left + Right cutaway diorama walls
  const backWall = new THREE.Mesh(
    new THREE.BoxGeometry(def.width + wallT * 2, def.height, wallT),
    wallMat
  );
  backWall.position.set(0, def.height / 2, -def.depth / 2 - wallT / 2);
  backWall.receiveShadow = true;
  scene.add(backWall);

  for (const side of [-1, 1]) {
    const sideWall = new THREE.Mesh(
      new THREE.BoxGeometry(wallT, def.height, def.depth),
      wallMat
    );
    sideWall.position.set(side * (def.width / 2 + wallT / 2), def.height / 2, 0);
    sideWall.receiveShadow = true;
    scene.add(sideWall);
  }

  // Timber beam crown along back wall
  const beam = new THREE.Mesh(
    new THREE.BoxGeometry(def.width + wallT * 2 + 0.1, 0.32, wallT + 0.16),
    trimMat
  );
  beam.position.set(0, def.height + 0.08, -def.depth / 2 - wallT / 2);
  scene.add(beam);

  // Glowing golden exit mat at front center
  const exitPos = new THREE.Vector3(0, 0, def.depth / 2 - 0.85);
  const exitMat = new THREE.Mesh(
    new THREE.BoxGeometry(2.2, 0.06, 1.1),
    new THREE.MeshBasicMaterial({ color: "#ffd166" })
  );
  exitMat.position.set(exitPos.x, 0.03, exitPos.z);
  scene.add(exitMat);

  // Props
  const animatedGears: THREE.Object3D[] = [];
  for (const prop of def.props) {
    const obj = buildPropMesh(prop);
    scene.add(obj);
    if (prop.kind === "clock_gear") {
      animatedGears.push(obj);
    }
  }

  // NPCs container & indoor mini explorer
  const npcContainer = new THREE.Group();
  scene.add(npcContainer);

  const playerGroup = buildMiniPlayerAvatar();
  const playerPos = new THREE.Vector3(def.spawn.x, 0, def.spawn.z);
  playerGroup.position.copy(playerPos);
  scene.add(playerGroup);

  const halfW = def.width / 2 - 1.05;
  const halfD = def.depth / 2 - 0.85;
  let playerYaw = Math.PI;

  const update = (dt: number, elapsed: number, keys: Set<string>, inputEnabled: boolean) => {
    for (let i = 0; i < animatedGears.length; i++) {
      animatedGears[i].rotation.z = elapsed * (i % 2 === 0 ? 0.45 : -0.72);
    }

    if (inputEnabled) {
      let mx = 0;
      let mz = 0;
      if (keys.has("KeyW") || keys.has("ArrowUp")) mz -= 1;
      if (keys.has("KeyS") || keys.has("ArrowDown")) mz += 1;
      if (keys.has("KeyA") || keys.has("ArrowLeft")) mx -= 1;
      if (keys.has("KeyD") || keys.has("ArrowRight")) mx += 1;
      if (mx === 0 && mz === 0) {
        mx = touchInput.x;
        mz = touchInput.z;
      }

      if (mx !== 0 || mz !== 0) {
        const len = Math.hypot(mx, mz);
        mx /= len;
        mz /= len;
        const speed = keys.has("ShiftLeft") || keys.has("ShiftRight") || touchInput.turbo ? 6.8 : 4.6;
        playerPos.x = Math.max(-halfW, Math.min(halfW, playerPos.x + mx * speed * dt));
        playerPos.z = Math.max(-halfD, Math.min(halfD, playerPos.z + mz * speed * dt));
        playerYaw = Math.atan2(mx, mz);
        playerGroup.position.y = Math.abs(Math.sin(elapsed * 11)) * 0.14;
      } else {
        playerGroup.position.y = 0;
      }
    }

    playerGroup.position.x = playerPos.x;
    playerGroup.position.z = playerPos.z;
    playerGroup.rotation.y = playerYaw;

    camera.position.x += (playerPos.x * 0.35 - camera.position.x) * Math.min(1, dt * 6);
    camera.lookAt(playerPos.x * 0.35, 1.35, playerPos.z * 0.25 - 0.4);
  };

  const dispose = () => {
    scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material?.dispose();
      }
    });
  };

  return {
    scene,
    camera,
    playerGroup,
    playerPos,
    npcContainer,
    animatedGears,
    exitPos,
    def,
    update,
    dispose,
  };
}
