import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { NpcAppearance } from "../schema";

export interface BuiltNpcModel {
  root: THREE.Group;
  body: THREE.Group;
  beacon: THREE.Mesh;
  spiritHalo?: THREE.Mesh;
  mixer?: THREE.AnimationMixer;
}

const gltfLoader = new GLTFLoader();

/**
 * Builds a cozy Link's Awakening / Pokopia style toy chibi NPC matching ChibiExplorerV3.
 * Supports optional glTF (.glb) override via appearance.glbUrl for seamless future art upgrades.
 */
export function buildChibiNpcModel(appearance: NpcAppearance): BuiltNpcModel {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const isSpirit = appearance.emissiveSpirit;
  const skinMat = new THREE.MeshStandardMaterial({
    color: appearance.skinColor,
    roughness: isSpirit ? 0.2 : 0.55,
    emissive: isSpirit ? new THREE.Color(appearance.skinColor) : new THREE.Color("#000000"),
    emissiveIntensity: isSpirit ? 0.45 : 0,
    transparent: isSpirit,
    opacity: isSpirit ? 0.86 : 1,
  });
  const shirtMat = new THREE.MeshStandardMaterial({
    color: appearance.shirtColor,
    roughness: isSpirit ? 0.25 : 0.5,
    emissive: isSpirit ? new THREE.Color(appearance.shirtColor) : new THREE.Color("#000000"),
    emissiveIntensity: isSpirit ? 0.5 : 0,
    transparent: isSpirit,
    opacity: isSpirit ? 0.84 : 1,
  });
  const pantsMat = new THREE.MeshStandardMaterial({
    color: appearance.pantsColor,
    roughness: 0.65,
    transparent: isSpirit,
    opacity: isSpirit ? 0.78 : 1,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: appearance.hairColor,
    roughness: 0.55,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: appearance.accentColor,
    roughness: 0.35,
    emissive: isSpirit ? new THREE.Color(appearance.accentColor) : new THREE.Color("#000000"),
    emissiveIntensity: isSpirit ? 0.65 : 0,
  });
  const eyeMat = new THREE.MeshStandardMaterial({ color: "#1a202c", roughness: 0.25 });

  // Soft ground contact shadow
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.92, 16),
    new THREE.MeshBasicMaterial({
      color: isSpirit ? "#45d0e8" : "#10202e",
      transparent: true,
      opacity: isSpirit ? 0.32 : 0.28,
      depthWrite: false,
    })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.04;
  root.add(shadow);

  // Legs
  for (const sx of [-0.22, 0.22]) {
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.35, 4, 8), pantsMat);
    leg.position.set(sx, 0.36, 0);
    leg.castShadow = !isSpirit;
    body.add(leg);
  }

  // Rounded tunic / torso
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.42, 0.56, 6, 12), shirtMat);
  torso.position.set(0, 1.02, 0);
  torso.castShadow = !isSpirit;
  body.add(torso);

  // Scarf / collar accent
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.09, 6, 14), accentMat);
  collar.rotation.x = Math.PI / 2;
  collar.position.set(0, 1.42, 0);
  body.add(collar);

  // Arms
  for (const sx of [-0.52, 0.52]) {
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.36, 4, 8), shirtMat);
    arm.position.set(sx, 1.04, 0);
    arm.rotation.z = sx > 0 ? -0.22 : 0.22;
    arm.castShadow = !isSpirit;
    body.add(arm);
  }

  // Head
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.56, 14, 12), skinMat);
  head.position.set(0, 1.98, 0);
  head.castShadow = !isSpirit;
  body.add(head);

  // Eyes
  for (const sx of [-0.18, 0.18]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), eyeMat);
    eye.position.set(sx, 2.02, 0.5);
    body.add(eye);
  }

  // Hair cap
  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.585, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hairMat
  );
  hair.position.set(0, 2.04, -0.04);
  body.add(hair);

  // Role hats
  if (appearance.hat === "captain") {
    const capTop = new THREE.Mesh(new THREE.CylinderGeometry(0.54, 0.46, 0.28, 14), new THREE.MeshStandardMaterial({ color: "#f8fafc", roughness: 0.35 }));
    capTop.position.set(0, 2.58, 0);
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.58, 0.08, 14), pantsMat);
    brim.position.set(0, 2.43, 0.14);
    const badge = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.08), accentMat);
    badge.position.set(0, 2.55, 0.48);
    body.add(capTop, brim, badge);
  } else if (appearance.hat === "clockmaker") {
    const hatBase = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.52, 0.48, 14), hairMat);
    hatBase.position.set(0, 2.66, 0);
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.76, 0.76, 0.08, 16), hairMat);
    brim.position.set(0, 2.44, 0);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.51, 0.51, 0.12, 14), accentMat);
    band.position.set(0, 2.5, 0);
    // Cute beard for Kaspar
    const beard = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.55, 10), hairMat);
    beard.rotation.x = Math.PI;
    beard.position.set(0, 1.56, 0.44);
    body.add(hatBase, brim, band, beard);
  } else if (appearance.hat === "baker") {
    const whiteMat = new THREE.MeshStandardMaterial({ color: "#fffaf0", roughness: 0.4 });
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.48, 0.26, 14), whiteMat);
    band.position.set(0, 2.52, 0);
    const puff = new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 10), whiteMat);
    puff.scale.set(1.1, 0.78, 1.1);
    puff.position.set(0, 2.86, 0);
    body.add(band, puff);
  } else if (appearance.hat === "beanie") {
    const beanie = new THREE.Mesh(
      new THREE.SphereGeometry(0.6, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55),
      shirtMat
    );
    beanie.position.set(0, 2.1, 0);
    const pom = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 10), accentMat);
    pom.position.set(0, 2.75, 0);
    body.add(beanie, pom);
  } else if (appearance.hat === "straw") {
    const strawMat = new THREE.MeshStandardMaterial({ color: "#e6c67c", roughness: 0.7 });
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.88, 0.92, 0.08, 16), strawMat);
    brim.position.set(0, 2.45, 0);
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.52, 0.34, 14), strawMat);
    crown.position.set(0, 2.64, 0);
    body.add(brim, crown);
  }

  let spiritHalo: THREE.Mesh | undefined;
  if (isSpirit) {
    spiritHalo = new THREE.Mesh(
      new THREE.TorusGeometry(0.72, 0.06, 8, 24),
      new THREE.MeshBasicMaterial({ color: "#a5f3fc", transparent: true, opacity: 0.78 })
    );
    spiritHalo.rotation.x = Math.PI / 2;
    spiritHalo.position.set(0, 2.75, 0);
    body.add(spiritHalo);
  }

  // Subtle floating interaction diamond above head
  const beacon = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.24, 0),
    new THREE.MeshBasicMaterial({
      color: isSpirit ? "#67e8f9" : "#ffd166",
      transparent: true,
      opacity: 0.92,
    })
  );
  beacon.position.set(0, 3.45, 0);
  root.add(beacon);

  const built: BuiltNpcModel = { root, body, beacon, spiritHalo };

  // Optional glTF override slot when a bespoke .glb model is supplied in Studio/JSON
  if (appearance.glbUrl) {
    gltfLoader.load(
      appearance.glbUrl,
      (gltf) => {
        body.clear();
        body.add(gltf.scene);
        if (gltf.animations.length > 0) {
          built.mixer = new THREE.AnimationMixer(gltf.scene);
          built.mixer.clipAction(gltf.animations[0]).play();
        }
      },
      undefined,
      () => {
        // Fallback gracefully to the procedural chibi model if .glb is missing
      }
    );
  }

  return built;
}
