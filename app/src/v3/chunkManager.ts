import * as THREE from "three";
import { ChunkMeta, GlobalTerrainSampler, TERRAIN_CHUNK_SEGS, WorldManifest } from "./types";
import {
  createAshlarTexture,
  createFlatRoofTexture,
  createGreenRoofTexture,
  createMetalRoofTexture,
  createPlankTexture,
  createScallopRoofTextures,
  createSoftBrickTexture,
  createSoftPlasterTexture,
  createWindowGlassTexture,
} from "../textures";
import { createPBRFlagstones } from "../pbrTextures";
import {
  BAY_WIDTH,
  buildingHash,
  buildRoofTrim,
  createOpeningGeometries,
  injectLitWindows,
  RoofSlice,
} from "./buildingDetails";
import { buildChunkTrees, ChunkCrown, createTreeLibrary, TreeLibrary } from "./foliage";
import { FootprintIndex } from "./footprintIndex";
import { HeroLooks, type Painter, type TaggedSlice } from "./heroLook";
import { applyOcclusionCutout, NO_BUILDING } from "./occlusionCutout";
import { Skyline } from "./depthRange";
import { TlmSpatialIndex } from "./tlmSpatial";
import { applyGroundMaterial, loadGroundDetail } from "./groundMaterial";
import { tagRoofs, tagWalls, WallFinder } from "./roofTags";
import { dataUrl } from "../maps";
import { hudLive } from "../ui/hud/hudBridge";
import { BUDGET } from "../device";
import { releaseAfterUpload } from "./releaseGeometry";

/** Chunk centre to player (m) and camera distance (m) beyond which trees get their simple crowns. */
const FAR_TREES = BUDGET.farTrees;
const FAR_TREES_ZOOM = BUDGET.farTreesZoom;

interface LoadedChunk {
  key: string;
  cx: number;
  cz: number;
  root: THREE.Group;
  detailGroup: THREE.Group;
  shadowCasters: THREE.Object3D[];
  /** 6 floats per building footprint: AABB centre x/z, AABB half x/z, edge offset, edge count */
  colliders: Float32Array;
  /** 4 floats per footprint edge (x1, z1, x2, z2); exterior ring + courtyard holes */
  colliderEdges: Float32Array;
  /** Which building each triangle / window belongs to, and which buildings block a sight line */
  footprints: FootprintIndex | null;
  /** 3 floats per visible tree trunk: x, z, radius */
  treeColliders: Float32Array;
  crowns: ChunkCrown[];
  /** 64x64 cadastral grass mask for the 3D grass: 0 = no grass, else 1 + field code (bake_fields.py, 0 = plain) */
  grassMask: Uint8Array | null;
  disposables: (THREE.BufferGeometry | THREE.Texture | THREE.Material)[];
}

/**
 * Injects Link's Awakening / Pokopia tactile miniature ceramic Fresnel rim-sheen
 * & soft hemisphere contact-AO wrap directly into MeshStandardMaterial at zero extra pass cost!
 */
function injectDioramaToyPolish(mat: THREE.MeshStandardMaterial, rimStrength: number) {
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <dithering_fragment>",
      `
      // Soft hemisphere contact wrap + sunlit ceramic miniature Fresnel rim sheen!
      vec3 viewDir = normalize(vViewPosition);
      float fresnel = pow(1.0 - clamp(abs(dot(normal, viewDir)), 0.0, 1.0), 3.0);
      float hemiWrap = 0.90 + 0.10 * clamp(normal.y * 0.5 + 0.5, 0.0, 1.0);
      gl_FragColor.rgb = gl_FragColor.rgb * hemiWrap + vec3(1.0, 0.96, 0.88) * (fresnel * ${rimStrength.toFixed(3)});
      #include <dithering_fragment>
      `
    );
  };
  mat.customProgramCacheKey = () => `toy:${rimStrength}`;
}

const colours = (...hex: string[]) => hex.map((c) => new THREE.Color(c));
const SHUTTER_COLOURS = colours("#2f8a60", "#3a74a8", "#c04a38", "#5f8a48", "#7a5a9a");
const AWNING_COLOURS = colours("#e8574a", "#2f9c84", "#f0a52e", "#4585c4", "#d8688a", "#74a843");
const DOOR_COLOURS = colours("#8a5330", "#3f7560", "#3a5f86", "#a34636", "#6d4a33", "#c48a42");
const FLOWER_COLOURS = colours("#eb4655", "#ff8aa8", "#ffda59", "#ffffff");

/** Per-building colour variation, multiplied onto a bucket's material colour. */
const FLAT_ROOF_TINTS = ["#ffffff", "#ece3d3", "#d9e0e6", "#f6ead2", "#d3cfc8"].map((c) => new THREE.Color(c));
const MODERN_WALL_TINTS = ["#ffffff", "#f6ead8", "#dde7f2", "#ecdfce", "#d5e2d8", "#f6d3b8", "#fbfaf6"].map(
  (c) => new THREE.Color(c)
);
type TintKind = "none" | "soft" | "flatRoof" | "modern";

function buildTriMeshGeometry(
  posArr: Float32Array,
  isRoof: boolean,
  tags: Float32Array,
  tint: TintKind = "soft",
  painter?: Painter
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(posArr, 3));
  // Footprint centre of the owning building, so a whole building can fade when it hides the player
  geo.setAttribute("aBldg", new THREE.BufferAttribute(tags, 2));
  geo.computeVertexNormals();

  const normAttr = geo.attributes.normal;
  const count = posArr.length / 3;
  const uvs = new Float32Array(count * 2);
  const colors = new Float32Array(count * 3);
  let lowY = 0; // lowest corner of the current triangle

  for (let i = 0; i < count; i++) {
    const x = posArr[i * 3];
    const y = posArr[i * 3 + 1];
    const z = posArr[i * 3 + 2];
    // Metre UVs laid on the face itself: u runs level along it, v up the slope (or up the wall),
    // so tile rows follow the eaves and courses are not squashed on rotated buildings.
    let nx = normAttr.getX(i);
    let ny = normAttr.getY(i);
    let nz = normAttr.getZ(i);
    if (isRoof && ny < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const h = Math.hypot(nx, nz);
    if (h < 0.05 || (!isRoof && Math.abs(ny) > 0.65)) {
      uvs[i * 2] = x;
      uvs[i * 2 + 1] = z;
    } else {
      const hx = nz / h;
      const hz = -nx / h;
      uvs[i * 2] = x * hx + z * hz;
      uvs[i * 2 + 1] = x * (ny * hz) + y * (nz * hx - nx * hz) + z * (-ny * hx);
    }

    if (painter && i % 3 === 0) lowY = Math.min(y, posArr[i * 3 + 4], posArr[i * 3 + 7]);
    const bx = tags[i * 2];
    const bz = tags[i * 2 + 1];
    let r = 1;
    let g = 1;
    let b = 1;
    const painted = bx > NO_BUILDING ? painter?.(bx, bz, ny, lowY) : null;
    if (painted) ({ r, g, b } = painted);
    else if (bx > NO_BUILDING && tint !== "none") {
      const pick = buildingHash(bx, bz, 11);
      if (tint === "soft") r = g = b = 0.93 + pick * 0.12;
      else {
        const list = tint === "modern" ? MODERN_WALL_TINTS : FLAT_ROOF_TINTS;
        ({ r, g, b } = list[Math.floor(pick * list.length)]);
      }
    }
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * Budgeted 60 FPS Streaming Chunk Manager for Focused City of Zug + Zugerberg (500m x 500m chunks):
 * - High-res 8m carved chunk terrain (63x63 quads -> zero railway/road clipping!)
 * - Fast MeshStandardMaterial + Sky IBL + Paired PBR Normal/Roughness maps (3x faster than clearcoat!)
 * - Low-poly Vertex-AO trees in seven crown shapes, chosen per species / habitat (foliage.ts)
 * - Strict cadastral grass mask (isGrassAt) for 3D grass tufts & wildflowers!
 */
export class ChunkManager {
  public readonly group = new THREE.Group();
  public activeChunkCount = 0;
  public onChunkGroundLoaded?: () => void;
  public readonly tlm = new TlmSpatialIndex(() => this.onChunkGroundLoaded?.());
  /** Heights of the bridges and of the buildings loaded so far */
  public readonly skyline: Skyline;

  private readonly manifest: WorldManifest;
  private readonly sampler: GlobalTerrainSampler;
  private readonly chunkMetaMap = new Map<string, ChunkMeta>();
  private readonly loaded = new Map<string, LoadedChunk>();
  private readonly loading = new Set<string>();
  private readonly texLoader = new THREE.TextureLoader();

  private readonly roofMats: THREE.MeshStandardMaterial[];
  private readonly wallMats: THREE.MeshStandardMaterial[];
  private readonly plinthMat: THREE.MeshStandardMaterial;


  private readonly openings = createOpeningGeometries();
  private readonly flowerBoxGeo = new THREE.BoxGeometry(1.14, 0.26, 0.32);
  private readonly flowerBloomGeo = new THREE.OctahedronGeometry(0.24, 0);

  private readonly treeLibrary: TreeLibrary;

  /** Window frames, shop fronts, door surrounds: colours come from vertex colours */
  private readonly joineryMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 });
  /** Shutters, awnings, door leaves: vertex shading times a per-instance colour */
  private readonly paintMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5 });
  private readonly trimMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide });
  private readonly classicGlassMat = new THREE.MeshStandardMaterial({
    color: "#4f80a8",
    roughness: 0.14,
    metalness: 0.3,
    emissive: "#ffe49e",
    emissiveIntensity: 0.16,
  });
  private readonly modernGlassMat = new THREE.MeshStandardMaterial({
    color: "#7ab4da",
    roughness: 0.1,
    metalness: 0.4,
    emissive: "#d8f0ff",
    emissiveIntensity: 0.14,
  });
  /** Window glass, shared with the hero windows (heroFacades.ts) so that they light up at night as well. */
  public readonly glass = { classic: this.classicGlassMat, modern: this.modernGlassMat };
  private readonly uNight = { value: 0 };
  private readonly planterMat = new THREE.MeshStandardMaterial({ color: "#b55a3b", roughness: 0.7 });
  private readonly flowerMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.44 });

  private lastPlayerChunkKey = "";
  private readonly maskCanvas: HTMLCanvasElement;
  private readonly maskCtx: CanvasRenderingContext2D;

  constructor(
    manifest: WorldManifest,
    sampler: GlobalTerrainSampler,
    uWindTime: { value: number }
  ) {
    this.manifest = manifest;
    this.sampler = sampler;
    this.skyline = new Skyline(manifest.meta.bounds);
    for (const { pts } of manifest.roadBridges ?? []) {
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay, az] = pts[i - 1];
        const [bx, by, bz] = pts[i];
        this.skyline.raise(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz), Math.max(ay, by));
      }
    }

    this.maskCanvas = document.createElement("canvas");
    this.maskCanvas.width = 64;
    this.maskCanvas.height = 64;
    this.maskCtx = this.maskCanvas.getContext("2d", { willReadFrequently: true })!;

    this.flowerBloomGeo.scale(2.1, 0.95, 1.0);

    for (const c of manifest.chunks) {
      this.chunkMetaMap.set(`${c.cx}_${c.cz}`, c);
    }

    const pbrStone = createPBRFlagstones();

    // Fast MeshStandardMaterial + Sky IBL. Vertex colours carry the per-building variation.
    const mkTileRoof = (base: string, dark: string) => {
      const t = createScallopRoofTextures(base, dark);
      return new THREE.MeshStandardMaterial({
        map: t.map,
        normalMap: t.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughness: 0.62,
        metalness: 0.03,
        side: THREE.DoubleSide,
        vertexColors: true,
      });
    };
    const mkSurface = (map: THREE.Texture, color = "#ffffff", roughness = 0.86) =>
      new THREE.MeshStandardMaterial({ map, color, roughness, side: THREE.DoubleSide, vertexColors: true });

    const metalRoof = mkSurface(createMetalRoofTexture(), "#ffffff", 0.4);
    metalRoof.metalness = 0.3;
    this.roofMats = [
      mkTileRoof("#d0603f", "#7e2f1d"),
      mkTileRoof("#b64c36", "#6d2418"),
      mkTileRoof("#6c727e", "#393e48"),
      mkSurface(createFlatRoofTexture(), "#dedbd3", 0.85),
      mkSurface(createGreenRoofTexture(), "#ffffff", 0.8),
      metalRoof,
    ];

    const plaster = createSoftPlasterTexture();
    const ashlar = createAshlarTexture();

    // 8-Slot Era & Biome Wall Palette driven by official Swiss BFS GWR building register!
    this.wallMats = [
      mkSurface(plaster, "#fae6b8"), // 0: Historic Zug Sunny Ochre-Cream Plaster (pre-1919 / classic)
      mkSurface(plaster, "#f5be93"), // 1: Historic Altstadt Warm Apricot-Terracotta Plaster
      mkSurface(plaster, "#efa8a0"), // 2: Historic Altstadt Soft Rose-Coral Plaster
      mkSurface(createSoftBrickTexture()), // 3: Heritage Swiss Clay Brick & Industrial Masonry
      mkSurface(ashlar, "#e6decd"), // 4: Sacral / Civic Natural Swiss Limestone Ashlar
      mkSurface(createPlankTexture()), // 5: Schönegg & Zugerberg Swiss Alpine Cedar Timber Chalet!
      mkSurface(plaster, "#cce3be"), // 6: Classic Swiss Garden Mint-Sage Villa Plaster
      mkSurface(plaster, "#eef1f6", 0.74), // 7: Contemporary render facade, tinted per building
    ];

    this.roofMats.forEach((m, idx) => injectDioramaToyPolish(m, idx <= 2 ? 0.08 : 0.05));
    this.wallMats.forEach((m) => injectDioramaToyPolish(m, 0.045));

    this.plinthMat = mkSurface(ashlar, "#bcb3a4", 0.82);

    const glassTex = createWindowGlassTexture();
    for (const m of [this.classicGlassMat, this.modernGlassMat]) {
      m.map = glassTex;
      m.emissiveMap = glassTex;
      injectLitWindows(m, this.uNight);
    }

    this.treeLibrary = createTreeLibrary(uWindTime);

    // A building between camera and player fades as a whole
    // (every material of it, or its windows and doors would stay behind as floating bits).
    for (const m of [
      ...this.roofMats,
      ...this.wallMats,
      this.plinthMat,
      this.joineryMat,
      this.paintMat,
      this.trimMat,
      this.classicGlassMat,
      this.modernGlassMat,
      this.planterMat,
      this.flowerMat,
    ]) {
      applyOcclusionCutout(m, "building");
    }
  }

  /** Simple crowns where a tree is a few pixels high: in distant chunks, or everywhere when zoomed out. */
  private setTreeDetail(crowns: ChunkCrown[], dist: number) {
    const far = dist > FAR_TREES || hudLive.camDistance > FAR_TREES_ZOOM;
    for (const c of crowns) c.mesh.geometry = far ? c.far : c.near;
  }

  public update(px: number, pz: number) {
    const cs = this.manifest.meta.chunkSize;
    const pcx = Math.floor(px / cs);
    const pcz = Math.floor(pz / cs);
    const pKey = `${pcx}_${pcz}`;

    for (const ch of this.loaded.values()) {
      const centerX = (ch.cx + 0.5) * cs;
      const centerZ = (ch.cz + 0.5) * cs;
      const dist = Math.hypot(centerX - px, centerZ - pz);
      // Only show micro windows/shutters/doors and cast directional shadows near the player (580 / 450 m; less on a phone)
      ch.detailGroup.visible = dist < BUDGET.details;
      const castShad = dist < BUDGET.shadows;
      for (const sc of ch.shadowCasters) sc.castShadow = castShad;
      this.setTreeDetail(ch.crowns, dist);
    }

    if (pKey === this.lastPlayerChunkKey && this.loaded.size > 0) return;
    this.lastPlayerChunkKey = pKey;

    // Tight budgeted streaming radius for 500m chunks (~12-15 active chunks -> crisp >1km visibility & fast FPS!)
    const LOAD_RADIUS = BUDGET.load;
    const EVICT_RADIUS = BUDGET.evict;

    for (const [key, ch] of this.loaded.entries()) {
      const centerX = (ch.cx + 0.5) * cs;
      const centerZ = (ch.cz + 0.5) * cs;
      if (Math.hypot(centerX - px, centerZ - pz) > EVICT_RADIUS) {
        this.group.remove(ch.root);
        for (const d of ch.disposables) d.dispose();
        this.loaded.delete(key);
      }
    }

    const toLoad: { meta: ChunkMeta; dist: number }[] = [];
    for (const meta of this.chunkMetaMap.values()) {
      const key = `${meta.cx}_${meta.cz}`;
      if (this.loaded.has(key) || this.loading.has(key)) continue;
      const centerX = (meta.cx + 0.5) * cs;
      const centerZ = (meta.cz + 0.5) * cs;
      const dist = Math.hypot(centerX - px, centerZ - pz);
      if (dist <= LOAD_RADIUS) {
        toLoad.push({ meta, dist });
      }
    }
    toLoad.sort((a, b) => a.dist - b.dist);

    for (const item of toLoad) {
      this.loadChunk(item.meta, px, pz);
    }

    this.activeChunkCount = this.loaded.size;
  }

  /**
   * Splits the quads the sampler marks as fine (around road underpass portals) into 2 x 2 half quads,
   * with the same diagonal as PlaneGeometry. Returns null when the chunk has none.
   */
  private refineTerrainQuads(
    plane: THREE.BufferGeometry,
    meta: ChunkMeta,
    cs: number,
    segs: number
  ): THREE.BufferGeometry | null {
    if (!this.sampler.hasFineQuads) return null;
    const gx0 = meta.cx * segs;
    const gz0 = meta.cz * segs;
    const fine: boolean[] = new Array(segs * segs);
    let any = false;
    for (let iz = 0; iz < segs; iz++) {
      for (let ix = 0; ix < segs; ix++) {
        const f = this.sampler.isFineQuad(gx0 + ix, gz0 + iz);
        fine[iz * segs + ix] = f;
        any = any || f;
      }
    }
    if (!any) return null;

    const n1 = segs + 1;
    const half = cs / segs / 2;
    const span = 2 * segs + 1;
    const positions = Array.from(plane.attributes.position.array as Float32Array);
    const uvs = Array.from(plane.attributes.uv.array as Float32Array);
    const extra = new Map<number, number>();
    // Vertex on the half-quad lattice of this chunk (hx, hz in 0..2*segs)
    const vert = (hx: number, hz: number): number => {
      if ((hx & 1) === 0 && (hz & 1) === 0) return (hx >> 1) + n1 * (hz >> 1);
      const key = hx + hz * span;
      let id = extra.get(key);
      if (id === undefined) {
        id = positions.length / 3;
        positions.push(-cs * 0.5 + hx * half, this.sampler.meshVertexHeight(2 * gx0 + hx, 2 * gz0 + hz, cs), -cs * 0.5 + hz * half);
        uvs.push(hx / (2 * segs), 1 - hz / (2 * segs));
        extra.set(key, id);
      }
      return id;
    };
    const index: number[] = [];
    const quad = (hx: number, hz: number, step: number) => {
      const a = vert(hx, hz);
      const b = vert(hx, hz + step);
      const c = vert(hx + step, hz + step);
      const d = vert(hx + step, hz);
      index.push(a, b, d, b, c, d);
    };
    for (let iz = 0; iz < segs; iz++) {
      for (let ix = 0; ix < segs; ix++) {
        if (!fine[iz * segs + ix]) {
          quad(ix * 2, iz * 2, 2);
          continue;
        }
        for (let sz = 0; sz < 2; sz++) for (let sx = 0; sx < 2; sx++) quad(ix * 2 + sx, iz * 2 + sz, 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(index);
    return geo;
  }

  private buildChunkTerrain(
    meta: ChunkMeta,
    disposables: (THREE.BufferGeometry | THREE.Texture | THREE.Material)[],
    onGrassMaskReady: (mask: Uint8Array) => void
  ): THREE.Mesh | null {
    if (!meta.hasGround) return null;
    const cs = this.manifest.meta.chunkSize;
    // Crisp 8m terrain quads (62x62 per 500m chunk) -> faithfully reproduces carved railway beds!
    const segs = TERRAIN_CHUNK_SEGS;
    let geo: THREE.BufferGeometry = new THREE.PlaneGeometry(cs, cs, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const x0 = meta.cx * cs;
    const z0 = meta.cz * cs;
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const wx = x0 + cs * 0.5 + pos.getX(i);
      const wz = z0 + cs * 0.5 + pos.getZ(i);
      pos.setY(i, this.sampler.isLakeAt(wx, wz) ? -1.8 : this.sampler.sample(wx, wz));
    }
    const refined = this.refineTerrainQuads(geo, meta, cs, segs);
    if (refined) {
      geo.dispose();
      geo = refined;
    }
    geo.computeVertexNormals();
    disposables.push(geo);

    const cadTex = this.texLoader.load(dataUrl(`chunks/t_${meta.cx}_${meta.cz}.png`), (tex) => {
      // Extract 64x64 grass channel mask once for strict 3D grass placement!
      const img = tex.image as HTMLImageElement;
      if (img) {
        // "copy": the splat's alpha is data (field codes), nothing of the last chunk may shine through
        const ctx = this.maskCtx;
        ctx.globalCompositeOperation = "copy";
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(img, 0, 0, 64, 64);
        const rgba = ctx.getImageData(0, 0, 64, 64).data;
        ctx.imageSmoothingEnabled = false; // codes must not be blended
        ctx.drawImage(img, 0, 0, 64, 64);
        const codes = ctx.getImageData(0, 0, 64, 64).data;
        const mask = new Uint8Array(64 * 64);
        for (let i = 0; i < 64 * 64; i++) {
          // Green channel (grass) dominates over Road(R) & Paved(B)
          mask[i] = rgba[i * 4 + 1] > 145 ? 256 - codes[i * 4 + 3] : 0;
        }
        onGrassMaskReady(mask);
        this.onChunkGroundLoaded?.();
      }
    });
    cadTex.colorSpace = THREE.NoColorSpace;
    cadTex.minFilter = THREE.LinearFilter;
    cadTex.magFilter = THREE.LinearFilter;
    cadTex.wrapS = THREE.ClampToEdgeWrapping;
    cadTex.wrapT = THREE.ClampToEdgeWrapping;
    disposables.push(cadTex);

    const mat = new THREE.MeshStandardMaterial({
      color: "#ffffff",
      roughness: 0.74,
      metalness: 0.02,
    });
    disposables.push(mat);

    const detail = loadGroundDetail(this.texLoader, meta.cx, meta.cz);
    disposables.push(detail);
    applyGroundMaterial(mat, cadTex, detail);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x0 + cs * 0.5, 0, z0 + cs * 0.5);
    mesh.receiveShadow = true;
    return mesh;
  }

  private async loadChunk(meta: ChunkMeta, px: number, pz: number) {
    const key = `${meta.cx}_${meta.cz}`;
    this.loading.add(key);

    try {
      const resp = await fetch(dataUrl(`chunks/b_${key}.bin`));
      if (!resp.ok) {
        this.loading.delete(key);
        return;
      }
      const buf = await resp.arrayBuffer();
      const header = new Uint32Array(buf, 0, 21);
      const body = new Float32Array(buf, 21 * 4);

      const root = new THREE.Group();
      const detailGroup = new THREE.Group();
      const disposables: (THREE.BufferGeometry | THREE.Texture | THREE.Material)[] = [];

      const shadowCasters: THREE.Object3D[] = [];
      const chunkObj: LoadedChunk = {
        key,
        cx: meta.cx,
        cz: meta.cz,
        root,
        detailGroup,
        shadowCasters,
        colliders: new Float32Array(0),
        colliderEdges: new Float32Array(0),
        footprints: null,
        treeColliders: new Float32Array(0),
        crowns: [],
        grassMask: null,
        disposables,
      };

      const terrainMesh = this.buildChunkTerrain(meta, disposables, (mask) => {
        chunkObj.grassMask = mask;
      });
      if (terrainMesh) {
        terrainMesh.name = "terrain";
        root.add(terrainMesh);
      }

      // Colliders sit at the end of the file, but tagging the geometry needs the footprints first
      const cs = this.manifest.meta.chunkSize;
      let colPtr = header[15] * 5 + header[16] * 4 + header[17] * 5;
      for (let i = 0; i < 15; i++) colPtr += header[i];
      const colCount = header[18];
      chunkObj.colliders = new Float32Array(body.subarray(colPtr, colPtr + colCount * 6));
      // Exact footprint outlines (x1, z1, x2, z2 per edge) referenced by each collider record
      const edgePtr = colPtr + colCount * 6;
      chunkObj.colliderEdges = new Float32Array(body.subarray(edgePtr, edgePtr + header[20]));
      const footprints = new FootprintIndex(chunkObj.colliders, chunkObj.colliderEdges, meta.cx * cs, meta.cz * cs, cs);
      chunkObj.footprints = footprints;

      /** Per-instance copy of a shared detail geometry, tagged with each instance's building */
      const taggedInstanceGeo = (src: THREE.BufferGeometry, bldg: number[]) => {
        const g = src.clone();
        g.setAttribute("aBldg", new THREE.InstancedBufferAttribute(new Float32Array(bldg), 2));
        disposables.push(g);
        return g;
      };
      const pushBldg = (list: number[], rec: number) => {
        if (rec >= 0) list.push(footprints.centreX(rec), footprints.centreZ(rec));
        else list.push(NO_BUILDING, NO_BUILDING);
      };

      let ptr = 0;
      const looks = HeroLooks.forChunk(this.manifest.heroes, footprints);
      /** The next `count` geometry buckets of the file, heroes sorted into their real materials */
      const buckets = (count: number, first: number, kind: "wall" | "roof"): TaggedSlice[] => {
        const out: Float32Array[] = [];
        for (let i = 0; i < count; i++) {
          out.push(body.subarray(ptr, ptr + header[first + i]));
          ptr += header[first + i];
        }
        const tags = (kind === "roof" ? tagRoofs : tagWalls)(out, footprints);
        const slices = out.map((pos, i) => ({ pos, tags: tags[i] }));
        return looks ? looks.rebucket(slices, kind) : slices;
      };

      // 6 PBR Roof buckets
      const roofSlices: RoofSlice[] = [];
      const roofs = buckets(6, 0, "roof");
      for (let i = 0; i < 6; i++) {
        const { pos: slice, tags } = roofs[i];
        if (slice.length >= 9) {
          const geo = buildTriMeshGeometry(slice, true, tags, i === 3 ? "flatRoof" : "soft", looks?.painter("roof", i));
          disposables.push(geo);
          roofSlices.push({ bucket: i, pos: slice, tags });
          const mesh = new THREE.Mesh(geo, this.roofMats[i]);
          mesh.name = `roof:${i}`;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          shadowCasters.push(mesh);
          root.add(mesh);
        }
      }

      // 8 PBR Architectural Wall buckets
      const walls = buckets(8, 6, "wall");
      for (let i = 0; i < 8; i++) {
        const { pos: slice, tags } = walls[i];
        if (slice.length >= 9) {
          const geo = buildTriMeshGeometry(slice, false, tags, i === 7 ? "modern" : "soft", looks?.painter("wall", i));
          disposables.push(geo);
          const mesh = new THREE.Mesh(geo, this.wallMats[i]);
          mesh.name = `wall:${i}`;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          shadowCasters.push(mesh);
          root.add(mesh);
        }
      }

      const col = chunkObj.colliders;
      footprints.tops.forEach((top, r) => {
        const [x, z, halfX, halfZ] = col.subarray(r * 6, r * 6 + 4);
        this.skyline.raise(x - halfX, z - halfZ, x + halfX, z + halfZ, top);
      });

      // Stone foundation skirts
      const plinthLen = header[14];
      if (plinthLen >= 9) {
        const slice = body.subarray(ptr, ptr + plinthLen);
        const geo = buildTriMeshGeometry(slice, false, footprints.tagTriangles(slice), "none");
        disposables.push(geo);
        const mesh = new THREE.Mesh(geo, this.plinthMat);
        mesh.name = "plinth";
        mesh.receiveShadow = true;
        root.add(mesh);
      }
      ptr += plinthLen;

      // Parapets, eave boards, chimneys and roof boxes, derived from the roof faces
      const trimGeo = buildRoofTrim(
        roofSlices,
        walls.map((w) => w.pos),
        looks ? (x, z) => looks.of(x, z) : undefined,
        (x, z) => footprints.find(x, z) >= 0
      );
      if (trimGeo) {
        disposables.push(trimGeo);
        const trim = new THREE.Mesh(trimGeo, this.trimMat);
        trim.name = "roof:trim";
        trim.receiveShadow = true;
        shadowCasters.push(trim);
        root.add(trim); // part of the silhouette: must not vanish with the window details
      }

      /** Instances sharing one set of transforms: one InstancedMesh per (geometry, material) part */
      const addInstances = (
        parts: [THREE.BufferGeometry, THREE.Material][],
        matrices: THREE.Matrix4[],
        bldg: number[],
        name: string,
        colors?: THREE.Color[]
      ) => {
        if (matrices.length === 0) return;
        for (const [geo, mat] of parts) {
          const inst = new THREE.InstancedMesh(taggedInstanceGeo(geo, bldg), mat, matrices.length);
          matrices.forEach((m, i) => {
            inst.setMatrixAt(i, m);
            if (colors) inst.setColorAt(i, colors[i]);
          });
          inst.name = name;
          detailGroup.add(inst);
        }
      };
      const newSet = () => ({ m: [] as THREE.Matrix4[], b: [] as number[], c: [] as THREE.Color[] });
      type InstanceSet = ReturnType<typeof newSet>;
      const dummy = new THREE.Object3D();
      /** Adds an instance at a window-local offset (sideways, up, outwards) from its record */
      const place = (set: InstanceSet, x: number, y: number, z: number, yaw: number, rec: number, side = 0, up = 0, out = 0, color?: THREE.Color, stretch = 1) => {
        const cos = Math.cos(yaw);
        const sin = Math.sin(yaw);
        dummy.position.set(x + cos * side + sin * out, y + up, z - sin * side + cos * out);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(stretch, 1, 1);
        dummy.updateMatrix();
        set.m.push(dummy.matrix.clone());
        pushBldg(set.b, rec);
        if (color) set.c.push(color);
      };
      /** One colour per building, so a house's shutters match each other */
      const colourOf = (list: THREE.Color[], rec: number, salt: number) =>
        list[rec >= 0 ? Math.floor(buildingHash(footprints.centreX(rec), footprints.centreZ(rec), salt) * list.length) : 0];

      const wallFinder = new WallFinder(walls, footprints);

      // Windows & shop fronts (in detailGroup). Style: 0 historic, 1 classic, 2 modern, 3 shop, 4 entrance,
      // 10 + w glazed row of w metres, 1000 + w the same for flats (tall_windows.py)
      const winCount = header[15];
      const winSlice = body.subarray(ptr, ptr + winCount * 5);
      ptr += winCount * 5;

      if (winCount > 0) {
        const classic = newSet();
        const modern = newSet();
        const bays = newSet();
        const shutters = newSet();
        const shops = newSet();
        const awnings = newSet();
        const entrances = newSet();
        const planters = newSet();
        const blooms = newSet();

        for (let i = 0; i < winCount; i++) {
          const wx = winSlice[i * 5];
          const wy = winSlice[i * 5 + 1];
          const wz = winSlice[i * 5 + 2];
          const yaw = winSlice[i * 5 + 3];
          const styleId = Math.round(winSlice[i * 5 + 4]);
          if (this.underWater(wx, wy - (styleId === 4 ? 1.26 : 0.75), wz, yaw)) continue;
          const rec = wallFinder.houseOf(wx, wy, wz, yaw);
          const look = rec >= 0 ? looks?.of(footprints.centreX(rec), footprints.centreZ(rec)) : undefined;
          if (look?.windows === false && (styleId !== 4 || look.doors === false)) continue;

          if (styleId >= 10) {
            const flats = styleId >= 1000;
            const width = winSlice[i * 5 + 4] - (flats ? 1000 : 10);
            // Offices are glazed from end to end, flats have a piece of wall between their windows
            const n = Math.max(1, Math.round(width / (flats ? 4.8 : BAY_WIDTH)));
            const pitch = width / n;
            for (let k = 0; k < n; k++) place(bays, wx, wy, wz, yaw, rec, (k - (n - 1) / 2) * pitch, 0, 0, undefined, (pitch - (flats ? Math.min(1.3, 0.3 * pitch) : 0)) / BAY_WIDTH);
          } else if (styleId === 2) {
            place(modern, wx, wy, wz, yaw, rec);
          } else if (styleId === 3) {
            place(shops, wx, wy, wz, yaw, rec);
            place(awnings, wx, wy, wz, yaw, rec, 0, 0, 0, colourOf(AWNING_COLOURS, rec, 5));
          } else if (styleId === 4) {
            place(entrances, wx, wy, wz, yaw, rec);
          } else {
            place(classic, wx, wy, wz, yaw, rec);
            const hasShutters = styleId === 0 || (rec >= 0 && buildingHash(footprints.centreX(rec), footprints.centreZ(rec), 6) < 0.45);
            if (look?.shutters !== undefined ? look.shutters : hasShutters) {
              const colour = look?.shutters ? new THREE.Color(look.shutters) : colourOf(SHUTTER_COLOURS, rec, 7);
              for (const side of [-0.8, 0.8]) place(shutters, wx, wy, wz, yaw, rec, side, 0, 0, colour);
            }
            if (styleId === 0 && i % 2 === 0) {
              place(planters, wx, wy, wz, yaw, rec, 0, -0.87, 0.04);
              place(blooms, wx, wy, wz, yaw, rec, 0, -0.67, 0.06, FLOWER_COLOURS[i % FLOWER_COLOURS.length]);
            }
          }
        }

        const o = this.openings;
        addInstances([[o.classicFrame, this.joineryMat], [o.classicGlass, this.classicGlassMat]], classic.m, classic.b, "window");
        addInstances([[o.modernFrame, this.joineryMat], [o.modernGlass, this.modernGlassMat]], modern.m, modern.b, "window");
        addInstances([[o.bayFrame, this.joineryMat], [o.bayGlass, this.modernGlassMat]], bays.m, bays.b, "window-row");
        addInstances([[o.shopFrame, this.joineryMat], [o.shopGlass, this.classicGlassMat]], shops.m, shops.b, "window-shop");
        addInstances([[o.awning, this.paintMat]], awnings.m, awnings.b, "window-awning", awnings.c);
        addInstances([[o.entranceFrame, this.joineryMat], [o.entranceGlass, this.modernGlassMat]], entrances.m, entrances.b, "door-entrance");
        addInstances([[o.shutter, this.paintMat]], shutters.m, shutters.b, "window-shutter", shutters.c);
        addInstances([[this.flowerBoxGeo, this.planterMat]], planters.m, planters.b, "window-flowers");
        addInstances([[this.flowerBloomGeo, this.flowerMat]], blooms.m, blooms.b, "window-flowers", blooms.c);
      }

      // Doors
      const doorCount = header[16];
      const doorSlice = body.subarray(ptr, ptr + doorCount * 4);
      ptr += doorCount * 4;
      if (doorCount > 0) {
        const surrounds = newSet();
        const leaves = newSet();
        for (let i = 0; i < doorCount; i++) {
          const [x, y, z, yaw] = doorSlice.subarray(i * 4, i * 4 + 4);
          if (this.underWater(x, y - 1.15, z, yaw)) continue;
          const rec = wallFinder.houseOf(x, y, z, yaw);
          if (rec >= 0 && looks?.of(footprints.centreX(rec), footprints.centreZ(rec))?.doors === false) continue;
          place(surrounds, x, y, z, yaw, rec);
          place(leaves, x, y, z, yaw, rec, 0, 0, 0, colourOf(DOOR_COLOURS, rec, 9));
        }
        addInstances([[this.openings.doorSurround, this.joineryMat]], surrounds.m, surrounds.b, "door");
        addInstances([[this.openings.doorLeaf, this.paintMat]], leaves.m, leaves.b, "door", leaves.c);
      }

      const treeCount = header[17];
      const treeSlice = body.subarray(ptr, ptr + treeCount * 5);
      ptr += treeCount * 5;
      const trees = buildChunkTrees(treeSlice, this.sampler, this.treeLibrary);
      chunkObj.treeColliders = trees.colliders;
      chunkObj.crowns = trees.crowns;
      if (trees.trunks) root.add(trees.trunks);
      for (const crown of trees.crowns) {
        shadowCasters.push(crown.mesh);
        root.add(crown.mesh);
      }

      const dist = Math.hypot((meta.cx + 0.5) * cs - px, (meta.cz + 0.5) * cs - pz);
      detailGroup.visible = dist < 580;
      const castShad = dist < 450;
      for (const sc of shadowCasters) sc.castShadow = castShad;
      this.setTreeDetail(chunkObj.crowns, dist);
      detailGroup.children.forEach((child) => {
        if (child instanceof THREE.InstancedMesh) child.computeBoundingSphere();
      });
      root.add(detailGroup);
      releaseAfterUpload(root);
      this.group.add(root);

      this.loaded.set(key, chunkObj);
      this.activeChunkCount = this.loaded.size;
    } finally {
      this.loading.delete(key);
    }
  }

  /** Does an opening with its lower edge at `foot` start under the lake? (The pipeline takes the lake bed for ground there.) */
  private underWater(x: number, foot: number, z: number, yaw: number): boolean {
    return foot < 0 && this.sampler.standOnDrawn(x + Math.sin(yaw) * 0.5, z + Math.cos(yaw) * 0.5, 0.24) === 0.24;
  }

  /** Smoothly lights up all 3,308 building interiors for Golden Hour (0.45) & Cozy Alpine Dusk (1.0) in O(1)! */
  /** Is the chunk around this point loaded, i.e. are the buildings there drawn? */
  public isLoadedAt(x: number, z: number): boolean {
    const cs = this.manifest.meta.chunkSize;
    return this.loaded.has(`${Math.floor(x / cs)}_${Math.floor(z / cs)}`);
  }

  public setNightFactor(f: number) {
    this.uNight.value = f;
    this.classicGlassMat.color.set("#4f80a8").lerp(new THREE.Color("#ffd87a"), f);
    this.classicGlassMat.emissive.set("#ffe49e").lerp(new THREE.Color("#ffb536"), f);
    this.classicGlassMat.emissiveIntensity = 0.16 + f * 2.25;

    this.modernGlassMat.color.set("#7ab4da").lerp(new THREE.Color("#ffe49e"), f);
    this.modernGlassMat.emissive.set("#d8f0ff").lerp(new THREE.Color("#ffc65c"), f);
    this.modernGlassMat.emissiveIntensity = 0.14 + f * 1.75;
  }

  /**
   * Buildings that hide the point (tx, ty, tz) from the eye at (ex, ey, ez): appends their footprint
   * centres as (x, z) pairs to `out` (a building crossed by several sight lines may appear twice).
   * Only the last `reach` metres before the target are searched.
   */
  public collectOccluders(
    ex: number,
    ey: number,
    ez: number,
    tx: number,
    ty: number,
    tz: number,
    out: number[],
    reach = 260
  ) {
    const len = Math.hypot(tx - ex, ty - ey, tz - ez);
    if (len < 1e-3) return;
    if (len > reach) {
      const k = reach / len;
      ex = tx + (ex - tx) * k;
      ey = ty + (ey - ty) * k;
      ez = tz + (ez - tz) * k;
    }
    const cs = this.manifest.meta.chunkSize;
    // Footprints overhanging a chunk border are tagged in the neighbour: look one margin further
    const margin = 60;
    const cx0 = Math.floor((Math.min(ex, tx) - margin) / cs);
    const cx1 = Math.floor((Math.max(ex, tx) + margin) / cs);
    const cz0 = Math.floor((Math.min(ez, tz) - margin) / cs);
    const cz1 = Math.floor((Math.max(ez, tz) + margin) / cs);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        this.loaded.get(`${cx}_${cz}`)?.footprints?.collectOccluders(ex, ey, ez, tx, ty, tz, out);
      }
    }
  }

  /** Footprint centre of the building at (x, z), eaves included, or null. */
  public buildingAt(x: number, z: number): { x: number; z: number } | null {
    const cs = this.manifest.meta.chunkSize;
    const fp = this.loaded.get(`${Math.floor(x / cs)}_${Math.floor(z / cs)}`)?.footprints;
    if (!fp) return null;
    const r = fp.find(x, z);
    return r >= 0 ? { x: fp.centreX(r), z: fp.centreZ(r) } : null;
  }

  /**
   * Strict O(1) cadastral + TLM grass check: the field code of the grass at (x, z) (kinds in bake_fields.py,
   * 0 = plain grass), or -1 where no grass may sprout (roads, paving, courts, pools, chunks not loaded).
   */
  public grassFieldAt(x: number, z: number): number {
    const cs = this.manifest.meta.chunkSize;
    const cx = Math.floor(x / cs);
    const cz = Math.floor(z / cs);
    const ch = this.loaded.get(`${cx}_${cz}`);
    if (!ch || !ch.grassMask) return -1;
    const u = Math.max(0, Math.min(63, Math.floor(((x - cx * cs) / cs) * 64)));
    const v = Math.max(0, Math.min(63, Math.floor(((z - cz * cs) / cs) * 64)));
    const m = ch.grassMask[v * 64 + u];
    return m === 0 || this.tlm.blocksGrass(x, z) ? -1 : m - 1;
  }

  public isGrassAt(x: number, z: number): boolean {
    return this.grassFieldAt(x, z) >= 0;
  }

  /**
   * Exact building collision: is a circle of `radius` at (x, z) touching a real building footprint?
   * Footprints are the surveyed roof outlines (exterior + courtyard holes), so rotated and L-shaped
   * houses block exactly where they are drawn. Each footprint is stored in every chunk it touches,
   * so looking up only the chunk under (x, z) is complete.
   */
  public hitsBuilding(x: number, z: number, radius = 0): boolean {
    return this.testBuilding(x, z, radius, null, false);
  }

  /**
   * Everything solid for a walker: buildings, surveyed low walls, tree trunks, and solid TLM props/pools.
   * `airborne` = the player is mid-hop high enough to clear low walls (buildings, trunks, cars & pools still block).
   */
  public hitsSolid(x: number, z: number, radius: number, airborne = false): boolean {
    return (
      this.testBuilding(x, z, radius, null, airborne) ||
      this.testTrees(x, z, radius, null) ||
      this.tlm.testSolid(x, z, radius, null, airborne)
    );
  }

  /** Like hitsSolid, but also writes the nearest free position next to the obstacle into `out`. */
  public pushOutOfSolid(
    x: number,
    z: number,
    radius: number,
    airborne: boolean,
    out: { x: number; z: number }
  ): boolean {
    return (
      this.testBuilding(x, z, radius, out, airborne) ||
      this.testTrees(x, z, radius, out) ||
      this.tlm.testSolid(x, z, radius, out, airborne)
    );
  }

  /** Tree trunks are circles (x, z, r) kept per chunk; trunks near a chunk border are found via the neighbour. */
  private testTrees(x: number, z: number, radius: number, out: { x: number; z: number } | null): boolean {
    const cs = this.manifest.meta.chunkSize;
    const reach = radius + ChunkManager.MAX_TRUNK_RADIUS;
    const cx0 = Math.floor((x - reach) / cs);
    const cx1 = Math.floor((x + reach) / cs);
    const cz0 = Math.floor((z - reach) / cs);
    const cz1 = Math.floor((z + reach) / cs);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const ch = this.loaded.get(`${cx}_${cz}`);
        if (!ch) continue;
        const t = ch.treeColliders;
        for (let i = 0; i < t.length; i += 3) {
          const dx = x - t[i];
          const dz = z - t[i + 1];
          const rr = t[i + 2] + radius;
          if (dx > rr || dx < -rr || dz > rr || dz < -rr) continue;
          const d2 = dx * dx + dz * dz;
          if (d2 >= rr * rr) continue;
          if (out) {
            const d = Math.sqrt(d2);
            const k = d > 1e-5 ? (rr + 0.01) / d : 0;
            out.x = d > 1e-5 ? t[i] + dx * k : t[i] + rr + 0.01;
            out.z = t[i + 1] + dz * k;
          }
          return true;
        }
      }
    }
    return false;
  }

  private static readonly MAX_TRUNK_RADIUS = 0.85;

  /**
   * Like hitsBuilding, but also writes the nearest free position just outside the footprint
   * into `out`, so the player can slide along walls at any angle. Returns false if nothing is hit.
   */
  public pushOutOfBuilding(x: number, z: number, radius: number, out: { x: number; z: number }): boolean {
    return this.testBuilding(x, z, radius, out, false);
  }

  private testBuilding(
    x: number,
    z: number,
    radius: number,
    out: { x: number; z: number } | null,
    skipLowWalls: boolean
  ): boolean {
    const cs = this.manifest.meta.chunkSize;
    const cx = Math.floor(x / cs);
    const cz = Math.floor(z / cs);
    const ch = this.loaded.get(`${cx}_${cz}`);
    if (!ch) return false;
    const arr = ch.colliders;
    const edges = ch.colliderEdges;
    const r2 = radius * radius;
    for (let i = 0; i < arr.length; i += 6) {
      if (Math.abs(x - arr[i]) >= arr[i + 2] + radius || Math.abs(z - arr[i + 1]) >= arr[i + 3] + radius) continue;
      // Negative edge count marks a surveyed low wall (hoppable); positive is a building
      const rawCount = arr[i + 5];
      if (rawCount < 0 && skipLowWalls) continue;
      const count = Math.abs(rawCount);
      const start = arr[i + 4] * 4;
      const end = start + count * 4;
      if (count === 0 || end > edges.length) {
        // Legacy chunk file without footprint outlines: the box itself is the collider
        if (out) {
          const dx = x - arr[i];
          const dz = z - arr[i + 1];
          const penX = arr[i + 2] + radius - Math.abs(dx);
          const penZ = arr[i + 3] + radius - Math.abs(dz);
          out.x = x;
          out.z = z;
          if (penX < penZ) out.x += (dx < 0 ? -1 : 1) * (penX + 0.01);
          else out.z += (dz < 0 ? -1 : 1) * (penZ + 0.01);
        }
        return true;
      }

      let inside = false;
      let bestD2 = Infinity;
      let bestX = x;
      let bestZ = z;
      for (let e = start; e < end; e += 4) {
        const x1 = edges[e];
        const z1 = edges[e + 1];
        const x2 = edges[e + 2];
        const z2 = edges[e + 3];
        // Even-odd crossing test (holes included, so open courtyards stay walkable)
        if (z1 > z !== z2 > z && x < ((x2 - x1) * (z - z1)) / (z2 - z1) + x1) inside = !inside;
        // Closest point on this edge
        const ex = x2 - x1;
        const ez = z2 - z1;
        const l2 = ex * ex + ez * ez;
        let t = l2 > 1e-9 ? ((x - x1) * ex + (z - z1) * ez) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = x1 + ex * t;
        const qz = z1 + ez * t;
        const d2 = (x - qx) * (x - qx) + (z - qz) * (z - qz);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestX = qx;
          bestZ = qz;
        }
      }
      if (!inside && bestD2 >= r2) continue;

      if (out) {
        const d = Math.sqrt(bestD2);
        const target = radius + 0.01;
        if (d < 1e-5) {
          out.x = x;
          out.z = z;
        } else if (inside) {
          // Centre is inside the wall line: go through the nearest wall point and `target` beyond it
          const k = (d + target) / d;
          out.x = x + (bestX - x) * k;
          out.z = z + (bestZ - z) * k;
        } else {
          // Centre is outside but closer than the radius: back away from the nearest wall point
          const k = target / d;
          out.x = bestX + (x - bestX) * k;
          out.z = bestZ + (z - bestZ) * k;
        }
      }
      return true;
    }
    return false;
  }
}
