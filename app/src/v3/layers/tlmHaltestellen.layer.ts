import * as THREE from "three";
import type { WorldLayer } from "./index";
import { dataUrl } from "../../maps";

/**
 * swissTLM3D TLM_HALTESTELLE stops that manifest.transitStops (BAV) lacks (asset:
 * /data/v4/tlm/haltestellen.json, written by data_pipeline/tlm_layers/build_tlm_haltestellen.py,
 * which also writes the cross-check report data_pipeline/tlm_layers/haltestellen_report.md).
 *
 * Each missing stop gets a Swiss stop pole: a grey pole with a yellow 'H' plate (bus, ship) or a
 * blue plate (rail). Draw calls: 2 instanced meshes. With the current data every stop inside the
 * world is already in the manifest, so this layer adds nothing until the BAV set loses one.
 */

interface Stop {
  name: string;
  mode: "bus" | "train" | "funicular" | "ship" | "other";
  x: number;
  z: number;
  y: number;
}

const layer: WorldLayer = {
  name: "tlm-haltestellen",
  async install({ sampler }) {
    const res = await fetch(dataUrl("tlm/haltestellen.json"));
    if (!res.ok) return;
    const data = (await res.json()) as { missing: Stop[] };
    const stops = data.missing || [];
    if (stops.length === 0) return;

    const poleGeo = new THREE.CylinderGeometry(0.06, 0.07, 2.6, 8);
    poleGeo.translate(0, 1.3, 0);
    const plateGeo = new THREE.BoxGeometry(0.62, 0.62, 0.06);
    plateGeo.translate(0, 2.35, 0);
    const poleI = new THREE.InstancedMesh(
      poleGeo,
      new THREE.MeshStandardMaterial({ color: "#8a949c", roughness: 0.45, metalness: 0.4 }),
      stops.length
    );
    const plateI = new THREE.InstancedMesh(
      plateGeo,
      new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.45 }),
      stops.length
    );
    const yellow = new THREE.Color("#f5c738");
    const blue = new THREE.Color("#1f3d7a");
    const dummy = new THREE.Object3D();
    stops.forEach((s, i) => {
      dummy.position.set(s.x, sampler.standY(s.x, s.z, 0.4), s.z);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      poleI.setMatrixAt(i, dummy.matrix);
      plateI.setMatrixAt(i, dummy.matrix);
      plateI.setColorAt(i, s.mode === "train" || s.mode === "funicular" ? blue : yellow);
    });
    for (const inst of [poleI, plateI]) {
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      inst.castShadow = true;
    }
    if (plateI.instanceColor) plateI.instanceColor.needsUpdate = true;
    const group = new THREE.Group();
    group.name = "layer:tlm-haltestellen";
    group.add(poleI, plateI);
    console.info(`[tlm-haltestellen] ${stops.length} stop poles for stops missing in the BAV set`);
    return group;
  },
};

export default layer;
