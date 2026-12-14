import * as THREE from "three";

export interface PBRTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
}

function finalizeColorTex(canvas: HTMLCanvasElement, rx = 1, ry = 1): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(rx, ry);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Converts a 2D normalized heightfield [0..1] into mathematically exact paired
 * tangent-space NormalMap + RoughnessMap (with glossy raised crowns & matte crevices!).
 */
function buildNormalAndRoughness(
  height: Float32Array,
  size: number,
  strength: number,
  minRough: number,
  maxRough: number,
  rx = 1,
  ry = 1
): { normalMap: THREE.DataTexture; roughnessMap: THREE.DataTexture } {
  const normData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);

  const sample = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 3x3 Sobel derivative for buttery smooth rounded toy normals
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const c = sample(x, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;

      let nx = -dx;
      let ny = dy; // flip Y for Three.js WebGL tangent space
      let nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      normData[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      normData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normData[idx + 3] = 255;

      // Raised surfaces (c ~ 1) are glossier (Link's Awakening toy ceramic/vinyl sheen!); crevices (c ~ 0) are matte
      const rough = maxRough - c * (maxRough - minRough);
      const rv = Math.max(0, Math.min(255, Math.round(rough * 255)));
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;
    }
  }

  const normalMap = new THREE.DataTexture(normData, size, size, THREE.RGBAFormat);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(rx, ry);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(rx, ry);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.anisotropy = 8;
  roughnessMap.needsUpdate = true;

  return { normalMap, roughnessMap };
}

/**
 * Paired PBR Scalloped Clay / Slate Roof Tiles:
 * Every individual curved barrel tile has a true rounded 3D normal dome so sunlight
 * sparkles across the roof just like Pokémon Pokopia & Link's Awakening!
 */
export function createPBRRoofTiles(
  baseHex: string,
  darkHex: string,
  rx = 0.24,
  ry = 0.24
): PBRTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;

  const cBase = new THREE.Color(baseHex);
  const cDark = new THREE.Color(darkHex);
  const cHigh = cBase.clone().offsetHSL(0.01, 0.04, 0.1);
  const img = ctx.createImageData(size, size);

  const cols = 8;
  const rows = 8;
  const tileW = size / cols;
  const tileH = size / rows;

  for (let y = 0; y < size; y++) {
    const row = Math.floor(y / tileH);
    const v = (y % tileH) / tileH; // 0 top -> 1 bottom lip
    const xShift = (row % 2) * (tileW * 0.5);

    for (let x = 0; x < size; x++) {
      const sx = (x + xShift) % size;
      const col = Math.floor(sx / tileW);
      const u = (sx % tileW) / tileW; // 0..1 across barrel width

      // Barrel-tile dome height profile across U + overlapping shingle ramp along V
      const barrel = Math.sin(Math.min(1, Math.max(0, u)) * Math.PI);
      const grooveU = Math.min(1, Math.min(u, 1 - u) * 9.0);
      const lipV = v > 0.86 ? (1.0 - v) / 0.14 : 0.45 + 0.55 * v;
      const h = Math.pow(barrel, 0.65) * grooveU * lipV;
      height[y * size + x] = h;

      // Subtle per-tile color variation for hand-painted organic warmth
      const tileHash = ((row * 31 + col * 17) % 11) / 11 - 0.5;
      const colMix = new THREE.Color().copy(cDark).lerp(cBase, 0.25 + 0.75 * h);
      colMix.lerp(cHigh, Math.max(0, barrel - 0.7) * 0.65);
      colMix.offsetHSL(tileHash * 0.015, tileHash * 0.04, tileHash * 0.05);

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.min(255, Math.round(colMix.r * 255));
      img.data[idx + 1] = Math.min(255, Math.round(colMix.g * 255));
      img.data[idx + 2] = Math.min(255, Math.round(colMix.b * 255));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const { normalMap, roughnessMap } = buildNormalAndRoughness(height, size, 3.2, 0.28, 0.82, rx, ry);
  return { map: finalizeColorTex(canvas, rx, ry), normalMap, roughnessMap };
}

/**
 * Paired PBR Pillowed Cobblestones:
 * Individually domed stone blocks with recessed warm mortar joints.
 */
export function createPBRCobblestones(): PBRTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);

  const rows = 8;
  const cols = 6;
  const hTile = size / rows;
  const wTile = size / cols;
  const tones = [
    new THREE.Color("#e3dbd0"),
    new THREE.Color("#d6cec0"),
    new THREE.Color("#eae3d6"),
    new THREE.Color("#cdc4b6"),
    new THREE.Color("#ded6c7"),
  ];
  const mortar = new THREE.Color("#9e9588");

  for (let y = 0; y < size; y++) {
    const r = Math.floor(y / hTile);
    const v = (y % hTile) / hTile;
    const shift = (r % 2) * (wTile * 0.5);

    for (let x = 0; x < size; x++) {
      const sx = (x + shift) % size;
      const c = Math.floor(sx / wTile);
      const u = (sx % wTile) / wTile;

      // Smooth rounded pillow profile for each cobblestone
      const du = Math.abs(u - 0.5) * 2.0;
      const dv = Math.abs(v - 0.5) * 2.0;
      const edge = Math.max(du, dv);
      const corner = Math.hypot(Math.max(0, du - 0.65), Math.max(0, dv - 0.65)) * 2.8;
      const dist = Math.max(edge, corner);

      const h = dist > 0.9 ? 0.0 : Math.pow(Math.max(0, 1.0 - dist * dist * 0.95), 0.45);
      height[y * size + x] = h;

      const stoneCol = tones[(r * 7 + c * 3 + 11) % tones.length];
      const finalCol = new THREE.Color().copy(mortar).lerp(stoneCol, Math.min(1, h * 1.35));

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(finalCol.r * 255);
      img.data[idx + 1] = Math.round(finalCol.g * 255);
      img.data[idx + 2] = Math.round(finalCol.b * 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const { normalMap, roughnessMap } = buildNormalAndRoughness(height, size, 3.0, 0.36, 0.88, 1, 1);
  return { map: finalizeColorTex(canvas, 1, 1), normalMap, roughnessMap };
}

/**
 * Paired PBR Chamfered Swiss Flagstone Slabs (for plazas, sidewalks & Seepromenade)
 */
export function createPBRFlagstones(): PBRTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);

  const n = 4;
  const s = size / n;
  const tones = [
    new THREE.Color("#f0ece4"),
    new THREE.Color("#e8e2d7"),
    new THREE.Color("#f4f0e8"),
    new THREE.Color("#e1dad0"),
  ];
  const grout = new THREE.Color("#b4aba0");

  for (let y = 0; y < size; y++) {
    const r = Math.floor(y / s);
    const v = (y % s) / s;
    for (let x = 0; x < size; x++) {
      const c = Math.floor(x / s);
      const u = (x % s) / s;
      const edge = Math.min(Math.min(u, 1 - u), Math.min(v, 1 - v));
      const bevel = Math.min(1.0, Math.max(0.0, (edge - 0.03) / 0.09));
      const micro = (Math.sin(x * 0.25) * Math.cos(y * 0.25)) * 0.04;
      const h = bevel * 0.92 + micro;
      height[y * size + x] = Math.max(0, Math.min(1, h));

      const base = tones[(r * 5 + c * 3) % tones.length];
      const fc = new THREE.Color().copy(grout).lerp(base, bevel);
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(fc.r * 255);
      img.data[idx + 1] = Math.round(fc.g * 255);
      img.data[idx + 2] = Math.round(fc.b * 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const { normalMap, roughnessMap } = buildNormalAndRoughness(height, size, 2.4, 0.42, 0.85, 1, 1);
  return { map: finalizeColorTex(canvas, 1, 1), normalMap, roughnessMap };
}

/**
 * Paired PBR Pokopia Warm Brick Wall (pillowed clay bricks + deep cream mortar)
 */
export function createPBRBricks(rx = 0.24, ry = 0.24): PBRTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);

  const rows = 8;
  const cols = 4;
  const hB = size / rows;
  const wB = size / cols;
  const bricks = [
    new THREE.Color("#cf6a4e"),
    new THREE.Color("#c25c41"),
    new THREE.Color("#d9775a"),
    new THREE.Color("#ba553c"),
  ];
  const mortar = new THREE.Color("#e8dfd2");

  for (let y = 0; y < size; y++) {
    const r = Math.floor(y / hB);
    const v = (y % hB) / hB;
    const shift = (r % 2) * (wB * 0.5);
    for (let x = 0; x < size; x++) {
      const sx = (x + shift) % size;
      const c = Math.floor(sx / wB);
      const u = (sx % wB) / wB;
      const ex = Math.min(u, 1 - u);
      const ey = Math.min(v, 1 - v);
      const bx = Math.min(1, Math.max(0, (ex - 0.04) / 0.08));
      const by = Math.min(1, Math.max(0, (ey - 0.08) / 0.14));
      const h = bx * by;
      height[y * size + x] = h;

      const bcol = bricks[(r * 5 + c * 3 + 7) % bricks.length];
      const fc = new THREE.Color().copy(mortar).lerp(bcol, h);
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(fc.r * 255);
      img.data[idx + 1] = Math.round(fc.g * 255);
      img.data[idx + 2] = Math.round(fc.b * 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const { normalMap, roughnessMap } = buildNormalAndRoughness(height, size, 2.8, 0.45, 0.9, rx, ry);
  return { map: finalizeColorTex(canvas, rx, ry), normalMap, roughnessMap };
}

/**
 * Paired PBR Tactile Swiss Plaster / Stucco (soft hand-troweled clay bumps!)
 */
export function createPBRPlaster(rx = 0.2, ry = 0.2): PBRTextureSet {
  const size = 128;
  const height = new Float32Array(size * size);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const ax = (x / size) * Math.PI * 2;
      const ay = (y / size) * Math.PI * 2;
      // Seamless multi-frequency organic stucco undulations
      const h =
        0.5 +
        0.22 * Math.sin(ax * 3 + Math.cos(ay * 2)) +
        0.16 * Math.cos(ay * 4 - Math.sin(ax * 3)) +
        0.1 * Math.sin(ax * 7 + ay * 6);
      height[y * size + x] = Math.max(0, Math.min(1, h));

      const shade = Math.round((0.94 + h * 0.06) * 255);
      const idx = (y * size + x) * 4;
      img.data[idx] = shade;
      img.data[idx + 1] = Math.round(shade * 0.99);
      img.data[idx + 2] = Math.round(shade * 0.97);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const { normalMap, roughnessMap } = buildNormalAndRoughness(height, size, 1.35, 0.46, 0.72, rx, ry);
  return { map: finalizeColorTex(canvas, rx, ry), normalMap, roughnessMap };
}

/**
 * Paired PBR Modern Architectural Concrete Panels (crisp recessed reveal lines)
 */
export function createPBRModernPanels(rx = 0.16, ry = 0.16): PBRTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const v = (y % 64) / 64;
    for (let x = 0; x < size; x++) {
      const u = (x % 128) / 128;
      const seam = u < 0.025 || v < 0.04 ? 0.0 : 1.0;
      const h = seam * (0.85 + 0.1 * Math.sin(x * 0.15) * Math.cos(y * 0.15));
      height[y * size + x] = h;
      const lum = Math.round((0.86 + seam * 0.1) * 255);
      const idx = (y * size + x) * 4;
      img.data[idx] = lum;
      img.data[idx + 1] = lum;
      img.data[idx + 2] = Math.min(255, lum + 2);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const { normalMap, roughnessMap } = buildNormalAndRoughness(height, size, 1.8, 0.36, 0.72, rx, ry);
  return { map: finalizeColorTex(canvas, rx, ry), normalMap, roughnessMap };
}

/**
 * Paired PBR Swiss Alpine Cedar Timber Chalet Planks (for Schönegg & Zugerberg chalets and barns!)
 */
export function createPBRTimberChalet(rx = 0.24, ry = 0.24): PBRTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);

  const planks = 8;
  const pH = size / planks;
  const tones = [
    new THREE.Color("#ad6e3e"),
    new THREE.Color("#9c5f33"),
    new THREE.Color("#b87947"),
    new THREE.Color("#8f552c"),
  ];
  const grooveCol = new THREE.Color("#5c3419");

  for (let y = 0; y < size; y++) {
    const row = Math.floor(y / pH);
    const v = (y % pH) / pH;
    const bevel = Math.min(1.0, Math.min(v, 1.0 - v) * 8.5);
    for (let x = 0; x < size; x++) {
      const grain = 0.08 * Math.sin(x * 0.14 + row * 2.1) + 0.04 * Math.cos(y * 0.65 + x * 0.05);
      const h = Math.max(0, Math.min(1, bevel * 0.88 + grain));
      height[y * size + x] = h;

      const base = tones[(row * 3 + Math.floor(x / 128)) % tones.length];
      const fc = new THREE.Color().copy(grooveCol).lerp(base, Math.min(1, bevel * 1.15));
      fc.offsetHSL(0, 0, grain * 0.18);
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.min(255, Math.max(0, Math.round(fc.r * 255)));
      img.data[idx + 1] = Math.min(255, Math.max(0, Math.round(fc.g * 255)));
      img.data[idx + 2] = Math.min(255, Math.max(0, Math.round(fc.b * 255)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const { normalMap, roughnessMap } = buildNormalAndRoughness(height, size, 2.5, 0.48, 0.88, rx, ry);
  return { map: finalizeColorTex(canvas, rx, ry), normalMap, roughnessMap };
}
