/**
 * Vegetation engine: shared contract.
 *
 * Pure three.js + TypeScript; nothing here imports the app. World units are
 * millimetres and +Z is up, as in the 3D pane.
 */
import type * as THREE from 'three';

export const PACK_VERSION = 1;

export type PlantKind = 'tree' | 'shrub' | 'plant' | 'grass';
export type MaterialRole = 'wood' | 'leaf' | 'flower';
export type Vec3 = [number, number, number];

/** One texture: a vertical strip of mip levels, level 0 at the top, left aligned. */
export interface PackTexture {
  file: string;
  /** Size of the whole strip. */
  width: number;
  height: number;
  /** Size of each level; the strip height is the sum of the level heights. */
  levels: { width: number; height: number }[];
  /** Colour is dilated under transparent texels and alpha keeps its coverage per level. */
  hasAlpha: boolean;
}

export interface PackMaterial {
  role: MaterialRole;
  /** Index into `textures`, or -1 for a flat colour. */
  texture: number;
  /** Linear multiplier on the texture (or the flat linear colour). */
  color: Vec3;
  alphaCutoff: number;
  roughness: number;
  /** Share of light a lit leaf passes to its far side, 0 for wood. */
  translucency: number;
  /** Optional: typical size of one leaf, mm. Tells the shader when single leaves can be seen. */
  leafMm?: number;
}

export interface PackMeshGroup {
  material: number;
  indexStart: number;
  indexCount: number;
}

/**
 * Mesh vertex, 24 bytes, little endian:
 *   0  uint16 x3  position, normalised over `boundsMm`
 *   6  uint16     ambient occlusion, 0 dark .. 65535 open; its low byte is overwritten once loaded (mesh/crownGaps.ts)
 *   8  int8 x3    geometric normal
 *   11 uint8      wind flex, 0 rigid .. 255 twig tip
 *   12 int8 x3    crown normal (gradient of the plant's own density); see `woodRadius` for wood
 *   15 uint8      random per leaf element (constant over one leaf card)
 *   16 float32 x2 uv (v = 0 at the BOTTOM of the image, wrap = repeat)
 * followed, in the same file, by uint32 indices.
 */
export const MESH_VERTEX_STRIDE = 24;

export interface PackMesh {
  /** 0 = source mesh cleaned; 1 = the same foliage with reduced wood. */
  lod: 0 | 1;
  file: string;
  vertexCount: number;
  indexCount: number;
  groups: PackMeshGroup[];
}

/**
 * Voxel, 12 bytes:
 *   0  uint8 x3  cell index x, y, z inside the plant's voxel cube
 *   3  uint8     ambient occlusion
 *   4  int8 x3   crown-biased normal
 *   7  uint8     translucency (0 for wood)
 *   8  uint8 x3  colour, sRGB encoded, already includes the material colour
 *   11 uint8     wind flex
 * Every stored voxel is drawn opaque: the bake has already dropped voxels by
 * their opacity, and shuffled the rest, so any prefix is an even sample.
 */
export const VOXEL_STRIDE = 12;

export interface PackVoxelLevel {
  /** Cells along the cube edge: 128, 64, 32, 16, 8, 4, 2. */
  res: number;
  /** Edge of one cell, mm. */
  cellMm: number;
  count: number;
  byteOffset: number;
  /** Point size multiplier that makes covered area match the mesh. */
  sizeScale: number;
  /** Luminance gain that makes mean brightness match the mesh. */
  gain: number;
}

export interface PlantManifest {
  version: number;
  id: string;
  kind: PlantKind;
  /** Above-ground height, mm. Origin is the trunk base on the ground. */
  heightMm: number;
  boundsMm: { min: Vec3; max: Vec3 };
  /** Origin (min corner) of the voxel cube. */
  voxelOriginMm: Vec3;
  textures: PackTexture[];
  materials: PackMaterial[];
  meshes: PackMesh[];
  voxels: { file: string; levels: PackVoxelLevel[] };
  /** Radius of the trunk or clump at the ground, for contact shade, mm. */
  baseRadiusMm: number;
  crownRadiusMm: number;
  /**
   * Optional: mesh vertices of wood materials hold their radius at byte 12, where
   * leaves have the crown normal: 19 steps per doubling from 0.2 mm, as code
   * -126 and up; -127 where it is unknown. Lets thin twigs keep a pixel's width.
   */
  woodRadius?: boolean;
  /**
   * Optional: share by which leaf alpha grows (or shrinks) per mip level, so
   * the mesh keeps its covered area as it gets smaller on screen. 0 when absent.
   */
  mipAlpha?: number;
  /**
   * Optional: factor on the estimated sunlight of points no shadow map covers,
   * so the plant is as bright there as inside one. 1 when absent.
   */
  selfSun?: number;
}

/** Decoded plant, ready for the GPU. Views into the fetched buffers, no copies needed. */
export interface PlantAsset {
  manifest: PlantManifest;
  meshes: { lod: 0 | 1; vertices: ArrayBuffer; indices: Uint32Array; info: PackMesh }[];
  voxels: ArrayBuffer;
  /** One per manifest texture; level images in order. */
  textures: { levels: (ImageBitmap | { data: Uint8ClampedArray; width: number; height: number })[] }[];
}

export type FetchBytes = (file: string) => Promise<ArrayBuffer>;

/** Instances as a flat array, INSTANCE_STRIDE floats each. */
export const INSTANCE_STRIDE = 12;
/**
 * x, y, z (mm, ground point), scale, yaw (rad), seed 0..1, tint -1..1, species index,
 * spread (width of the plant against its height, 1 as modelled; 0 reads as 1),
 * lean (rad from upright), lean direction (rad in plan), share of the foliage left out (mesh/crownGaps.ts).
 */
export type InstanceData = Float32Array;

export interface Quality {
  /** Largest size of a voxel on screen, device pixels. 1.5 on a discrete GPU, 3 on a laptop. */
  voxelPx: number;
  /** Triangles the mesh levels may spend per frame; nearest plants first. */
  triangleBudget: number;
  /**
   * What a mesh out of view takes of the budget, as a share of its triangles. 1 (default) holds every
   * level while the viewer turns on his heel; a small budget would be gone before it came to what he sees.
   */
  outOfView?: number;
  /** Share of that budget for light meshes before any plant gets its full one: more where voxels are coarse. */
  lightShare: number;
  /** Below this size in device pixels (the larger of height and spread) a tree or shrub is never a mesh. */
  minMeshPx: number;
  /** The same for strap-leaf plants and grasses, whose long leaves break into dots as voxels. */
  minFinePx: number;
  /** Near plants smaller than this on screen, device pixels, are left out. Default 0: none. */
  dropPx?: number;
}

export const QUALITY: Record<'high' | 'laptop', Quality> = {
  high: { voxelPx: 2, triangleBudget: 8_000_000, lightShare: 0.6, minMeshPx: 110, minFinePx: 40 },
  laptop: { voxelPx: 2.8, triangleBudget: 2_500_000, outOfView: 0.1, lightShare: 0.9, minMeshPx: 140, minFinePx: 50 },
};

/**
 * What a laptop draws while the camera moves, with the same shadows. All
 * triangles go to light meshes in view: as voxels a large crown falls into
 * blocks, for the finest there are stand several of its large pixels wide.
 */
export const MOVING_QUALITY: Quality = { ...QUALITY.laptop, voxelPx: 3.6, triangleBudget: 900_000, outOfView: 0, lightShare: 1 };

/**
 * What a picture for a sheet draws (render/picture). It has several times the pixels of a view, so far more plants
 * are large enough for a mesh, and one frame may take its time: none may run out of budget and stand in squares.
 */
export const STILL_QUALITY: Quality = { ...QUALITY.high, triangleBudget: 40_000_000, outOfView: 0 };

/**
 * The same for plants seen in a mirror. A pane shows less of the light and is
 * looked through as well, so half the detail passes; plants of a few pixels go.
 */
export const MIRROR_QUALITY: Record<'high' | 'laptop', Quality> = {
  high: { voxelPx: 3, triangleBudget: 600_000, outOfView: 0, lightShare: 1, minMeshPx: 230, minFinePx: 90, dropPx: 5 },
  laptop: { voxelPx: 3.6, triangleBudget: 150_000, outOfView: 0, lightShare: 1, minMeshPx: 320, minFinePx: 120, dropPx: 6 },
};

/** Level codes used by the planner: 0 and 1 are meshes, 2.. index voxel levels from finest. */
export const LEVEL_MESH0 = 0;
export const LEVEL_MESH1 = 1;
export const LEVEL_VOXEL0 = 2;

export interface VegetationStats {
  instances: number;
  visible: number;
  /** Visible plants per level code. */
  perLevel: number[];
  triangles: number;
  voxels: number;
  drawCalls: number;
  planMs: number;
}

export interface LightState {
  /** Unit vector from the scene towards the sun. */
  sunDir: THREE.Vector3;
  /**
   * The scene's shadow light. When given, only plants that can shade its
   * shadow frustum are cast, at a level that suits its texel. Without it every
   * plant casts, at a fixed medium level. `shadow.radius` is read as the app's
   * two-map shader does: 0 = all edges alike, else they soften with the height they fall from.
   */
  sun?: THREE.DirectionalLight;
  /**
   * A second light from the same direction whose map covers the whole scene
   * where the first one ends. With it every plant casts, so either map can be
   * drawn at any time.
   */
  sunFar?: THREE.DirectionalLight;
  /**
   * Who looks, and the height of the whole picture in device pixels. Read when
   * the near map of two moves: the shadows before the eye get the finest casters.
   * Where that map stands while the eye goes elsewhere they may be chosen anew,
   * and `sun.shadow.needsUpdate` is set.
   */
  eye?: THREE.PerspectiveCamera;
  eyePx?: number;
}

export type DebugView = 'off' | 'level';

export interface VegetationOptions {
  quality?: Quality;
}

/** The engine's public face (engine/index.ts exports `createVegetation`). */
export interface Vegetation {
  /** Add to the scene. Bounds, shadows and draw ranges are managed inside. */
  readonly group: THREE.Group;
  setSpecies(assets: PlantAsset[]): void;
  setInstances(data: InstanceData, count: number): void;
  setQuality(q: Quality): void;
  /** Another detail for the picture alone, such as while the camera moves; shadows stay as they are. null = as `setQuality` says. */
  setViewQuality(q: Quality | null): void;
  setWind(strength: number): void;
  setDebug(view: DebugView): void;
  /** Force every plant to one level code, or null for the planner. */
  forceLevel(level: number | null): void;
  /**
   * Choose levels and fill instance buffers for this camera. Synchronous and
   * complete: what it leaves behind is the finished picture for this frame.
   * `viewportPx` is the drawing buffer height in device pixels.
   */
  update(camera: THREE.PerspectiveCamera, viewportPx: number, light: LightState, timeS: number): void;
  /**
   * The same for a mirror in the frame that `update` began: own levels and own
   * buffers, kept by the camera object. Draws them until `showEye`.
   */
  showMirror(camera: THREE.PerspectiveCamera, viewportPx: number, quality: Quality): void;
  /** Draw what `update` planned again. */
  showEye(): void;
  /** Free what was kept for a mirror's camera. */
  forgetMirror(camera: THREE.Camera): void;
  /**
   * Choose who casts for where the sun's maps stand. `update` does it too; a map
   * moved after that, and drawn only then, needs this call before it is drawn.
   */
  aimCasters(light: LightState): void;
  stats(): VegetationStats;
  /** Rises whenever what the plants cast changes: a shadow map drawn before that is out of date. */
  readonly casterVersion: number;
  dispose(): void;
}
