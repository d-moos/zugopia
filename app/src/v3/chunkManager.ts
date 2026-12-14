import * as THREE from "three";
import { ChunkMeta, GlobalTerrainSampler, TERRAIN_CHUNK_SEGS, WorldManifest } from "./types";
import {
  createAsphaltTexture,
  createCliffTexture,
  createFlatRoofTexture,
  createGrassTexture,
  createGreenRoofTexture,
  createMetalRoofTexture,
} from "../textures";
import {
  createPBRBricks,
  createPBRCobblestones,
  createPBRFlagstones,
  createPBRModernPanels,
  createPBRPlaster,
  createPBRRoofTiles,
  createPBRTimberChalet,
} from "../pbrTextures";
import {
  createSculptedBroadleafGeometry,
  createSculptedConiferGeometry,
  createSculptedTrunkGeometry,
  injectWindSway,
} from "./foliage";
import { FootprintIndex } from "./footprintIndex";
import { applyOcclusionCutout, NO_BUILDING } from "./occlusionCutout";
import { TlmSpatialIndex } from "./tlmSpatial";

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
  grassMask: Uint8Array | null; // 64x64 cadastral grass mask for strict 3D grass placement!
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
}

function buildTriMeshGeometry(posArr: Float32Array, isRoof: boolean, footprints: FootprintIndex): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(posArr, 3));
  // Footprint centre of the owning building, so a whole building can fade when it hides the player
  geo.setAttribute("aBldg", new THREE.BufferAttribute(footprints.tagTriangles(posArr), 2));
  geo.computeVertexNormals();

  const normAttr = geo.attributes.normal;
  const count = posArr.length / 3;
  const uvs = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    const x = posArr[i * 3];
    const y = posArr[i * 3 + 1];
    const z = posArr[i * 3 + 2];
    const nx = Math.abs(normAttr.getX(i));
    const ny = Math.abs(normAttr.getY(i));
    const nz = Math.abs(normAttr.getZ(i));

    if (isRoof || ny > 0.65) {
      uvs[i * 2] = x;
      uvs[i * 2 + 1] = z;
    } else if (nx > nz) {
      uvs[i * 2] = z;
      uvs[i * 2 + 1] = y;
    } else {
      uvs[i * 2] = x;
      uvs[i * 2 + 1] = y;
    }
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  return geo;
}

/**
 * Budgeted 60 FPS Streaming Chunk Manager for Focused City of Zug + Zugerberg (500m x 500m chunks):
 * - High-res 8m carved chunk terrain (63x63 quads -> zero railway/road clipping!)
 * - Fast MeshStandardMaterial + Sky IBL + Paired PBR Normal/Roughness maps (3x faster than clearcoat!)
 * - Low-poly sculpted Vertex-AO trees (~240 tris broadleaf, ~120 tris pine -> 10x fewer triangles!)
 * - Strict cadastral grass mask (isGrassAt) for 3D grass tufts & wildflowers!
 */
export class ChunkManager {
  public readonly group = new THREE.Group();
  public activeChunkCount = 0;
  public onChunkGroundLoaded?: () => void;
  public readonly tlm = new TlmSpatialIndex(() => this.onChunkGroundLoaded?.());

  private readonly manifest: WorldManifest;
  private readonly sampler: GlobalTerrainSampler;
  private readonly chunkMetaMap = new Map<string, ChunkMeta>();
  private readonly loaded = new Map<string, LoadedChunk>();
  private readonly loading = new Set<string>();
  private readonly texLoader = new THREE.TextureLoader();

  private readonly roofMats: THREE.MeshStandardMaterial[];
  private readonly wallMats: THREE.MeshStandardMaterial[];
  private readonly plinthMat: THREE.MeshStandardMaterial;

  private readonly tAsphalt: THREE.CanvasTexture;
  private readonly tCobble: THREE.CanvasTexture;
  private readonly tCobbleNorm: THREE.DataTexture;
  private readonly tGrass: THREE.CanvasTexture;
  private readonly tStone: THREE.CanvasTexture;
  private readonly tStoneNorm: THREE.DataTexture;
  private readonly tCliff: THREE.CanvasTexture;

  private readonly classicWinFrameGeo = new THREE.BoxGeometry(1.18, 1.44, 0.2);
  private readonly classicWinRecessGeo = new THREE.BoxGeometry(0.92, 1.18, 0.24);
  private readonly classicWinSillGeo = new THREE.BoxGeometry(1.32, 0.16, 0.34);
  private readonly modernWinFrameGeo = new THREE.BoxGeometry(2.45, 1.52, 0.18);
  private readonly modernWinGlassGeo = new THREE.BoxGeometry(2.22, 1.32, 0.22);
  private readonly shutterGeo = new THREE.BoxGeometry(0.38, 1.38, 0.16);
  private readonly flowerBoxGeo = new THREE.BoxGeometry(1.14, 0.26, 0.32);
  private readonly flowerBloomGeo = new THREE.OctahedronGeometry(0.24, 0);
  private readonly doorGeo = new THREE.BoxGeometry(1.22, 2.2, 0.22);

  private readonly trunkGeo: THREE.BufferGeometry;
  private readonly broadleafGeo: THREE.BufferGeometry;
  private readonly coniferGeo: THREE.BufferGeometry;

  private readonly classicFrameMat = new THREE.MeshStandardMaterial({ color: "#fffaf0", roughness: 0.48 });
  private readonly classicGlassMat = new THREE.MeshStandardMaterial({
    color: "#2b4f6e",
    roughness: 0.14,
    metalness: 0.42,
    emissive: "#ffe49e",
    emissiveIntensity: 0.22,
  });
  private readonly modernFrameMat = new THREE.MeshStandardMaterial({ color: "#45505c", roughness: 0.4, metalness: 0.35 });
  private readonly modernGlassMat = new THREE.MeshStandardMaterial({
    color: "#69a8d1",
    roughness: 0.1,
    metalness: 0.55,
    emissive: "#d8f0ff",
    emissiveIntensity: 0.18,
  });
  private readonly shutterMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.52 });
  private readonly planterMat = new THREE.MeshStandardMaterial({ color: "#b55a3b", roughness: 0.7 });
  private readonly flowerMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.44 });
  private readonly doorMat = new THREE.MeshStandardMaterial({ color: "#804c2e", roughness: 0.6 });

  private readonly trunkMat: THREE.MeshStandardMaterial;
  private readonly broadleafMat: THREE.MeshStandardMaterial;
  private readonly coniferMat: THREE.MeshStandardMaterial;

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

    this.maskCanvas = document.createElement("canvas");
    this.maskCanvas.width = 64;
    this.maskCanvas.height = 64;
    this.maskCtx = this.maskCanvas.getContext("2d", { willReadFrequently: true })!;

    this.classicWinSillGeo.translate(0, -0.74, 0.08);
    this.flowerBloomGeo.scale(2.1, 0.95, 1.0);

    for (const c of manifest.chunks) {
      this.chunkMetaMap.set(`${c.cx}_${c.cz}`, c);
    }

    const pbrTerracotta1 = createPBRRoofTiles("#df6c42", "#9e3d1d", 0.24, 0.24);
    const pbrTerracotta2 = createPBRRoofTiles("#c75334", "#822b16", 0.24, 0.24);
    const pbrSlate = createPBRRoofTiles("#5c636e", "#353a42", 0.24, 0.24);
    const pbrCobble = createPBRCobblestones();
    const pbrStone = createPBRFlagstones();
    const pbrBrick = createPBRBricks(0.24, 0.24);
    const pbrPlaster = createPBRPlaster(0.2, 0.2);
    const pbrModern = createPBRModernPanels(0.16, 0.16);

    this.tAsphalt = createAsphaltTexture();
    this.tCobble = pbrCobble.map;
    this.tCobbleNorm = pbrCobble.normalMap;
    this.tGrass = createGrassTexture();
    this.tStone = pbrStone.map;
    this.tStoneNorm = pbrStone.normalMap;
    this.tCliff = createCliffTexture();

    // Fast PBR MeshStandardMaterial (gets full Sky IBL + Normal + Roughness highlights at 60 FPS!)
    this.roofMats = [
      new THREE.MeshStandardMaterial({
        map: pbrTerracotta1.map,
        normalMap: pbrTerracotta1.normalMap,
        normalScale: new THREE.Vector2(1.1, 1.1),
        roughnessMap: pbrTerracotta1.roughnessMap,
        roughness: 0.85,
        metalness: 0.06,
        side: THREE.DoubleSide,
      }),
      new THREE.MeshStandardMaterial({
        map: pbrTerracotta2.map,
        normalMap: pbrTerracotta2.normalMap,
        normalScale: new THREE.Vector2(1.1, 1.1),
        roughnessMap: pbrTerracotta2.roughnessMap,
        roughness: 0.88,
        metalness: 0.05,
        side: THREE.DoubleSide,
      }),
      new THREE.MeshStandardMaterial({
        map: pbrSlate.map,
        normalMap: pbrSlate.normalMap,
        normalScale: new THREE.Vector2(1.0, 1.0),
        roughnessMap: pbrSlate.roughnessMap,
        roughness: 0.82,
        metalness: 0.1,
        side: THREE.DoubleSide,
      }),
      new THREE.MeshStandardMaterial({
        map: createFlatRoofTexture(),
        color: "#dbd8d0",
        roughness: 0.8,
        side: THREE.DoubleSide,
      }),
      new THREE.MeshStandardMaterial({
        map: createGreenRoofTexture(),
        roughness: 0.72,
        side: THREE.DoubleSide,
      }),
      new THREE.MeshStandardMaterial({
        map: createMetalRoofTexture(),
        roughness: 0.34,
        metalness: 0.42,
        side: THREE.DoubleSide,
      }),
    ];

    const pbrTimber = createPBRTimberChalet();

    const mkPlasterMat = (hex: string) =>
      new THREE.MeshStandardMaterial({
        color: hex,
        map: pbrPlaster.map,
        normalMap: pbrPlaster.normalMap,
        normalScale: new THREE.Vector2(0.7, 0.7),
        roughnessMap: pbrPlaster.roughnessMap,
        roughness: 0.88,
        side: THREE.DoubleSide,
      });

    // 8-Slot Era & Biome Wall Palette driven by official Swiss BFS GWR building register!
    this.wallMats = [
      mkPlasterMat("#fae6b8"), // 0: Historic Zug Sunny Ochre-Cream Plaster (pre-1919 / classic)
      mkPlasterMat("#f5be93"), // 1: Historic Altstadt Warm Apricot-Terracotta Plaster
      mkPlasterMat("#efa8a0"), // 2: Historic Altstadt Soft Rose-Coral Plaster
      new THREE.MeshStandardMaterial({
        // 3: Heritage Swiss Clay Brick & Industrial Masonry
        map: pbrBrick.map,
        normalMap: pbrBrick.normalMap,
        normalScale: new THREE.Vector2(1.05, 1.05),
        roughnessMap: pbrBrick.roughnessMap,
        roughness: 0.9,
        side: THREE.DoubleSide,
      }),
      new THREE.MeshStandardMaterial({
        // 4: Sacral / Civic Natural Swiss Limestone Ashlar
        color: "#e2dacb",
        map: pbrStone.map,
        normalMap: pbrStone.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughness: 0.82,
        side: THREE.DoubleSide,
      }),
      new THREE.MeshStandardMaterial({
        // 5: Schönegg & Zugerberg Swiss Alpine Cedar Timber Chalet!
        map: pbrTimber.map,
        normalMap: pbrTimber.normalMap,
        normalScale: new THREE.Vector2(1.0, 1.0),
        roughnessMap: pbrTimber.roughnessMap,
        roughness: 0.86,
        side: THREE.DoubleSide,
      }),
      mkPlasterMat("#cce3be"), // 6: Classic Swiss Garden Mint-Sage Villa Plaster
      new THREE.MeshStandardMaterial({
        // 7: Contemporary Metalli / Neustadt Architectural Panel & Glass Facade
        color: "#dfe7f2",
        map: pbrModern.map,
        normalMap: pbrModern.normalMap,
        normalScale: new THREE.Vector2(0.72, 0.72),
        roughnessMap: pbrModern.roughnessMap,
        roughness: 0.78,
        metalness: 0.08,
        side: THREE.DoubleSide,
      }),
    ];

    this.roofMats.forEach((m, idx) => injectDioramaToyPolish(m, idx <= 2 ? 0.095 : 0.055));
    this.wallMats.forEach((m) => injectDioramaToyPolish(m, 0.045));

    this.plinthMat = new THREE.MeshStandardMaterial({
      map: pbrStone.map,
      color: "#cfc8bc",
      roughness: 0.78,
      side: THREE.DoubleSide,
    });

    this.trunkGeo = createSculptedTrunkGeometry();
    this.broadleafGeo = createSculptedBroadleafGeometry();
    this.coniferGeo = createSculptedConiferGeometry();

    this.trunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78 });
    this.broadleafMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.44, metalness: 0.04 });
    injectWindSway(this.broadleafMat, uWindTime, 0.14, 1.5);

    this.coniferMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.48, metalness: 0.04 });
    injectWindSway(this.coniferMat, uWindTime, 0.12, 1.8);

    // A building between camera and player fades as a whole
    // (every material of it, or its windows and doors would stay behind as floating bits).
    for (const m of [
      ...this.roofMats,
      ...this.wallMats,
      this.plinthMat,
      this.classicFrameMat,
      this.classicGlassMat,
      this.modernFrameMat,
      this.modernGlassMat,
      this.shutterMat,
      this.planterMat,
      this.flowerMat,
      this.doorMat,
    ]) {
      applyOcclusionCutout(m, "building");
    }
    // Trees have no footprint: they get the soft hole around the character instead
    for (const m of [this.trunkMat, this.broadleafMat, this.coniferMat]) applyOcclusionCutout(m, "hole");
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
      // Only show micro windows/shutters/doors within 580m, and only cast directional shadows within 450m!
      ch.detailGroup.visible = dist < 580;
      const castShad = dist < 450;
      for (const sc of ch.shadowCasters) sc.castShadow = castShad;
    }

    if (pKey === this.lastPlayerChunkKey && this.loaded.size > 0) return;
    this.lastPlayerChunkKey = pKey;

    // Tight budgeted streaming radius for 500m chunks (~12-15 active chunks -> crisp >1km visibility & fast FPS!)
    const LOAD_RADIUS = 1050;
    const EVICT_RADIUS = 1380;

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

  private buildChunkTerrain(
    meta: ChunkMeta,
    disposables: (THREE.BufferGeometry | THREE.Texture | THREE.Material)[],
    onGrassMaskReady: (mask: Uint8Array) => void
  ): THREE.Mesh | null {
    if (!meta.hasGround) return null;
    const cs = this.manifest.meta.chunkSize;
    // Crisp 8m terrain quads (62x62 per 500m chunk) -> faithfully reproduces carved railway beds!
    const segs = TERRAIN_CHUNK_SEGS;
    const geo = new THREE.PlaneGeometry(cs, cs, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const x0 = meta.cx * cs;
    const z0 = meta.cz * cs;
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const wx = x0 + cs * 0.5 + pos.getX(i);
      const wz = z0 + cs * 0.5 + pos.getZ(i);
      const h = this.sampler.sample(wx, wz);
      pos.setY(i, h <= 0.14 ? -1.8 : h);
    }
    geo.computeVertexNormals();
    disposables.push(geo);

    const cadTex = this.texLoader.load(`/data/v4/chunks/t_${meta.cx}_${meta.cz}.png`, (tex) => {
      // Extract 64x64 grass channel mask once for strict 3D grass placement!
      const img = tex.image as HTMLImageElement;
      if (img) {
        this.maskCtx.drawImage(img, 0, 0, 64, 64);
        const rgba = this.maskCtx.getImageData(0, 0, 64, 64).data;
        const mask = new Uint8Array(64 * 64);
        for (let i = 0; i < 64 * 64; i++) {
          // Green channel (grass) dominates over Road(R) & Paved(B)
          mask[i] = rgba[i * 4 + 1] > 145 ? 1 : 0;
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

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uCad = { value: cadTex };
      shader.uniforms.uAsphalt = { value: this.tAsphalt };
      shader.uniforms.uCobble = { value: this.tCobble };
      shader.uniforms.uCobbleNorm = { value: this.tCobbleNorm };
      shader.uniforms.uGrass = { value: this.tGrass };
      shader.uniforms.uStone = { value: this.tStone };
      shader.uniforms.uStoneNorm = { value: this.tStoneNorm };
      shader.uniforms.uCliff = { value: this.tCliff };

      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
          varying vec2 vTerrainUv;
          varying vec3 vTerrainWorldPos;`
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          vTerrainUv = uv;
          vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform sampler2D uCad;
          uniform sampler2D uAsphalt;
          uniform sampler2D uCobble;
          uniform sampler2D uCobbleNorm;
          uniform sampler2D uGrass;
          uniform sampler2D uStone;
          uniform sampler2D uStoneNorm;
          uniform sampler2D uCliff;
          varying vec2 vTerrainUv;
          varying vec3 vTerrainWorldPos;`
        )
        .replace(
          "#include <map_fragment>",
          `
          vec3 cad = texture2D(uCad, vTerrainUv).rgb;
          float wRoad = cad.r;
          float wGrass = cad.g;
          float wPave = cad.b;
          float wForest = max(0.0, 1.0 - wRoad - wGrass - wPave);
          float wSum = max(0.001, wRoad + wGrass + wPave + wForest);
          wRoad /= wSum; wGrass /= wSum; wPave /= wSum; wForest /= wSum;

          vec2 wUv = vTerrainWorldPos.xz;
          vec3 cRoad   = texture2D(uAsphalt, wUv * 0.16).rgb;
          vec3 cCobble = texture2D(uCobble,  wUv * 0.25).rgb;
          vec3 cStone  = texture2D(uStone,   wUv * 0.20).rgb;
          vec3 cGrass  = texture2D(uGrass,   wUv * 0.11).rgb;
          vec3 cForest = texture2D(uCliff,   wUv * 0.12).rgb;

          // Historic Zug Altstadt core in ORIGIN_E=2682000, ORIGIN_N=1224000 (Zytturm at -380, -465)
          float altX = smoothstep(-530.0, -480.0, wUv.x) * (1.0 - smoothstep(-250.0, -200.0, wUv.x));
          float altZ = smoothstep(-640.0, -590.0, wUv.y) * (1.0 - smoothstep(-310.0, -260.0, wUv.y));
          float inAlt = altX * altZ;

          vec3 pavedTex = mix(cStone, cCobble, inAlt * 0.88);
          vec3 roadTex  = mix(cRoad, cCobble * vec3(0.86, 0.84, 0.82), inAlt * 0.72);

          vec3 cNorm = texture2D(uCobbleNorm, wUv * 0.25).xyz * 2.0 - 1.0;
          vec3 sNorm = texture2D(uStoneNorm,  wUv * 0.20).xyz * 2.0 - 1.0;
          vec3 pNorm = normalize(mix(sNorm, cNorm, inAlt * 0.85));
          float microLit = dot(pNorm, normalize(vec3(0.45, 0.55, 0.70))) * 0.22 + 0.84;
          pavedTex *= microLit;

          float alpine = clamp((vTerrainWorldPos.y - 40.0) / 360.0, 0.0, 1.0);
          cGrass = mix(cGrass, cGrass * vec3(0.86, 0.97, 0.78), alpine * 0.62);

          // Above 482m a.s.l. (Schönegg 559m & Zugerberg 925m), replace urban flagstones with warm golden alpine gravel!
          float mountain = smoothstep(68.0, 128.0, vTerrainWorldPos.y);
          vec3 alpineGravel = mix(cForest * vec3(1.26, 1.10, 0.86), vec3(0.87, 0.77, 0.60), 0.58);
          pavedTex = mix(pavedTex, alpineGravel, mountain * 0.96);
          roadTex  = mix(roadTex,  mix(cRoad, alpineGravel, 0.72), mountain * 0.82);

          diffuseColor.rgb *= (roadTex * wRoad + cGrass * wGrass + pavedTex * wPave + cForest * wForest);
          `
        );
    };

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x0 + cs * 0.5, 0, z0 + cs * 0.5);
    mesh.receiveShadow = true;
    return mesh;
  }

  private async loadChunk(meta: ChunkMeta, px: number, pz: number) {
    const key = `${meta.cx}_${meta.cz}`;
    this.loading.add(key);

    try {
      const resp = await fetch(`/data/v4/chunks/b_${key}.bin`);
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

      // 6 PBR Roof buckets
      for (let i = 0; i < 6; i++) {
        const len = header[i];
        if (len >= 9) {
          const slice = body.subarray(ptr, ptr + len);
          const geo = buildTriMeshGeometry(slice, true, footprints);
          disposables.push(geo);
          const mesh = new THREE.Mesh(geo, this.roofMats[i]);
          mesh.name = `roof:${i}`;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          shadowCasters.push(mesh);
          root.add(mesh);
        }
        ptr += len;
      }

      // 8 PBR Architectural Wall buckets
      for (let i = 0; i < 8; i++) {
        const len = header[6 + i];
        if (len >= 9) {
          const slice = body.subarray(ptr, ptr + len);
          const geo = buildTriMeshGeometry(slice, false, footprints);
          disposables.push(geo);
          const mesh = new THREE.Mesh(geo, this.wallMats[i]);
          mesh.name = `wall:${i}`;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          shadowCasters.push(mesh);
          root.add(mesh);
        }
        ptr += len;
      }

      // Stone foundation skirts
      const plinthLen = header[14];
      if (plinthLen >= 9) {
        const slice = body.subarray(ptr, ptr + plinthLen);
        const geo = buildTriMeshGeometry(slice, false, footprints);
        disposables.push(geo);
        const mesh = new THREE.Mesh(geo, this.plinthMat);
        mesh.name = "plinth";
        mesh.receiveShadow = true;
        root.add(mesh);
      }
      ptr += plinthLen;

      // Windows (in detailGroup -> only rendered within 780m!)
      const winCount = header[15];
      const winSlice = body.subarray(ptr, ptr + winCount * 5);
      ptr += winCount * 5;

      if (winCount > 0) {
        const dummy = new THREE.Object3D();
        const classicMats: THREE.Matrix4[] = [];
        const modernMats: THREE.Matrix4[] = [];
        const shutterMats: THREE.Matrix4[] = [];
        const shutterCols: THREE.Color[] = [];
        const planterMats: THREE.Matrix4[] = [];
        const bloomMats: THREE.Matrix4[] = [];
        const bloomCols: THREE.Color[] = [];
        const classicB: number[] = [];
        const modernB: number[] = [];
        const shutterB: number[] = [];
        const planterB: number[] = [];

        const sPalette = [
          new THREE.Color("#2f7a57"),
          new THREE.Color("#346696"),
          new THREE.Color("#b34434"),
          new THREE.Color("#567546"),
        ];
        const fPalette = [
          new THREE.Color("#eb4655"),
          new THREE.Color("#ff8aa8"),
          new THREE.Color("#ffda59"),
          new THREE.Color("#ffffff"),
        ];

        for (let i = 0; i < winCount; i++) {
          const wx = winSlice[i * 5];
          const wy = winSlice[i * 5 + 1];
          const wz = winSlice[i * 5 + 2];
          const yaw = winSlice[i * 5 + 3];
          const styleId = Math.round(winSlice[i * 5 + 4]);
          const rec = footprints.find(wx, wz);

          dummy.position.set(wx, wy, wz);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();

          if (styleId === 2) {
            modernMats.push(dummy.matrix.clone());
            pushBldg(modernB, rec);
          } else {
            classicMats.push(dummy.matrix.clone());
            pushBldg(classicB, rec);
            if (styleId === 0 || i % 2 === 0) {
              const dirX = Math.cos(yaw);
              const dirZ = -Math.sin(yaw);
              const scol = sPalette[i % sPalette.length];
              for (const side of [-0.68, 0.68]) {
                dummy.position.set(wx + dirX * side, wy, wz + dirZ * side);
                dummy.rotation.set(0, yaw, 0);
                dummy.updateMatrix();
                shutterMats.push(dummy.matrix.clone());
                shutterCols.push(scol);
                pushBldg(shutterB, rec);
              }
            }
            if (styleId === 0 && i % 2 === 0) {
              const nx = Math.sin(yaw);
              const nz = Math.cos(yaw);
              dummy.position.set(wx + nx * 0.2, wy - 0.72, wz + nz * 0.2);
              dummy.rotation.set(0, yaw, 0);
              dummy.updateMatrix();
              planterMats.push(dummy.matrix.clone());
              pushBldg(planterB, rec);

              dummy.position.set(wx + nx * 0.22, wy - 0.5, wz + nz * 0.22);
              dummy.updateMatrix();
              bloomMats.push(dummy.matrix.clone());
              bloomCols.push(fPalette[i % fPalette.length]);
            }
          }
        }

        if (classicMats.length > 0) {
          const fInst = new THREE.InstancedMesh(taggedInstanceGeo(this.classicWinFrameGeo, classicB), this.classicFrameMat, classicMats.length);
          const gInst = new THREE.InstancedMesh(taggedInstanceGeo(this.classicWinRecessGeo, classicB), this.classicGlassMat, classicMats.length);
          const sillInst = new THREE.InstancedMesh(taggedInstanceGeo(this.classicWinSillGeo, classicB), this.classicFrameMat, classicMats.length);
          classicMats.forEach((m, i) => {
            fInst.setMatrixAt(i, m);
            gInst.setMatrixAt(i, m);
            sillInst.setMatrixAt(i, m);
          });
          fInst.instanceMatrix.needsUpdate = true;
          gInst.instanceMatrix.needsUpdate = true;
          sillInst.instanceMatrix.needsUpdate = true;
          for (const m of [fInst, gInst, sillInst]) m.name = "window";
          detailGroup.add(fInst, gInst, sillInst);
        }
        if (modernMats.length > 0) {
          const mfInst = new THREE.InstancedMesh(taggedInstanceGeo(this.modernWinFrameGeo, modernB), this.modernFrameMat, modernMats.length);
          const mgInst = new THREE.InstancedMesh(taggedInstanceGeo(this.modernWinGlassGeo, modernB), this.modernGlassMat, modernMats.length);
          modernMats.forEach((m, i) => {
            mfInst.setMatrixAt(i, m);
            mgInst.setMatrixAt(i, m);
          });
          mfInst.instanceMatrix.needsUpdate = true;
          mgInst.instanceMatrix.needsUpdate = true;
          mfInst.name = mgInst.name = "window";
          detailGroup.add(mfInst, mgInst);
        }
        if (shutterMats.length > 0) {
          const sInst = new THREE.InstancedMesh(taggedInstanceGeo(this.shutterGeo, shutterB), this.shutterMat, shutterMats.length);
          shutterMats.forEach((m, i) => {
            sInst.setMatrixAt(i, m);
            sInst.setColorAt(i, shutterCols[i]);
          });
          sInst.instanceMatrix.needsUpdate = true;
          if (sInst.instanceColor) sInst.instanceColor.needsUpdate = true;
          sInst.name = "window-shutter";
          detailGroup.add(sInst);
        }
        if (planterMats.length > 0) {
          const pInst = new THREE.InstancedMesh(taggedInstanceGeo(this.flowerBoxGeo, planterB), this.planterMat, planterMats.length);
          const bInst = new THREE.InstancedMesh(taggedInstanceGeo(this.flowerBloomGeo, planterB), this.flowerMat, bloomMats.length);
          planterMats.forEach((m, i) => pInst.setMatrixAt(i, m));
          bloomMats.forEach((m, i) => {
            bInst.setMatrixAt(i, m);
            bInst.setColorAt(i, bloomCols[i]);
          });
          pInst.instanceMatrix.needsUpdate = true;
          bInst.instanceMatrix.needsUpdate = true;
          if (bInst.instanceColor) bInst.instanceColor.needsUpdate = true;
          pInst.name = bInst.name = "window-flowers";
          detailGroup.add(pInst, bInst);
        }
      }

      // Doors
      const doorCount = header[16];
      const doorSlice = body.subarray(ptr, ptr + doorCount * 4);
      ptr += doorCount * 4;
      if (doorCount > 0) {
        const doorB: number[] = [];
        for (let i = 0; i < doorCount; i++) pushBldg(doorB, footprints.find(doorSlice[i * 4], doorSlice[i * 4 + 2]));
        const dInst = new THREE.InstancedMesh(taggedInstanceGeo(this.doorGeo, doorB), this.doorMat, doorCount);
        const dummy = new THREE.Object3D();
        for (let i = 0; i < doorCount; i++) {
          dummy.position.set(doorSlice[i * 4], doorSlice[i * 4 + 1], doorSlice[i * 4 + 2]);
          dummy.rotation.set(0, doorSlice[i * 4 + 3], 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          dInst.setMatrixAt(i, dummy.matrix);
        }
        dInst.instanceMatrix.needsUpdate = true;
        dInst.name = "door";
        detailGroup.add(dInst);
      }

      // Low-poly sculpted Vertex-AO trees (~240 tris broadleaf, ~120 tris pine -> locked 60 FPS!)
      const treeCount = header[17];
      const treeSlice = body.subarray(ptr, ptr + treeCount * 5);
      ptr += treeCount * 5;
      if (treeCount > 0) {
        let nBroad = 0;
        let nCon = 0;
        for (let i = 0; i < treeCount; i++) {
          if (treeSlice[i * 5 + 4] === 1) nCon++;
          else nBroad++;
        }

        const dummy = new THREE.Object3D();
        const tPalette = [
          new THREE.Color("#63c752"),
          new THREE.Color("#79d959"),
          new THREE.Color("#52b349"),
          new THREE.Color("#8de063"),
          new THREE.Color("#ffbad0"),
        ];

        const trunkInst = new THREE.InstancedMesh(this.trunkGeo, this.trunkMat, treeCount);
        const broadInst = nBroad > 0 ? new THREE.InstancedMesh(this.broadleafGeo, this.broadleafMat, nBroad) : null;
        const conInst = nCon > 0 ? new THREE.InstancedMesh(this.coniferGeo, this.coniferMat, nCon) : null;
        if (broadInst) {
          broadInst.castShadow = true;
          broadInst.receiveShadow = true;
        }
        if (conInst) {
          conInst.castShadow = true;
          conInst.receiveShadow = true;
        }

        let bi = 0;
        let ci = 0;
        const treeCol = new Float32Array(treeCount * 3);
        let tc = 0;
        for (let i = 0; i < treeCount; i++) {
          const tx = treeSlice[i * 5];
          const tz = treeSlice[i * 5 + 2];
          const groundH = this.sampler.sample(tx, tz);
          const flag = Math.round(treeSlice[i * 5 + 4]);

          if (groundH < 0.45) {
            dummy.position.set(0, -500, 0);
            dummy.scale.set(0, 0, 0);
            dummy.updateMatrix();
            trunkInst.setMatrixAt(i, dummy.matrix);
            if (flag === 1 && conInst) conInst.setMatrixAt(ci++, dummy.matrix);
            else if (broadInst) broadInst.setMatrixAt(bi++, dummy.matrix);
            continue;
          }

          const crown = treeSlice[i * 5 + 3];
          const s = Math.max(0.75, Math.min(1.8, crown / 5.5));
          const rotY = (i * 2.399) % (Math.PI * 2);

          dummy.position.set(tx, groundH - 0.18, tz);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(s * 0.95, s * 1.05, s * 0.95);
          dummy.updateMatrix();
          trunkInst.setMatrixAt(i, dummy.matrix);

          // Trunk collision circle at knee height (trunk tapers 0.52 -> 0.28 before scaling)
          treeCol[tc++] = tx;
          treeCol[tc++] = tz;
          treeCol[tc++] = 0.44 * s;

          if (flag === 1 && conInst) {
            dummy.scale.set(s * 1.05, s * 1.12, s * 1.05);
            dummy.updateMatrix();
            conInst.setMatrixAt(ci++, dummy.matrix);
          } else if (broadInst) {
            const col = flag === 2 ? tPalette[4] : tPalette[i % 4];
            dummy.scale.set(s * 1.15, s * 1.06, s * 1.15);
            dummy.updateMatrix();
            broadInst.setMatrixAt(bi, dummy.matrix);
            broadInst.setColorAt(bi, col);
            bi++;
          }
        }

        chunkObj.treeColliders = treeCol.subarray(0, tc);
        trunkInst.name = "tree-trunk";
        if (broadInst) broadInst.name = "tree-crown";
        if (conInst) conInst.name = "tree-conifer";
        trunkInst.instanceMatrix.needsUpdate = true;
        trunkInst.computeBoundingSphere();
        root.add(trunkInst);
        if (broadInst) {
          broadInst.instanceMatrix.needsUpdate = true;
          if (broadInst.instanceColor) broadInst.instanceColor.needsUpdate = true;
          broadInst.computeBoundingSphere();
          shadowCasters.push(broadInst);
          root.add(broadInst);
        }
        if (conInst) {
          conInst.instanceMatrix.needsUpdate = true;
          conInst.computeBoundingSphere();
          shadowCasters.push(conInst);
          root.add(conInst);
        }
      }

      const dist = Math.hypot((meta.cx + 0.5) * cs - px, (meta.cz + 0.5) * cs - pz);
      detailGroup.visible = dist < 580;
      const castShad = dist < 450;
      for (const sc of shadowCasters) sc.castShadow = castShad;
      detailGroup.children.forEach((child) => {
        if (child instanceof THREE.InstancedMesh) child.computeBoundingSphere();
      });
      root.add(detailGroup);
      this.group.add(root);

      this.loaded.set(key, chunkObj);
      this.activeChunkCount = this.loaded.size;
    } finally {
      this.loading.delete(key);
    }
  }

  /** Smoothly lights up all 3,308 building interiors for Golden Hour (0.45) & Cozy Alpine Dusk (1.0) in O(1)! */
  public setNightFactor(f: number) {
    this.classicGlassMat.color.copy(new THREE.Color("#2b4f6e")).lerp(new THREE.Color("#ffd87a"), f);
    this.classicGlassMat.emissive.copy(new THREE.Color("#ffe49e")).lerp(new THREE.Color("#ffb536"), f);
    this.classicGlassMat.emissiveIntensity = 0.22 + f * 2.25;

    this.modernGlassMat.color.copy(new THREE.Color("#69a8d1")).lerp(new THREE.Color("#ffe49e"), f);
    this.modernGlassMat.emissive.copy(new THREE.Color("#d8f0ff")).lerp(new THREE.Color("#ffc65c"), f);
    this.modernGlassMat.emissiveIntensity = 0.18 + f * 1.75;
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

  /** Strict O(1) cadastral + TLM grass check — ensures 3D grass tufts NEVER sprout on roads, cobblestones, courts, or pools! */
  public isGrassAt(x: number, z: number): boolean {
    const cs = this.manifest.meta.chunkSize;
    const cx = Math.floor(x / cs);
    const cz = Math.floor(z / cs);
    const ch = this.loaded.get(`${cx}_${cz}`);
    if (!ch || !ch.grassMask) return false;
    const u = Math.max(0, Math.min(63, Math.floor(((x - cx * cs) / cs) * 64)));
    const v = Math.max(0, Math.min(63, Math.floor(((z - cz * cs) / cs) * 64)));
    if (ch.grassMask[v * 64 + u] !== 1) return false;
    return !this.tlm.blocksGrass(x, z);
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
