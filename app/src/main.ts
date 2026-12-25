import "./style.css";
import React from "react";
import { createRoot } from "react-dom/client";
import * as THREE from "three";
import { GlobalTerrainSampler, WorldManifest } from "./v3/types";
import { ChunkManager } from "./v3/chunkManager";
import { buildGlobalBackdrop } from "./v3/globalBackdrop";
import { buildTransitSystem } from "./v3/transit";
import { buildWorldPropsV3 } from "./v3/worldProps";
import { installWorldLayers, updateWorldLayers } from "./v3/layers";
import { LivingGroundCover } from "./v3/foliage";
import { buildHeroZone } from "./v3/heroZone";
import { releaseSurveyed } from "./v3/surveyed";
import { ChibiExplorerV3 } from "./v3/player";
import { installGameInputGuard, toggleFullscreen } from "./v3/inputGuard";
import { createDioramaEnvironment, DioramaComposer, QualityPreset } from "./postfx/dioramaComposer";
import { rpgEvents } from "./rpg/core/events";
import { applyUrlDeepLink } from "./rpg/core/scenario";
import { useRpgStore } from "./rpg/core/store";
import { AtmosphereController } from "./rpg/scene/atmosphere";
import { RpgEntityManager } from "./rpg/scene/entityManager";
import { buildPocketInteriorScene, type BuiltInteriorScene } from "./rpg/scene/interiorBuilder";
import type { LocaleCode, TimeSlice, WeatherKind } from "./rpg/schema";
import { updateBuildingFade, updateOcclusionCutout } from "./v3/occlusionCutout";
import { RpgHud } from "./ui/RpgHud";
import { hudLive, registerHudActions, useHudStore } from "./ui/hud/hudBridge";
import { DISCOVER_RADIUS, LANDMARKS, nearestLandmark } from "./ui/hud/landmarks";
import { usePinStore } from "./ui/hud/pinStore";
import { kindOfHit, PinMarker, pickWorld } from "./v3/pinPicker";
import { dataUrl, MAP } from "./maps";
import { GameAudio } from "./audio";
import { BUDGET, IS_TOUCH } from "./device";
import { installTouchInput } from "./v3/touchInput";
import { releaseAfterUpload } from "./v3/releaseGeometry";
import { CLOSE_NEAR, updateDepthRange } from "./v3/depthRange";
import { AdaptiveResolution } from "./postfx/adaptiveResolution";

declare global {
  interface Window {
    __ZUGOPIA__?: {
      loadScenario: (id: string) => boolean;
      enterInterior: (id: string) => void;
      exitInterior: () => void;
      setTime: (t: TimeSlice) => void;
      setWeather: (w: WeatherKind) => void;
      setLocale: (loc: LocaleCode) => void;
      interact: () => boolean;
      getState: () => Record<string, unknown>;
    };
  }
}

async function init() {
  const hud = useHudStore.getState();
  installGameInputGuard((inFullscreen) => hud.set({ fullscreen: inFullscreen }));

  const container = document.getElementById("canvas-container")!;
  const loadingScreen = document.getElementById("loading-screen")!;
  const loadingStatus = document.getElementById("loading-status")!;
  const loadingTitle = document.getElementById("loading-title");
  if (loadingTitle) loadingTitle.textContent = `Building ${MAP.title}…`;

  loadingStatus.textContent = "Loading 4 m carved elevation, AV structures, cadastral map & RPG content…";
  const [manifestResp, heightResp, avResp, bundleResp] = await Promise.all([
    fetch(dataUrl("world_manifest.json")),
    fetch(dataUrl("terrain_height_4m.bin")),
    fetch(dataUrl("av_structures.bin")),
    fetch("/content/bundle.json", { cache: "no-store" }),
  ]);
  const [manifest, heightBuf, avBuf, rawBundle]: [WorldManifest, ArrayBuffer, ArrayBuffer, unknown] =
    await Promise.all([
      manifestResp.json(),
      heightResp.arrayBuffer(),
      avResp.arrayBuffer(),
      bundleResp.json(),
    ]);

  // The story (NPCs, quests, interiors) is set on one map; the others are free roaming
  const storyBundle = MAP.story
    ? rawBundle
    : { ...(rawBundle as Record<string, unknown>), quests: [], dialogues: [], npcs: [], interiors: [], scenarios: [] };
  const bundle = useRpgStore.getState().loadBundle(storyBundle);
  const sampler = new GlobalTerrainSampler(manifest, heightBuf);

  // Renderer with ACES Filmic tone-mapping & crisp soft shadows
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.info.autoReset = false;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#96daf8");
  scene.fog = new THREE.FogExp2("#bce7fa", 0.0002);

  // Link's Awakening Sunlit Studio-Sky IBL Environment
  scene.environment = createDioramaEnvironment(renderer);
  scene.environmentIntensity = 0.72;

  // A phone held upright would only see a narrow strip: open the view angle with the shape of the screen
  const fovFor = (aspect: number) => (IS_TOUCH && aspect < 1 ? 30 + (1 - aspect) * 26 : 30);
  const startAspect = window.innerWidth / window.innerHeight;
  const camera = new THREE.PerspectiveCamera(fovFor(startAspect), startAspect, CLOSE_NEAR, 14000);

  // Lighting tuned to pair with N8AO + Sky IBL
  const hemiLight = new THREE.HemisphereLight("#e2f6ff", "#9cd173", 0.95);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight("#fff6df", 2.05);
  sunLight.position.set(140, 220, 120);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(BUDGET.shadowMap, BUDGET.shadowMap);
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 950;
  const d = 140;
  sunLight.shadow.camera.left = -d;
  sunLight.shadow.camera.right = d;
  sunLight.shadow.camera.top = d;
  sunLight.shadow.camera.bottom = -d;
  sunLight.shadow.bias = -0.0006;
  sunLight.shadow.normalBias = 0.11;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const lakeFill = new THREE.DirectionalLight("#a8dcff", 0.55);
  lakeFill.position.set(-220, 140, -80);
  scene.add(lakeFill);

  loadingStatus.textContent = `Sculpting roofs, wind foliage${MAP.lake ? ` & ${MAP.lake}` : ""}…`;

  const uWindTime = { value: 0 };

  // 1. Global backdrop + Lake Zug + Lorze + Zytturm + Alps
  const backdrop = buildGlobalBackdrop(manifest, sampler);
  scene.add(backdrop.group);

  // 2. Streaming PBR Binary Chunk Manager
  const chunkManager = new ChunkManager(manifest, sampler, uWindTime);
  scene.add(chunkManager.group);

  // 3. Public Transport: SBB railway tracks, Zugerbergbahn funicular, animated trains & stops
  const transit = buildTransitSystem(manifest, sampler);
  scene.add(transit.group);

  // 4. Stadtmobiliar + AV Retaining Walls, 3D Staircases & Piers
  const props = buildWorldPropsV3(manifest, sampler, avBuf);
  scene.add(props.group);

  // 4b. Extra data layers dropped into v3/layers/*.layer.ts (non-blocking)
  void installWorldLayers({ scene, manifest, sampler, chunkManager });

  // 5. Hero Zug Waterfront
  const heroZone = buildHeroZone(sampler, manifest);
  scene.add(heroZone.group);
  releaseSurveyed(); // streams, docks and quay are built

  // 6. Living Wind-Swaying 3D Grass Tufts & Wildflower Ring
  const groundCover = new LivingGroundCover(sampler, chunkManager, uWindTime);
  scene.add(groundCover.group);
  chunkManager.onChunkGroundLoaded = () => {
    groundCover.forceRefresh();
  };

  // 7. Atmosphere Controller (Morning / Day / Golden / Night + Rain)
  const atmosphere = new AtmosphereController({
    scene,
    sunLight,
    hemiLight,
    lakeFill,
    setNightFactor: (factor) => {
      chunkManager.setNightFactor(factor);
      transit.setNightFactor(factor);
      backdrop.setNightFactor(factor);
    },
  });
  scene.add(atmosphere.rainGroup);

  // 8. RPG Entity Manager (Chibi/GLB NPCs, Interior Door Portals, Active Quest Beacon)
  // Hero buildings place the door of their interior themselves (manifest.heroes[].door)
  for (const h of manifest.heroes || []) {
    const it = h.door && bundle.interiors.find((i) => i.id === h.door!.interior);
    if (it && h.door) Object.assign(it.overworldDoor, { x: h.door.x, z: h.door.z, exitX: h.door.exitX, exitZ: h.door.exitZ });
  }
  const entityManager = new RpgEntityManager(bundle, sampler);
  scene.add(entityManager.overworldGroup);

  // 9. Playable Chibi Explorer (Walk + C Bike + X Lake Boat + V Swiss Helicopter)
  const [startX, startZ] = MAP.spawn;
  const player = new ChibiExplorerV3([startX, startZ], sampler, chunkManager);
  scene.add(player.group);
  scene.add(player.getWakeGroup());

  chunkManager.update(player.position.x, player.position.z);
  groundCover.update(player.position.x, player.position.z);

  // 10. Sound (all synthesised; silent and unbuilt until the first click or key press)
  const audio = new GameAudio({ player, sampler, chunkManager, manifest, transit: transit.group });

  for (const g of [backdrop.group, transit.group, props.group, heroZone.group]) releaseAfterUpload(g);

  // Names reported by the feedback pin tool (chunk meshes name themselves)
  backdrop.group.name = "backdrop";
  transit.group.name = "transit";
  props.group.name = "street-props";
  heroZone.group.name = "waterfront";
  entityManager.overworldGroup.name = "npcs";
  const pinMarker = new PinMarker();
  scene.add(pinMarker.group);

  // Budgeted 3-Tier Quality PostFX Composer
  const composer = new DioramaComposer(renderer, scene, camera, window.innerWidth, window.innerHeight);
  composer.setTiltShift(useHudStore.getState().tiltShift);

  // Pocket Interior Scene State
  let activeInterior: BuiltInteriorScene | null = null;
  /** Rooms are framed for a wide screen: on an upright phone, open the view so the side walls stay in it. */
  const fitInteriorCamera = (cam: THREE.PerspectiveCamera) => {
    cam.userData.fov ??= cam.fov;
    cam.aspect = window.innerWidth / window.innerHeight;
    const half = Math.tan(THREE.MathUtils.degToRad(cam.userData.fov / 2));
    cam.fov = IS_TOUCH && cam.aspect < 1 ? Math.min(64, THREE.MathUtils.radToDeg(2 * Math.atan(half / cam.aspect))) : cam.userData.fov;
    cam.updateProjectionMatrix();
  };
  const openInteriorScene = (interiorId: string) => {
    const def = bundle.interiors.find((i) => i.id === interiorId);
    if (!def) return;
    if (activeInterior) {
      activeInterior.dispose();
      activeInterior = null;
    }
    activeInterior = buildPocketInteriorScene(def, window.innerWidth / window.innerHeight);
    fitInteriorCamera(activeInterior.camera);
    entityManager.populateInteriorNpcs(interiorId, activeInterior.npcContainer);
  };
  const closeInteriorScene = () => {
    if (activeInterior) {
      activeInterior.dispose();
      activeInterior = null;
    }
  };

  // Smooth wide-range zoom
  const MIN_ZOOM = 14;
  const MAX_ZOOM = 1800;
  let camYaw = MAP.spawnYaw ?? -0.62;
  let camDistance = 82;
  let dialogZoom = 0;
  let camLift = 0; // extra camera height that keeps it above hills
  let targetDistance = 82;
  const camLookAt = player.position.clone();
  const occlusionTarget = new THREE.Vector3();
  const occluders: number[] = [];

  const camKeys = new Set<string>();
  const interiorKeys = new Set<string>();
  window.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
    camKeys.add(e.code);
    interiorKeys.add(e.code);
    if (useRpgStore.getState().mode === "EXPLORE" && !activeInterior) {
      if (e.key === "+" || e.key === "=") targetDistance = Math.max(MIN_ZOOM, targetDistance * 0.78);
      else if (e.key === "-" || e.key === "_") targetDistance = Math.min(MAX_ZOOM, targetDistance * 1.28);
    }
  });
  window.addEventListener("keyup", (e) => {
    camKeys.delete(e.code);
    interiorKeys.delete(e.code);
  });

  let dragging = false;
  let dragPointerId: number | null = null;
  let lastMouseX = 0;
  renderer.domElement.addEventListener("contextmenu", (e) => e.preventDefault());
  renderer.domElement.addEventListener("pointerdown", (e) => {
    if (IS_TOUCH && e.pointerType === "touch") return; // v3/touchInput.ts
    if (useRpgStore.getState().mode !== "EXPLORE" || activeInterior) return;
    if (e.button === 0 || e.button === 2) {
      dragging = true;
      dragPointerId = e.pointerId;
      lastMouseX = e.clientX;
      try {
        renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
    }
  });
  window.addEventListener("pointermove", (e) => {
    if (!dragging || e.pointerId !== dragPointerId) return;
    const dx = e.clientX - lastMouseX;
    lastMouseX = e.clientX;
    camYaw -= dx * 0.0065;
  });
  const releaseDrag = () => {
    if (dragPointerId !== null) {
      try {
        if (renderer.domElement.hasPointerCapture(dragPointerId)) {
          renderer.domElement.releasePointerCapture(dragPointerId);
        }
      } catch {
        // Ignore
      }
      dragPointerId = null;
    }
    dragging = false;
  };
  const stopInput = () => {
    releaseDrag();
    camKeys.clear();
    interiorKeys.clear();
  };
  window.addEventListener("pointerup", releaseDrag);
  window.addEventListener("pointercancel", stopInput);
  window.addEventListener("blur", stopInput);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopInput();
  });

  renderer.domElement.addEventListener(
    "wheel",
    (e) => {
      if (useRpgStore.getState().mode !== "EXPLORE" || activeInterior) return;
      e.preventDefault();
      targetDistance = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetDistance * Math.exp(e.deltaY * 0.0014)));
    },
    { passive: false }
  );

  if (IS_TOUCH) {
    installTouchInput(renderer.domElement, {
      canPlay: () => useRpgStore.getState().mode === "EXPLORE",
      onLook: (dx) => {
        if (!activeInterior) camYaw -= dx * 0.0075;
      },
      onZoom: (factor) => {
        if (!activeInterior) targetDistance = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetDistance * factor));
      },
    });
    // Phones close background tabs without asking: keep the progress whenever the game is left.
    // Not out on the lake, where a new start would find no ground to stand on.
    document.addEventListener("visibilitychange", () => {
      const overLake = player.mode === "boat" || sampler.isLakeAt(player.position.x, player.position.z);
      if (document.hidden && !overLake && !usedDeepLink) useRpgStore.getState().saveToLocalStorage(true);
    });
  }

  // Too little graphics memory (or a long pause) can make the browser drop the 3D picture for good
  renderer.domElement.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    if (loadingTitle) loadingTitle.textContent = "The 3D view was stopped";
    loadingStatus.textContent = "The device ran short of graphics memory. Tap to reload.";
    loadingScreen.classList.remove("hidden");
    loadingScreen.addEventListener("click", () => window.location.reload(), { once: true });
  });

  // Feedback pin: a click (not a drag) in pin mode picks what is under the pointer
  let downX = 0;
  let downY = 0;
  renderer.domElement.addEventListener("pointerdown", (e) => {
    downX = e.clientX;
    downY = e.clientY;
  });
  renderer.domElement.addEventListener("pointerup", (e) => {
    const pin = usePinStore.getState();
    if (!pin.active || e.button !== 0 || activeInterior || useRpgStore.getState().mode !== "EXPLORE") return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const found = pickWorld(scene, camera, ndc, [
      player.group,
      player.getWakeGroup(),
      groundCover.group,
      atmosphere.rainGroup,
      pinMarker.group,
    ]);
    if (!found) return;
    const { x, y, z } = found.point;
    const building = chunkManager.buildingAt(x, z);
    const cs = manifest.meta.chunkSize;
    pin.setDraft({
      point: { x, y, z },
      hit: found.hit,
      kind: kindOfHit(found.hit, building !== null),
      building: /^(roof|wall|plinth|window|door)/.test(found.hit) ? building : null,
      chunk: `${Math.floor(x / cs)}_${Math.floor(z / cs)}`,
      camDistance,
      camYaw,
      player: { x: player.position.x, z: player.position.z },
      mode: player.mode,
    });
  });
  usePinStore.subscribe((s, prev) => {
    if (s.draft) pinMarker.show(s.draft.point.x, s.draft.point.y, s.draft.point.z);
    else if (s.active !== prev.active || prev.draft) pinMarker.hide();
  });

  const zyt = manifest.zytturm;
  const burg = manifest.burgZug;

  // Vehicle mode + lake proximity -> HUD
  player.onModeChange = (mode) => {
    hud.set({ vehicleMode: mode });
    if (mode === "heli" && targetDistance < 110) {
      targetDistance = 115;
    }
  };
  player.onLakePromptChange = (canLaunch, mode) => {
    hud.set({ canLaunchBoat: canLaunch && mode !== "boat" && mode !== "heli" });
  };

  const syncAtmosphereFromStore = () => {
    const st = useRpgStore.getState();
    atmosphere.apply(st.timeSlice, st.weather);
  };

  // Engine commands the HUD may call
  registerHudActions({
    toggleBike: () => player.toggleBike(),
    toggleBoat: () => player.toggleBoat(),
    toggleHeli: () => player.toggleHeli(),
    hop: () => player.hop(),
    setQuality: (preset: QualityPreset) => {
      composer.setQuality(preset);
      hud.set({ quality: preset });
    },
    setTiltShift: (on) => {
      composer.setTiltShift(on);
      hud.set({ tiltShift: composer.tiltShiftEnabled });
    },
    setTransitMarkers: (on) => {
      transit.setMarkersVisible(on);
      hud.set({ transitMarkers: on });
    },
    toggleFullscreen: () => void toggleFullscreen(),
    zoomBy: (factor) => {
      targetDistance = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetDistance * factor));
    },
    travelTo: (x, z) => {
      const st = useRpgStore.getState();
      if (st.journalOpen) st.setJournalOpen(false);
      if (st.activeInteriorId) st.exitInterior();
      rpgEvents.emit("teleport_requested", { x, z });
    },
  });

  // Wire RPG Events -> 3D Engine
  rpgEvents.on("time_changed", syncAtmosphereFromStore);
  rpgEvents.on("weather_changed", syncAtmosphereFromStore);
  rpgEvents.on("interior_entered", ({ interiorId }) => {
    openInteriorScene(interiorId);
  });
  rpgEvents.on("interior_exited", () => {
    closeInteriorScene();
  });
  rpgEvents.on("teleport_requested", ({ x, z, camYaw: nextYaw, camDistance: nextDist }) => {
    player.teleport(x, z);
    if (nextYaw !== undefined) camYaw = nextYaw;
    if (nextDist !== undefined) {
      targetDistance = nextDist;
      camDistance = nextDist;
    }
    camLookAt.set(player.position.x, player.position.y + 2.0, player.position.z);
    chunkManager.update(player.position.x, player.position.z);
    groundCover.update(player.position.x, player.position.z);
    entityManager.syncSchedules();
  });

  // Mount React RPG HUD overlay
  const rpgRootEl = document.getElementById("rpg-ui-root");
  if (rpgRootEl) {
    createRoot(rpgRootEl).render(
      React.createElement(RpgHud, {
        onInteract: () => {
          entityManager.triggerNearbyInteraction();
        },
      })
    );
  }

  // Hydrate from URL deep-link (?scenario=..., ?interior=..., ?dialog=...) or local save
  const usedDeepLink = applyUrlDeepLink(bundle, window.location.search);
  if (!usedDeepLink) {
    useRpgStore.getState().loadFromLocalStorage();
  }
  syncAtmosphereFromStore();

  // ?pin=x,y,z (from a feedback note) shows the marker on the reported spot
  const pinParam = new URLSearchParams(window.location.search).get("pin")?.split(",").map(Number);
  if (pinParam?.length === 3 && pinParam.every(Number.isFinite)) {
    pinMarker.show(pinParam[0], pinParam[1], pinParam[2]);
  }

  // Dev & Automated Verification Bridge
  let latestFps = 60;
  window.__ZUGOPIA__ = {
    loadScenario: (id: string) => {
      const scn = bundle.scenarios.find((s) => s.id === id);
      if (!scn) return false;
      useRpgStore.getState().hydrateScenario(scn);
      return true;
    },
    enterInterior: (id: string) => useRpgStore.getState().enterInterior(id),
    exitInterior: () => useRpgStore.getState().exitInterior(),
    setTime: (t: TimeSlice) => useRpgStore.getState().setTimeSlice(t),
    setWeather: (w: WeatherKind) => useRpgStore.getState().setWeather(w),
    setLocale: (loc: LocaleCode) => useRpgStore.getState().setLocale(loc),
    interact: () => entityManager.triggerNearbyInteraction(),
    getState: () => {
      const st = useRpgStore.getState();
      return {
        fps: latestFps,
        mode: st.mode,
        locale: st.locale,
        timeSlice: st.timeSlice,
        weather: st.weather,
        activeInteriorId: st.activeInteriorId,
        activeScenarioId: st.activeScenarioId,
        activeDialogue: st.activeDialogue,
        activeQuests: st.activeQuests,
        completedQuests: st.completedQuests,
        inventory: st.inventory,
        playerPos: st.playerPos,
        nearbyPrompt: st.nearbyPrompt,
      };
    },
  };

  const onResize = () => {
    const aspect = window.innerWidth / window.innerHeight;
    camera.aspect = aspect;
    camera.fov = fovFor(aspect);
    camera.updateProjectionMatrix();
    if (activeInterior) fitInteriorCamera(activeInterior.camera);
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setSize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener("resize", onResize);
  // Turning an iPhone reports the new size late, and hiding the address bar may report none at all
  if (IS_TOUCH) new ResizeObserver(onResize).observe(container);

  loadingScreen.classList.add("hidden");
  // Dev server only: a handle for measuring what the scene holds (memory, draw calls) from the console
  if (import.meta.env.DEV) (window as unknown as { __zugopia: unknown }).__zugopia = { scene, renderer, camera, sampler, manifest, audio };

  const adaptive = IS_TOUCH ? new AdaptiveResolution((scale) => composer.setResolutionScale(scale)) : null;

  const clock = new THREE.Clock();
  let uiTimer = 0;
  let chunkTimer = 0;
  let fpsFrames = 0;
  let fpsAccum = 0;

  function animate() {
    requestAnimationFrame(animate);
    const rawDt = clock.getDelta();
    const dt = Math.min(0.05, rawDt);
    const elapsed = clock.elapsedTime;
    uWindTime.value = elapsed;
    fpsFrames++;
    fpsAccum += rawDt;

    const rpgState = useRpgStore.getState();
    const canExploreOverworld = rpgState.mode === "EXPLORE" && !activeInterior;
    // Typing a pin note must not walk the character
    player.setInputEnabled(canExploreOverworld && !usePinStore.getState().draft);

    if (activeInterior) {
      // Pocket Interior Render Loop (Overworld paused -> ultra-crisp FPS indoors!)
      activeInterior.update(dt, elapsed, interiorKeys, rpgState.mode === "EXPLORE");
      entityManager.updateInterior(
        dt,
        elapsed,
        activeInterior.playerPos.x,
        activeInterior.playerPos.z,
        activeInterior.exitPos
      );
      audio.frame(dt, activeInterior);

      if (fpsAccum >= 0.45) {
        latestFps = Math.round(fpsFrames / fpsAccum);
        const trisK = Math.round(renderer.info.render.triangles / 1000);
        const calls = renderer.info.render.calls;
        hud.set({ perf: { fps: latestFps, trisK, calls } });
        fpsFrames = 0;
        fpsAccum = 0;
      }

      renderer.info.reset();
      renderer.render(activeInterior.scene, activeInterior.camera);
      return;
    }

    // Overworld Camera Rotation (Q/E — skip E if an RPG interact prompt is active)
    if (canExploreOverworld) {
      if (camKeys.has("KeyQ")) camYaw -= dt * 1.45;
      if (camKeys.has("KeyE") && !rpgState.nearbyPrompt) camYaw += dt * 1.45;
    }

    player.update(dt, elapsed, camYaw);
    backdrop.update(elapsed);
    transit.update(elapsed);
    props.update(elapsed);
    updateWorldLayers(elapsed, dt);
    heroZone.update(dt, elapsed, player.position.x, player.position.z);
    entityManager.updateOverworld(dt, elapsed, player.position.x, player.position.z);
    atmosphere.update(dt, player.position.x, player.position.y, player.position.z);

    chunkTimer += dt;
    if (chunkTimer > 0.22) {
      chunkTimer = 0;
      chunkManager.update(player.position.x, player.position.z);
      groundCover.update(player.position.x, player.position.z);
    }

    camDistance += (targetDistance - camDistance) * Math.min(1, dt * 10);
    // Cinematic push-in while an NPC is talking
    dialogZoom += ((rpgState.mode === "DIALOGUE" ? 1 : 0) - dialogZoom) * Math.min(1, dt * 3.2);
    const zoomT = Math.max(0, Math.min(1, (camDistance - MIN_ZOOM) / (MAX_ZOOM - MIN_ZOOM)));
    const camPitch = 0.56 + zoomT * 0.34;

    let landmarkLift = 0;
    if (zyt) {
      const dz = Math.hypot(player.position.x - zyt.cx, player.position.z - zyt.cz);
      if (dz < 42) landmarkLift = Math.max(landmarkLift, (1 - dz / 42) * 14.5);
    }
    if (burg) {
      const db = Math.hypot(player.position.x - burg.cx, player.position.z - burg.cz);
      if (db < 42) landmarkLift = Math.max(landmarkLift, (1 - db / 42) * 7.5);
    }

    const desiredTarget = new THREE.Vector3(
      player.position.x,
      player.position.y + 2.0 + landmarkLift,
      player.position.z
    );
    camLookAt.lerp(desiredTarget, Math.min(1, dt * 9));

    const viewDistance = camDistance * (1 - 0.26 * dialogZoom);
    const horiz = Math.cos(camPitch) * viewDistance;
    const vert = Math.sin(camPitch) * viewDistance;
    const camDx = Math.sin(camYaw) * horiz;
    const camDz = Math.cos(camYaw) * horiz;
    // Never inside a hill: lift the camera until its sight line clears the ground behind the player
    let needY = vert;
    for (let t = 0.2; t <= 1.001; t += 0.1) {
      const ground = sampler.sample(camLookAt.x + camDx * t, camLookAt.z + camDz * t);
      needY = Math.max(needY, (ground + 1.5 - camLookAt.y) / t);
    }
    const lift = Math.min(needY - vert, viewDistance);
    camLift += (lift - camLift) * Math.min(1, dt * (lift > camLift ? 8 : 2.5));
    camera.position.set(camLookAt.x + camDx, camLookAt.y + vert + camLift, camLookAt.z + camDz);
    camera.lookAt(camLookAt);
    updateDepthRange(camera, viewDistance, sampler, chunkManager.skyline);
    pinMarker.update(camera);

    // Keep the character visible: buildings between it and the camera fade to a ghost,
    // trees and hero landmarks get a soft dithered hole.
    occlusionTarget.set(player.position.x, player.position.y + 1.1, player.position.z);
    updateOcclusionCutout(camera, occlusionTarget);
    occluders.length = 0;
    {
      const eye = camera.position;
      const p = player.position;
      // Sight lines to head and feet, plus one either side of the torso (0.6 m across the view)
      const sx = Math.cos(camYaw) * 0.6;
      const sz = -Math.sin(camYaw) * 0.6;
      chunkManager.collectOccluders(eye.x, eye.y, eye.z, p.x, p.y + 1.8, p.z, occluders);
      chunkManager.collectOccluders(eye.x, eye.y, eye.z, p.x, p.y + 0.4, p.z, occluders);
      chunkManager.collectOccluders(eye.x, eye.y, eye.z, p.x + sx, p.y + 1.1, p.z + sz, occluders);
      chunkManager.collectOccluders(eye.x, eye.y, eye.z, p.x - sx, p.y + 1.1, p.z - sz, occluders);
      updateBuildingFade(dt, occluders, eye.distanceTo(occlusionTarget));
    }

    hudLive.x = player.position.x;
    hudLive.z = player.position.z;
    hudLive.camYaw = camYaw;
    hudLive.camDistance = camDistance;
    hudLive.heading = player.heading;
    audio.frame(dt, null);

    const shadowHalf = Math.max(95, Math.min(340, camDistance * 1.35));
    if (Math.abs(sunLight.shadow.camera.right - shadowHalf) > 10) {
      sunLight.shadow.camera.left = -shadowHalf;
      sunLight.shadow.camera.right = shadowHalf;
      sunLight.shadow.camera.top = shadowHalf;
      sunLight.shadow.camera.bottom = -shadowHalf;
      sunLight.shadow.camera.updateProjectionMatrix();
    }
    sunLight.position.copy(camLookAt).add(atmosphere.getSunOffset());
    sunLight.target.position.copy(camLookAt);

    uiTimer += dt;
    if (uiTimer > 0.3) {
      uiTimer = 0;
      useRpgStore.getState().setPlayerPos(player.position.x, player.position.y, player.position.z);

      const px = player.position.x;
      const pz = player.position.z;
      const area = nearestLandmark(px, pz);
      let locationName = area.short;
      if (player.mode === "boat") {
        locationName = MAP.lake ?? area.short;
      } else {
        let bestPoi = 22;
        for (const p of manifest.props.pois) {
          const dist = Math.hypot(px - p.x, pz - p.z);
          if (dist < bestPoi) {
            bestPoi = dist;
            locationName = p.name;
          }
        }
      }
      for (const l of LANDMARKS) {
        if (Math.hypot(px - l.x, pz - l.z) < DISCOVER_RADIUS) {
          useRpgStore.getState().discoverLandmark(l.name);
        }
      }
      const ns = transit.findNearestStop(px, pz);
      const altitude = Math.round(manifest.meta.lakeLevel + (sampler.hasLowland ? player.position.y : Math.max(0, player.position.y)));
      const prev = useHudStore.getState();
      const stopChanged =
        (ns?.stop.name ?? null) !== (prev.nearestStop?.name ?? null) ||
        Math.round((ns?.dist ?? 0) / 10) !== Math.round((prev.nearestStop?.dist ?? 0) / 10);
      if (
        prev.locationName !== locationName ||
        prev.areaName !== area.name ||
        prev.altitude !== altitude ||
        stopChanged
      ) {
        hud.set({
          locationName,
          areaName: area.name,
          altitude,
          nearestStop: ns ? { name: ns.stop.name, mode: ns.stop.mode, dist: Math.round(ns.dist) } : null,
        });
      }

      if (fpsAccum >= 0.45) {
        latestFps = Math.round(fpsFrames / fpsAccum);
        const trisK = Math.round(renderer.info.render.triangles / 1000);
        const calls = renderer.info.render.calls;
        hud.set({ perf: { fps: latestFps, trisK, calls } });
        fpsFrames = 0;
        fpsAccum = 0;
      }
    }

    adaptive?.frame(rawDt);
    renderer.info.reset();
    composer.render();
  }

  animate();
}

init().catch((err) => {
  console.error(err);
  const el = document.getElementById("loading-status");
  if (el) el.textContent = `Error loading ${MAP.title}: ${err.message}`;
});
