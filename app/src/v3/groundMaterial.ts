/**
 * The terrain surface shader: every ground material is computed per pixel in world metres, so
 * nothing repeats in a grid and paving joints, road edges and kerbs stay sharp at any zoom.
 *
 * Inputs per 500 m chunk: the cadastral splat `t_*.png` (R road/rail, G grass, B paved, rest
 * forest) and the detail map `d_*.png` from `data_pipeline/tlm_layers/bake_ground_detail.py`
 * (R signed distance to the carriageway edge, G gravel, B ballast, A open / built-up / old town).
 * Everything is derived from those, so new map areas need no extra work.
 */
import * as THREE from "three";
import { dataUrl, MAP as WORLD_MAP } from "../maps";

/** Mountain line of the map (alpine gravel above it); far above everything on lowland maps. */
const MOUNTAIN_Y = WORLD_MAP.mountainY ?? 1e6;

/** 256² tileable smooth noise, four independent channels around 0.5. */
function createNoiseTexture(): THREE.DataTexture {
  const size = 256;
  const cells = 32;
  const data = new Uint8Array(size * size * 4);
  let seed = 4711;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let ch = 0; ch < 4; ch++) {
    const coarse = Array.from({ length: cells * cells }, rand);
    const fine = Array.from({ length: cells * cells * 9 }, rand);
    const value = (grid: number[], n: number, u: number, v: number) => {
      const ix = Math.floor(u * n);
      const iy = Math.floor(v * n);
      const fx = u * n - ix;
      const fy = v * n - iy;
      const sx = fx * fx * (3 - 2 * fx);
      const sy = fy * fy * (3 - 2 * fy);
      const at = (x: number, y: number) => grid[(y % n) * n + (x % n)];
      const top = at(ix, iy) * (1 - sx) + at(ix + 1, iy) * sx;
      const bottom = at(ix, iy + 1) * (1 - sx) + at(ix + 1, iy + 1) * sx;
      return top * (1 - sy) + bottom * sy;
    };
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const v = value(coarse, cells, x / size, y / size) * 0.68 + value(fine, cells * 3, x / size, y / size) * 0.32;
        data[(y * size + x) * 4 + ch] = Math.round(v * 255);
      }
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

let noiseTexture: THREE.DataTexture | null = null;

/** sRGB hex as a linear GLSL vec3. */
function rgb(hex: string): string {
  const c = new THREE.Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
}

export function loadGroundDetail(loader: THREE.TextureLoader, cx: number, cz: number): THREE.Texture {
  const tex = loader.load(dataUrl(`chunks/d_${cx}_${cz}.png`));
  tex.colorSpace = THREE.NoColorSpace;
  tex.premultiplyAlpha = false;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

const COMMON = /* glsl */ `
uniform sampler2D uCad;
uniform sampler2D uDetail;
uniform sampler2D uNoise;
varying vec2 vTerrainUv;
varying vec3 vTerrainWorldPos;
vec2 gTilt = vec2(0.0); // added to the world normal's x/z: bevels of stones and kerbs
float gRough = 0.8;

vec2 hash22(vec2 p) {
  vec3 q = fract(p.xyx * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy);
}

/**
 * Laid stones in running rows of uneven length. Returns the colour; writes the bevel tilt.
 * size = (mean stone length, row height), turned by angle a against the world axes.
 */
vec3 paving(vec2 w, vec2 size, float a, float gap, float corner, float bevel, float depth,
            vec3 lo, vec3 hi, vec3 joint, float px, out vec2 tilt) {
  mat2 rot = mat2(cos(a), sin(a), -sin(a), cos(a));
  vec2 q = rot * w;
  float row = floor(q.y / size.y);
  float fy = q.y - row * size.y;
  float x = q.x / size.x + hash22(vec2(row, 7.0)).x * 13.0;
  float i = floor(x);
  float lo0 = i + 0.55 * (hash22(vec2(i, row)).x - 0.5);
  float hi0 = i + 1.0 + 0.55 * (hash22(vec2(i + 1.0, row)).x - 0.5);
  if (x < lo0) { i -= 1.0; hi0 = lo0; lo0 = i + 0.55 * (hash22(vec2(i, row)).x - 0.5); }
  else if (x > hi0) { i += 1.0; lo0 = hi0; hi0 = i + 1.0 + 0.55 * (hash22(vec2(i + 1.0, row)).x - 0.5); }
  vec2 d = vec2(min(x - lo0, hi0 - x) * size.x, min(fy, size.y - fy));
  vec2 c = max(corner - d, 0.0);
  float e = (d.x < corner && d.y < corner) ? corner - length(c) : min(d.x, d.y);
  float stone = smoothstep(gap - px, gap + px, e);
  vec2 h = hash22(vec2(i, row) + 31.7);
  vec3 col = mix(lo, hi, h.x) * (0.96 + 0.08 * h.y);
  float fade = 1.0 - smoothstep(0.12, 0.4, px / size.y);
  vec2 side = vec2((x - lo0 < hi0 - x) ? -1.0 : 1.0, fy < size.y * 0.5 ? -1.0 : 1.0);
  vec2 outward = d.x < d.y ? vec2(side.x, 0.0) : vec2(0.0, side.y);
  tilt = (outward * rot) * depth * (1.0 - smoothstep(gap, gap + bevel, e)) * fade;
  vec3 near = mix(joint, col, stone);
  return mix(mix(joint, (lo + hi) * 0.5, 0.82), near, fade);
}
`;

const MAP_FRAGMENT = /* glsl */ `
{
  vec2 w = vTerrainWorldPos.xz;
  float px = max(length(dFdx(w)), length(dFdy(w)));

  // Splat texel i sits at i / 511 of the chunk, the detail texel at (i + 0.5) / 512.
  vec2 cadUv = vec2((vTerrainUv.x * 511.0 + 0.5) / 512.0, 1.0 - ((1.0 - vTerrainUv.y) * 511.0 + 0.5) / 512.0);
  vec3 cad = texture2D(uCad, cadUv).rgb;
  vec4 det = texture2D(uDetail, vTerrainUv);
  float loaded = step(det.a, 0.95);
  float sd = mix(-4.0, (det.r * 255.0 - 128.0) / 32.0, loaded);
  float setting = clamp((det.a * 255.0 - 128.0) / 100.0, 0.0, 1.0) * loaded;
  float urban = smoothstep(0.05, 0.45, setting);
  float oldTown = smoothstep(0.55, 0.95, setting);
  float mountain = smoothstep(${(MOUNTAIN_Y - 37).toFixed(1)}, ${(MOUNTAIN_Y + 23).toFixed(1)}, vTerrainWorldPos.y);
  float alpine = clamp((vTerrainWorldPos.y - 40.0) / 360.0, 0.0, 1.0);

  vec4 nBig = texture2D(uNoise, w / 97.0);
  vec4 nMid = texture2D(uNoise, mat2(0.80, 0.60, -0.60, 0.80) * w / 17.0);
  vec4 nFine = texture2D(uNoise, mat2(0.36, -0.93, 0.93, 0.36) * w / 3.3);

  // ---- surfaces ----
  vec3 grass = mix(${rgb("#7cc446")}, ${rgb("#94d85a")}, smoothstep(0.36, 0.64, nMid.r));
  grass = mix(grass, ${rgb("#aae46c")}, smoothstep(0.56, 0.74, nBig.g) * 0.7);
  grass = mix(grass, ${rgb("#66b03c")}, smoothstep(0.60, 0.72, nFine.b) * 0.55);
  grass = mix(grass, ${rgb("#c2f084")}, smoothstep(0.66, 0.76, nFine.a) * 0.6);
  grass = mix(grass, grass * vec3(0.86, 0.97, 0.78), alpine * 0.62);

  vec3 forest = mix(${rgb("#64924a")}, ${rgb("#78a850")}, smoothstep(0.35, 0.65, nMid.g));
  forest = mix(forest, ${rgb("#8d7a50")}, smoothstep(0.54, 0.70, nFine.r) * 0.75);

  float grain = (nFine.g - 0.5) * (1.0 - smoothstep(0.06, 0.25, px));
  vec3 alpineGravel = mix(forest * vec3(1.26, 1.10, 0.86), vec3(0.87, 0.77, 0.60), 0.58) * (1.0 + grain * 0.5);

  vec2 slabTilt, cobbleTilt;
  vec3 slabs = paving(w, vec2(1.35, 0.9), 0.47, 0.012, 0.07, 0.07, 0.22,
                      ${rgb("#b0a99c")}, ${rgb("#cbc3b4")}, ${rgb("#8d8578")}, px, slabTilt);
  slabs *= 0.94 + 0.12 * nBig.r;
  vec3 cobble = paving(w + (nMid.ba - 0.5) * 0.35, vec2(0.46, 0.36), -0.32, 0.022, 0.15, 0.12, 0.55,
                       ${rgb("#bfb5a4")}, ${rgb("#e0d7c6")}, ${rgb("#8d8476")}, px, cobbleTilt);
  cobble *= 0.92 + 0.16 * nBig.r;

  vec3 pavedTex = mix(slabs, cobble, oldTown);
  vec2 pavedTilt = mix(slabTilt, cobbleTilt, oldTown);
  pavedTex = mix(pavedTex, alpineGravel, mountain * 0.96);
  pavedTilt *= 1.0 - mountain;

  vec3 asphalt = ${rgb("#83807d")} * (0.94 + 0.12 * nBig.b) * (1.0 + grain * 0.3);
  asphalt = mix(asphalt, asphalt * 1.1, smoothstep(0.62, 0.70, nMid.a));

  vec3 gravel = ${rgb("#cdb993")} * (0.90 + 0.20 * nMid.b) * (1.0 + grain * 0.8);
  vec3 ballast = ${rgb("#948a7f")} * (1.0 + grain * 1.1) * (0.92 + 0.16 * nMid.a);
  vec3 footpath = mix(${rgb("#a7a39d")} * (0.94 + 0.12 * nBig.b) * (1.0 + grain * 0.35), cobble, oldTown);
  footpath = mix(footpath, gravel, smoothstep(0.3, 0.7, det.g));
  footpath = mix(footpath, alpineGravel, mountain * 0.9);
  footpath = mix(footpath, ballast, smoothstep(0.3, 0.7, det.b));

  // ---- blend: the highest of the four wins, with a ragged edge around grass and forest ----
  float wRoad = cad.r * (1.0 - smoothstep(-2.0, -1.0, sd));
  float wGrass = cad.g;
  float wPave = cad.b;
  float wForest = max(0.0, 1.0 - cad.r - cad.g - cad.b);
  if (wRoad + wGrass + wPave + wForest < 0.08) wPave = 1.0;
  vec4 wt = vec4(wRoad, wGrass + (nFine.r - 0.5) * 0.45, wPave, wForest + (nMid.r - 0.5) * 0.5);
  wt = max(wt - (max(max(wt.x, wt.y), max(wt.z, wt.w)) - 0.16), 0.0) * step(vec4(0.02), vec4(wRoad, wGrass, wPave, wForest));
  wt /= max(0.001, wt.x + wt.y + wt.z + wt.w);

  vec3 ground = footpath * wt.x + grass * wt.y + pavedTex * wt.z + forest * wt.w;
  gTilt = pavedTilt * wt.z + cobbleTilt * wt.x * oldTown;
  gRough = 0.82 - 0.18 * wt.z;

  // ---- carriageway with gutter, kerb (built-up) or gravel verge (country) ----
  float aa = max(px * 0.75, 0.01);
  float car = smoothstep(-aa, aa, sd);
  float edgeFade = 1.0 - smoothstep(0.25, 0.8, px);

  float verge = smoothstep(-0.75, -0.35, sd + (nFine.b - 0.5) * 0.5) * (1.0 - car) * (1.0 - urban);
  ground = mix(ground, mix(gravel, alpineGravel, mountain), verge * 0.85);

  vec3 road = mix(asphalt, cobble * vec3(0.86, 0.84, 0.82), oldTown * 0.8);
  road = mix(road, mix(asphalt, alpineGravel, 0.72), mountain * 0.82);
  road *= 1.0 - 0.2 * (1.0 - smoothstep(0.1, 0.34, sd)) * edgeFade * urban;
  ground = mix(ground, road, car);
  gTilt = mix(gTilt, cobbleTilt * oldTown, car);
  gRough = mix(gRough, mix(0.84, 0.68, oldTown), car);

  float kerbOn = urban * (1.0 - mountain) * (1.0 - smoothstep(0.3, 0.7, det.b));
  kerbOn *= 1.0 - smoothstep(0.65, 0.9, cad.r); // no kerb across side streets and shared squares
  float kerb = smoothstep(-0.32 - aa, -0.32 + aa, sd) * (1.0 - car) * kerbOn;
  if (kerb > 0.001) {
    // Slope of the distance field = direction towards the road, for the joints and the lit faces.
    vec2 t = vec2(1.0 / 512.0, 0.0);
    vec2 g = vec2(texture2D(uDetail, vTerrainUv + t.xy).r - texture2D(uDetail, vTerrainUv - t.xy).r,
                  texture2D(uDetail, vTerrainUv - t.yx).r - texture2D(uDetail, vTerrainUv + t.yx).r);
    g /= max(length(g), 0.0001);
    float along = abs(g.x) > abs(g.y) ? w.y : w.x;
    float jd = min(fract(along), 1.0 - fract(along));
    vec3 stoneCol = ${rgb("#e9e5da")} * (0.93 + 0.12 * hash22(vec2(floor(along), 3.0)).x);
    stoneCol *= 1.0 - 0.3 * (1.0 - smoothstep(0.012, 0.012 + px, jd)) * edgeFade;
    stoneCol = mix(stoneCol, stoneCol * 0.55, (1.0 - smoothstep(-0.07, -0.04 + px, -sd)) * edgeFade);
    ground = mix(ground, stoneCol, kerb);
    float face = smoothstep(-0.12, -0.02, sd) - (1.0 - smoothstep(-0.3, -0.22, sd));
    gTilt = mix(gTilt, g * face * 0.9 * edgeFade, kerb);
    gRough = mix(gRough, 0.6, kerb);
  }

  diffuseColor.rgb *= ground;
}
`;

/** Turns a chunk's plain MeshStandardMaterial into the ground surface. */
export function applyGroundMaterial(mat: THREE.MeshStandardMaterial, cad: THREE.Texture, detail: THREE.Texture): void {
  const noise = (noiseTexture ??= createNoiseTexture());
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uCad = { value: cad };
    shader.uniforms.uDetail = { value: detail };
    shader.uniforms.uNoise = { value: noise };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vTerrainUv;\nvarying vec3 vTerrainWorldPos;")
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvTerrainUv = uv;\nvTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;"
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${COMMON}`)
      .replace("#include <map_fragment>", MAP_FRAGMENT)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = gRough;")
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        {
          vec3 worldN = normalize(inverseTransformDirection(normal, viewMatrix) + vec3(gTilt.x, 0.0, gTilt.y));
          normal = normalize((viewMatrix * vec4(worldN, 0.0)).xyz);
        }`
      );
  };
}
