import * as THREE from "three";
import { touchInput } from "../../v3/touchInput";
import type { InteriorDef } from "../schema";
import { buildMiniPlayerAvatar, type BuiltInteriorScene } from "./interiorBuilder";

/**
 * Ice hockey arena interior (InteriorDef.style === "arena"): a cutaway bowl seen from the front.
 *
 * Modelled on what is documented about the EVZ arena in Zug: seated stands along the ice, a standing
 * home curve behind one goal, a four-sided video cube over centre ice, an LED ribbon around the bowl
 * and LED boards. Seat colour is not documented; club blue is an assumption.
 *
 * Two teams of five skaters and a goalie play a simple endless game: the puck carrier skates at the
 * other goal, passes or shoots, passes get intercepted, goalies save most shots, and a goal lights up
 * the cube and the crowd before the next face-off.
 * The visitor walks the concourse in front of and beside the ice (not on it).
 */

const ICE_HX = 22; // half length of the ice (x)
const ICE_HZ = 11; // half width (z)
const GOAL_X = 18.6;
const WALK_FRONT_Z0 = 12.6;
const WALK_FRONT_Z1 = 17.2;
const WALK_SIDE_X0 = 23.6;
const WALK_SIDE_X1 = 27.2;
const WALK_SIDE_Z0 = -11.5;

const HOME = { name: "EVZ", jersey: "#1d4f9c", trim: "#ffffff", helmet: "#12356b" };
const AWAY = { name: "GAST", jersey: "#f4f1ea", trim: "#c8372d", helmet: "#c8372d" };

interface Skater {
  group: THREE.Group;
  team: 0 | 1;
  goalie: boolean;
  /** Formation spot relative to the team's own goal: fx along the ice (0 = own goal, 1 = other goal), fz across. */
  fx: number;
  fz: number;
  pos: THREE.Vector2;
  vel: THREE.Vector2;
  phase: number;
}

function makeSkater(team: typeof HOME, goalie: boolean): THREE.Group {
  const g = new THREE.Group();
  const jersey = new THREE.MeshStandardMaterial({ color: team.jersey, roughness: 0.55 });
  const trim = new THREE.MeshStandardMaterial({ color: team.trim, roughness: 0.5 });
  const helmet = new THREE.MeshStandardMaterial({ color: team.helmet, roughness: 0.3 });
  const dark = new THREE.MeshStandardMaterial({ color: "#1b1d22", roughness: 0.6 });
  const skin = new THREE.MeshStandardMaterial({ color: "#ffe0c4", roughness: 0.55 });
  const w = goalie ? 1.25 : 1;

  const legs = new THREE.Mesh(new THREE.BoxGeometry(0.5 * w, 0.5, 0.36), dark);
  legs.position.y = 0.33;
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.34 * w, 0.42, 5, 10), jersey);
  body.position.y = 0.98;
  body.castShadow = true;
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.72 * w, 0.12, 0.7), trim);
  stripe.position.y = 0.86;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.27, 12, 10), skin);
  head.position.y = 1.58;
  const lid = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.62), helmet);
  lid.position.y = 1.6;
  const stick = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.3, 0.06), dark);
  stick.position.set(0.42, 0.62, 0.42);
  stick.rotation.x = -0.75;
  const blade = new THREE.Mesh(new THREE.BoxGeometry(goalie ? 0.14 : 0.08, 0.1, 0.42), dark);
  blade.position.set(0.42, 0.08, 0.98);
  g.add(legs, body, stripe, head, lid, stick, blade);
  if (goalie) {
    for (const sx of [-1, 1]) {
      const pad = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.62, 0.2), trim);
      pad.position.set(sx * 0.22, 0.33, 0.2);
      g.add(pad);
    }
  }
  return g;
}

function cubeTexture(): { tex: THREE.CanvasTexture; draw: (home: number, away: number, flash: string | null) => void } {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 256;
  const g = c.getContext("2d")!;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const draw = (home: number, away: number, flash: string | null) => {
    g.fillStyle = flash ? "#f6c945" : "#0a1730";
    g.fillRect(0, 0, c.width, c.height);
    g.textAlign = "center";
    g.textBaseline = "middle";
    if (flash) {
      g.fillStyle = "#0a1730";
      g.font = "900 96px 'Arial Black', Arial, sans-serif";
      g.fillText("GOAL!", 256, 100);
      g.font = "900 48px 'Arial Black', Arial, sans-serif";
      g.fillText(flash, 256, 190);
    } else {
      g.font = "900 44px 'Arial Black', Arial, sans-serif";
      g.fillStyle = "#7fb2ff";
      g.fillText(HOME.name, 128, 60);
      g.fillStyle = "#ff8f86";
      g.fillText(AWAY.name, 384, 60);
      g.fillStyle = "#ffffff";
      g.font = "900 130px 'Arial Black', Arial, sans-serif";
      g.fillText(`${home} : ${away}`, 256, 165);
    }
    tex.needsUpdate = true;
  };
  draw(0, 0, null);
  return { tex, draw };
}

export function buildArenaInteriorScene(def: InteriorDef, aspect: number): BuiltInteriorScene {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#0b0f17");

  const camera = new THREE.PerspectiveCamera(38, aspect, 0.5, 400);
  camera.position.set(0, 30, 47);
  camera.lookAt(0, 1, 0);

  scene.add(new THREE.HemisphereLight(def.ambientColor, "#28303c", 1.25));
  const key = new THREE.DirectionalLight("#ffffff", 1.6);
  key.position.set(8, 30, 18);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -34;
  key.shadow.camera.right = 34;
  key.shadow.camera.top = 26;
  key.shadow.camera.bottom = -26;
  key.shadow.camera.far = 90;
  scene.add(key);

  const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, shadow = false) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = shadow;
    m.receiveShadow = true;
    scene.add(m);
    return m;
  };

  const halfW = def.width / 2;
  const halfD = def.depth / 2;
  const wallMat = new THREE.MeshStandardMaterial({ color: def.wallColor, roughness: 0.85 });
  const floorMat = new THREE.MeshStandardMaterial({ color: def.floorColor, roughness: 0.8 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: "#8d949c", roughness: 0.85 });
  const steelMat = new THREE.MeshStandardMaterial({ color: "#2b323c", roughness: 0.5, metalness: 0.5 });

  // Shell: floor, back and end walls (the front is open, like the other pocket interiors)
  box(def.width, 0.5, def.depth, 0, -0.25, 0, floorMat);
  box(def.width + 1, def.height, 0.5, 0, def.height / 2, -halfD - 0.25, wallMat);
  for (const s of [-1, 1]) box(0.5, def.height, def.depth, s * (halfW + 0.25), def.height / 2, 0, wallMat);

  // ---- Ice sheet with markings ----
  const iceMat = new THREE.MeshStandardMaterial({ color: "#eef7fb", roughness: 0.1, metalness: 0.05 });
  box(ICE_HX * 2, 0.1, ICE_HZ * 2, 0, 0.05, 0, iceMat);
  const red = new THREE.MeshBasicMaterial({ color: "#d8343a" });
  const blue = new THREE.MeshBasicMaterial({ color: "#2f62c2" });
  const flat = (w: number, d: number, x: number, z: number, mat: THREE.Material) => box(w, 0.012, d, x, 0.107, z, mat);
  flat(0.3, ICE_HZ * 2, 0, 0, red);
  flat(0.3, ICE_HZ * 2, -7, 0, blue);
  flat(0.3, ICE_HZ * 2, 7, 0, blue);
  flat(0.1, ICE_HZ * 2, -GOAL_X, 0, red);
  flat(0.1, ICE_HZ * 2, GOAL_X, 0, red);
  const ring = (r: number, x: number, z: number, mat: THREE.Material) => {
    const m = new THREE.Mesh(new THREE.RingGeometry(r - 0.1, r, 36), mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.112, z);
    scene.add(m);
  };
  ring(3.2, 0, 0, blue);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) ring(3.0, sx * 13.5, sz * 5.6, red);
  for (const sx of [-1, 1]) {
    const crease = new THREE.Mesh(new THREE.CircleGeometry(1.7, 20, 0, Math.PI), new THREE.MeshBasicMaterial({ color: "#9fc6f2" }));
    crease.rotation.x = -Math.PI / 2;
    crease.rotation.z = sx > 0 ? Math.PI / 2 : -Math.PI / 2;
    crease.position.set(sx * GOAL_X, 0.111, 0);
    scene.add(crease);
    // Goal: red frame, pale net
    const frame = new THREE.MeshStandardMaterial({ color: "#d8343a", roughness: 0.4 });
    const net = new THREE.MeshStandardMaterial({ color: "#ffffff", transparent: true, opacity: 0.45, roughness: 0.9 });
    box(0.1, 1.2, 0.1, sx * GOAL_X, 0.7, -0.95, frame);
    box(0.1, 1.2, 0.1, sx * GOAL_X, 0.7, 0.95, frame);
    box(0.1, 0.1, 2.0, sx * GOAL_X, 1.3, 0, frame);
    box(1.0, 1.15, 1.9, sx * (GOAL_X + 0.55), 0.68, 0, net);
  }

  // ---- Boards, LED band on them, glass ----
  const boardMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.45 });
  const kickMat = new THREE.MeshStandardMaterial({ color: "#f2c230", roughness: 0.5 });
  const ledMat = new THREE.MeshStandardMaterial({ color: "#10203f", emissive: "#2f7bff", emissiveIntensity: 1.1, roughness: 0.4 });
  const glassMat = new THREE.MeshStandardMaterial({ color: "#cfe9f5", transparent: true, opacity: 0.16, roughness: 0.1, depthWrite: false });
  const boardRun = (w: number, d: number, x: number, z: number, glass: boolean) => {
    box(w, 1.1, d, x, 0.55, z, boardMat, true);
    box(w + 0.03, 0.2, d + 0.03, x, 0.2, z, kickMat);
    box(w + 0.02, 0.36, d + 0.02, x, 0.74, z, ledMat);
    if (glass) box(w, 1.5, d * 0.4 + 0.02, x, 1.85, z, glassMat);
  };
  const t = 0.25;
  boardRun(ICE_HX * 2 + t * 2, t, 0, -ICE_HZ - t / 2, true);
  boardRun(ICE_HX * 2 + t * 2, t, 0, ICE_HZ + t / 2, false); // no glass on the viewer's side
  boardRun(t, ICE_HZ * 2, -ICE_HX - t / 2, 0, true);
  boardRun(t, ICE_HZ * 2, ICE_HX + t / 2, 0, true);

  // ---- Stands: seated back stand, standing home curve (left end), seated end with guest block (right) ----
  const seatMat = new THREE.MeshStandardMaterial({ color: "#1d4f9c", roughness: 0.6 });
  const ROWS = 7;
  const STEP_D = 1.25;
  const STEP_H = 0.78;
  const seatGeo = new THREE.BoxGeometry(0.62, 0.5, 0.5);
  const bodyGeo = new THREE.BoxGeometry(0.5, 0.62, 0.34);
  const headGeo = new THREE.SphereGeometry(0.21, 8, 6);
  const seats: THREE.Matrix4[] = [];
  const fans: { x: number; y: number; z: number; color: THREE.Color; standing: boolean; phase: number }[] = [];
  const fanPalette = ["#1d4f9c", "#ffffff", "#2f6fd0", "#e8edf5", "#f2c230", "#5a6470", "#c8372d", "#3d8b57", "#1d4f9c", "#1d4f9c"];
  const guestPalette = ["#c8372d", "#f4f1ea", "#c8372d", "#8f2018"];
  const homePalette = ["#1d4f9c", "#ffffff", "#1d4f9c", "#2f6fd0", "#ffffff"];
  const m4 = new THREE.Matrix4();
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };

  // Back stand along the ice
  const backZ0 = -ICE_HZ - 1.6;
  for (let r = 0; r < ROWS; r++) {
    const y = 0.9 + r * STEP_H;
    const z = backZ0 - r * STEP_D;
    box(ICE_HX * 2 + 8, y, STEP_D, 0, y / 2, z - STEP_D / 2 + 0.3, concreteMat);
    for (let x = -ICE_HX - 3.4; x <= ICE_HX + 3.4; x += 0.82) {
      if (Math.abs(x) < 0.7 || Math.abs(Math.abs(x) - 12) < 0.7) continue; // stairways
      seats.push(m4.makeTranslation(x, y + 0.25, z).clone());
      if (rnd() < 0.86) fans.push({ x, y: y + 0.75, z: z + 0.1, color: new THREE.Color(fanPalette[Math.floor(rnd() * fanPalette.length)]), standing: false, phase: rnd() * 6 });
    }
  }
  // Ends
  for (const side of [-1, 1]) {
    const x0 = side * (WALK_SIDE_X1 + 0.9);
    for (let r = 0; r < ROWS - 1; r++) {
      const y = 0.9 + r * STEP_H;
      const x = x0 + side * r * STEP_D;
      box(STEP_D, y, 26, x + side * (STEP_D / 2 - 0.3), y / 2, -1.5, concreteMat);
      for (let z = -13.6; z <= 10.6; z += side < 0 ? 0.62 : 0.82) {
        if (side < 0) {
          // Home standing curve: packed, no seats
          fans.push({ x, y: y + 0.8, z, color: new THREE.Color(homePalette[Math.floor(rnd() * homePalette.length)]), standing: true, phase: rnd() * 6 });
        } else {
          m4.makeRotationY(-Math.PI / 2);
          m4.setPosition(x, y + 0.25, z);
          seats.push(m4.clone());
          const guest = z > 2;
          if (rnd() < (guest ? 0.7 : 0.85)) {
            const pal = guest ? guestPalette : fanPalette;
            fans.push({ x, y: y + 0.75, z, color: new THREE.Color(pal[Math.floor(rnd() * pal.length)]), standing: false, phase: rnd() * 6 });
          }
        }
      }
    }
  }
  const seatInst = new THREE.InstancedMesh(seatGeo, seatMat, seats.length);
  seats.forEach((mm, i) => seatInst.setMatrixAt(i, mm));
  seatInst.instanceMatrix.needsUpdate = true;
  seatInst.name = "arena-seats";
  scene.add(seatInst);

  const fanBodies = new THREE.InstancedMesh(bodyGeo, new THREE.MeshStandardMaterial({ roughness: 0.7 }), fans.length);
  const fanHeads = new THREE.InstancedMesh(headGeo, new THREE.MeshStandardMaterial({ color: "#ffe0c4", roughness: 0.6 }), fans.length);
  fanBodies.name = "arena-crowd";
  fanHeads.name = "arena-crowd";
  fanBodies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  fanHeads.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const placeFans = (elapsed: number, cheer: number) => {
    for (let i = 0; i < fans.length; i++) {
      const f = fans[i];
      const sway = f.standing ? Math.abs(Math.sin(elapsed * 3.2 + f.phase)) * 0.12 : 0;
      const jump = cheer > 0 ? Math.abs(Math.sin(elapsed * 9 + f.phase)) * 0.45 * cheer : 0;
      const y = f.y + sway + jump;
      m4.makeTranslation(f.x, y, f.z);
      fanBodies.setMatrixAt(i, m4);
      m4.makeTranslation(f.x, y + 0.5, f.z);
      fanHeads.setMatrixAt(i, m4);
    }
    fanBodies.instanceMatrix.needsUpdate = true;
    fanHeads.instanceMatrix.needsUpdate = true;
  };
  fans.forEach((f, i) => fanBodies.setColorAt(i, f.color));
  if (fanBodies.instanceColor) fanBodies.instanceColor.needsUpdate = true;
  placeFans(0, 0);
  scene.add(fanBodies, fanHeads);

  // LED ribbon around the bowl (above the top row) and banners
  const ribbonMat = new THREE.MeshStandardMaterial({ color: "#0a1730", emissive: "#2f7bff", emissiveIntensity: 1.4 });
  const ribbonY = 0.9 + ROWS * STEP_H + 1.1;
  box(def.width - 1, 0.7, 0.2, 0, ribbonY, -halfD + 0.4, ribbonMat);
  for (const s of [-1, 1]) box(0.2, 0.7, def.depth - 1, s * (halfW - 0.4), ribbonY, 0, ribbonMat);

  // Video cube over centre ice
  const cube = cubeTexture();
  const cubeMat = new THREE.MeshStandardMaterial({ map: cube.tex, emissive: "#ffffff", emissiveMap: cube.tex, emissiveIntensity: 0.9, roughness: 0.4 });
  const cubeY = def.height - 3.6;
  const cubeMesh = new THREE.Mesh(new THREE.BoxGeometry(6.4, 3.2, 6.4), [cubeMat, cubeMat, steelMat, steelMat, cubeMat, cubeMat]);
  cubeMesh.name = "arena-video-cube";
  cubeMesh.position.set(0, cubeY, 0);
  scene.add(cubeMesh);
  box(0.2, def.height - cubeY - 1.6, 0.2, 0, (def.height + cubeY + 1.6) / 2, 0, steelMat);

  // Player benches behind the back boards
  for (const s of [-1, 1]) box(8, 0.5, 0.6, s * 6, 0.45, -ICE_HZ - 0.95, steelMat);

  // Exit mat at the front
  const exitPos = new THREE.Vector3(0, 0, WALK_FRONT_Z1 - 0.6);
  box(2.4, 0.06, 1.1, exitPos.x, 0.03, exitPos.z, new THREE.MeshBasicMaterial({ color: "#ffd166" }));

  // ---- The game ----
  const skaters: Skater[] = [];
  const formation: [number, number][] = [
    [0.66, -5.5], // left wing
    [0.6, 0], // centre
    [0.66, 5.5], // right wing
    [0.34, -3.6], // left defence
    [0.34, 3.6], // right defence
  ];
  ([0, 1] as const).forEach((team) => {
    const spec = team === 0 ? HOME : AWAY;
    formation.forEach(([fx, fz], i) => {
      const group = makeSkater(spec, false);
      scene.add(group);
      skaters.push({ group, team, goalie: false, fx, fz, pos: new THREE.Vector2(), vel: new THREE.Vector2(), phase: i * 1.3 + team });
    });
    const gg = makeSkater(spec, true);
    scene.add(gg);
    skaters.push({ group: gg, team, goalie: true, fx: 0, fz: 0, pos: new THREE.Vector2(), vel: new THREE.Vector2(), phase: 0 });
  });
  // Team 0 (home) defends the left goal (x < 0), team 1 the right one
  const dirOf = (team: number) => (team === 0 ? 1 : -1);
  const ownGoalX = (team: number) => -dirOf(team) * GOAL_X;

  const puck = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.08, 12), new THREE.MeshStandardMaterial({ color: "#111111", roughness: 0.5 }));
  puck.position.y = 0.15;
  scene.add(puck);
  const puckPos = new THREE.Vector2();
  const puckTarget = new THREE.Vector2();
  let owner: Skater | null = null;
  let receiver: Skater | null = null;
  let shotScores: 0 | 1 | null = null; // team that scores when the flying puck arrives
  let ownerTimer = 0;
  let celebrate = 0;
  const score = [0, 0];

  const faceOff = (toTeam: number) => {
    for (const s of skaters) {
      const d = dirOf(s.team);
      if (s.goalie) s.pos.set(ownGoalX(s.team) + d * 0.9, 0);
      else s.pos.set(-d * (1.2 + (0.66 - s.fx) * 14), s.fz * 0.9);
      s.vel.set(0, 0);
    }
    owner = skaters.find((s) => s.team === toTeam && !s.goalie && s.fz === 0) ?? null;
    receiver = null;
    shotScores = null;
    ownerTimer = 0.9 + rnd() * 0.8;
    puckPos.set(0, 0);
  };
  faceOff(0);

  const stepGame = (dt: number, elapsed: number) => {
    if (celebrate > 0) {
      celebrate -= dt;
      if (celebrate <= 0) {
        cube.draw(score[0], score[1], null);
        faceOff(rnd() < 0.5 ? 0 : 1);
      }
    }
    const attackTeam = owner ? owner.team : receiver ? receiver.team : -1;

    // Puck
    if (celebrate <= 0) {
      if (owner) {
        const d = dirOf(owner.team);
        puckPos.set(owner.pos.x + d * 0.7, owner.pos.y + 0.35);
        ownerTimer -= dt;
        if (ownerTimer <= 0) {
          const carrier: Skater = owner;
          const goalX = -ownGoalX(carrier.team);
          const toGoal = Math.abs(goalX - carrier.pos.x);
          if (carrier.goalie || toGoal > 10.5) {
            // Pass: to a team-mate further up the ice, sometimes picked off
            const mates = skaters.filter((s) => s.team === carrier.team && s !== carrier && !s.goalie);
            const ahead = mates.filter((s) => (s.pos.x - carrier.pos.x) * d > -2);
            const pool = ahead.length ? ahead : mates;
            let target = pool[Math.floor(rnd() * pool.length)];
            if (!carrier.goalie && rnd() < 0.24) {
              const foes = skaters.filter((s) => s.team !== carrier.team && !s.goalie);
              target = foes.reduce((a, b) => (a.pos.distanceTo(carrier.pos) < b.pos.distanceTo(carrier.pos) ? a : b));
            }
            receiver = target;
            shotScores = null;
          } else {
            // Shot
            const goal = rnd() < 0.2;
            shotScores = goal ? carrier.team : null;
            receiver = goal ? null : skaters.find((s) => s.goalie && s.team !== carrier.team) ?? null;
            puckTarget.set(goalX + d * (goal ? 0.6 : -0.5), (rnd() - 0.5) * (goal ? 1.4 : 0.8));
          }
          owner = null;
        }
      } else {
        if (receiver) puckTarget.copy(receiver.pos);
        const to = puckTarget.clone().sub(puckPos);
        const dist = to.length();
        const step = (shotScores !== null || receiver?.goalie ? 30 : 21) * dt;
        if (dist <= step + 0.4) {
          puckPos.copy(puckTarget);
          if (shotScores !== null) {
            score[shotScores]++;
            cube.draw(score[0], score[1], shotScores === 0 ? HOME.name : AWAY.name);
            celebrate = 3.4;
            if (score[0] + score[1] >= 9) {
              score[0] = 0;
              score[1] = 0;
            }
            shotScores = null;
          } else if (receiver) {
            owner = receiver;
            receiver = null;
            ownerTimer = owner.goalie ? 0.8 : 0.9 + rnd() * 1.6;
          } else {
            faceOff(rnd() < 0.5 ? 0 : 1);
          }
        } else {
          puckPos.add(to.multiplyScalar(step / dist));
        }
      }
    }
    puck.position.set(puckPos.x, 0.15, puckPos.y);

    // Skaters
    const want = new THREE.Vector2();
    for (const s of skaters) {
      const d = dirOf(s.team);
      if (s.goalie) {
        want.set(ownGoalX(s.team) + d * 0.9, THREE.MathUtils.clamp(puckPos.y * 0.35, -1.0, 1.0));
      } else if (celebrate > 0) {
        // Scorers gather, the others drift to centre
        const scored = cubeScoredTeam === s.team;
        want.set(scored ? -ownGoalX(s.team) * 0.6 + s.fz * 0.25 : s.fz * 0.5, scored ? s.fz * 0.3 : s.fz);
      } else if (s === owner) {
        want.set(-ownGoalX(s.team) - d * 3.5, Math.sin(elapsed * 1.7 + s.phase) * 4.5);
      } else {
        const attacking = attackTeam === s.team;
        const shift = attacking ? 0.16 : -0.1;
        const baseX = ownGoalX(s.team) + d * (s.fx + shift) * GOAL_X * 2;
        want.set(baseX * 0.55 + puckPos.x * 0.45, s.fz + puckPos.y * 0.3 + Math.sin(elapsed * 0.9 + s.phase) * 1.2);
        // The nearest defender of the other side pressures the puck
        if (!attacking && s === presser) want.copy(puckPos);
        if (s === receiver) want.lerp(puckPos, 0.25);
      }
      want.x = THREE.MathUtils.clamp(want.x, -ICE_HX + 1.2, ICE_HX - 1.2);
      want.y = THREE.MathUtils.clamp(want.y, -ICE_HZ + 1.0, ICE_HZ - 1.0);
      const to = want.sub(s.pos);
      const dist = to.length();
      const maxV = s.goalie ? 4 : s === owner ? 8.2 : 9.2;
      const desired = dist > 0.05 ? to.multiplyScalar(Math.min(maxV, dist * 2.4) / dist) : to.set(0, 0);
      s.vel.lerp(desired, Math.min(1, dt * 3.2));
      s.pos.addScaledVector(s.vel, dt);
      s.group.position.set(s.pos.x, 0.1, s.pos.y);
      const speed = s.vel.length();
      if (s.goalie) s.group.rotation.y = d > 0 ? Math.PI / 2 : -Math.PI / 2;
      else if (speed > 0.4) s.group.rotation.y = Math.atan2(s.vel.x, s.vel.y);
      s.group.rotation.z = Math.sin(elapsed * 7 + s.phase) * Math.min(0.16, speed * 0.02);
    }
  };
  // Helpers the skater loop reads (set once per frame before stepGame)
  let presser: Skater | null = null;
  let cubeScoredTeam = -1;

  // ---- Visitor ----
  const npcContainer = new THREE.Group();
  scene.add(npcContainer);
  const playerGroup = buildMiniPlayerAvatar();
  const playerPos = new THREE.Vector3(def.spawn.x, 0, def.spawn.z);
  playerGroup.position.copy(playerPos);
  scene.add(playerGroup);
  let playerYaw = Math.PI;
  const walkable = (x: number, z: number) =>
    (Math.abs(x) <= WALK_SIDE_X1 && z >= WALK_FRONT_Z0 && z <= WALK_FRONT_Z1) ||
    (Math.abs(x) >= WALK_SIDE_X0 && Math.abs(x) <= WALK_SIDE_X1 && z >= WALK_SIDE_Z0 && z <= WALK_FRONT_Z1);

  const update = (dt: number, elapsed: number, keys: Set<string>, inputEnabled: boolean) => {
    const step = Math.min(dt, 0.05);
    // Who presses the puck: the closest skater of the side without it
    const holder = owner ? owner.team : receiver ? receiver.team : -1;
    presser = null;
    let best = Infinity;
    for (const s of skaters) {
      if (s.goalie || s.team === holder) continue;
      const dd = s.pos.distanceTo(puckPos);
      if (dd < best) {
        best = dd;
        presser = s;
      }
    }
    const before = [score[0], score[1]];
    stepGame(step, elapsed);
    if (score[0] > before[0]) cubeScoredTeam = 0;
    else if (score[1] > before[1]) cubeScoredTeam = 1;

    const cheer = celebrate > 0 ? Math.min(1, celebrate / 1.2) : 0;
    placeFans(elapsed, cheer);
    const pulse = 1.2 + Math.sin(elapsed * 2.2) * 0.3 + cheer * 1.6;
    ribbonMat.emissiveIntensity = pulse;
    ribbonMat.emissive.set(cheer > 0 ? "#f6c945" : "#2f7bff");
    ledMat.emissiveIntensity = 0.9 + cheer * 1.2;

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
        const speed = (keys.has("ShiftLeft") || keys.has("ShiftRight") || touchInput.turbo ? 8.5 : 5.6) * dt;
        const nx = playerPos.x + (mx / len) * speed;
        const nz = playerPos.z + (mz / len) * speed;
        if (walkable(nx, nz)) playerPos.set(nx, 0, nz);
        else if (walkable(nx, playerPos.z)) playerPos.x = nx;
        else if (walkable(playerPos.x, nz)) playerPos.z = nz;
        playerYaw = Math.atan2(mx, mz);
        playerGroup.position.y = Math.abs(Math.sin(elapsed * 11)) * 0.14;
      } else {
        playerGroup.position.y = 0;
      }
    }
    playerGroup.position.x = playerPos.x;
    playerGroup.position.z = playerPos.z;
    playerGroup.rotation.y = playerYaw;

    const camX = playerPos.x * 0.45;
    camera.position.x += (camX - camera.position.x) * Math.min(1, dt * 4);
    camera.lookAt(camera.position.x, 1.2, 1.5);
  };

  const dispose = () => {
    cube.tex.dispose();
    scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((mm) => mm.dispose());
        else obj.material?.dispose();
      }
    });
  };

  return { scene, camera, playerGroup, playerPos, npcContainer, animatedGears: [], exitPos, def, update, dispose };
}
