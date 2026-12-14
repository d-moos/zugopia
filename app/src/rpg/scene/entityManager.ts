import * as THREE from "three";
import type { GlobalTerrainSampler } from "../../v3/types";
import type { ContentBundle, InteriorDef, NpcDef } from "../schema";
import { resolveNpcDialogueId, resolveNpcLocation } from "../core/conditions";
import { resolveText } from "../core/i18n";
import { useRpgStore, type NearbyPrompt } from "../core/store";
import { buildChibiNpcModel, type BuiltNpcModel } from "./characterFactory";
import { MAP } from "../../maps";

interface OverworldNpcEntry {
  def: NpcDef;
  model: BuiltNpcModel;
  pos: THREE.Vector3;
  active: boolean;
}

interface DoorPortalEntry {
  interior: InteriorDef;
  mesh: THREE.Group;
  pos: THREE.Vector3;
}

/**
 * Manages RPG entities (NPCs, enterable interior doorways, active quest beacons)
 * in sync with the headless Zustand store, time-of-day, and weather.
 */
export class RpgEntityManager {
  public readonly overworldGroup = new THREE.Group();

  private readonly bundle: ContentBundle;
  private readonly sampler: GlobalTerrainSampler;
  private readonly overworldNpcs = new Map<string, OverworldNpcEntry>();
  private readonly interiorNpcs = new Map<string, { def: NpcDef; model: BuiltNpcModel; pos: THREE.Vector3 }>();
  private readonly doors: DoorPortalEntry[] = [];
  private readonly questBeaconGroup = new THREE.Group();
  private readonly questBeaconRing: THREE.Mesh;
  private readonly questBeaconBeam: THREE.Mesh;

  private lastScheduleKey = "";

  constructor(bundle: ContentBundle, sampler: GlobalTerrainSampler) {
    this.bundle = bundle;
    this.sampler = sampler;

    // 1. Build overworld NPCs (shown/hidden automatically by schedule & conditions)
    for (const npc of bundle.npcs) {
      const model = buildChibiNpcModel(npc.appearance);
      model.root.visible = false;
      this.overworldGroup.add(model.root);
      this.overworldNpcs.set(npc.id, {
        def: npc,
        model,
        pos: new THREE.Vector3(),
        active: false,
      });
    }

    // 2. Build warm glowing overworld doorway portals for every pocket interior
    for (const interior of bundle.interiors) {
      const portal = this.buildDoorPortal(interior);
      this.overworldGroup.add(portal.mesh);
      this.doors.push(portal);
    }

    // 3. Active quest floating golden beacon
    this.questBeaconRing = new THREE.Mesh(
      new THREE.TorusGeometry(2.1, 0.14, 8, 24),
      new THREE.MeshBasicMaterial({ color: "#ffd166", transparent: true, opacity: 0.9 })
    );
    this.questBeaconRing.rotation.x = Math.PI / 2;

    this.questBeaconBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.95, 18, 12, 1, true),
      new THREE.MeshBasicMaterial({
        color: "#ffe082",
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.questBeaconBeam.position.y = 9.0;
    this.questBeaconGroup.add(this.questBeaconRing, this.questBeaconBeam);
    this.questBeaconGroup.visible = false;
    this.overworldGroup.add(this.questBeaconGroup);

    this.syncSchedules();
  }

  private buildDoorPortal(interior: InteriorDef): DoorPortalEntry {
    const group = new THREE.Group();
    const { x, z } = interior.overworldDoor;
    const y = this.sampler.standY(x, z, 0.3);

    const matGlow = new THREE.MeshBasicMaterial({
      color: interior.style === "zytturm" ? "#60a5fa" : "#fbbf24",
      transparent: true,
      opacity: 0.88,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.05, 1.55, 24), matGlow);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.14;

    const arch = new THREE.Mesh(
      new THREE.TorusGeometry(1.15, 0.12, 8, 20, Math.PI),
      new THREE.MeshStandardMaterial({
        color: interior.style === "zytturm" ? "#2563eb" : "#d97706",
        emissive: interior.style === "zytturm" ? "#1d4ed8" : "#b45309",
        emissiveIntensity: 0.55,
        roughness: 0.3,
      })
    );
    arch.position.y = 1.15;

    const orb = new THREE.Mesh(
      new THREE.SphereGeometry(0.24, 10, 10),
      new THREE.MeshBasicMaterial({ color: "#fff7d6" })
    );
    orb.position.y = 2.65;

    group.add(ring, arch, orb);
    group.position.set(x, y, z);

    return {
      interior,
      mesh: group,
      pos: new THREE.Vector3(x, y, z),
    };
  }

  public syncSchedules() {
    const s = useRpgStore.getState();
    const evalSnap = {
      flags: s.flags,
      inventory: s.inventory,
      activeQuests: s.activeQuests,
      completedQuests: s.completedQuests,
      timeSlice: s.timeSlice,
      weather: s.weather,
    };

    for (const entry of this.overworldNpcs.values()) {
      const loc = resolveNpcLocation(entry.def, evalSnap);
      if (loc && loc.kind === "overworld") {
        const y = this.sampler.standY(loc.x, loc.z, 0.3);
        entry.pos.set(loc.x, y, loc.z);
        entry.model.root.position.copy(entry.pos);
        entry.model.root.rotation.y = loc.yaw;
        entry.model.root.visible = true;
        entry.active = true;
      } else {
        entry.model.root.visible = false;
        entry.active = false;
      }
    }
  }

  public populateInteriorNpcs(interiorId: string, container: THREE.Group) {
    container.clear();
    this.interiorNpcs.clear();
    const s = useRpgStore.getState();
    const evalSnap = {
      flags: s.flags,
      inventory: s.inventory,
      activeQuests: s.activeQuests,
      completedQuests: s.completedQuests,
      timeSlice: s.timeSlice,
      weather: s.weather,
    };

    for (const npc of this.bundle.npcs) {
      const loc = resolveNpcLocation(npc, evalSnap);
      if (loc && loc.kind === "interior" && loc.interiorId === interiorId) {
        const model = buildChibiNpcModel(npc.appearance);
        model.root.position.set(loc.x, 0, loc.z);
        model.root.rotation.y = loc.yaw;
        container.add(model.root);
        this.interiorNpcs.set(npc.id, {
          def: npc,
          model,
          pos: new THREE.Vector3(loc.x, 0, loc.z),
        });
      }
    }
  }

  public updateOverworld(dt: number, elapsed: number, playerX: number, playerZ: number) {
    const s = useRpgStore.getState();
    const key = `${s.timeSlice}|${s.weather}|${Object.keys(s.inventory).join(",")}|${Object.keys(s.flags).join(",")}`;
    if (key !== this.lastScheduleKey) {
      this.lastScheduleKey = key;
      this.syncSchedules();
    }

    let bestPrompt: NearbyPrompt | null = null;
    let bestDist = Infinity;

    for (const entry of this.overworldNpcs.values()) {
      if (!entry.active) continue;
      entry.model.mixer?.update(dt);
      const bob = Math.sin(elapsed * 2.6 + entry.pos.x * 0.1) * 0.1;
      entry.model.body.position.y = entry.def.appearance.emissiveSpirit ? 0.35 + bob * 1.8 : Math.max(0, bob * 0.45);
      entry.model.beacon.position.y = 3.45 + Math.sin(elapsed * 3.8 + entry.pos.z * 0.1) * 0.18;
      entry.model.beacon.rotation.y = elapsed * 1.8;
      if (entry.model.spiritHalo) {
        entry.model.spiritHalo.rotation.z = elapsed * 1.4;
      }

      const d = Math.hypot(playerX - entry.pos.x, playerZ - entry.pos.z);
      if (d <= entry.def.interactRadius && d < bestDist) {
        bestDist = d;
        bestPrompt = {
          kind: "npc",
          id: entry.def.id,
          label: resolveText(this.bundle, s.locale, entry.def.nameKey),
          sublabel: resolveText(this.bundle, s.locale, entry.def.roleKey),
          x: entry.pos.x,
          z: entry.pos.z,
        };
      }
    }

    for (const door of this.doors) {
      door.mesh.children[2].position.y = 2.65 + Math.sin(elapsed * 3.2) * 0.16;
      const d = Math.hypot(playerX - door.pos.x, playerZ - door.pos.z);
      if (d <= 6.2 && d < bestDist) {
        bestDist = d;
        bestPrompt = {
          kind: "door",
          id: door.interior.id,
          label: resolveText(this.bundle, s.locale, door.interior.overworldDoor.labelKey),
          sublabel: resolveText(this.bundle, s.locale, door.interior.nameKey),
          x: door.pos.x,
          z: door.pos.z,
        };
      }
    }

    // Update active quest beacon marker
    const activeQuestIds = Object.keys(s.activeQuests);
    let beaconPlaced = false;
    if (activeQuestIds.length > 0) {
      const qId = activeQuestIds[0];
      const qDef = this.bundle.quests.find((q) => q.id === qId);
      const qState = s.activeQuests[qId];
      const stage = qDef?.stages.find((st) => st.id === qState.stageId);
      const obj = stage?.objectives.find((o) => !qState.completedObjectives.includes(o.id) && o.markerPos);
      if (obj?.markerPos) {
        const my = this.sampler.standY(obj.markerPos.x, obj.markerPos.z, 0.3);
        this.questBeaconGroup.position.set(obj.markerPos.x, my + 0.15, obj.markerPos.z);
        this.questBeaconRing.scale.setScalar(1 + Math.sin(elapsed * 3.2) * 0.12);
        this.questBeaconGroup.visible = true;
        beaconPlaced = true;
      }
    }
    if (!beaconPlaced) {
      this.questBeaconGroup.visible = false;
    }

    if (s.mode === "EXPLORE") {
      s.setNearbyPrompt(bestPrompt);
    }
  }

  public updateInterior(dt: number, elapsed: number, playerX: number, playerZ: number, exitPos: THREE.Vector3) {
    const s = useRpgStore.getState();
    let bestPrompt: NearbyPrompt | null = null;
    let bestDist = Infinity;

    for (const entry of this.interiorNpcs.values()) {
      entry.model.mixer?.update(dt);
      entry.model.beacon.position.y = 3.45 + Math.sin(elapsed * 3.8) * 0.14;
      entry.model.beacon.rotation.y = elapsed * 1.8;
      const d = Math.hypot(playerX - entry.pos.x, playerZ - entry.pos.z);
      if (d <= entry.def.interactRadius && d < bestDist) {
        bestDist = d;
        bestPrompt = {
          kind: "npc",
          id: entry.def.id,
          label: resolveText(this.bundle, s.locale, entry.def.nameKey),
          sublabel: resolveText(this.bundle, s.locale, entry.def.roleKey),
          x: entry.pos.x,
          z: entry.pos.z,
        };
      }
    }

    const exitDist = Math.hypot(playerX - exitPos.x, playerZ - exitPos.z);
    if (exitDist <= 2.3 && exitDist < bestDist) {
      bestPrompt = {
        kind: "exit",
        id: "exit",
        label: `Exit to ${MAP.label}`,
        x: exitPos.x,
        z: exitPos.z,
      };
    }

    if (s.mode === "EXPLORE") {
      s.setNearbyPrompt(bestPrompt);
    }
  }

  public triggerNearbyInteraction(): boolean {
    const s = useRpgStore.getState();
    const prompt = s.nearbyPrompt;
    if (!prompt || s.mode !== "EXPLORE") return false;

    if (prompt.kind === "npc") {
      const npc = this.bundle.npcs.find((n) => n.id === prompt.id);
      if (!npc) return false;
      const dlgId = resolveNpcDialogueId(npc, {
        flags: s.flags,
        inventory: s.inventory,
        activeQuests: s.activeQuests,
        completedQuests: s.completedQuests,
        timeSlice: s.timeSlice,
        weather: s.weather,
      });
      s.openDialogue(dlgId);
      return true;
    }

    if (prompt.kind === "door") {
      s.enterInterior(prompt.id);
      return true;
    }

    if (prompt.kind === "exit") {
      s.exitInterior();
      return true;
    }

    return false;
  }
}
