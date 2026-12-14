import * as THREE from "three";
import type { TimeSlice, WeatherKind } from "../schema";

export interface AtmosphereTargets {
  scene: THREE.Scene;
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  lakeFill: THREE.DirectionalLight;
  setNightFactor: (factor: number) => void;
}

/**
 * Syncs Zugopia's 4 TimeSlices (Morning / Day / Golden / Night) and Weather (Clear / Rain)
 * with the existing v4 lighting, emissive windows, and a lightweight 1-draw-call rain curtain.
 */
export class AtmosphereController {
  public readonly rainGroup = new THREE.Group();
  private readonly rainLines: THREE.LineSegments;
  private readonly rainPositions: Float32Array;
  private readonly rainCount = 420;
  private readonly targets: AtmosphereTargets;
  private currentTime: TimeSlice = "day";
  private currentWeather: WeatherKind = "clear";

  constructor(targets: AtmosphereTargets) {
    this.targets = targets;

    // 1-draw-call stylized diorama rain streaks following the player
    this.rainPositions = new Float32Array(this.rainCount * 6);
    for (let i = 0; i < this.rainCount; i++) {
      const rx = (Math.random() - 0.5) * 110;
      const ry = Math.random() * 48;
      const rz = (Math.random() - 0.5) * 110;
      this.setDrop(i, rx, ry, rz);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(this.rainPositions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: "#bfe9ff",
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(geo, mat);
    this.rainLines.frustumCulled = false;
    this.rainGroup.add(this.rainLines);
    this.rainGroup.visible = false;
  }

  private setDrop(i: number, x: number, y: number, z: number) {
    const idx = i * 6;
    this.rainPositions[idx] = x;
    this.rainPositions[idx + 1] = y;
    this.rainPositions[idx + 2] = z;
    this.rainPositions[idx + 3] = x - 0.28;
    this.rainPositions[idx + 4] = y - 1.85;
    this.rainPositions[idx + 5] = z - 0.12;
  }

  public apply(timeSlice: TimeSlice, weather: WeatherKind) {
    this.currentTime = timeSlice;
    this.currentWeather = weather;
    const { scene, sunLight, hemiLight, lakeFill, setNightFactor } = this.targets;
    const rainy = weather === "rain";

    this.rainGroup.visible = rainy;

    if (timeSlice === "morning") {
      scene.background = new THREE.Color(rainy ? "#8ca5b8" : "#bce6fb");
      scene.fog = new THREE.FogExp2(rainy ? "#9ab2c4" : "#d7f0fc", rainy ? 0.00038 : 0.00022);
      sunLight.color.set(rainy ? "#d8e6f2" : "#ffeed2");
      sunLight.intensity = rainy ? 1.05 : 1.85;
      hemiLight.color.set("#e9f7ff");
      hemiLight.groundColor.set("#9ec782");
      hemiLight.intensity = rainy ? 0.78 : 0.92;
      lakeFill.intensity = rainy ? 0.25 : 0.48;
      scene.environmentIntensity = rainy ? 0.45 : 0.68;
      setNightFactor(rainy ? 0.2 : 0.05);
    } else if (timeSlice === "golden") {
      scene.background = new THREE.Color(rainy ? "#7d7782" : "#f7be8c");
      scene.fog = new THREE.FogExp2(rainy ? "#8a828c" : "#f5c69d", rainy ? 0.0004 : 0.00024);
      sunLight.color.set(rainy ? "#d8c4b8" : "#ffbe78");
      sunLight.intensity = rainy ? 1.1 : 2.2;
      hemiLight.color.set("#ffe4c7");
      hemiLight.groundColor.set("#94a378");
      hemiLight.intensity = 0.82;
      lakeFill.intensity = 0.38;
      scene.environmentIntensity = rainy ? 0.42 : 0.55;
      setNightFactor(0.45);
    } else if (timeSlice === "night") {
      scene.background = new THREE.Color(rainy ? "#0f1a2d" : "#162642");
      scene.fog = new THREE.FogExp2(rainy ? "#142238" : "#1d3154", rainy ? 0.00042 : 0.00028);
      sunLight.color.set("#88b4ff");
      sunLight.intensity = rainy ? 0.22 : 0.34;
      hemiLight.color.set("#4e73b0");
      hemiLight.groundColor.set("#222e2d");
      hemiLight.intensity = 0.28;
      lakeFill.intensity = 0.1;
      scene.environmentIntensity = 0.15;
      setNightFactor(1.0);
    } else {
      // day
      scene.background = new THREE.Color(rainy ? "#7b98b0" : "#96daf8");
      scene.fog = new THREE.FogExp2(rainy ? "#8ea8bd" : "#bce7fa", rainy ? 0.00038 : 0.0002);
      sunLight.color.set(rainy ? "#dce8f2" : "#fff6df");
      sunLight.intensity = rainy ? 1.12 : 2.05;
      hemiLight.color.set("#e2f6ff");
      hemiLight.groundColor.set("#9cd173");
      hemiLight.intensity = rainy ? 0.8 : 0.95;
      lakeFill.intensity = rainy ? 0.28 : 0.55;
      scene.environmentIntensity = rainy ? 0.48 : 0.72;
      setNightFactor(rainy ? 0.22 : 0.0);
    }
  }

  public getSunOffset(): THREE.Vector3 {
    if (this.currentTime === "morning") return new THREE.Vector3(195, 130, 80);
    if (this.currentTime === "golden") return new THREE.Vector3(-180, 120, 110);
    if (this.currentTime === "night") return new THREE.Vector3(-140, 165, -95);
    return new THREE.Vector3(140, 220, 115);
  }

  public update(dt: number, anchorX: number, anchorY: number, anchorZ: number) {
    if (this.currentWeather !== "rain") return;
    this.rainGroup.position.set(anchorX, anchorY, anchorZ);
    const fall = dt * 36;
    for (let i = 0; i < this.rainCount; i++) {
      const idx = i * 6;
      let y = this.rainPositions[idx + 1] - fall;
      let x = this.rainPositions[idx] - dt * 4.5;
      let z = this.rainPositions[idx + 2];
      if (y < -4) {
        y = 44 + Math.random() * 8;
        x = (Math.random() - 0.5) * 110;
        z = (Math.random() - 0.5) * 110;
      }
      this.setDrop(i, x, y, z);
    }
    this.rainLines.geometry.attributes.position.needsUpdate = true;
  }
}
