export interface ChunkMeta {
  cx: number;
  cz: number;
  hasGround: boolean;
  buildings: number;
  trees: number;
  kb: number;
}

export interface TransitStop {
  name: string;
  mode: "train" | "bus" | "funicular" | "ship";
  op: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface RailTrack {
  kind: "rail" | "funicular";
  bridge: boolean;
  pts: [number, number, number][];
}

export interface StationCanopy {
  kind: "bahnhof_hall" | "canopy";
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  groundY: number;
  roofY: number;
}

export interface RoadBridge {
  kind: "road" | "foot";
  /** Carriageway width in m (swissTLM3D OBJEKTART); older manifests leave it out. */
  w?: number;
  /** "tlm" = surveyed swissTLM3D deck level, "vt" = vector-tile guess. */
  src?: "tlm" | "vt";
  pts: [number, number, number][];
}

export interface TunnelPortal {
  kind: "rail" | "road";
  x: number;
  /** Surveyed road/rail level at the portal (swissTLM3D). */
  y: number;
  z: number;
  yaw: number;
  /** Bore width in m (road portals from swissTLM3D). */
  w?: number;
}

export interface WorldManifest {
  meta: {
    name: string;
    originLV95: [number, number];
    bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
    chunkSize: number;
    lakeLevel: number;
    heightmap: { cols: number; rows: number; step: number; offset: number; scale: number };
  };
  chunks: ChunkMeta[];
  zytturm?: { cx: number; cz: number; baseY: number; h: number } | null;
  burgZug?: { cx: number; cz: number; baseY: number; h: number } | null;
  stOswald?: { cx: number; cz: number; baseY: number; h: number } | null;
  stationCanopies?: StationCanopy[];
  roadBridges?: RoadBridge[];
  tunnelPortals?: TunnelPortal[];
  transitStops: TransitStop[];
  railTracks: RailTrack[];
  sbbTrainPath: [number, number, number][];
  zbbFunicularPath: [number, number, number][];
  busRoutes?: [number, number, number][][];
  shipRoute?: [number, number, number][];
  /** Open (not piped) swissTLM3D stream runs: water line per point. */
  rivers: [number, number, number][][];
  /** Width in m per `rivers` line (Lorze 12, named brooks 3, others 1.6). */
  riverWidths?: number[];
  /** swissTLM3D stream name per `rivers` line ("" if unnamed). */
  riverNames?: string[];
  /** swissTLM3D Gewaesserverbauung bank-work lines (3D). */
  streamBankWalls?: [number, number, number][][];
  props: {
    fountains: [number, number, number][];
    /** [x, y, z, yaw] — yaw derived in the pipeline from the lake shore or nearest path. */
    benches: [number, number, number, number][];
    playgrounds: [number, number, number][];
    bins: [number, number, number][];
    cafes: [number, number, number][];
    pois: { x: number; y: number; z: number; name: string; kat: string }[];
    streetlamps: [number, number, number][];
    trailSigns?: { x: number; y: number; z: number; yaw: number; mountain: boolean }[];
    alpineFences?: { x: number; y: number; z: number; yaw: number }[];
    crosswalks?: { x: number; y: number; z: number; yaw: number }[];
  };
}

/**
 * O(1) bilinear terrain sampler backed by the carved 4m Uint16 heightmap covering City of Zug + Zugerberg.
 */
/** Quads per side of each chunk's rendered terrain mesh (shared by chunkManager and sampleRenderedMesh). */
export const TERRAIN_CHUNK_SEGS = 62;

export class GlobalTerrainSampler {
  public readonly minX: number;
  public readonly maxX: number;
  public readonly minZ: number;
  public readonly maxZ: number;
  public readonly cols: number;
  public readonly rows: number;
  public readonly step: number;
  public readonly lakeLevel: number;

  private readonly data: Uint16Array;
  private readonly offset: number;
  private readonly invScale: number;

  constructor(manifest: WorldManifest, buffer: ArrayBuffer) {
    const b = manifest.meta.bounds;
    const hm = manifest.meta.heightmap;
    this.minX = b.minX;
    this.maxX = b.maxX;
    this.minZ = b.minZ;
    this.maxZ = b.maxZ;
    this.cols = hm.cols;
    this.rows = hm.rows;
    this.step = hm.step;
    this.offset = hm.offset;
    this.invScale = 1.0 / hm.scale;
    this.lakeLevel = manifest.meta.lakeLevel;
    this.data = new Uint16Array(buffer);
  }

  private at(c: number, r: number): number {
    return this.data[r * this.cols + c] * this.invScale + this.offset;
  }

  public sample(x: number, z: number): number {
    const fx = Math.max(0, Math.min(this.cols - 1.001, (x - this.minX) / this.step));
    const fz = Math.max(0, Math.min(this.rows - 1.001, (z - this.minZ) / this.step));
    const c0 = Math.floor(fx);
    const r0 = Math.floor(fz);
    const dx = fx - c0;
    const dz = fz - r0;
    const h00 = this.at(c0, r0);
    const h10 = this.at(c0 + 1, r0);
    const h01 = this.at(c0, r0 + 1);
    const h11 = this.at(c0 + 1, r0 + 1);
    return (
      h00 * (1 - dx) * (1 - dz) +
      h10 * dx * (1 - dz) +
      h01 * (1 - dx) * dz +
      h11 * dx * dz
    );
  }

  /**
   * Height of the terrain mesh as it is actually drawn: each chunk is a TERRAIN_CHUNK_SEGS² grid of
   * ~8 m quads split into two triangles, which is coarser than the 4 m heightmap `sample()` reads.
   * Geometry that must stay on top of the visible ground (rail beds) should use this.
   */
  public sampleRenderedMesh(x: number, z: number, chunkSize: number): number {
    const q = chunkSize / TERRAIN_CHUNK_SEGS;
    const cx = Math.floor(x / chunkSize);
    const cz = Math.floor(z / chunkSize);
    const lx = x - cx * chunkSize;
    const lz = z - cz * chunkSize;
    const ix = Math.min(TERRAIN_CHUNK_SEGS - 1, Math.floor(lx / q));
    const iz = Math.min(TERRAIN_CHUNK_SEGS - 1, Math.floor(lz / q));
    const u = lx / q - ix;
    const v = lz / q - iz;
    const x0 = cx * chunkSize + ix * q;
    const z0 = cz * chunkSize + iz * q;
    const vh = (px: number, pz: number) => {
      const h = this.sample(px, pz);
      return h <= 0.14 ? -1.8 : h;
    };
    // PlaneGeometry splits each quad along the (x0, z0+q)–(x0+q, z0) diagonal.
    const a = vh(x0, z0);
    const b = vh(x0, z0 + q);
    const d = vh(x0 + q, z0);
    if (u + v <= 1) return a + (d - a) * u + (b - a) * v;
    const c = vh(x0 + q, z0 + q);
    return c + (b - c) * (1 - u) + (d - c) * (1 - v);
  }

  public findNearbyWater(x: number, z: number, maxRadius = 36): [number, number] | null {
    if (this.sample(x, z) <= 0.22) return [x, z];
    for (let r = 6; r <= maxRadius; r += 6) {
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const wx = x + Math.cos(a) * r;
        const wz = z + Math.sin(a) * r;
        if (wx < this.minX + 10 || wx > this.maxX - 10 || wz < this.minZ + 10 || wz > this.maxZ - 10) continue;
        if (this.sample(wx, wz) <= 0.16) return [wx, wz];
      }
    }
    return null;
  }

  public findNearbyShore(x: number, z: number, maxRadius = 60): [number, number] | null {
    if (this.sample(x, z) >= 0.45) return [x, z];
    for (let r = 6; r <= maxRadius; r += 6) {
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const lx = x + Math.cos(a) * r;
        const lz = z + Math.sin(a) * r;
        if (lx < this.minX + 15 || lx > this.maxX - 15 || lz < this.minZ + 15 || lz > this.maxZ - 15) continue;
        if (this.sample(lx, lz) >= 0.45) return [lx, lz];
      }
    }
    return null;
  }
}
