import * as THREE from "three";

/**
 * World-wide meshes (stream ribbons, bridge decks, fence and lamp instances) are built once for the whole
 * map. As one mesh each they are drawn in full every frame, whatever the camera sees, so their cost grows
 * with the map. Cut into ground cells, the renderer's frustum culling skips the cells out of view.
 */
export const SPLIT_CELL = 600; // m

const cellKey = (x: number, z: number, cell: number) => (Math.floor(x / cell) + 32768) * 65536 + (Math.floor(z / cell) + 32768);

function inherit(part: THREE.Mesh, from: THREE.Mesh) {
  part.name = from.name;
  part.castShadow = from.castShadow;
  part.receiveShadow = from.receiveShadow;
  part.renderOrder = from.renderOrder;
  part.userData = from.userData;
}

function wrap(from: THREE.Object3D, parts: THREE.Object3D[]): THREE.Group {
  const group = new THREE.Group();
  group.name = from.name;
  group.position.copy(from.position);
  group.quaternion.copy(from.quaternion);
  group.scale.copy(from.scale);
  group.add(...parts);
  return group;
}

/** One mesh per ground cell (triangles go by their centre). Returns the mesh itself when it fits one cell. */
export function splitMeshByCell(mesh: THREE.Mesh, cell = SPLIT_CELL): THREE.Object3D {
  const geo = mesh.geometry;
  const attrs = Object.entries(geo.attributes);
  if (attrs.some(([, a]) => (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute)) return mesh;
  const pos = geo.attributes.position;
  const index = geo.index;
  const corner = (t: number, k: number) => (index ? index.getX(t * 3 + k) : t * 3 + k);
  const triCount = Math.floor((index ? index.count : pos.count) / 3);
  const cells = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const a = corner(t, 0);
    const b = corner(t, 1);
    const c = corner(t, 2);
    const key = cellKey((pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3, cell);
    const list = cells.get(key);
    if (list) list.push(t);
    else cells.set(key, [t]);
  }
  if (cells.size <= 1) return mesh;

  const parts: THREE.Mesh[] = [];
  for (const tris of cells.values()) {
    const remap = new Map<number, number>();
    const order: number[] = [];
    const idx: number[] = [];
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const v = corner(t, k);
        let n = remap.get(v);
        if (n === undefined) {
          n = order.length;
          remap.set(v, n);
          order.push(v);
        }
        idx.push(n);
      }
    }
    const part = new THREE.BufferGeometry();
    for (const [name, attr] of attrs) {
      const a = attr as THREE.BufferAttribute;
      const src = a.array as Float32Array;
      const size = a.itemSize;
      const out = new (src.constructor as Float32ArrayConstructor)(order.length * size);
      for (let i = 0; i < order.length; i++) for (let c = 0; c < size; c++) out[i * size + c] = src[order[i] * size + c];
      part.setAttribute(name, new THREE.BufferAttribute(out, size, a.normalized));
    }
    part.setIndex(order.length > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    part.computeBoundingSphere();
    part.computeBoundingBox();
    const m = new THREE.Mesh(part, mesh.material);
    inherit(m, mesh);
    parts.push(m);
  }
  geo.dispose();
  return wrap(mesh, parts);
}

/** One InstancedMesh per ground cell (shared geometry and material). Returns the mesh itself when it fits one cell. */
export function splitInstancedByCell(mesh: THREE.InstancedMesh, cell = SPLIT_CELL): THREE.Object3D {
  const m4 = new THREE.Matrix4();
  const colour = new THREE.Color();
  const cells = new Map<number, number[]>();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, m4);
    const key = cellKey(m4.elements[12], m4.elements[14], cell);
    const list = cells.get(key);
    if (list) list.push(i);
    else cells.set(key, [i]);
  }
  if (cells.size <= 1) return mesh;

  const parts: THREE.InstancedMesh[] = [];
  for (const ids of cells.values()) {
    const part = new THREE.InstancedMesh(mesh.geometry, mesh.material, ids.length);
    ids.forEach((id, n) => {
      mesh.getMatrixAt(id, m4);
      part.setMatrixAt(n, m4);
      if (mesh.instanceColor) {
        mesh.getColorAt(id, colour);
        part.setColorAt(n, colour);
      }
    });
    part.instanceMatrix.needsUpdate = true;
    if (part.instanceColor) part.instanceColor.needsUpdate = true;
    part.computeBoundingSphere();
    inherit(part, mesh);
    parts.push(part);
  }
  // the geometry and material live on in the parts: only this mesh's own instance buffers go
  mesh.dispose();
  return wrap(mesh, parts);
}
