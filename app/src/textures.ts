import * as THREE from "three";

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  return [c, ctx];
}

function finalizeTexture(canvas: HTMLCanvasElement, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Warm Pokopia-style scalloped terracotta roof tiles (world-meter UV scale) */
export function createTerracottaRoofTexture(baseHex = "#dc6b42", darkHex = "#a54422"): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  const cols = 8;
  const rows = 8;
  const w = size / cols;
  const h = size / rows;

  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const x = col * w + (r % 2 === 1 ? w * 0.5 : 0);
      const y = r * h;
      for (const offset of [0, -size]) {
        const px = x + offset;
        const grad = ctx.createLinearGradient(px, y, px, y + h);
        grad.addColorStop(0, baseHex);
        grad.addColorStop(0.7, baseHex);
        grad.addColorStop(1, darkHex);
        ctx.fillStyle = grad;

        ctx.beginPath();
        ctx.roundRect(px + 1.5, y + 1, w - 3, h - 2, [3, 3, 10, 10]);
        ctx.fill();

        ctx.fillStyle = "rgba(255, 240, 220, 0.25)";
        ctx.beginPath();
        ctx.roundRect(px + 4, y + 3, w - 8, h * 0.28, 4);
        ctx.fill();

        ctx.strokeStyle = "rgba(65, 22, 10, 0.34)";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }
  return finalizeTexture(c, 0.22, 0.22);
}

/** Deep charcoal-slate Swiss roof tiles */
export function createSlateRoofTexture(): THREE.CanvasTexture {
  return createTerracottaRoofTexture("#5b616b", "#3d424a");
}

/* ------------------------------------------------------------------------------------------------
 * Building surfaces (chunkManager.ts). All are canvas textures on metre UVs: `repeat` = 1 / metres
 * covered. Canvas textures are mipmapped and flipY, so colour and normal map always line up.
 * Contrast is kept low on purpose: strong joints read as bathroom tiles and shimmer at distance.
 * ---------------------------------------------------------------------------------------------- */

function seededRandom(seed: number): () => number {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

/** Soft round blobs, drawn wrapped so the texture tiles without seams. */
function mottle(ctx: CanvasRenderingContext2D, size: number, count: number, rMin: number, rMax: number, fills: string[], seed: number) {
  const rand = seededRandom(seed);
  for (let i = 0; i < count; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = rMin + rand() * (rMax - rMin);
    ctx.fillStyle = fills[i % fills.length];
    for (const dx of [-size, 0, size]) {
      for (const dy of [-size, 0, size]) {
        ctx.beginPath();
        ctx.arc(x + dx, y + dy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

/** Calm hand-finished render: barely-there cloudy patches, no lines. ~6 m. */
export function createSoftPlasterTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256);
  ctx.fillStyle = "#f7f5f1";
  ctx.fillRect(0, 0, 256, 256);
  mottle(ctx, 256, 90, 8, 28, ["rgba(255,255,255,0.16)", "rgba(190,176,156,0.055)"], 42);
  mottle(ctx, 256, 700, 0.8, 1.8, ["rgba(255,255,255,0.22)", "rgba(150,136,118,0.08)"], 7);
  return finalizeTexture(c, 1 / 6, 1 / 6);
}

/** Staggered courses of rounded blocks: `rows` x `cols` blocks over `metresU` x `metresV`. */
function coursedTexture(rows: number, cols: number, metresU: number, metresV: number, mortar: string, tones: string[], gap: number, seed: number): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = mortar;
  ctx.fillRect(0, 0, size, size);
  const h = size / rows;
  const w = size / cols;
  const rand = seededRandom(seed);
  for (let r = 0; r < rows; r++) {
    const shift = (r % 2) * w * 0.5 + (rand() - 0.5) * w * 0.2;
    const rowTones = Array.from({ length: cols }, () => tones[Math.floor(rand() * tones.length)]);
    for (let i = -1; i <= cols; i++) {
      const x = i * w + shift;
      ctx.fillStyle = rowTones[(i + cols) % cols];
      ctx.beginPath();
      ctx.roundRect(x + gap / 2, r * h + gap / 2, w - gap, h - gap, 3);
      ctx.fill();
      ctx.fillStyle = "rgba(255,250,240,0.14)";
      ctx.fillRect(x + gap, r * h + gap, w - gap * 2, 2);
    }
  }
  return finalizeTexture(c, 1 / metresU, 1 / metresV);
}

/** Warm limestone ashlar for churches, civic buildings and plinths: blocks ~1.1 x 0.5 m. */
export function createAshlarTexture(): THREE.CanvasTexture {
  return coursedTexture(8, 4, 4.4, 4, "#d8d0c2", ["#efeade", "#e9e3d5", "#f3eee4", "#e5dfd2"], 3, 911);
}

/** Pale-mortar clay brick, bricks ~0.45 x 0.18 m (toy scale). */
export function createSoftBrickTexture(): THREE.CanvasTexture {
  return coursedTexture(12, 5, 2.25, 2.2, "#d3a48c", ["#c4694f", "#bd6149", "#c97257", "#b85d45"], 3.5, 1291);
}

/** Horizontal cedar boards ~0.3 m high. */
export function createPlankTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  const tones = ["#b57a48", "#aa7040", "#bd8250", "#a86c3d"];
  const rand = seededRandom(557);
  const h = size / 8;
  for (let r = 0; r < 8; r++) {
    ctx.fillStyle = tones[r % tones.length];
    ctx.fillRect(0, r * h, size, h);
    for (let i = 0; i < 7; i++) {
      ctx.fillStyle = "rgba(95,56,28,0.14)";
      ctx.fillRect(rand() * size, r * h + 5 + rand() * (h - 12), 20 + rand() * 60, 1.5);
    }
    ctx.fillStyle = "rgba(255,225,190,0.28)";
    ctx.fillRect(0, r * h + 2, size, 3);
    ctx.fillStyle = "rgba(70,38,18,0.55)";
    ctx.fillRect(0, r * h + h - 3, size, 3);
  }
  return finalizeTexture(c, 1 / 2.4, 1 / 2.4);
}

export interface SurfaceTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
}

/** Tangent-space normal map of a wrapped height field (row 0 = top of the canvas). */
function normalFromHeight(height: Float32Array, size: number, strength: number, repeat: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const at = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = -(at(x + 1, y) - at(x - 1, y)) * strength;
      const ny = (at(x, y + 1) - at(x, y - 1)) * strength; // canvas is flipped: up = -row
      const inv = 1 / Math.hypot(nx, ny, 1);
      const i = (y * size + x) * 4;
      img.data[i] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      img.data[i + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      img.data[i + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = finalizeTexture(c, repeat, repeat);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/**
 * Chunky rounded roof tiles (~0.6 m, toy scale) laid in overlapping scalloped rows.
 * The bottom of the canvas is down-slope.
 */
export function createScallopRoofTextures(baseHex: string, darkHex: string): SurfaceTextures {
  const size = 256;
  const rows = 4;
  const cols = 4;
  const metres = 2.4;
  const h = size / rows;
  const w = size / cols;
  const bulge = h * 0.3;
  const [c, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const base = new THREE.Color(baseHex);
  const dark = new THREE.Color(darkHex);
  const light = base.clone().lerp(new THREE.Color("#fff3e2"), 0.2);
  const col = new THREE.Color();

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Which row's tile is visible here: the one above hangs its rounded lip over this row
      let row = Math.floor(y / h);
      const into = y - row * h;
      const shapeAt = (r: number) => {
        const sx = (x + (((r % 2) + 2) % 2) * w * 0.5) % size;
        const u = (sx % w) / w;
        return { u, i: Math.floor(sx / w), drop: bulge * Math.sqrt(Math.max(0, 1 - (2 * u - 1) ** 2)) };
      };
      const above = shapeAt(row - 1);
      let tile = above;
      let along: number; // 0 at the top of the exposed tile, 1 at its lip
      let shadow = 0;
      if (into < above.drop) {
        row -= 1;
        along = (into + h) / (h + above.drop);
      } else {
        tile = shapeAt(row);
        along = into / (h + tile.drop);
        shadow = Math.max(0, 1 - (into - above.drop) / 9);
      }
      const gap = Math.min(tile.u, 1 - tile.u) * w;
      const joint = Math.max(0, 1 - gap / 2.5);
      const lip = Math.max(0, (along - 0.82) / 0.18);
      const tone = ((((row + rows) % rows) * 7 + tile.i * 5) % 9) / 9 - 0.5;

      col.copy(base).lerp(light, lip * 0.75);
      col.lerp(dark, Math.min(1, shadow * 0.65 + joint * 0.45));
      col.offsetHSL(tone * 0.012, 0, tone * 0.055);
      const k = (y * size + x) * 4;
      const rgb = col.getHex(THREE.SRGBColorSpace);
      img.data[k] = (rgb >> 16) & 255;
      img.data[k + 1] = (rgb >> 8) & 255;
      img.data[k + 2] = rgb & 255;
      img.data[k + 3] = 255;
      const dome = Math.sin(Math.PI * Math.min(1, Math.max(0, tile.u)));
      height[y * size + x] = (0.35 * along + 0.3 * dome) * (1 - joint * 0.6);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { map: finalizeTexture(c, 1 / metres, 1 / metres), normalMap: normalFromHeight(height, size, 5, 1 / metres) };
}

/** Flat roof: fine even gravel / membrane, no grid. ~8 m. Tinted per building by vertex colour. */
export function createFlatRoofTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256);
  ctx.fillStyle = "#d6d3cc";
  ctx.fillRect(0, 0, 256, 256);
  mottle(ctx, 256, 40, 14, 34, ["rgba(255,255,255,0.08)", "rgba(120,112,100,0.05)"], 77);
  mottle(ctx, 256, 1100, 0.7, 1.5, ["rgba(255,255,255,0.3)", "rgba(105,100,92,0.16)"], 78);
  return finalizeTexture(c, 1 / 8, 1 / 8);
}

/** Modern Zug green sedum eco-roof texture */
export function createGreenRoofTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256);
  ctx.fillStyle = "#8dbd6c";
  ctx.fillRect(0, 0, 256, 256);
  mottle(ctx, 256, 260, 3, 11, ["rgba(178,214,116,0.45)", "rgba(104,152,82,0.35)", "rgba(196,170,110,0.25)"], 91);
  return finalizeTexture(c, 1 / 7, 1 / 7);
}

/** Standing-seam zinc / patina copper metal roof; seams run up the slope, ~0.6 m apart. */
export function createMetalRoofTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256);
  ctx.fillStyle = "#8aa6ae";
  ctx.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 64) {
    ctx.fillStyle = "rgba(255,255,255,0.3)";
    ctx.fillRect(x, 0, 7, 256);
    ctx.fillStyle = "rgba(40,64,74,0.22)";
    ctx.fillRect(x + 7, 0, 5, 256);
  }
  return finalizeTexture(c, 1 / 2.4, 1 / 2.4);
}

/** Window pane: sky reflection at the top, warm sill shadow, a diagonal glint and a hint of curtains. */
export function createWindowGlassTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(128);
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.55, "#c4cfda");
  grad.addColorStop(1, "#8f99a8");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.beginPath();
  ctx.moveTo(18, 128);
  ctx.lineTo(78, 0);
  ctx.lineTo(102, 0);
  ctx.lineTo(42, 128);
  ctx.fill();
  ctx.fillStyle = "rgba(255,244,226,0.38)";
  for (const [x0, dir] of [[0, 1], [128, -1]]) {
    ctx.beginPath();
    ctx.moveTo(x0, 0);
    ctx.lineTo(x0 + dir * 34, 0);
    ctx.quadraticCurveTo(x0 + dir * 24, 60, x0 + dir * 10, 128);
    ctx.lineTo(x0, 128);
    ctx.fill();
  }
  const tex = finalizeTexture(c, 1, 1);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Iconic Zug Zytturm blue-and-white checkered/diamond roof tiles */
export function createZytturmRoofTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#f4f6fa";
  ctx.fillRect(0, 0, size, size);

  const step = 32;
  for (let y = 0; y < size; y += step) {
    for (let x = 0; x < size; x += step) {
      const isBlue = (x / step + y / step) % 2 === 0;
      ctx.fillStyle = isBlue ? "#2d68c4" : "#f7f9fc";
      ctx.fillRect(x, y, step, step);
      ctx.strokeStyle = "rgba(20, 40, 80, 0.22)";
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, step - 2, step - 2);
      ctx.fillStyle = "rgba(255,255,255,0.22)";
      ctx.fillRect(x + 3, y + 3, step - 6, 5);
    }
  }
  return finalizeTexture(c, 2, 3);
}

/** Zytturm golden medieval clock dial */
export function createClockFaceTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  const cx = size / 2;
  const cy = size / 2;

  ctx.fillStyle = "#d9a23b";
  ctx.beginPath();
  ctx.arc(cx, cy, 120, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#1c3358";
  ctx.beginPath();
  ctx.arc(cx, cy, 106, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "#f7d57e";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(cx, cy, 86, 0, Math.PI * 2);
  ctx.stroke();

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    ctx.fillStyle = "#ffe394";
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * 95, cy + Math.sin(a) * 95, i % 3 === 0 ? 6 : 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = "#ffe596";
  ctx.lineCap = "round";
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx - 42, cy - 32);
  ctx.stroke();

  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + 55, cy - 44);
  ctx.stroke();

  ctx.fillStyle = "#fff1c2";
  ctx.beginPath();
  ctx.arc(cx, cy, 10, 0, Math.PI * 2);
  ctx.fill();

  return finalizeTexture(c, 1, 1);
}

/** Subtle plaster + warm toy stucco texture */
export function createPlasterTexture(): THREE.CanvasTexture {
  const size = 128;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);

  let seed = 42;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 140; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 4 + rand() * 8;
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,248,235,0.2)" : "rgba(170,155,135,0.08)";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return finalizeTexture(c, 0.2, 0.2);
}

/** Modern Swiss architectural panel / smooth concrete wall texture */
export function createModernFacadeTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#f2f1ed";
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = "rgba(140, 145, 152, 0.25)";
  ctx.lineWidth = 2;
  for (let y = 0; y < size; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }
  for (let x = 0; x < size; x += 128) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }
  return finalizeTexture(c, 0.18, 0.18);
}

/** Cozy Pokopia-style warm brick texture */
export function createBrickWallTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#e6dcd0";
  ctx.fillRect(0, 0, size, size);

  const rows = 8;
  const cols = 4;
  const h = size / rows;
  const w = size / cols;
  const bricks = ["#cc684e", "#c25c42", "#d47357", "#b8553d", "#cf6e52"];

  for (let r = 0; r < rows; r++) {
    const shift = (r % 2) * (w * 0.5);
    for (let col = -1; col <= cols; col++) {
      const x = col * w + shift;
      const y = r * h;
      ctx.fillStyle = bricks[(r * 5 + col * 3 + 10) % bricks.length];
      ctx.beginPath();
      ctx.roundRect(x + 2.5, y + 2.5, w - 5, h - 5, 4);
      ctx.fill();

      ctx.fillStyle = "rgba(255, 235, 220, 0.2)";
      ctx.fillRect(x + 5, y + 4, w - 10, 4);
    }
  }
  return finalizeTexture(c, 0.22, 0.22);
}
