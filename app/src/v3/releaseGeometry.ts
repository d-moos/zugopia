import * as THREE from "three";
import { IS_TOUCH } from "../device";

function drop(this: THREE.BufferAttribute) {
  (this as unknown as { array: null }).array = null;
}

/**
 * Phones only: once the graphics chip has its copy of a mesh, the copy in JavaScript memory goes. Half
 * the geometry memory, and what makes the large map fit into Safari.
 *
 * Only for meshes nobody reads or changes after they are built. Instanced meshes are left alone (many are
 * animated). The pin tool cannot pick such meshes, which is why computers keep both copies.
 */
export function releaseAfterUpload(root: THREE.Object3D) {
  if (!IS_TOUCH) return;
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh) return;
    const geo = o.geometry as THREE.BufferGeometry;
    // Needed for culling, and impossible to work out later
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    for (const a of [...Object.values(geo.attributes), geo.index]) {
      if (a instanceof THREE.BufferAttribute && a.usage === THREE.StaticDrawUsage) a.onUpload(drop);
    }
  });
}
