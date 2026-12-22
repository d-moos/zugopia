import * as THREE from "three";
import { BUDGET } from "../device";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { N8AOPass } from "n8ao";

export type QualityPreset = "fast" | "balanced" | "ultra";

/**
 * Generates a bright, sunlit Link's Awakening / Pokopia studio-sky IBL environment cubemap
 * via PMREMGenerator so roofs, foliage, cobblestones, and water catch warm rim reflections.
 */
export function createDioramaEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  const skyGeo = new THREE.SphereGeometry(60, 24, 18);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      void main() {
        float y = vDir.y;
        vec3 zenith = vec3(0.45, 0.78, 1.0);
        vec3 horizon = vec3(1.0, 0.96, 0.88);
        vec3 ground = vec3(0.55, 0.78, 0.42);
        vec3 col = y >= 0.0
          ? mix(horizon, zenith, pow(y, 0.55))
          : mix(horizon, ground, pow(-y, 0.45));

        vec3 sunDir = normalize(vec3(0.52, 0.72, 0.45));
        float sunDot = max(0.0, dot(vDir, sunDir));
        col += vec3(3.0, 2.6, 2.0) * pow(sunDot, 26.0);
        col += vec3(0.50, 0.46, 0.38) * pow(sunDot, 4.0);

        vec3 fillDir = normalize(vec3(-0.7, 0.35, -0.3));
        col += vec3(0.32, 0.55, 0.78) * pow(max(0.0, dot(vDir, fillDir)), 3.0);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(skyGeo, skyMat));

  const rt = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  skyGeo.dispose();
  skyMat.dispose();
  return rt.texture;
}

/**
 * The game's slight colour boost, put into three's ACES tone mapping so that every path has it: the
 * direct render (no blur, or the fast preset) as well as the OutputPass. Runs before any shader compiles.
 */
const ACES = "vec3 ACESFilmicToneMapping( vec3 color ) {";
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
  ACES,
  `${ACES}
  color = max( mix( vec3( dot( color, vec3( 0.2126, 0.7152, 0.0722 ) ) ), color, 1.12 ), vec3( 0.0 ) );`
);

function makeTiltShiftShader(horizontal: boolean) {
  return {
    uniforms: {
      tDiffuse: { value: null as THREE.Texture | null },
      uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
      uStrength: { value: 1.0 },
      uVignette: { value: horizontal ? 0.0 : 1.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D tDiffuse;
      uniform vec2 uResolution;
      uniform float uStrength;
      uniform float uVignette;
      varying vec2 vUv;

      void main() {
        float dist = abs(vUv.y - 0.48);
        float blurRadius = smoothstep(0.19, 0.50, dist) * 5.0 * uStrength;

        vec2 dir = ${horizontal ? "vec2(1.0 / uResolution.x, 0.0)" : "vec2(0.0, 1.0 / uResolution.y)"};
        vec2 stepVec = dir * blurRadius;

        vec4 col = texture2D(tDiffuse, vUv) * 0.227027;
        col += texture2D(tDiffuse, vUv + stepVec * 1.0) * 0.194595;
        col += texture2D(tDiffuse, vUv - stepVec * 1.0) * 0.194595;
        col += texture2D(tDiffuse, vUv + stepVec * 2.0) * 0.121622;
        col += texture2D(tDiffuse, vUv - stepVec * 2.0) * 0.121622;
        col += texture2D(tDiffuse, vUv + stepVec * 3.0) * 0.054054;
        col += texture2D(tDiffuse, vUv - stepVec * 3.0) * 0.054054;
        col += texture2D(tDiffuse, vUv + stepVec * 4.0) * 0.016216;
        col += texture2D(tDiffuse, vUv - stepVec * 4.0) * 0.016216;

        vec3 rgb = col.rgb;
        if (uVignette > 0.5) {
          float vig = smoothstep(1.04, 0.36, length(vUv - 0.5));
          rgb *= mix(0.93, 1.02, vig);
        }

        gl_FragColor = vec4(rgb, 1.0);
      }
    `,
  };
}

/**
 * Budgeted 3-Tier Quality PostFX Renderer:
 * - "fast": Direct WebGL render (0 postFX passes, dpr <= 1.25 -> 60+ FPS on any GPU!)
 * - "balanced" (DEFAULT): Sky IBL + PBR normals, drawn directly; + 2-Pass Tilt-Shift if the player switches it on
 * - "ultra": Adds real-time N8AO Ambient Occlusion + subtle UnrealBloom for high-end GPUs!
 */
export class DioramaComposer {
  public quality: QualityPreset = "balanced";
  /** Blur towards the top and bottom edge. Off unless chosen in the settings. */
  public tiltShiftEnabled = false;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private n8aoPass: N8AOPass;
  private bloomPass: UnrealBloomPass;
  private tiltH: ShaderPass;
  private tiltV: ShaderPass;
  private resolutionScale = 1;
  private width: number;
  private height: number;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.width = width;
    this.height = height;

    // 1x HalfFloat render target (no expensive 4x MSAA resolve per pass!)
    const rt = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      samples: 0,
    });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.setSize(width, height);

    this.composer.addPass(new RenderPass(scene, camera));

    this.n8aoPass = new N8AOPass(scene, camera, width, height);
    this.n8aoPass.configuration.gammaCorrection = false;
    this.n8aoPass.configuration.aoRadius = 4.2;
    this.n8aoPass.configuration.distanceFalloff = 0.72;
    this.n8aoPass.configuration.intensity = 2.35;
    this.n8aoPass.configuration.color = new THREE.Color("#223254");
    this.n8aoPass.configuration.halfRes = true;
    this.n8aoPass.configuration.aoSamples = 10;
    this.n8aoPass.configuration.denoiseSamples = 4;
    this.composer.addPass(this.n8aoPass);

    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.16, 0.45, 0.95);
    this.composer.addPass(this.bloomPass);

    this.tiltH = new ShaderPass(makeTiltShiftShader(true));
    this.tiltV = new ShaderPass(makeTiltShiftShader(false));
    this.composer.addPass(this.tiltH);
    this.composer.addPass(this.tiltV);

    this.composer.addPass(new OutputPass());

    this.setQuality("balanced");
  }

  public setQuality(preset: QualityPreset) {
    this.quality = preset;
    const dpr = Math.min(window.devicePixelRatio, BUDGET.maxDpr[preset]) * this.resolutionScale;
    this.renderer.setPixelRatio(dpr);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.width, this.height);

    const isUltra = preset === "ultra";
    this.n8aoPass.enabled = isUltra;
    this.bloomPass.enabled = isUltra;

    const useTilt = preset !== "fast" && this.tiltShiftEnabled;
    this.tiltH.enabled = useTilt;
    this.tiltV.enabled = useTilt;
    this.tiltH.uniforms.uStrength.value = useTilt ? 1.0 : 0.0;
    this.tiltV.uniforms.uStrength.value = useTilt ? 1.0 : 0.0;
  }

  /** Share of the preset's resolution to draw at (postfx/adaptiveResolution.ts lowers it on slow phones). */
  public setResolutionScale(scale: number) {
    this.resolutionScale = scale;
    this.setQuality(this.quality);
  }

  public setTiltShift(enabled: boolean) {
    this.tiltShiftEnabled = enabled;
    const useTilt = this.quality !== "fast" && enabled;
    this.tiltH.enabled = useTilt;
    this.tiltV.enabled = useTilt;
    this.tiltH.uniforms.uStrength.value = useTilt ? 1.0 : 0.0;
    this.tiltV.uniforms.uStrength.value = useTilt ? 1.0 : 0.0;
  }

  public setSize(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.composer.setSize(width, height);
    this.n8aoPass.setSize(width, height);
    this.bloomPass.setSize(width, height);
    this.tiltH.uniforms.uResolution.value.set(width, height);
    this.tiltV.uniforms.uResolution.value.set(width, height);
  }

  public render() {
    if (this.quality === "fast" || (!this.tiltShiftEnabled && this.quality === "balanced")) {
      // Zero-overhead direct WebGL render!
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.composer.render();
  }
}
