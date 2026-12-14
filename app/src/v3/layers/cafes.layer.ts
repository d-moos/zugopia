import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { WorldLayer } from "./index";
import { dataUrl } from "../../maps";

/**
 * Café terraces: a parasol over a round table with four chairs for every café / restaurant / bar
 * (asset: /data/v4/tlm/cafes.json, written by data_pipeline/tlm_layers/bake_cafes.py).
 *
 * The bake decides where a terrace can stand (against the venue's façade, off the carriageway,
 * clear of buildings and street furniture); this file only draws. One parasol colour per venue.
 * Draw calls: 3 instanced meshes (canopies, timber, metal) for the whole world.
 */

interface CafeData {
  /** x, z, yaw, colour index */
  sets: [number, number, number, number][];
}

const CANOPY_R = 1.6; // keep in step with CANOPY_R in bake_cafes.py
const COLOURS = ["#e8564a", "#3c83c9", "#f0b840", "#4da36f"];

function furnitureGeometry(): { timber: THREE.BufferGeometry; metal: THREE.BufferGeometry } {
  const timber: THREE.BufferGeometry[] = [];
  const metal: THREE.BufferGeometry[] = [];

  const pole = new THREE.CylinderGeometry(0.035, 0.045, 2.5, 6);
  pole.translate(0, 1.25, 0);
  const base = new THREE.CylinderGeometry(0.26, 0.3, 0.1, 10);
  base.translate(0, 0.05, 0);
  metal.push(pole, base);

  const top = new THREE.CylinderGeometry(0.48, 0.48, 0.05, 14);
  top.translate(0, 0.74, 0);
  timber.push(top);

  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const seat = new THREE.BoxGeometry(0.4, 0.05, 0.4);
    seat.translate(0, 0.45, 0);
    const back = new THREE.BoxGeometry(0.4, 0.42, 0.04);
    back.translate(0, 0.68, 0.19);
    const legs = new THREE.BoxGeometry(0.34, 0.44, 0.34);
    legs.translate(0, 0.22, 0);
    for (const g of [seat, back]) {
      g.translate(0, 0, 0.82);
      g.rotateY(a);
      timber.push(g);
    }
    legs.translate(0, 0, 0.82);
    legs.rotateY(a);
    metal.push(legs);
  }
  return { timber: mergeGeometries(timber, false), metal: mergeGeometries(metal, false) };
}

const layer: WorldLayer = {
  name: "cafes",
  async install({ sampler }) {
    const res = await fetch(dataUrl("tlm/cafes.json"));
    if (!res.ok) return;
    const data = (await res.json()) as CafeData;
    const n = data.sets?.length ?? 0;
    if (!n) return;

    const canopyGeo = new THREE.ConeGeometry(CANOPY_R, 0.62, 8);
    canopyGeo.translate(0, 2.5, 0);
    const { timber, metal } = furnitureGeometry();

    const canopies = new THREE.InstancedMesh(canopyGeo, new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.5 }), n);
    const timbers = new THREE.InstancedMesh(timber, new THREE.MeshStandardMaterial({ color: "#c48d59", roughness: 0.68 }), n);
    const metals = new THREE.InstancedMesh(metal, new THREE.MeshStandardMaterial({ color: "#3d4248", roughness: 0.5, metalness: 0.4 }), n);
    canopies.name = "cafe-parasols";
    timbers.name = "cafe-tables";
    metals.name = "cafe-table-frames";

    const dummy = new THREE.Object3D();
    const colours = COLOURS.map((c) => new THREE.Color(c));
    data.sets.forEach(([x, z, yaw, c], i) => {
      dummy.position.set(x, sampler.standY(x, z, 0.35), z);
      dummy.rotation.set(0, yaw, 0);
      dummy.updateMatrix();
      canopies.setMatrixAt(i, dummy.matrix);
      timbers.setMatrixAt(i, dummy.matrix);
      metals.setMatrixAt(i, dummy.matrix);
      canopies.setColorAt(i, colours[c % colours.length]);
    });

    const group = new THREE.Group();
    group.name = "layer:cafes";
    for (const m of [canopies, timbers, metals]) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      m.receiveShadow = true;
      group.add(m);
    }
    if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;
    canopies.castShadow = true;
    console.info(`[cafes] ${n} parasol tables`);
    return group;
  },
};

export default layer;
