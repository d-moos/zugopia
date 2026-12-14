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

/** Modern flat concrete/gravel roof texture */
export function createFlatRoofTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#cbc7be";
  ctx.fillRect(0, 0, size, size);

  let seed = 77;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 420; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1.5 + rand() * 3.2;
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.28)" : "rgba(110,105,98,0.2)";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = "rgba(120,115,108,0.22)";
  ctx.lineWidth = 2;
  for (let g = 0; g < size; g += 64) {
    ctx.beginPath();
    ctx.moveTo(g, 0);
    ctx.lineTo(g, size);
    ctx.moveTo(0, g);
    ctx.lineTo(size, g);
    ctx.stroke();
  }
  return finalizeTexture(c, 0.14, 0.14);
}

/** Modern Zug green sedum eco-roof texture */
export function createGreenRoofTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#7cb565";
  ctx.fillRect(0, 0, size, size);
  let seed = 91;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 360; i++) {
    ctx.fillStyle = i % 3 === 0 ? "rgba(160,210,112,0.5)" : "rgba(95,148,72,0.4)";
    ctx.beginPath();
    ctx.arc(rand() * size, rand() * size, 3 + rand() * 6, 0, Math.PI * 2);
    ctx.fill();
  }
  return finalizeTexture(c, 0.15, 0.15);
}

/** Standing-seam zinc / patina copper metal roof */
export function createMetalRoofTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#6c8c96";
  ctx.fillRect(0, 0, size, size);
  for (let x = 0; x < size; x += 24) {
    ctx.fillStyle = "rgba(255,255,255,0.16)";
    ctx.fillRect(x, 0, 4, size);
    ctx.fillStyle = "rgba(30,50,60,0.24)";
    ctx.fillRect(x + 4, 0, 3, size);
  }
  return finalizeTexture(c, 0.2, 0.2);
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

/** Clean warm Swiss asphalt road surface (toy-stylized, soft aggregate) */
export function createAsphaltTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#7a7d84";
  ctx.fillRect(0, 0, size, size);

  let seed = 2026;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 650; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1 + rand() * 2.4;
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.09)" : "rgba(40,42,48,0.12)";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return finalizeTexture(c, 1, 1);
}

/** Cozy Swiss Altstadt rounded cobblestone texture */
export function createCobbleTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#afa698";
  ctx.fillRect(0, 0, size, size);

  const rows = 8;
  const cols = 6;
  const h = size / rows;
  const w = size / cols;
  const tones = ["#dfd7c8", "#d2c9b8", "#e8e1d3", "#c9c0b1", "#dad2c2", "#e2d9c8"];

  for (let r = 0; r < rows; r++) {
    const shift = (r % 2) * (w * 0.5);
    for (let col = -1; col <= cols; col++) {
      const x = col * w + shift;
      const y = r * h;
      ctx.fillStyle = tones[(r * 7 + col * 3 + 12) % tones.length];
      ctx.beginPath();
      ctx.roundRect(x + 2, y + 2, w - 4, h - 4, 7);
      ctx.fill();

      ctx.fillStyle = "rgba(255,255,255,0.28)";
      ctx.beginPath();
      ctx.roundRect(x + 4, y + 4, w - 10, 5, 3);
      ctx.fill();

      ctx.strokeStyle = "rgba(90, 78, 66, 0.28)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
  return finalizeTexture(c, 1, 1);
}

/** Clean Pokopia-style light flagstone / stone sidewalk & plaza texture */
export function createFlagstoneTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#c2bab0";
  ctx.fillRect(0, 0, size, size);

  const n = 4;
  const s = size / n;
  const tones = ["#eeebe4", "#e5e0d5", "#f2efe8", "#ded8cc"];

  for (let r = 0; r < n; r++) {
    for (let col = 0; col < n; col++) {
      const x = col * s;
      const y = r * s;
      ctx.fillStyle = tones[(r * 3 + col * 5) % tones.length];
      ctx.beginPath();
      ctx.roundRect(x + 2.5, y + 2.5, s - 5, s - 5, 5);
      ctx.fill();

      ctx.fillStyle = "rgba(255,255,255,0.35)";
      ctx.fillRect(x + 5, y + 5, s - 10, 4);

      ctx.strokeStyle = "rgba(110, 102, 92, 0.25)";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
  return finalizeTexture(c, 1, 1);
}

/** Forest floor / stratified cliff earth texture */
export function createCliffTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#6e9e4a";
  ctx.fillRect(0, 0, size, size);

  let seed = 313;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 360; i++) {
    ctx.fillStyle = i % 3 === 0 ? "rgba(155, 118, 76, 0.45)" : "rgba(86, 134, 58, 0.45)";
    ctx.beginPath();
    ctx.arc(rand() * size, rand() * size, 4 + rand() * 8, 0, Math.PI * 2);
    ctx.fill();
  }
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

/** Lush Pokopia / Link's Awakening spring meadow grass texture */
export function createGrassTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = "#91d85a";
  ctx.fillRect(0, 0, size, size);

  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 340; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 3 + rand() * 7;
    ctx.fillStyle =
      i % 3 === 0
        ? "rgba(168, 234, 106, 0.55)"
        : i % 3 === 1
        ? "rgba(118, 196, 68, 0.45)"
        : "rgba(188, 242, 124, 0.45)";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return finalizeTexture(c, 1, 1);
}
