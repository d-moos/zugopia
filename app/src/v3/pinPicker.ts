import * as THREE from "three";

/** World picking and the in-world marker for the click-to-pin feedback tool. */

const raycaster = new THREE.Raycaster();
raycaster.params.Line.threshold = 0.3;
raycaster.params.Points.threshold = 0.3;

export interface PickResult {
  point: THREE.Vector3;
  /** Name of the hit mesh or, failing that, of its nearest named ancestor. */
  hit: string;
}

function isShown(obj: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (!o.visible) return false;
  return true;
}

function nameOf(obj: THREE.Object3D): string {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (o.name) return o.name;
  return "unnamed";
}

/** First visible thing under the pointer (`ndc` in -1..1). `ignore` are top-level objects never picked. */
export function pickWorld(
  scene: THREE.Scene,
  camera: THREE.Camera,
  ndc: THREE.Vector2,
  ignore: THREE.Object3D[]
): PickResult | null {
  raycaster.setFromCamera(ndc, camera);
  const roots = scene.children.filter((c) => !ignore.includes(c));
  for (const h of raycaster.intersectObjects(roots, true)) {
    if (!isShown(h.object)) continue;
    return { point: h.point.clone(), hit: nameOf(h.object) };
  }
  return null;
}

export function kindOfHit(hit: string, onBuilding: boolean): string {
  if (/^(roof|wall|plinth|window|door)/.test(hit)) return onBuilding ? "building" : hit.split(":")[0];
  if (hit.startsWith("tree")) return "tree";
  if (hit === "terrain" || hit === "backdrop") return "ground";
  return hit.replace(/^layer:/, "");
}

/** A red map pin drawn on top of everything, scaled so it reads at any zoom. */
export class PinMarker {
  public readonly group = new THREE.Group();

  constructor() {
    const mat = new THREE.MeshBasicMaterial({ color: "#ff2d55", depthTest: false, depthWrite: false, transparent: true, fog: false });
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.35, 1.4, 12), mat);
    tip.rotation.x = Math.PI;
    tip.position.y = 0.7;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.55, 16, 12), mat);
    head.position.y = 1.7;
    for (const m of [tip, head]) m.renderOrder = 999;
    this.group.add(tip, head);
    this.group.visible = false;
  }

  public show(x: number, y: number, z: number) {
    this.group.position.set(x, y, z);
    this.group.visible = true;
  }

  public hide() {
    this.group.visible = false;
  }

  public update(camera: THREE.Camera) {
    if (!this.group.visible) return;
    this.group.scale.setScalar(Math.max(0.4, camera.position.distanceTo(this.group.position) / 70));
  }
}
