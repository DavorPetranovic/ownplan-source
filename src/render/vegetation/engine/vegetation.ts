/**
 * The engine: holds the species on the GPU, plans levels when the camera or the
 * planting changes, and fills the instance buffers. Synchronous: after
 * `update` the next render is the finished picture.
 *
 * The group must stay at the identity transform: instances are in world mm.
 */
import * as THREE from 'three';
import { CasterPlan, shadowBudget } from './lod/casters';
import { PlantGrid, type PlanView } from './lod/cells';
import { LevelMemory } from './lod/levelMemory';
import { MAX_LEVELS, pixelFactor, shadowLevels, shadowPointBudget, speciesLod } from './lod/planLod';
import { createCasterRoom } from './gpu/draw';
import { createSharedUniforms } from './materials/shared';
import { setWindUniform } from './materials/wind';
import { PutAway } from './putAway';
import { SpeciesLayer } from './speciesLayer';
import {
  INSTANCE_STRIDE,
  LEVEL_VOXEL0,
  QUALITY,
  type DebugView,
  type InstanceData,
  type LightState,
  type PlantAsset,
  type Quality,
  type Vegetation,
  type VegetationOptions,
  type VegetationStats,
} from './types';

/** The sun's apparent width, as a slope: the half-shade at a shadow's edge per mm that it falls. */
const SUN_WIDTH = 0.0094;

/**
 * A map with large texels needs a large bias, which lets light into crowns: at
 * 50 mm plants come out about 8% too bright, from 200 mm on about 17%. The rest
 * of their own shade is then estimated (vegSelfShade).
 */
const mapTrust = (texelMm: number): number => 1 - 0.4 * Math.min(1, Math.max(0, Math.log2(Math.max(texelMm, 1) / 15) / 3));

/** Size of one texel of a light's shadow map on the ground it faces, mm. */
const texelOf = (l: THREE.DirectionalLight): number => 2 / Math.abs(l.shadow.camera.projectionMatrix.elements[0]) / l.shadow.mapSize.x;

function writePlanes(frustum: THREE.Frustum, out: Float64Array): void {
  for (let i = 0; i < 6; i++) {
    const p = frustum.planes[i];
    out[i * 4] = p.normal.x;
    out[i * 4 + 1] = p.normal.y;
    out[i * 4 + 2] = p.normal.z;
    out[i * 4 + 3] = p.constant;
  }
}

/**
 * The near casters are out of date when the eye has gone this share of its
 * distance or turned by this angle (its cosine: 15 and 25 degrees). A part map
 * follows the eye and is drawn anew for that: there the eye alone seldom counts.
 */
const EYE_LEFT = { whole: { went: 0.33, turned: 0.966 }, part: { went: 0.5, turned: 0.906 } };

/** Copy a matrix into a key and say whether it changed. */
function changed(key: Float64Array, at: number, m: THREE.Matrix4): boolean {
  let diff = false;
  for (let i = 0; i < 16; i++) {
    if (key[at + i] !== m.elements[i]) {
      key[at + i] = m.elements[i];
      diff = true;
    }
  }
  return diff;
}

/** The projection's height scale beyond which the eye stands far off (a lens under 2 degrees: the picture of a parallel view). */
const FAR_LENS = 57;

/** One viewer of the planting: the eye, or a mirror. */
interface Viewer {
  grid: PlantGrid;
  /** Camera and target height its plan was made for. */
  key: Float64Array;
  quality: Quality | null;
  /** Number of its view in the species layers; 0 is the eye's. */
  readonly at: number;
  readonly memory: LevelMemory;
}

/** A number of its own for every picture, whatever list it stands in. */
const pictureNumbers = new WeakMap<PlantAsset, number>();
let pictureCount = 0;
const pictureNumber = (a: PlantAsset): number => {
  const known = pictureNumbers.get(a) ?? ++pictureCount;
  pictureNumbers.set(a, known);
  return known;
};

class VegetationEngine implements Vegetation {
  readonly group = new THREE.Group();

  private shared = createSharedUniforms();
  private room = createCasterRoom();
  private quality: Quality;
  private viewQuality: Quality | null = null;
  private assets: PlantAsset[] = [];
  /** One per entry of `assets` as `grid` knows them. */
  private layers: SpeciesLayer[] = [];
  /** Layers of species that stand nowhere now. */
  private readonly idle = new PutAway<PlantAsset, SpeciesLayer>((l) => l.dispose());
  private grid: PlantGrid | null = null;
  /** Who casts into the near map. */
  private casting: CasterPlan | null = null;
  /** Levels in the picture, and in the near map, from before the last change. */
  private readonly memory = new LevelMemory();
  private readonly castMemory = new LevelMemory();
  /** The far casters are everybody: written once per planting. */
  private farFilled = false;
  private source: { data: InstanceData; count: number } = { data: new Float32Array(0), count: 0 };
  private wind = 0;
  private forced: number | null = null;

  private rebuild = false;
  private replan = true;
  private mirrors = new Map<THREE.Camera, Viewer>();
  private filling = 0;
  private recast = true;
  private cameraKey = new Float64Array(33);
  private sunKey = new Float64Array(34);
  /** Place and direction of the eye that the near casters were chosen for, and how far it may go and turn from there. */
  private castFor = new Float64Array(8);
  private hasSun: boolean | null = null;
  private hasFar = false;
  casterVersion = 0;

  private frustum = new THREE.Frustum();
  private matrix = new THREE.Matrix4();
  private view: PlanView = { x: 0, y: 0, z: 0, factor: 1, planes: new Float64Array(24) };
  private eyeView: PlanView = { x: 0, y: 0, z: 0, factor: 1, planes: new Float64Array(24) };
  private sunPlanes = new Float64Array(24);
  private readonly levelSink = (species: number, level: number): Float32Array | null => this.layers[species].levelArray(level, this.filling);
  private last: VegetationStats = {
    instances: 0,
    visible: 0,
    perLevel: [],
    triangles: 0,
    voxels: 0,
    drawCalls: 0,
    planMs: 0,
  };

  constructor(options: VegetationOptions) {
    this.quality = options.quality ?? QUALITY.high;
    this.group.name = 'vegetation';
    this.group.userData.vegetation = true;
    this.group.raycast = () => {};
    this.group.add(...this.room.parts);
  }

  setSpecies(assets: PlantAsset[]): void {
    this.assets = assets.slice();
    this.rebuild = true;
  }

  setInstances(data: InstanceData, count: number): void {
    if (data.length < count * INSTANCE_STRIDE) {
      throw new Error(`vegetation: ${count} instances need ${count * INSTANCE_STRIDE} floats, got ${data.length}`);
    }
    this.source = { data, count };
    this.rebuild = true;
  }

  setQuality(q: Quality): void {
    this.quality = { ...q };
    this.replan = this.recast = true;
  }

  setViewQuality(q: Quality | null): void {
    if (q === this.viewQuality) return;
    this.viewQuality = q;
    this.replan = true;
  }

  setWind(strength: number): void {
    this.wind = strength;
  }

  setDebug(view: DebugView): void {
    this.shared.uVegDebug.value = view === 'level' ? 1 : 0;
  }

  forceLevel(level: number | null): void {
    if (level === this.forced) return;
    this.forced = level;
    this.replan = true;
  }

  update(camera: THREE.PerspectiveCamera, viewportPx: number, light: LightState, timeS: number): void {
    setWindUniform(this.shared.uVegWind, this.wind, timeS);
    const start = performance.now();
    if (this.rebuild) this.build();
    const grid = this.grid;
    if (!grid) return;

    camera.updateMatrixWorld();
    let moved = changed(this.cameraKey, 0, camera.matrixWorld);
    moved = changed(this.cameraKey, 16, camera.projectionMatrix) || moved;
    if (this.cameraKey[32] !== viewportPx) {
      this.cameraKey[32] = viewportPx;
      moved = true;
    }
    const planned = moved || this.replan;
    if (planned) this.plan(grid, camera, viewportPx);
    const cast = this.updateCasters(grid, light);
    if (planned || cast) this.last.planMs = performance.now() - start;
  }

  showMirror(camera: THREE.PerspectiveCamera, viewportPx: number, quality: Quality): void {
    if (this.rebuild) this.build();
    if (!this.grid) return;
    let m = this.mirrors.get(camera);
    if (!m) {
      const taken = new Set([...this.mirrors.values()].map((v) => v.at));
      let free = 1;
      while (taken.has(free)) free++;
      this.mirrors.set(camera, (m = { grid: this.grid.fork(), key: new Float64Array(33), quality: null, at: free, memory: new LevelMemory() }));
    }
    const { at } = m;
    let moved = changed(m.key, 0, camera.matrixWorld);
    moved = changed(m.key, 16, camera.projectionMatrix) || moved;
    if (moved || m.key[32] !== viewportPx || m.quality !== quality) {
      m.key[32] = viewportPx;
      m.quality = quality;
      this.aim(camera, viewportPx);
      m.grid.plan(this.view, quality, this.forced);
      this.filling = at;
      m.grid.fill(this.levelSink);
      this.filling = 0;
      const { counts } = m.grid;
      this.layers.forEach((l, s) => {
        for (let level = 0; level < MAX_LEVELS; level++) l.setLevelCount(level, counts[s * MAX_LEVELS + level], at);
      });
    }
    for (const l of this.layers) l.show(at);
  }

  showEye(): void {
    for (const l of this.layers) l.show(0);
  }

  forgetMirror(camera: THREE.Camera): void {
    const m = this.mirrors.get(camera);
    if (!m) return;
    this.mirrors.delete(camera);
    for (const l of [...this.layers, ...this.idle.values()]) l.releaseView(m.at);
  }

  aimCasters(light: LightState): void {
    if (this.rebuild) this.build();
    if (this.grid) this.updateCasters(this.grid, light);
  }

  stats(): VegetationStats {
    return { ...this.last, perLevel: this.last.perLevel.slice() };
  }

  dispose(): void {
    for (const l of this.layers) {
      this.leave(l);
      l.dispose();
    }
    this.layers = [];
    this.idle.clear();
    this.group.remove(...this.room.parts);
    for (const o of this.room.parts) (o as THREE.Mesh).geometry?.dispose();
    this.mirrors.clear();
    this.grid = this.casting = null;
    this.memory.clear();
    this.castMemory.clear();
    this.assets = [];
    this.source = { data: new Float32Array(0), count: 0 };
  }

  /** Put a layer where it is drawn and where it casts. */
  private enter(l: SpeciesLayer): void {
    this.group.add(...l.objects);
    this.room.casters.add(...l.casters);
  }

  private leave(l: SpeciesLayer): void {
    this.group.remove(...l.objects);
    this.room.casters.remove(...l.casters);
  }

  private build(): void {
    this.rebuild = false;
    this.replan = this.recast = true;
    const had = this.layers.map((l) => pictureNumber(l.asset));
    this.grid?.tell(this.memory, had);
    for (const m of this.mirrors.values()) m.grid.tell(m.memory, had);
    this.casting?.tell(this.castMemory, had);
    const pictures = this.assets.map(pictureNumber);
    const grid = new PlantGrid(
      this.assets.map((a) => speciesLod(a.manifest)),
      this.source.data,
      this.source.count,
    );
    this.grid = grid;
    this.farFilled = false;
    const before = this.casting;
    this.casting = new CasterPlan(
      grid,
      this.assets.map((a) => a.manifest.voxels.levels.map((l) => l.count)),
    );
    if (before) this.casting.adopt(before, this.castMemory, pictures);
    // Every mirror keeps its number, and so its buffers.
    for (const m of this.mirrors.values()) {
      Object.assign(m, { grid: grid.fork(), quality: null });
      m.grid.recall(m.memory, pictures);
    }
    grid.recall(this.memory, pictures);
    const bounds = new THREE.Box3(new THREE.Vector3(...grid.min), new THREE.Vector3(...grid.max));

    // A species keeps its buffers while they hold its plants, also over a time without any.
    const stood = new Map(this.layers.map((l) => [l.asset, l]));
    this.layers = this.assets.map((asset, i) => {
      const need = grid.perSpecies[i];
      const standing = stood.get(asset);
      stood.delete(asset);
      const known = standing ?? this.idle.take(asset);
      if (known && known.capacity >= need) {
        known.setBounds(bounds);
        if (!standing) this.enter(known);
        return known;
      }
      if (known) {
        this.leave(known);
        known.dispose();
      }
      const layer = new SpeciesLayer(asset, Math.max(16, Math.ceil(need * 1.25)), bounds, this.shared);
      this.enter(layer);
      return layer;
    });
    for (const [asset, l] of stood) {
      this.leave(l);
      this.idle.put(asset, l);
    }
  }

  private aim(camera: THREE.PerspectiveCamera, viewportPx: number, view = this.view): void {
    const e = camera.matrixWorld.elements;
    view.x = e[12];
    view.y = e[13];
    view.z = e[14];
    view.factor = pixelFactor(camera.projectionMatrix.elements[5], viewportPx);
    view.farLens = camera.projectionMatrix.elements[5] > FAR_LENS;
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.matrix);
    writePlanes(this.frustum, view.planes);
  }

  private plan(grid: PlantGrid, camera: THREE.PerspectiveCamera, viewportPx: number): void {
    this.replan = false;
    const { last } = this;
    this.aim(camera, viewportPx);
    grid.plan(this.view, this.viewQuality ?? this.quality, this.forced);
    grid.fill(this.levelSink);

    last.instances = grid.count;
    last.visible = grid.visible;
    last.triangles = last.voxels = last.drawCalls = 0;
    let levels = 0;
    for (let s = 0; s < this.layers.length; s++) {
      const m = this.assets[s].manifest;
      for (let level = 0; level < MAX_LEVELS; level++) {
        const n = grid.counts[s * MAX_LEVELS + level];
        last.drawCalls += this.layers[s].setLevelCount(level, n);
        if (level < LEVEL_VOXEL0) last.triangles += n * grid.species[s].triangles[level];
        else last.voxels += n * (m.voxels.levels[level - LEVEL_VOXEL0]?.count ?? 0);
      }
      levels = Math.max(levels, LEVEL_VOXEL0 + m.voxels.levels.length);
      this.layers[s].show(0);
    }
    last.perLevel.length = levels;
    for (let level = 0; level < levels; level++) last.perLevel[level] = grid.perLevel[level];
  }

  /**
   * Who casts, and with what: chosen anew when the sun, the planting or a map
   * has moved, or when the near map stands but the eye it was chosen for has
   * gone elsewhere. The far map holds everybody, at a level per
   * species; the near one those who reach it, each as its shadow needs (lod/casters.ts).
   */
  private updateCasters(grid: PlantGrid, light: LightState): boolean {
    const { sun, sunFar: far } = light;
    const same = !this.recast && this.hasSun === (sun !== undefined) && this.hasFar === (far !== undefined);
    this.hasSun = sun !== undefined;
    this.hasFar = far !== undefined;
    let texelMm = 0;
    let farTexelMm = 0;
    let planes: Float64Array | null = null;
    let moved = false;
    let resized = false;
    if (sun) {
      sun.updateMatrixWorld();
      sun.target.updateMatrixWorld();
      sun.shadow.updateMatrices(sun);
      const c = sun.shadow.camera;
      moved = changed(this.sunKey, 0, c.matrixWorldInverse);
      moved = changed(this.sunKey, 16, c.projectionMatrix) || moved;
      texelMm = texelOf(sun);
      farTexelMm = far ? texelOf(far) : 0;
      resized = this.sunKey[32] !== texelMm || this.sunKey[33] !== farTexelMm;
      this.sunKey[32] = texelMm;
      this.sunKey[33] = farTexelMm;
      this.matrix.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.matrix);
      writePlanes(this.frustum, this.sunPlanes);
      planes = this.sunPlanes;
    }
    const near = this.casting!;
    if (same && !moved && !resized) {
      if (!sun || !far || !light.eye || near.eyeDistance === null || !this.eyeLeft(light.eye)) return false;
      // Only the near map is out of date: it is drawn anew in this frame, where it stands.
      sun.shadow.needsUpdate = true;
    }
    this.recast = false;
    // Where two maps stand, whoever moved one draws it anew already, after a call of `aimCasters`.
    if (!same || !far) this.casterVersion++;
    this.shared.uVegMapTrust.value = mapTrust(texelMm);
    if (far) this.shared.uVegFarTrust.value = mapTrust(farTexelMm);

    // Two maps round the same ball differ by less than a step of their texels.
    const whole = far !== undefined && sun !== undefined && sun.shadow.camera.right > 0.99 * far.shadow.camera.right;
    // Sides only: a plant in front of the light camera can still throw a shadow in.
    // One map alone covers everything and stays when the view moves, so it does not ask who looks.
    near.plan(
      { sides: planes, texelMm, toSun: light.sunDir, softness: far && sun && sun.shadow.radius !== 0 ? SUN_WIDTH : 0, eye: far ? this.casterEye(light) : null, whole },
      shadowBudget(this.quality),
    );
    if (sun && near.eyeDistance !== null) {
      // The size of a part map follows the distance to what one looks at, that of the whole model does not.
      const { went, turned } = whole ? EYE_LEFT.whole : EYE_LEFT.part;
      this.castFor[6] = went * Math.max(near.eyeDistance, sun.shadow.camera.right / (whole ? 2 : 1));
      this.castFor[7] = turned;
    }
    near.fill((s) => this.layers[s].nearArray);
    const fresh = far !== undefined && !this.farFilled;
    if (fresh) {
      grid.copyAll((s) => this.layers[s].farArray);
      this.farFilled = true;
    }
    const levels = far ? this.farLevels(grid, farTexelMm) : null;
    this.layers.forEach((l, s) => {
      l.setNearCasters(near.counts, s * MAX_LEVELS, grid.meanScale[s], texelMm, far && sun ? sun.shadow.camera : null);
      l.setFarCasters(levels ? grid.perSpecies[s] : 0, levels ? levels[s] : 0, grid.meanScale[s], farTexelMm, fresh);
    });
    return true;
  }

  /** Who looks at the shadows, or null when nobody says. */
  private casterEye({ eye, eyePx }: LightState): PlanView | null {
    if (!eye || !eyePx) return null;
    eye.updateMatrixWorld();
    this.aim(eye, eyePx, this.eyeView);
    const e = eye.matrixWorld.elements;
    this.castFor.set([e[12], e[13], e[14], e[8], e[9], e[10]]);
    return this.eyeView;
  }

  /** Whether the eye has left the place or the direction that the near casters were chosen for. */
  private eyeLeft(eye: THREE.PerspectiveCamera): boolean {
    eye.updateMatrixWorld();
    const e = eye.matrixWorld.elements;
    const [x, y, z, dx, dy, dz, way, turned] = this.castFor;
    return Math.hypot(e[12] - x, e[13] - y, e[14] - z) > way || e[8] * dx + e[9] * dy + e[10] * dz < turned;
  }

  /** Voxel level per species for the map over everything. */
  private farLevels(grid: PlantGrid, texelMm: number): number[] {
    return shadowLevels(
      this.assets.map((a, i) => ({
        cellMm: grid.species[i].cellMm,
        counts: a.manifest.voxels.levels.map((l) => l.count),
        meanScale: grid.meanScale[i],
        plants: grid.perSpecies[i],
      })),
      texelMm,
      shadowPointBudget(this.quality.voxelPx),
    );
  }
}

export function createVegetation(options: VegetationOptions = {}): Vegetation {
  return new VegetationEngine(options);
}
