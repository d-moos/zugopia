import { Footing } from "./footing";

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
  /** The survey has a roof where the standard shelter would stand. */
  roofed?: boolean;
}

export interface RailTrack {
  kind: "rail" | "funicular";
  bridge: boolean;
  pts: [number, number, number][];
}

/** One set of hero windows: [x, y, z, yaw, width, height] of each pane (strip: of each unbroken row, `pane` m per pane). */
export interface HeroWindows {
  style: "rect" | "arched" | "lancet" | "strip" | "slit";
  /** x, y, z, yaw, width, height and the width of each shutter (none: 0). */
  pts: [number, number, number, number, number, number, number?][];
  pane?: number;
  frame?: string;
  band?: string;
  glass?: string;
  shutters?: string;
}

/** True colours and materials of a hero building, put over what the pipeline guessed (chunkManager.ts). */
export interface HeroLook {
  /** plaster | ashlar | brick | timber | render, and its colour. */
  wall?: { mat?: string; color?: string };
  /** tile | slate | flat | metal, and its colour. */
  roof?: { mat?: string; color?: string };
  /** Colour of the steep faces (spire, tower roof) if it differs from the main roof. */
  spire?: string;
  /** World height above which every roof face takes the `spire` colour (flared foot of a turret). */
  spireY?: number;
  /** Colour of the eave and verge boards. */
  trim?: string;
  /** Shutter colour, or false for none. */
  shutters?: string | false;
  /** false: the guessed windows and shop fronts are left out (it has a `windows` extra instead). */
  windows?: boolean;
  /** false: the guessed doors and glazed entrances are left out as well. */
  doors?: boolean;
}

/** One hero building: where its extras go (`yaw` = outward normal of the entrance wall). */
export interface HeroRecord {
  egid: string;
  name: string;
  /** Bounding box of each footprint polygon [centre x, centre z, half x, half z]: the building tag of its extras. */
  fp?: [number, number, number, number][];
  look?: HeroLook;
  // Facade extras, placed by data_pipeline/hero_extras.py and drawn by heroFacades.ts. `side` turns the wall
  // coordinate u into the drawing's x (which runs to the right, seen from outside).
  windows?: HeroWindows[];
  /** Wall zones in another colour: outline per wall as [x along the wall, y]. */
  bands?: { zones: { x: number; z: number; yaw: number; pts: [number, number][] }[]; color: string; raised: boolean }[];
  /** Per step [u0, u1, y0, y1]; `over` = overhang of the roof beyond the gable wall. */
  steppedGable?: { gables: { x: number; z: number; yaw: number; side: number; over: number; steps: [number, number, number, number][] }[]; color?: string; cap?: string };
  /** [x, z, yaw, y0, y1, inward x, inward z] per corner. */
  quoins?: { pts: [number, number, number, number, number, number, number][]; color: string };
  /** Beams as [u0, y0, u1, y1]. */
  timber?: { walls: { x: number; z: number; yaw: number; side: number; seg: [number, number, number, number][] }[]; color: string };
  pediment?: { kind: "triangle" | "arch"; x: number; y: number; z: number; yaw: number; w: number; h: number; base: number; color: string; field?: string; bay?: boolean; attic?: number; oval?: boolean }[];
  portico?: { x: number; y: number; z: number; yaw: number; w: number; h: number; depth: number; count: number; color: string }[];
  /** [x, foot y, z, eave y] per turret. */
  turrets?: { pts: [number, number, number, number][]; r: number; color: string; roof: string; spire: number }[];
  dome?: { x: number; y: number; z: number; r: number; h: number; color: string };
  lantern?: { x: number; y: number; z: number; r: number; h: number; color: string; roof: string };
  belfry?: { pts: [number, number, number, number, number, number][]; style: string; frame: string };
  rose?: { x: number; y: number; z: number; yaw: number; r: number; color: string }[];
  mural?: { x: number; y: number; z: number; yaw: number; w: number; h: number }[];
  /** [x, y, z, yaw, width] of each small roof. */
  canopies?: { pts: [number, number, number, number, number][]; depth: number; roof: string; beam: string }[];
  sundial?: { x: number; y: number; z: number; yaw: number; size: number; color: string }[];
  crest?: { x: number; y: number; z: number; yaw: number; size: number; colors: string[] }[];
  letters?: { text: string; color: string; x: number; y: number; z: number; yaw: number; w: number; h: number; above?: boolean }[];
  sign?: { text: string; bg: string; fg: string; x: number; y: number; z: number; yaw: number; len: number };
  rink?: { x: number; y: number; z: number; yaw: number; len: number; w: number };
  flags?: { pts: [number, number, number][]; colors: string[] };
  /** Cloth banners hanging down the entrance wall: top point of each, `h` = drop in m. */
  banners?: { pts: [number, number, number][]; yaw: number; h: number; colors: string[] };
  /** Swallow-tailed pennants on the highest roof points (one per tower / ridge end). */
  towerFlag?: { pts: [number, number, number][]; colors: string[] };
  /** Clock faces on the sides of the tower: [x, y, z, yaw, radius]. */
  clock?: { faces: [number, number, number, number, number][] };
  /** Gilded ornament on the very top of the roof. */
  finial?: { x: number; y: number; z: number; kind: "cock" | "cross" | "orb" | "vane"; size?: number; color?: string };
  /** Named place of the map (maps.json). */
  landmark?: { id: string; name: string; x: number; z: number };
  /** Entrance of the hero's interior (content/interiors/<interior>.json), in front of the entrance wall. */
  door?: { interior: string; x: number; z: number; exitX: number; exitZ: number };
}

export interface StationCanopy {
  kind: "canopy";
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
    /** Id of the map (regions.json). */
    id?: string;
    /** HUD name of the lake whose surface is y = 0; null on a map without a lake. */
    lake?: string | null;
    /** World y of the mountain line; null on lowland maps. */
    mountainY?: number | null;
    /**
     * Heightmap rule: a cell is lake iff lakeFloor < y <= 0.14. Ground below lakeFloor is dry land lower
     * than the lake (the valley below its outlet). Left out by older builds: every y <= 0.14 is lake.
     */
    lakeFloor?: number | null;
    heightmap: { cols: number; rows: number; step: number; offset: number; scale: number };
  };
  chunks: ChunkMeta[];
  zytturm?: { cx: number; cz: number; baseY: number; h: number } | null;
  burgZug?: { cx: number; cz: number; baseY: number; h: number } | null;
  stOswald?: { cx: number; cz: number; baseY: number; h: number } | null;
  /** Bounding boxes of roofs that cover rail tracks (the roofs themselves are in the chunk files). */
  stationCanopies?: StationCanopy[];
  /** Street-facing wall of each station building: where its sign and clock hang (`yaw` = outward normal). */
  stationFronts?: { x: number; y: number; z: number; yaw: number; len: number }[];
  /** Buildings with hand-made extras (data_pipeline/heroes.json), drawn by layers/heroes.layer.ts. */
  heroes?: HeroRecord[];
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
  };
}

/**
 * O(1) bilinear terrain sampler backed by the carved 4m Uint16 heightmap covering City of Zug + Zugerberg.
 */
/** Quads per side of each chunk's rendered terrain mesh (shared by chunkManager and sampleRenderedMesh). */
export const TERRAIN_CHUNK_SEGS = 62;
/** Fewer lake cells than this in one piece are no water body (map with ground below the lake). */
const MIN_LAKE_CELLS = 6;
/** Terrain quads within this distance (m) of a road underpass portal are drawn at half size. */
export const FINE_TERRAIN_RADIUS = 44;
/** Stairs, quay, piers and platforms are at most about 1.8 m high: a top further (m) above the ground than this is something to walk under. */
const STEP_UP = 2;

function quadKey(gx: number, gz: number): number {
  return (gx + 32768) * 65536 + (gz + 32768);
}

export class GlobalTerrainSampler {
  public readonly minX: number;
  public readonly maxX: number;
  public readonly minZ: number;
  public readonly maxZ: number;
  public readonly cols: number;
  public readonly rows: number;
  public readonly step: number;
  public readonly lakeLevel: number;
  /** Lake cells are above this; ground below it is dry land lower than the lake (meta.lakeFloor). */
  public readonly lakeFloor: number;
  /** True if the map has ground below the lake at all (else the lake tests are plain height tests). */
  public readonly hasLowland: boolean;

  private readonly chunkSize: number;
  private readonly data: Uint16Array;
  private readonly fineQuads = new Set<number>();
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
    this.lakeFloor = manifest.meta.lakeFloor ?? -Infinity;
    let lowland = false;
    if (Number.isFinite(this.lakeFloor)) {
      const floorRaw = (this.lakeFloor - this.offset) * hm.scale;
      for (let i = 0; i < this.data.length && !lowland; i++) lowland = this.data[i] <= floorRaw;
    }
    this.hasLowland = lowland;
    this.chunkSize = manifest.meta.chunkSize;
    if (lowland) this.dropStrayLakeCells(hm.scale);

    // Ramps down to road underpasses are 3-4 m wide: an 8 m quad fills them by up to 2 m. The quads
    // around every road portal are therefore drawn at half size (the full 4 m heightmap detail).
    const q = manifest.meta.chunkSize / TERRAIN_CHUNK_SEGS;
    for (const tp of manifest.tunnelPortals || []) {
      if (tp.kind !== "road") continue;
      const g0x = Math.floor((tp.x - FINE_TERRAIN_RADIUS) / q);
      const g1x = Math.floor((tp.x + FINE_TERRAIN_RADIUS) / q);
      const g0z = Math.floor((tp.z - FINE_TERRAIN_RADIUS) / q);
      const g1z = Math.floor((tp.z + FINE_TERRAIN_RADIUS) / q);
      for (let gz = g0z; gz <= g1z; gz++) {
        for (let gx = g0x; gx <= g1x; gx++) {
          if (Math.hypot((gx + 0.5) * q - tp.x, (gz + 0.5) * q - tp.z) <= FINE_TERRAIN_RADIUS) {
            this.fineQuads.add(quadKey(gx, gz));
          }
        }
      }
    }
  }

  /**
   * On a map with ground below the lake, slopes and cuttings pass through the height band that means lake,
   * and a stored height is only good to 2 cm. Cells within 3 cm of the floor count as dry, and so does a
   * piece of fewer than MIN_LAKE_CELLS cells: else a road cutting fills with water around a single cell.
   */
  private dropStrayLakeCells(scale: number): void {
    const { data, cols, rows } = this;
    const floor = Math.round((this.lakeFloor - this.offset) * scale);
    let top = Math.floor((0.14 - this.offset) * scale + 1e-6);
    if (top * this.invScale + this.offset > 0.14) top--; // (the same rounding as in isLakeAt)
    const step = Math.max(1, Math.ceil(0.03 * scale));
    const isLake = (i: number) => data[i] > floor && data[i] <= top;
    for (let i = 0; i < data.length; i++) if (data[i] >= floor && data[i] < floor + step) data[i] = floor - 1;
    const piece: number[] = [];
    for (let i = 0; i < data.length; i++) {
      if (data[i] <= floor || data[i] > top) continue;
      // Open lake: the five neighbours to the right and below are lake as well
      if (isLake(i + 1) && isLake(i + 2) && isLake(i + cols) && isLake(i + cols + 1) && isLake(i + cols + 2)) continue;
      piece.length = 0;
      piece.push(i);
      for (let k = 0; k < piece.length && piece.length < MIN_LAKE_CELLS; k++) {
        const c = piece[k] % cols;
        const r = (piece[k] - c) / cols;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const j = piece[k] + dr * cols + dc;
            if (r + dr < 0 || r + dr >= rows || c + dc < 0 || c + dc >= cols || !isLake(j) || piece.includes(j)) continue;
            piece.push(j);
          }
        }
      }
      if (piece.length < MIN_LAKE_CELLS) for (const j of piece) data[j] = top + 1;
    }
  }

  /** True when the terrain quad (global quad index: chunk index * TERRAIN_CHUNK_SEGS + quad in chunk) is drawn as 2 x 2 half quads. */
  public isFineQuad(gx: number, gz: number): boolean {
    return this.fineQuads.has(quadKey(gx, gz));
  }

  public get hasFineQuads(): boolean {
    return this.fineQuads.size > 0;
  }

  private vertexH(x: number, z: number): number {
    return this.isLakeAt(x, z) ? -1.8 : this.sample(x, z);
  }

  /**
   * Is this point lake? `limit` is the highest ground that still counts (0.14 = what the terrain mesh
   * sinks under the water; callers that want some shore margin pass more).
   * On a map with ground below the lake (a river valley past the outlet) a low height alone does not
   * say so: the point must be above `lakeFloor`, and one of the four heightmap cells around it must be
   * a lake cell itself (the slope between dry low ground and dry higher ground passes through the band).
   */
  /**
   * Height to stand at: the ground, but never lower than `min` (the lake surface plus some margin),
   * except on dry land that itself lies below the lake.
   */
  public standY(x: number, z: number, min: number): number {
    const h = this.sample(x, z);
    if (h >= min) return h;
    return this.hasLowland && !this.isLakeAt(x, z, min) ? h : min;
  }

  /** Like `standY`, for things that only stand around: on the ground as it is drawn. (The player: `footY`.) */
  public standOnDrawn(x: number, z: number, min: number): number {
    const h = this.sampleRenderedMesh(x, z, this.chunkSize);
    if (h >= min) return h;
    const g = this.standY(x, z, min);
    if (g >= min) return min;
    // Dry shore in a quad with a corner in the lake: that corner is sunk under the water, the shore is not
    return this.quadTouchesLake(x, z) ? Math.max(h, g) : h;
  }

  /** True if a corner of the drawn terrain quad around (x, z) is lake, so that the quad dips under the water. */
  private quadTouchesLake(x: number, z: number): boolean {
    const q = this.chunkSize / TERRAIN_CHUNK_SEGS;
    const x0 = Math.floor(x / q) * q;
    const z0 = Math.floor(z / q) * q;
    return this.isLakeAt(x0, z0) || this.isLakeAt(x0 + q, z0) || this.isLakeAt(x0, z0 + q) || this.isLakeAt(x0 + q, z0 + q);
  }

  private readonly footing: Footing[] = [];

  /** Adds things that are not ground but that the player stands on (see footing.ts; 9 floats per triangle). */
  public addFooting(tris: ArrayLike<number>): void {
    if (tris.length >= 9) this.footing.push(new Footing(tris));
  }

  /**
   * Height of the player's feet: on the ground as it is drawn, or on a stair, quay, pier or platform standing on it.
   */
  public footY(x: number, z: number, min: number): number {
    const ground = this.standOnDrawn(x, z, min);
    // (the coarse drawn ground can dip under a platform: count from the higher of the two grounds)
    const reach = Math.max(ground, this.sample(x, z)) + STEP_UP;
    let y = ground;
    for (const f of this.footing) y = Math.max(y, f.top(x, z, reach));
    return y;
  }

  public isLakeAt(x: number, z: number, limit = 0.14): boolean {
    const h = this.sample(x, z);
    if (h > limit) return false;
    if (!this.hasLowland) return true;
    if (h <= this.lakeFloor) return false;
    const c0 = Math.max(0, Math.min(this.cols - 2, Math.floor((x - this.minX) / this.step)));
    const r0 = Math.max(0, Math.min(this.rows - 2, Math.floor((z - this.minZ) / this.step)));
    for (let k = 0; k < 4; k++) {
      const hc = this.data[(r0 + (k >> 1)) * this.cols + c0 + (k & 1)] * this.invScale + this.offset;
      if (hc > this.lakeFloor && hc <= 0.14) return true;
    }
    return false;
  }

  /**
   * Height of a drawn terrain vertex on the half-quad lattice (hx, hz = 2 * global quad index + 0/1).
   * Odd points exist only inside fine quads. A midpoint on an edge shared with a coarse quad (or on a
   * chunk border) lies on that straight edge, so the two resolutions meet without cracks.
   */
  public meshVertexHeight(hx: number, hz: number, chunkSize: number): number {
    const half = chunkSize / TERRAIN_CHUNK_SEGS / 2;
    const x = hx * half;
    const z = hz * half;
    const oddX = (hx & 1) === 1;
    const oddZ = (hz & 1) === 1;
    if (oddX === oddZ) return this.vertexH(x, z); // lattice corner or centre of a fine quad
    if (oddX) {
      const gx = (hx - 1) / 2;
      const gz = hz / 2;
      if (gz % TERRAIN_CHUNK_SEGS !== 0 && this.isFineQuad(gx, gz - 1) && this.isFineQuad(gx, gz)) return this.vertexH(x, z);
      return (this.vertexH(x - half, z) + this.vertexH(x + half, z)) * 0.5;
    }
    const gx = hx / 2;
    const gz = (hz - 1) / 2;
    if (gx % TERRAIN_CHUNK_SEGS !== 0 && this.isFineQuad(gx - 1, gz) && this.isFineQuad(gx, gz)) return this.vertexH(x, z);
    return (this.vertexH(x, z - half) + this.vertexH(x, z + half)) * 0.5;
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
    const gx = cx * TERRAIN_CHUNK_SEGS + ix;
    const gz = cz * TERRAIN_CHUNK_SEGS + iz;
    if (this.isFineQuad(gx, gz)) {
      const sx = u >= 0.5 ? 1 : 0;
      const sz = v >= 0.5 ? 1 : 0;
      const fu = u * 2 - sx;
      const fv = v * 2 - sz;
      const hx = gx * 2 + sx;
      const hz = gz * 2 + sz;
      const fa = this.meshVertexHeight(hx, hz, chunkSize);
      const fb = this.meshVertexHeight(hx, hz + 1, chunkSize);
      const fd = this.meshVertexHeight(hx + 1, hz, chunkSize);
      if (fu + fv <= 1) return fa + (fd - fa) * fu + (fb - fa) * fv;
      const fc = this.meshVertexHeight(hx + 1, hz + 1, chunkSize);
      return fc + (fb - fc) * (1 - fu) + (fd - fc) * (1 - fv);
    }
    const vh = (px: number, pz: number) => (this.isLakeAt(px, pz) ? -1.8 : this.sample(px, pz));
    // PlaneGeometry splits each quad along the (x0, z0+q)–(x0+q, z0) diagonal.
    const a = vh(x0, z0);
    const b = vh(x0, z0 + q);
    const d = vh(x0 + q, z0);
    if (u + v <= 1) return a + (d - a) * u + (b - a) * v;
    const c = vh(x0 + q, z0 + q);
    return c + (b - c) * (1 - u) + (d - c) * (1 - v);
  }

  public findNearbyWater(x: number, z: number, maxRadius = 36): [number, number] | null {
    if (this.isLakeAt(x, z, 0.22)) return [x, z];
    for (let r = 6; r <= maxRadius; r += 6) {
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const wx = x + Math.cos(a) * r;
        const wz = z + Math.sin(a) * r;
        if (wx < this.minX + 10 || wx > this.maxX - 10 || wz < this.minZ + 10 || wz > this.maxZ - 10) continue;
        if (this.isLakeAt(wx, wz, 0.16)) return [wx, wz];
      }
    }
    return null;
  }

  public findNearbyShore(x: number, z: number, maxRadius = 60): [number, number] | null {
    if (!this.isLakeAt(x, z, 0.45)) return [x, z];
    for (let r = 6; r <= maxRadius; r += 6) {
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const lx = x + Math.cos(a) * r;
        const lz = z + Math.sin(a) * r;
        if (lx < this.minX + 15 || lx > this.maxX - 15 || lz < this.minZ + 15 || lz > this.maxZ - 15) continue;
        if (!this.isLakeAt(lx, lz, 0.45)) return [lx, lz];
      }
    }
    return null;
  }
}
