import * as THREE from "three";
import type { WorldLayer } from "./index";
import { buildHeroFacade, disposeHeroFacade, tagWithBuilding } from "../heroFacades";
import type { HeroRecord } from "../types";
import { hudLive } from "../../ui/hud/hudBridge";
import type { ChunkManager } from "../chunkManager";
import { releaseAfterUpload } from "../releaseGeometry";

/**
 * Hand-made extras of hero buildings (manifest.heroes).
 *
 * Which building is a hero and what it gets is listed per EGID (and map) in data_pipeline/heroes.json;
 * build_v4_zug.py works out where each extra goes from the building's real surveyed shape.
 * The building itself (walls, roof, collider) stays the normal chunk geometry: nothing is replaced.
 * Extras are visual only (no colliders).
 */

function signTexture(text: string, bg: string, fg: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = fg;
  g.lineWidth = 6;
  g.strokeRect(7, 7, c.width - 14, c.height - 14);
  g.fillStyle = fg;
  g.font = "900 84px 'Arial Black', Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, c.width / 2, c.height / 2 + 4, c.width - 60);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function buildSign(s: NonNullable<HeroRecord["sign"]>): THREE.Object3D {
  const g = new THREE.Group();
  g.name = "hero-sign";
  g.position.set(s.x, s.y, s.z);
  g.rotation.y = s.yaw; // local +z points out of the wall
  const w = Math.max(6, Math.min(16, s.len * 0.3));
  const h = w * 0.25;
  const back = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, h + 0.3, 0.3), new THREE.MeshStandardMaterial({ color: "#20242b", roughness: 0.6 }));
  back.name = "hero-sign";
  const face = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshStandardMaterial({ map: signTexture(s.text, s.bg, s.fg), roughness: 0.45 })
  );
  face.name = "hero-sign";
  face.position.z = 0.16;
  g.add(back, face);
  return g;
}

function buildRink(r: NonNullable<HeroRecord["rink"]>): THREE.Object3D {
  const g = new THREE.Group();
  g.name = "hero-ice-rink";
  g.position.set(r.x, r.y, r.z);
  g.rotation.y = r.yaw; // local x = along the entrance wall, local z = out of it
  const iceMat = new THREE.MeshStandardMaterial({ color: "#eaf6fb", roughness: 0.12, metalness: 0.05 });
  const boardMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.5 });
  const kickMat = new THREE.MeshStandardMaterial({ color: "#f2c230", roughness: 0.55 });
  const lineRed = new THREE.MeshStandardMaterial({ color: "#d8343a", roughness: 0.3 });
  const lineBlue = new THREE.MeshStandardMaterial({ color: "#2f62c2", roughness: 0.3 });

  const ice = new THREE.Mesh(new THREE.BoxGeometry(r.len, 0.12, r.w), iceMat);
  ice.name = "hero-ice-rink";
  ice.position.y = 0.08;
  ice.receiveShadow = true;
  g.add(ice);

  const mark = (x: number, w: number, mat: THREE.Material) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.02, r.w - 0.3), mat);
    m.position.set(x, 0.15, 0);
    g.add(m);
  };
  mark(0, 0.3, lineRed);
  mark(-r.len * 0.17, 0.3, lineBlue);
  mark(r.len * 0.17, 0.3, lineBlue);
  const circle = new THREE.Mesh(new THREE.RingGeometry(Math.min(4.2, r.w * 0.22), Math.min(4.5, r.w * 0.22 + 0.3), 32), lineBlue);
  circle.rotation.x = -Math.PI / 2;
  circle.position.y = 0.16;
  g.add(circle);

  const board = (w: number, d: number, x: number, z: number) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, 1.05, d), boardMat);
    b.name = "hero-ice-rink-boards";
    b.position.set(x, 0.6, z);
    b.castShadow = true;
    const k = new THREE.Mesh(new THREE.BoxGeometry(w + 0.04, 0.22, d + 0.04), kickMat);
    k.position.set(x, 0.2, z);
    g.add(b, k);
  };
  const t = 0.18;
  const gate = Math.min(4, r.len * 0.15); // opening in the middle of the long side facing the building
  board(r.len + t * 2, t, 0, r.w / 2 + t / 2);
  board((r.len - gate) / 2 + t, t, -(r.len + gate) / 4 - t / 2, -r.w / 2 - t / 2);
  board((r.len - gate) / 2 + t, t, (r.len + gate) / 4 + t / 2, -r.w / 2 - t / 2);
  board(t, r.w, -r.len / 2 - t / 2, 0);
  board(t, r.w, r.len / 2 + t / 2, 0);
  return g;
}

function buildFlags(f: NonNullable<HeroRecord["flags"]>): { obj: THREE.Object3D; cloths: THREE.Mesh[] } {
  const g = new THREE.Group();
  g.name = "hero-flags";
  const poleH = 9;
  const poleGeo = new THREE.CylinderGeometry(0.07, 0.1, poleH, 8);
  poleGeo.translate(0, poleH / 2, 0);
  const poles = new THREE.InstancedMesh(poleGeo, new THREE.MeshStandardMaterial({ color: "#c9ced4", roughness: 0.35, metalness: 0.6 }), f.pts.length);
  poles.name = "hero-flag-pole";
  poles.castShadow = true;
  const m = new THREE.Matrix4();
  const cloths: THREE.Mesh[] = [];
  const clothGeo = new THREE.PlaneGeometry(1.3, 3.6);
  clothGeo.translate(0.72, 0, 0);
  f.pts.forEach(([x, y, z], i) => {
    m.makeTranslation(x, y, z);
    poles.setMatrixAt(i, m);
    const cloth = new THREE.Mesh(
      clothGeo,
      new THREE.MeshStandardMaterial({ color: f.colors[i % f.colors.length], roughness: 0.8, side: THREE.DoubleSide })
    );
    cloth.name = "hero-flag";
    cloth.position.set(x, y + poleH - 2.0, z);
    g.add(cloth);
    cloths.push(cloth);
  });
  poles.instanceMatrix.needsUpdate = true;
  poles.computeBoundingSphere();
  g.add(poles);
  return { obj: g, cloths };
}

const GOLD = new THREE.MeshStandardMaterial({ color: "#f7c948", roughness: 0.22, metalness: 0.78 });

/** Swallow-tailed pennants flying from the highest roof points (castle towers, town hall). */
function buildTowerFlags(f: NonNullable<HeroRecord["towerFlag"]>): { obj: THREE.Object3D; cloths: THREE.Mesh[] } {
  const g = new THREE.Group();
  g.name = "hero-tower-flag";
  const poleH = 5.2;
  const poleMat = new THREE.MeshStandardMaterial({ color: "#3b332b", roughness: 0.55, metalness: 0.2 });
  // Pennant in the x/y plane, hoist at x = 0: two horizontal stripes ending in a swallow tail
  const L = 3.4;
  const H = 1.5;
  const shape = (y0: number, y1: number, notch: number) => {
    const s = new THREE.Shape();
    s.moveTo(0, y0);
    s.lineTo(L, y0);
    s.lineTo(L - notch, y1);
    s.lineTo(0, y1);
    s.closePath();
    return new THREE.ShapeGeometry(s);
  };
  const cloths: THREE.Mesh[] = [];
  f.pts.forEach(([x, y, z], i) => {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, poleH, 7), poleMat);
    pole.name = "hero-tower-flag-pole";
    pole.position.set(x, y + poleH / 2 - 0.4, z);
    pole.castShadow = true;
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), GOLD);
    knob.position.set(x, y + poleH - 0.3, z);
    const cloth = new THREE.Group() as unknown as THREE.Mesh;
    const a = f.colors[i % f.colors.length];
    const b = f.colors[(i + 1) % f.colors.length];
    const top = new THREE.Mesh(shape(0, H / 2, -0.9), new THREE.MeshStandardMaterial({ color: a, roughness: 0.8, side: THREE.DoubleSide }));
    const bottom = new THREE.Mesh(shape(-H / 2, 0, 0.9), new THREE.MeshStandardMaterial({ color: b, roughness: 0.8, side: THREE.DoubleSide }));
    top.name = bottom.name = "hero-tower-flag";
    cloth.add(top, bottom);
    cloth.position.set(x, y + poleH - 1.25, z);
    g.add(pole, knob, cloth);
    cloths.push(cloth);
  });
  return { obj: g, cloths };
}

function clockTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = "#1d2a44";
  g.beginPath();
  g.arc(128, 128, 126, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = "#f2c94c";
  g.lineWidth = 10;
  g.beginPath();
  g.arc(128, 128, 116, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = "#f2c94c";
  for (let h = 0; h < 12; h++) {
    const a = (h * Math.PI) / 6;
    g.save();
    g.translate(128 + Math.sin(a) * 92, 128 - Math.cos(a) * 92);
    g.rotate(a);
    g.fillRect(-5, -14, 10, h % 3 === 0 ? 34 : 22);
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

let clockTex: THREE.CanvasTexture | null = null;
const clockHands: { hour: THREE.Mesh; minute: THREE.Mesh }[] = [];

/** A clock face with moving gilded hands on each side of the tower. */
function buildClock(c: NonNullable<HeroRecord["clock"]>): THREE.Object3D {
  const g = new THREE.Group();
  g.name = "hero-clock";
  clockTex = clockTex ?? clockTexture();
  const faceMat = new THREE.MeshStandardMaterial({ map: clockTex, roughness: 0.5, transparent: true });
  for (const [x, y, z, yaw, r] of c.faces) {
    const f = new THREE.Group();
    f.position.set(x, y, z);
    f.rotation.y = yaw; // local +z points out of the tower
    const face = new THREE.Mesh(new THREE.CircleGeometry(r, 32), faceMat);
    face.name = "hero-clock";
    const hand = (len: number, w: number) => {
      const geo = new THREE.BoxGeometry(w, len, 0.05);
      geo.translate(0, len * 0.4, 0);
      const m = new THREE.Mesh(geo, GOLD);
      m.position.z = 0.06;
      return m;
    };
    const hour = hand(r * 0.5, r * 0.11);
    const minute = hand(r * 0.78, r * 0.07);
    minute.position.z = 0.1;
    f.add(face, hour, minute);
    g.add(f);
    clockHands.push({ hour, minute });
  }
  return g;
}

/** Gilded ornament on the very top: weathercock (reformed churches), cross or plain orb. */
function buildFinial(f: NonNullable<HeroRecord["finial"]>): THREE.Object3D {
  const g = new THREE.Group();
  g.name = "hero-finial";
  g.position.set(f.x, f.y, f.z);
  g.scale.setScalar(f.size ?? 1);
  const mat = f.color ? new THREE.MeshStandardMaterial({ color: f.color, roughness: 0.6 }) : GOLD;
  const orb = new THREE.Mesh(new THREE.SphereGeometry(f.color ? 0.12 : 0.5, 12, 10), mat);
  orb.position.y = 0.3;
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 2.4, 7), mat);
  rod.position.y = 1.5;
  g.add(orb, rod);
  if (f.kind === "cross") {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.2, 0.2), mat);
    bar.position.y = 2.1;
    g.add(bar);
  } else if (f.kind === "vane") {
    const flag = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.7, 0.06), new THREE.MeshStandardMaterial({ color: "#f6f8fb", roughness: 0.6 }));
    flag.geometry.translate(-0.6, 0, 0); // turned like the weathercocks: the cloth trails behind the rod
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.24, 0.08), new THREE.MeshStandardMaterial({ color: "#1e6fc0", roughness: 0.6 }));
    bar.geometry.translate(-0.6, 0, 0);
    const vane = new THREE.Group();
    vane.position.y = 2.3;
    vane.add(flag, bar);
    vane.traverse((o) => (o.name = "hero-finial"));
    g.add(vane);
    weathercocks.push(vane);
  } else if (f.kind === "cock") {
    const cock = new THREE.Group();
    cock.position.y = 2.9;
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.42, 10, 8), GOLD);
    body.scale.set(1.5, 0.95, 0.5);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 0.6, 7), GOLD);
    neck.position.set(0.5, 0.42, 0);
    neck.rotation.z = -0.35;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), GOLD);
    head.position.set(0.62, 0.78, 0);
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.26, 6), GOLD);
    beak.rotation.z = -Math.PI / 2;
    beak.position.set(0.88, 0.76, 0);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.85, 0.08), GOLD);
    tail.position.set(-0.72, 0.42, 0);
    tail.rotation.z = 0.5;
    cock.add(body, neck, head, beak, tail);
    cock.traverse((o) => (o.name = "hero-finial"));
    g.add(cock);
    weathercocks.push(cock);
  }
  return g;
}

/** Long cloth banners hanging down the entrance wall from a short bracket. */
function buildBanners(b: NonNullable<HeroRecord["banners"]>): THREE.Object3D {
  const g = new THREE.Group();
  g.name = "hero-banners";
  const w = 1.25;
  const rodMat = new THREE.MeshStandardMaterial({ color: "#3b332b", roughness: 0.5, metalness: 0.3 });
  b.pts.forEach(([x, y, z], i) => {
    const one = new THREE.Group();
    one.position.set(x, y, z);
    one.rotation.y = b.yaw; // local +z points out of the wall
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, w + 0.3, 6), rodMat);
    rod.rotation.z = Math.PI / 2;
    rod.position.z = 0.18;
    one.add(rod);
    const n = b.colors.length;
    b.colors.forEach((_, k) => {
      const col = b.colors[(k + i) % n];
      // Vertical stripes; the cloth ends in a point
      const s = new THREE.Shape();
      const x0 = -w / 2 + (k * w) / n;
      const x1 = x0 + w / n;
      const tip = (v: number) => -b.h + Math.abs(v) * 0.9;
      s.moveTo(x0, 0);
      s.lineTo(x1, 0);
      s.lineTo(x1, tip(x1));
      if (x0 < 0 && x1 > 0) s.lineTo(0, -b.h);
      s.lineTo(x0, tip(x0));
      s.closePath();
      const cloth = new THREE.Mesh(new THREE.ShapeGeometry(s), new THREE.MeshStandardMaterial({ color: col, roughness: 0.85, side: THREE.DoubleSide }));
      cloth.name = "hero-banner";
      cloth.position.z = 0.2;
      cloth.castShadow = true;
      one.add(cloth);
    });
    g.add(one);
    bannerCloths.push(one);
  });
  return g;
}

/** A hero is only shown while the chunk with its walls is loaded. Its facade (up to 100,000 vertices) is built then, and freed again after. */
interface PlacedHero {
  hero: HeroRecord;
  group: THREE.Group;
  x: number;
  z: number;
  facade: THREE.Group | null | undefined;
}
const placed: PlacedHero[] = [];
let chunks: ChunkManager | null = null;
let nextCheck = 0;
/** Time (ms) one check may spend on building facades; at least one is built. */
const BUILD_BUDGET = 6;

function streamFacades(cm: ChunkManager) {
  const wanted: { p: PlacedHero; d: number }[] = [];
  for (const p of placed) {
    const here = cm.isLoadedAt(p.x, p.z);
    p.group.visible = here;
    if (here && p.facade === undefined) wanted.push({ p, d: Math.hypot(p.x - hudLive.x, p.z - hudLive.z) });
    if (!here && p.facade !== undefined) {
      if (p.facade) {
        p.group.remove(p.facade);
        disposeHeroFacade(p.facade);
      }
      p.facade = undefined;
    }
  }
  wanted.sort((a, b) => a.d - b.d);
  const start = performance.now();
  for (const { p } of wanted) {
    p.facade = buildHeroFacade(p.hero, cm.glass);
    if (p.facade) {
      releaseAfterUpload(p.facade);
      p.group.add(p.facade);
    }
    if (performance.now() - start > BUILD_BUDGET) break;
  }
}

const flagCloths: THREE.Mesh[] = [];
const towerCloths: THREE.Mesh[] = [];
const weathercocks: THREE.Object3D[] = [];
const bannerCloths: THREE.Object3D[] = [];

const layer: WorldLayer = {
  name: "heroes",
  install({ manifest, chunkManager }) {
    const heroes = manifest.heroes || [];
    if (!heroes.length) return;
    chunks = chunkManager;
    const root = new THREE.Group();
    root.name = "layer:heroes";
    for (const h of heroes) {
      const hg = new THREE.Group();
      hg.name = `hero:${h.name || h.egid}`;
      const fixed = new THREE.Group(); // parts on the building itself: they fade together with it
      if (h.sign) fixed.add(buildSign(h.sign));
      if (h.rink) hg.add(buildRink(h.rink));
      if (h.flags) {
        const { obj, cloths } = buildFlags(h.flags);
        hg.add(obj);
        flagCloths.push(...cloths);
      }
      if (h.towerFlag) {
        const { obj, cloths } = buildTowerFlags(h.towerFlag);
        fixed.add(obj);
        towerCloths.push(...cloths);
      }
      if (h.clock) fixed.add(buildClock(h.clock));
      if (h.finial) fixed.add(buildFinial(h.finial));
      if (h.banners) fixed.add(buildBanners(h.banners));
      if (fixed.children.length) {
        tagWithBuilding(h, fixed);
        hg.add(fixed);
      }
      if (h.fp?.length) placed.push({ hero: h, group: hg, x: h.fp[0][0], z: h.fp[0][1], facade: undefined });
      root.add(hg);
    }
    return root;
  },
  update(elapsed) {
    if (chunks && elapsed >= nextCheck) {
      nextCheck = elapsed + 0.1;
      streamFacades(chunks);
    }
    // Flags swing gently around their pole
    for (let i = 0; i < flagCloths.length; i++) {
      flagCloths[i].rotation.y = 0.6 + Math.sin(elapsed * 1.3 + i * 1.7) * 0.35;
    }
    // Pennants stream downwind (the same slowly turning wind for the whole map), weathercocks face into it
    const wind = 0.9 + Math.sin(elapsed * 0.07) * 0.5;
    for (let i = 0; i < towerCloths.length; i++) {
      towerCloths[i].rotation.y = wind + Math.sin(elapsed * 2.1 + i * 1.3) * 0.16;
    }
    for (const w of weathercocks) w.rotation.y = wind + Math.PI;
    for (let i = 0; i < bannerCloths.length; i++) {
      bannerCloths[i].rotation.x = Math.sin(elapsed * 1.1 + i * 0.9) * 0.035;
    }
    // Tower clocks show the real time of day
    if (clockHands.length) {
      const now = new Date();
      const m = now.getMinutes() + now.getSeconds() / 60;
      const hAngle = -(((now.getHours() % 12) + m / 60) / 12) * Math.PI * 2;
      const mAngle = -(m / 60) * Math.PI * 2;
      for (const c of clockHands) {
        c.hour.rotation.z = hAngle;
        c.minute.rotation.z = mAngle;
      }
    }
  },
};

export default layer;
