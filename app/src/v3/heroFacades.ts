import * as THREE from "three";
import { applyOcclusionCutout, NO_BUILDING } from "./occlusionCutout";
import { colourRatio } from "./heroLook";
import type { HeroRecord, HeroWindows } from "./types";

/**
 * Facade extras of hero buildings: stepped gables, corner stones, half-timbering, columns, pediments, domes,
 * windows ... Where they go is worked out by data_pipeline/hero_extras.py from the surveyed walls and roofs;
 * this file only turns those numbers into geometry.
 *
 * Everything solid of one hero is merged into a single vertex-coloured mesh, its window panes are one instanced
 * mesh per shape. All of it carries the building's `aBldg` tag, so it fades together with the walls when the
 * building hides the player.
 */

/** Building tag (footprint centre) for a point of the hero: the footprint it stands on or is nearest to. */
export function heroTag(h: HeroRecord, x: number, z: number): [number, number] {
  let best: [number, number] = [NO_BUILDING, NO_BUILDING];
  let bestD = Infinity;
  for (const [cx, cz, hx, hz] of h.fp ?? []) {
    const d = Math.hypot(Math.max(0, Math.abs(x - cx) - hx), Math.max(0, Math.abs(z - cz) - hz));
    if (d < bestD) {
      bestD = d;
      best = [cx, cz];
    }
  }
  return best;
}

const solidMat = applyOcclusionCutout(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.68 }), "building");
const goldMat = applyOcclusionCutout(new THREE.MeshStandardMaterial({ color: "#f7c948", roughness: 0.22, metalness: 0.78 }), "building");

/** Collects coloured parts and merges them into one mesh. */
class Solid {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];
  private readonly tag: number[] = [];
  private readonly c = new THREE.Color();
  private readonly v = new THREE.Vector3();
  private readonly nm = new THREE.Matrix3();
  private readonly m = new THREE.Matrix4();

  constructor(private readonly hero: HeroRecord) {}

  /** `local` places the part inside `frame` (a wall frame: +x along the wall, +y up, +z outwards). */
  add(geo: THREE.BufferGeometry, colour: string, frame: THREE.Matrix4, local?: THREE.Matrix4) {
    this.m.copy(frame);
    if (local) this.m.multiply(local);
    this.nm.getNormalMatrix(this.m);
    this.c.set(colour);
    const p = geo.attributes.position;
    const n = geo.attributes.normal;
    const idx = geo.index;
    const [bx, bz] = heroTag(this.hero, this.m.elements[12], this.m.elements[14]);
    const count = idx ? idx.count : p.count;
    for (let i = 0; i < count; i++) {
      const k = idx ? idx.getX(i) : i;
      this.v.fromBufferAttribute(p, k).applyMatrix4(this.m);
      this.pos.push(this.v.x, this.v.y, this.v.z);
      this.v.fromBufferAttribute(n, k).applyMatrix3(this.nm).normalize();
      this.nor.push(this.v.x, this.v.y, this.v.z);
      this.col.push(this.c.r, this.c.g, this.c.b);
      this.tag.push(bx, bz);
    }
  }

  box(colour: string, frame: THREE.Matrix4, x: number, y: number, z: number, w: number, h: number, d: number, rotZ = 0) {
    this.add(BOX, colour, frame, new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, rotZ)), new THREE.Vector3(w, h, d)));
  }

  mesh(name: string, mat: THREE.Material): THREE.Mesh | null {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute("aBldg", new THREE.Float32BufferAttribute(this.tag, 2));
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }
}

const BOX = new THREE.BoxGeometry(1, 1, 1);
const at = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
/** Frame standing on a wall: +x along it (to the right, seen from outside), +y up, +z outwards. */
const wallFrame = (x: number, y: number, z: number, yaw: number) => new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);

// ---- window shapes ----

type PaneShape = "rect" | "arched" | "lancet";

/** Outline of a window opening, centred on (0, 0). */
function opening(shape: PaneShape, w: number, h: number, grow = 0): THREE.Shape {
  const a = w / 2 + grow;
  const y0 = -h / 2 - grow;
  const top = h / 2 + grow;
  const s = new THREE.Shape();
  s.moveTo(-a, y0);
  s.lineTo(a, y0);
  if (shape === "rect") {
    s.lineTo(a, top);
    s.lineTo(-a, top);
  } else if (shape === "arched") {
    s.lineTo(a, top - a);
    s.absarc(0, top - a, a, 0, Math.PI, false);
  } else {
    // Pointed arch: two arcs meeting at the top
    const spring = top - a * 1.5;
    s.lineTo(a, spring);
    s.quadraticCurveTo(a * 0.92, top - a * 0.55, 0, top);
    s.quadraticCurveTo(-a * 0.92, top - a * 0.55, -a, spring);
  }
  s.closePath();
  return s;
}

const ARC_SEGMENTS = 6;

/** Unit pane (1 x 1) of a shape, with 0..1 UVs for the glass texture. Arches are laid out for a w : h of `ratio`. */
function paneGeometry(shape: PaneShape, w: number, h: number): THREE.BufferGeometry {
  const g = new THREE.ShapeGeometry(opening(shape, w, h), ARC_SEGMENTS);
  const p = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / h + 0.5);
  return g;
}

/** Stone surround: the opening's outline as a ring standing proud of the wall. */
function surroundGeometry(shape: PaneShape, w: number, h: number, t: number, depth: number): THREE.BufferGeometry {
  const outer = opening(shape, w, h, t);
  outer.holes.push(opening(shape, w, h));
  return new THREE.ExtrudeGeometry(outer, { depth, bevelEnabled: false, curveSegments: ARC_SEGMENTS });
}

/**
 * How far the front of each kind of part stands off the wall (m). Kinds that can lie on each other are at least 3 cm
 * apart, or they flicker. String courses, corner stones, frames and sills never overlap: hero_extras.py keeps them apart.
 */
const FRONT = { zone: 0.03, timber: 0.06, quoin: 0.07, pane: 0.095, bars: 0.13 };

function addWindows(h: HeroRecord, sets: HeroWindows[], solid: Solid, out: THREE.Group, glass: { classic: THREE.Material; modern: THREE.Material }) {
  for (const set of sets) {
    const strip = set.style === "strip";
    // instance colours multiply the glass colour by day (see ChunkManager.glass)
    const tint = set.glass ? colourRatio(set.glass, strip ? "#7ab4da" : "#4f80a8") : null;
    const shape: PaneShape = set.style === "arched" || set.style === "lancet" ? set.style : "rect";
    const frameColour = set.frame ?? (strip ? "#4a5563" : "#e9e2d2");
    // Panes of one size share a geometry (strip panes differ per wall: scaled unit pane)
    const groups = new Map<string, HeroWindows["pts"]>();
    const all = !strip
      ? set.pts
      : set.pts.flatMap(([x, y, z, yaw, w, ph]): HeroWindows["pts"] => {
          // One long pane per wall and storey: cut into single panes, so that they can be lit one by one at night
          const n = Math.max(1, Math.round(w / (set.pane ?? 2.6)));
          return Array.from({ length: n }, (_, i) => {
            const u = ((i + 0.5) / n - 0.5) * w;
            return [x + Math.cos(yaw) * u, y, z - Math.sin(yaw) * u, yaw, w / n - 0.12, ph];
          });
        });
    for (const p of all) {
      const key = strip ? "strip" : `${p[4]}_${p[5]}`;
      const g = groups.get(key);
      if (g) g.push(p);
      else groups.set(key, [p]);
    }
    for (const pts of groups.values()) {
      const [w, hh] = strip ? [1, 1] : [pts[0][4], pts[0][5]];
      const geo = paneGeometry(shape, w, hh);
      const tags = new Float32Array(pts.length * 2);
      const mesh = new THREE.InstancedMesh(geo, strip ? glass.modern : glass.classic, pts.length);
      const surround = strip ? null : surroundGeometry(shape, w, hh, Math.min(0.2, w * 0.17), 0.16);
      pts.forEach((p, i) => {
        const [x, y, z, yaw, pw, ph, shutter = 0] = p;
        const f = wallFrame(x, y, z, yaw);
        const m = f.clone().multiply(at(0, 0, FRONT.pane));
        if (strip) m.scale(new THREE.Vector3(pw, ph, 1));
        mesh.setMatrixAt(i, m);
        if (tint) mesh.setColorAt(i, tint);
        const [bx, bz] = heroTag(h, x, z);
        tags[i * 2] = bx;
        tags[i * 2 + 1] = bz;
        if (strip) {
          solid.box(set.band ?? frameColour, f, 0, -ph / 2 - 0.09, 0.08, pw + 0.14, 0.18, 0.2);
          solid.box(frameColour, f, pw / 2 + 0.06, 0, 0.06, 0.09, ph, 0.14);
          return;
        }
        solid.add(surround!, frameColour, f);
        solid.box(frameColour, f, 0, -ph / 2 - 0.12, 0.12, pw + 0.5, 0.16, 0.26); // sill
        if (set.style !== "slit") {
          const bar = FRONT.bars - 0.025;
          solid.box("#fbf7ec", f, 0, -0.02 * ph, bar, 0.07, ph * 0.94, 0.05);
          solid.box("#fbf7ec", f, 0, ph * 0.12, bar, pw, 0.07, 0.05);
          if (ph > 3) solid.box("#fbf7ec", f, 0, -ph * 0.16, bar, pw, 0.07, 0.05);
        }
        if (set.shutters && shutter) for (const s of [-1, 1]) solid.box(set.shutters, f, s * (pw / 2 + 0.2 + shutter / 2), 0, 0.1, shutter, ph, 0.08);
      });
      surround?.dispose();
      geo.setAttribute("aBldg", new THREE.InstancedBufferAttribute(tags, 2));
      mesh.name = "hero-window";
      mesh.computeBoundingSphere();
      out.add(mesh);
    }
  }
}

// ---- masonry ----

function addSteppedGable(g: NonNullable<HeroRecord["steppedGable"]>, solid: Solid) {
  const wall = g.color ?? "#f4efe4";
  const cap = g.cap ?? "#8a5a48";
  for (const b of g.gables) {
    const f = wallFrame(b.x, 0, b.z, b.yaw);
    const front = b.over + 0.4; // hides the verge board of the roof behind it
    const back = -0.4;
    for (const [u0, u1, y0, y1] of b.steps) {
      const c = (b.side * (u0 + u1)) / 2;
      const w = Math.abs(u1 - u0);
      solid.box(wall, f, c, (y0 + y1) / 2, (front + back) / 2, w + 0.02, y1 - y0, front - back);
      solid.box(cap, f, c, y1 + 0.09, (front + back) / 2, w + 0.2, 0.18, front - back + 0.24);
    }
  }
}

function addBands(b: NonNullable<HeroRecord["bands"]>[number], solid: Solid) {
  for (const zone of b.zones) {
    const f = wallFrame(zone.x, 0, zone.z, zone.yaw);
    const s = new THREE.Shape(zone.pts.map(([x, y]) => new THREE.Vector2(x, y)));
    const g = b.raised ? new THREE.ExtrudeGeometry(s, { depth: 0.18, bevelEnabled: false }) : new THREE.ShapeGeometry(s);
    solid.add(g, b.color, f, b.raised ? undefined : at(0, 0, FRONT.zone));
    g.dispose();
  }
}

function addQuoins(q: NonNullable<HeroRecord["quoins"]>, solid: Solid) {
  for (const [x, z, yaw, y0, y1, ix, iz] of q.pts) {
    const n = Math.max(2, Math.round((y1 - y0) / 0.62));
    const step = (y1 - y0) / n;
    for (let k = 0; k < n; k++) {
      const s = k % 2 ? 0.95 : 0.62;
      // The block's outer corner stands proud of the building's corner on both walls
      const off = s / 2 - FRONT.quoin;
      const f = wallFrame(x + ix * off, y0 + (k + 0.5) * step, z + iz * off, yaw);
      solid.box(q.color, f, 0, 0, 0, s, step - 0.05, s);
    }
  }
}

function addTimber(t: NonNullable<HeroRecord["timber"]>, solid: Solid) {
  for (const w of t.walls) {
    const f = wallFrame(w.x, 0, w.z, w.yaw);
    for (const [u0, y0, u1, y1] of w.seg) {
      const a = w.side * u0;
      const b = w.side * u1;
      const len = Math.hypot(b - a, y1 - y0);
      solid.box(t.color, f, (a + b) / 2, (y0 + y1) / 2, FRONT.timber - 0.06, len + 0.1, 0.24, 0.12, Math.atan2(y1 - y0, b - a));
    }
  }
}

function addPediment(p: NonNullable<HeroRecord["pediment"]>[number], solid: Solid) {
  // On an attic the gable stands higher than the eave and reaches back into the roof behind it
  const attic = p.attic ?? 0;
  const f = wallFrame(p.x, p.y + attic, p.z, p.yaw);
  const a = p.w / 2;
  const depth = attic ? 3.2 : 0.7;
  if (attic) solid.box(p.field ?? p.color, f, 0, -attic / 2 - 0.2, 0.25 - depth / 2, p.w, attic + 0.4, depth);
  const s = new THREE.Shape();
  s.moveTo(-a, 0);
  s.lineTo(a, 0);
  if (p.kind === "arch") s.absellipse(0, 0, a, p.h, 0, Math.PI, false, 0);
  else s.lineTo(0, p.h);
  s.closePath();
  const field = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 14 });
  solid.add(field, p.field ?? p.color, f, at(0, 0.1, -depth + 0.25));
  field.dispose();
  // Cornice along the foot and the two slopes (or the arch)
  solid.box(p.color, f, 0, 0, 0.12, p.w + 0.7, 0.38, 0.9);
  const rim: [number, number][] = [];
  const n = p.kind === "arch" ? 12 : 2;
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI;
    rim.push(p.kind === "arch" ? [-Math.cos(t) * a, Math.sin(t) * p.h] : ([[-a, 0], [0, p.h], [a, 0]] as [number, number][])[i]);
  }
  for (let i = 0; i < n; i++) {
    const [x0, y0] = rim[i];
    const [x1, y1] = rim[i + 1];
    solid.box(p.color, f, (x0 + x1) / 2, (y0 + y1) / 2 + 0.22, 0.02, Math.hypot(x1 - x0, y1 - y0) + 0.3, 0.32, 0.85, Math.atan2(y1 - y0, x1 - x0));
  }
  // Round medallion in the middle of the field
  const disc = new THREE.CylinderGeometry(p.h * 0.24, p.h * 0.24, 0.12, 18);
  disc.rotateX(Math.PI / 2);
  solid.add(disc, p.color, f, at(0, p.h * 0.42, 0.28));
  if (p.oval) {
    // an oval window in place of the medallion
    disc.scale(1.25, 0.8, 1);
    solid.add(disc, "#3d5876", f, at(0, p.h * 0.42, 0.33));
  }
  disc.dispose();
  if (p.bay) {
    // Flat pilasters down to the ground at both ends of the pediment
    const hh = p.y - p.base;
    for (const x of [-a + 0.35, -a + 1.35, a - 1.35, a - 0.35]) solid.box(p.color, f, x, -hh / 2, 0.08, 0.55, hh, 0.3);
  }
}

function addPortico(p: NonNullable<HeroRecord["portico"]>[number], solid: Solid) {
  const f = wallFrame(p.x, p.y, p.z, p.yaw);
  const beam = 0.7;
  solid.box("#cfc7b6", f, 0, 0.08, p.depth / 2, p.w + 0.8, 0.36, p.depth + 0.8); // step
  const shaft = new THREE.CylinderGeometry(0.27, 0.34, p.h - beam - 0.5, 14);
  for (let i = 0; i < p.count; i++) {
    const x = -p.w / 2 + 0.4 + ((p.w - 0.8) * i) / Math.max(1, p.count - 1);
    solid.add(shaft, p.color, f, at(x, (p.h - beam) / 2, p.depth - 0.35));
    solid.box(p.color, f, x, 0.4, p.depth - 0.35, 0.86, 0.3, 0.86);
    solid.box(p.color, f, x, p.h - beam - 0.14, p.depth - 0.35, 0.84, 0.28, 0.84);
  }
  shaft.dispose();
  solid.box(p.color, f, 0, p.h - beam / 2, p.depth / 2, p.w + 0.4, beam, p.depth + 0.3);
  // Balustrade
  const n = Math.round(p.w / 0.45);
  for (let i = 0; i <= n; i++) solid.box(p.color, f, -p.w / 2 + (p.w * i) / n, p.h + 0.42, p.depth, 0.14, 0.8, 0.14);
  solid.box(p.color, f, 0, p.h + 0.88, p.depth, p.w + 0.4, 0.16, 0.32);
  for (const s of [-1, 1]) {
    solid.box(p.color, f, (s * p.w) / 2, p.h + 0.88, p.depth / 2, 0.24, 0.16, p.depth);
    solid.box(p.color, f, (s * p.w) / 2, p.h + 0.42, p.depth / 2, 0.14, 0.8, 0.14);
  }
}

const knob = new THREE.SphereGeometry(1, 10, 8);

function addTurrets(t: NonNullable<HeroRecord["turrets"]>[number], solid: Solid, gold: Solid) {
  for (const [x, y0, z, y1] of t.pts) {
    const f = at(x, 0, z);
    const drum = new THREE.CylinderGeometry(t.r, t.r, y1 - y0, 12);
    solid.add(drum, t.color, f, at(0, (y0 + y1) / 2, 0));
    const foot = new THREE.CylinderGeometry(t.r, 0.12, t.r * 1.5, 12);
    solid.add(foot, t.color, f, at(0, y0 - t.r * 0.75, 0));
    for (let k = 0; k < 6; k++) {
      const yaw = (k * Math.PI) / 3;
      solid.box("#3c556b", wallFrame(x, 0, z, yaw), 0, y1 - Math.min(1.5, (y1 - y0) * 0.5), t.r * 0.98, t.r * 0.5, 1.1, 0.08);
    }
    const roof = new THREE.ConeGeometry(t.r * 1.25, t.spire, 12);
    solid.add(roof, t.roof, f, at(0, y1 + t.spire / 2, 0));
    gold.add(knob, "#ffffff", f, at(0, y1 + t.spire + 0.1, 0).scale(new THREE.Vector3(0.2, 0.2, 0.2)));
    for (const g of [drum, foot, roof]) g.dispose();
  }
}

function addDome(d: NonNullable<HeroRecord["dome"]>, solid: Solid, gold: Solid) {
  const f = at(d.x, d.y, d.z);
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 12; i++) {
    const t = (i / 12) * (Math.PI / 2);
    pts.push(new THREE.Vector2(Math.max(0.001, Math.cos(t) * d.r), Math.sin(t) * d.h));
  }
  const shell = new THREE.LatheGeometry(pts, 24);
  solid.add(shell, d.color, f);
  const rib = new THREE.Color(d.color).multiplyScalar(0.72).getStyle();
  for (let k = 0; k < 8; k++) {
    const yaw = (k * Math.PI) / 4;
    for (let i = 0; i < 11; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      // ribs lie in the plane through the axis: a frame turned by yaw whose x axis points outwards
      solid.box(rib, new THREE.Matrix4().makeRotationY(yaw).premultiply(f), (a.x + b.x) / 2, (a.y + b.y) / 2, 0, a.distanceTo(b) + 0.05, 0.16, 0.2, Math.atan2(b.y - a.y, b.x - a.x));
    }
  }
  const lr = d.r * 0.22;
  const drum = new THREE.CylinderGeometry(lr, lr * 1.15, lr * 2, 10);
  solid.add(drum, "#efe6d2", f, at(0, d.h + lr * 0.8, 0));
  const cap = new THREE.ConeGeometry(lr * 1.3, lr * 1.5, 10);
  solid.add(cap, d.color, f, at(0, d.h + lr * 2.5, 0));
  gold.add(knob, "#ffffff", f, at(0, d.h + lr * 3.4, 0).scale(new THREE.Vector3(0.24, 0.24, 0.24)));
  gold.box("#ffffff", f, 0, d.h + lr * 3.4 + 0.8, 0, 0.08, 1.5, 0.08);
  for (const g of [shell, drum, cap]) g.dispose();
}

function addLantern(l: NonNullable<HeroRecord["lantern"]>, solid: Solid, gold: Solid) {
  const f = at(l.x, l.y, l.z);
  solid.box(l.color, f, 0, 0.3, 0, l.r * 2.1, 1.1, l.r * 2.1);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) solid.box(l.color, f, sx * l.r * 0.85, 0.8 + l.h / 2, sz * l.r * 0.85, l.r * 0.28, l.h, l.r * 0.28);
  solid.box(l.color, f, 0, 0.85 + l.h, 0, l.r * 2.2, 0.2, l.r * 2.2);
  const roof = new THREE.ConeGeometry(l.r * 1.75, l.h * 1.1, 8);
  solid.add(roof, l.roof, f, at(0, 0.95 + l.h * 1.55, 0));
  roof.dispose();
  const bell = new THREE.CylinderGeometry(l.r * 0.2, l.r * 0.5, l.r * 0.8, 10);
  gold.add(bell, "#ffffff", f, at(0, 0.95 + l.h * 0.55, 0));
  bell.dispose();
  gold.add(knob, "#ffffff", f, at(0, 1 + l.h * 2.15, 0).scale(new THREE.Vector3(0.18, 0.18, 0.18)));
}

function addBelfry(b: NonNullable<HeroRecord["belfry"]>, solid: Solid) {
  const shape: PaneShape = b.style === "arched" || b.style === "rect" ? b.style : "lancet";
  for (const [x, y, z, yaw, w, h] of b.pts) {
    const f = wallFrame(x, y, z, yaw);
    const dark = new THREE.ShapeGeometry(opening(shape, w, h), ARC_SEGMENTS);
    solid.add(dark, "#33302e", f, at(0, 0, 0.12));
    const ring = surroundGeometry(shape, w, h, 0.2, 0.26);
    solid.add(ring, b.frame, f);
    const n = Math.floor((h * 0.72) / 0.42);
    for (let i = 0; i < n; i++) solid.box("#7d6a58", f, 0, -h / 2 + 0.3 + i * 0.42, 0.16, w * 0.96, 0.1, 0.12);
    dark.dispose();
    ring.dispose();
  }
}

function addCrest(c: NonNullable<HeroRecord["crest"]>[number], solid: Solid, gold: Solid) {
  const f = wallFrame(c.x, c.y, c.z, c.yaw);
  const H = c.size * 1.2;
  /** Half width of the shield at height t (0 = tip, 1 = top edge). */
  const half = (t: number, s: number) => (t > 0.5 ? s / 2 : (s / 2) * Math.sqrt(Math.max(0, 1 - Math.pow(1 - t / 0.5, 2))));
  const slice = (t0: number, t1: number, s: number, hh: number, z: number, colour: string, into: Solid) => {
    const sh = new THREE.Shape();
    const n = 6;
    for (let i = 0; i <= n; i++) {
      const t = t0 + ((t1 - t0) * i) / n;
      sh[i ? "lineTo" : "moveTo"](half(t, s), (t - 0.5) * hh);
    }
    for (let i = n; i >= 0; i--) {
      const t = t0 + ((t1 - t0) * i) / n;
      sh.lineTo(-half(t, s), (t - 0.5) * hh);
    }
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.1, bevelEnabled: false });
    into.add(g, colour, f, at(0, 0, z));
    g.dispose();
  };
  slice(0, 1, c.size * 1.14, H * 1.12, -0.04, "#ffffff", gold);
  const n = c.colors.length;
  c.colors.forEach((col, i) => slice(1 - (i + 1) / n, 1 - i / n, c.size, H, 0.02, col, solid));
}

function addSundial(s: NonNullable<HeroRecord["sundial"]>[number], solid: Solid, gold: Solid) {
  const f = wallFrame(s.x, s.y, s.z, s.yaw);
  const a = s.size / 2;
  solid.box(s.color, f, 0, 0, 0.02, s.size, s.size, 0.12);
  solid.box("#f3e8cf", f, 0, 0, 0.06, s.size * 0.84, s.size * 0.84, 0.12);
  // Hour lines fan out below the pointer
  for (let i = -3; i <= 3; i++) {
    const t = (i / 3) * 1.2;
    const len = a * 0.95;
    solid.box("#6b3a32", f, Math.sin(t) * len * 0.5, a * 0.45 - Math.cos(t) * len * 0.5, 0.14, 0.06, len, 0.03, t);
  }
  gold.box("#ffffff", f, 0, a * 0.3, 0.22, 0.07, a * 0.5, 0.3);
}

function addRose(r: NonNullable<HeroRecord["rose"]>[number], solid: Solid) {
  const f = wallFrame(r.x, r.y, r.z, r.yaw);
  const glass = new THREE.CircleGeometry(r.r, 28);
  solid.add(glass, "#3d5876", f, at(0, 0, 0.03));
  const ring = new THREE.TorusGeometry(r.r + 0.08, 0.2, 6, 28);
  solid.add(ring, r.color, f, at(0, 0, 0.05));
  const lobe = new THREE.TorusGeometry(r.r * 0.3, 0.07, 5, 14);
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3 + Math.PI / 6;
    solid.add(lobe, r.color, f, at(Math.cos(a) * r.r * 0.64, Math.sin(a) * r.r * 0.64, 0.07));
  }
  solid.add(lobe, r.color, f, at(0, 0, 0.07));
  for (const g of [glass, ring, lobe]) g.dispose();
}

function addCanopies(c: NonNullable<HeroRecord["canopies"]>[number], solid: Solid) {
  const slope = 0.5;
  const tilt = new THREE.Matrix4();
  for (const [x, y, z, yaw, w] of c.pts) {
    const f = wallFrame(x, y, z, yaw);
    tilt.compose(new THREE.Vector3(0, 0.1, c.depth / 2), new THREE.Quaternion().setFromEuler(new THREE.Euler(slope, 0, 0)), new THREE.Vector3(w, 0.13, c.depth / Math.cos(slope) + 0.1));
    solid.add(BOX, c.roof, f, tilt);
    solid.box(c.beam, f, 0, 0.1 - (Math.tan(slope) * c.depth) / 2 - 0.12, c.depth - 0.08, w, 0.14, 0.12);
    const n = Math.max(2, Math.round(w / 1.8) + 1);
    for (let i = 0; i < n; i++) {
      const bx = (i / (n - 1) - 0.5) * (w - 0.3);
      tilt.compose(new THREE.Vector3(bx, -0.42, c.depth * 0.45), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.75, 0, 0)), new THREE.Vector3(0.12, 0.12, c.depth * 1.15));
      solid.add(BOX, c.beam, f, tilt);
    }
  }
}

let muralMat: THREE.MeshStandardMaterial | null = null;

/** A battle scene in the manner of the painted town houses: lances, banners and two crowds of footmen. */
function muralMaterial(): THREE.MeshStandardMaterial {
  if (muralMat) return muralMat;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  const sky = g.createLinearGradient(0, 0, 0, 256);
  sky.addColorStop(0, "#c9cfc6");
  sky.addColorStop(0.45, "#c8b592");
  sky.addColorStop(1, "#75604a");
  g.fillStyle = sky;
  g.fillRect(0, 0, 256, 256);
  const rnd = (i: number) => {
    const v = Math.sin(i * 127.1) * 43758.5453;
    return v - Math.floor(v);
  };
  g.lineWidth = 3;
  for (let i = 0; i < 26; i++) {
    const left = i % 2 === 0;
    const x = left ? 8 + rnd(i) * 110 : 138 + rnd(i) * 110;
    g.strokeStyle = "#4b3826";
    g.beginPath();
    g.moveTo(x, 190);
    g.lineTo(x + (left ? 34 : -34), 34 + rnd(i + 50) * 60);
    g.stroke();
  }
  for (const [x, y, a, b] of [[70, 40, "#ffffff", "#1e6fc0"], [176, 30, "#b8342c", "#f0e6d0"], [118, 62, "#1e6fc0", "#ffffff"]] as const) {
    g.fillStyle = a;
    g.fillRect(x, y, 40, 14);
    g.fillStyle = b;
    g.fillRect(x, y + 14, 40, 14);
  }
  const coats = ["#8c3a30", "#3f5f86", "#c9a24a", "#5b6b4a", "#d8cdb6", "#6b4a3c"];
  for (let row = 0; row < 4; row++) {
    for (let i = 0; i < 15; i++) {
      const x = i * 18 + rnd(i + row * 31) * 10 - 4;
      const y = 150 + row * 24 + rnd(i * 3 + row) * 8;
      g.fillStyle = coats[Math.floor(rnd(i * 7 + row * 13) * coats.length)];
      g.fillRect(x - 6, y, 13, 30);
      g.fillStyle = "#e0b894";
      g.beginPath();
      g.arc(x, y - 4, 5.5, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.strokeStyle = "#8f7d5a";
  g.lineWidth = 9;
  g.strokeRect(4, 4, 248, 248);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  muralMat = applyOcclusionCutout(new THREE.MeshStandardMaterial({ map: t, roughness: 0.9 }), "building");
  return muralMat;
}

function addMural(h: HeroRecord, m: NonNullable<HeroRecord["mural"]>[number], out: THREE.Group) {
  const g = new THREE.PlaneGeometry(m.w, m.h);
  const [bx, bz] = heroTag(h, m.x, m.z);
  g.setAttribute("aBldg", new THREE.Float32BufferAttribute([bx, bz, bx, bz, bx, bz, bx, bz], 2));
  const mesh = new THREE.Mesh(g, muralMaterial());
  mesh.name = "hero-mural";
  mesh.applyMatrix4(wallFrame(m.x, m.y, m.z, m.yaw));
  out.add(mesh);
}

// ---- lettering ----

const letterMats = new Map<string, THREE.MeshStandardMaterial>();

function letterMaterial(text: string, colour: string): THREE.MeshStandardMaterial {
  const key = `${text}|${colour}`;
  let mat = letterMats.get(key);
  if (mat) return mat;
  const c = document.createElement("canvas");
  c.width = Math.min(1024, Math.max(128, text.length * 92));
  c.height = 128;
  const g = c.getContext("2d")!;
  // Transparent pixels keep the letters' colour, so the edges do not turn dark when the texture shrinks
  g.fillStyle = colour;
  g.globalAlpha = 0.004;
  g.fillRect(0, 0, c.width, c.height);
  g.globalAlpha = 1;
  g.font = "800 122px Georgia, 'Times New Roman', serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, c.width / 2, 70, c.width - 8);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  mat = applyOcclusionCutout(new THREE.MeshStandardMaterial({ map: t, alphaTest: 0.35, roughness: 0.4, metalness: 0.15, side: THREE.DoubleSide }), "building");
  letterMats.set(key, mat);
  return mat;
}

function addLetters(h: HeroRecord, l: NonNullable<HeroRecord["letters"]>[number], solid: Solid, out: THREE.Group) {
  const g = new THREE.PlaneGeometry(l.w, l.h);
  const [bx, bz] = heroTag(h, l.x, l.z);
  g.setAttribute("aBldg", new THREE.Float32BufferAttribute([bx, bz, bx, bz, bx, bz, bx, bz], 2));
  // A dark copy just behind gives the letters some body
  for (const [colour, dx, dy, dz] of [[l.color, 0, 0, 0.1], ["#3a3229", 0.05, -0.05, 0.03]] as const) {
    const m = new THREE.Mesh(g, letterMaterial(l.text, colour));
    m.name = "hero-letters";
    m.applyMatrix4(wallFrame(l.x, l.y, l.z, l.yaw).multiply(at(dx, dy, dz)));
    out.add(m);
  }
  if (l.above) {
    const f = wallFrame(l.x, l.y, l.z, l.yaw);
    solid.box("#5b6068", f, 0, -l.h / 2 - 0.05, 0, l.w, 0.1, 0.1);
    for (let i = 0; i <= 4; i++) solid.box("#5b6068", f, -l.w / 2 + (l.w * i) / 4, -l.h / 2 - 0.4, -0.1, 0.1, 0.8, 0.1);
  }
}

/** All facade extras of one hero (nothing if it has none). */
export function buildHeroFacade(h: HeroRecord, glass: { classic: THREE.Material; modern: THREE.Material }): THREE.Group | null {
  const out = new THREE.Group();
  const solid = new Solid(h);
  const gold = new Solid(h);
  if (h.windows) addWindows(h, h.windows, solid, out, glass);
  for (const b of h.bands ?? []) addBands(b, solid);
  if (h.steppedGable) addSteppedGable(h.steppedGable, solid);
  if (h.quoins) addQuoins(h.quoins, solid);
  if (h.timber) addTimber(h.timber, solid);
  for (const p of h.pediment ?? []) addPediment(p, solid);
  for (const p of h.portico ?? []) addPortico(p, solid);
  for (const t of h.turrets ?? []) addTurrets(t, solid, gold);
  if (h.dome) addDome(h.dome, solid, gold);
  if (h.lantern) addLantern(h.lantern, solid, gold);
  if (h.belfry) addBelfry(h.belfry, solid);
  for (const c of h.crest ?? []) addCrest(c, solid, gold);
  for (const s of h.sundial ?? []) addSundial(s, solid, gold);
  for (const r of h.rose ?? []) addRose(r, solid);
  for (const c of h.canopies ?? []) addCanopies(c, solid);
  for (const m of h.mural ?? []) addMural(h, m, out);
  for (const l of h.letters ?? []) addLetters(h, l, solid, out);
  const a = solid.mesh("hero-facade", solidMat);
  const b = gold.mesh("hero-gilding", goldMat);
  if (a) out.add(a);
  if (b) out.add(b);
  if (!out.children.length) return null;
  out.name = "hero-facade";
  return out;
}

/** Frees a facade built by buildHeroFacade (its materials are shared and stay). */
export function disposeHeroFacade(facade: THREE.Group) {
  facade.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.geometry.dispose();
    if (o instanceof THREE.InstancedMesh) o.dispose();
  });
}

/**
 * Lets the other extras of a hero (sign, clock, finial, pennants, banners) fade with their building too:
 * they used to stay behind in the air. Only for parts fixed to the building, each with its own geometry.
 */
export function tagWithBuilding(h: HeroRecord, root: THREE.Object3D) {
  if (!h.fp?.length) return;
  root.updateMatrixWorld(true);
  const p = new THREE.Vector3();
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh) return;
    p.setFromMatrixPosition(o.matrixWorld);
    const [bx, bz] = heroTag(h, p.x, p.z);
    const n = (o.geometry as THREE.BufferGeometry).attributes.position.count;
    const tag = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      tag[i * 2] = bx;
      tag[i * 2 + 1] = bz;
    }
    o.geometry.setAttribute("aBldg", new THREE.BufferAttribute(tag, 2));
    applyOcclusionCutout(o.material as THREE.Material, "building");
  });
}
