/**
 * Lawn and meadow. Blades stand at places fixed by their world tile and index,
 * so nothing slides or is rewritten when the camera moves: each frame only
 * chooses which tiles to draw and how many blades of each, and the shader
 * fades every blade by its own rank and distance.
 *
 * World units mm, +Z up; the group must stay at the origin, unturned.
 */
import * as THREE from 'three';
import { createWindUniform, setWindUniform, type WindUniform } from '../materials/wind';
import type { LightState } from '../types';
import type { ContactShade } from '../ground/contactShade';
import {
  createGrassLod, createGrassLook, createShadeUniforms, setShade,
  type GrassLod, type GrassLook, type GrassLookOptions, type GrassMode, type GrassStyle,
} from '../ground/look';
import { toPolygon, toPolygons, type Area, type Areas, type Polygon } from '../ground/polygon';
import { ENGINE_FLAGS, targetSamples } from '../gpu/draw';
import { PART_OF, SINK, TAPER, bladeMaterial, type Layer, type MeadowPart } from './bladeShader';
import { BladeShapes, bladeTemplate, headTemplate, type Template } from './bladeShapes';
import { bladesNeeded, densityAt } from './placement';
import { EDGE_ROW, GrassTiles, TILE_EDGE, TILE_OUT } from './tiles';

export type { Area, Areas, Polygon, Pt, Rect } from '../ground/polygon';
export type { FlowerKind, FlowerShare, GrassMode, GrassStyle } from '../ground/look';

export type GrassQuality = 'high' | 'laptop';

export interface GrassOptions {
  mode: GrassMode;
  /**
   * One outline or many; where they overlap, grass stands once. They may cover a
   * whole site: only tiles near the eye are ever worked out.
   */
  area: Areas;
  /** Paths, beds, buildings: no blade stands in or leans over them. */
  holes?: readonly Area[];
  /** Open ground within holes: what stands there is what would without that hole. */
  islands?: readonly Area[];
  /** Ground height in mm; sampled once at the corners of each tile. Default flat at 0. */
  heightAt?: (x: number, y: number) => number;
  seed?: number;
  quality?: GrassQuality;
  look?: GrassLookOptions;
  /** Colours and distances to use in place of new ones, when a ground already holds them. */
  share?: { look: GrassLook; lod: GrassLod };
  /** Share the vegetation engine's wind; then its owner advances it and setWind is not used. */
  wind?: WindUniform;
  /** The blade shapes of every grass that is given the same ones. Their owner has them in the scene and frees them. */
  shapes?: BladeShapes;
}

export interface GrassStats {
  tiles: number;
  /** Blades, seed heads and flowers sent to the GPU. */
  blades: number;
  triangles: number;
  drawCalls: number;
  updateMs: number;
}

export interface Grass {
  readonly group: THREE.Group;
  /** Hand both to createGround({ grass }) so that ground and blades agree. */
  readonly look: GrassLook;
  readonly lod: GrassLod;
  /**
   * Synchronous and complete. `viewportPx` is the drawing buffer height in device
   * pixels. Call it every frame, also far above the ground: the first call
   * readies every shader and buffer, so that walking in later does not stall.
   */
  update(camera: THREE.PerspectiveCamera, viewportPx: number, light: LightState | null, timeS: number): void;
  /**
   * The same blades for a mirror in the frame that `update` began, thinner and
   * with buffers of its own, kept by the camera object. Draws them until `showEye`.
   */
  showMirror(camera: THREE.PerspectiveCamera, viewportPx: number): void;
  /** Draw what `update` planned again. */
  showEye(): void;
  /** Free what was kept for a mirror's camera. */
  forgetMirror(camera: THREE.Camera): void;
  /** New outlines, e.g. after an edit. Shaders and buffers stay. Not needed to walk. */
  setArea(area: Areas, holes?: readonly Area[], heightAt?: (x: number, y: number) => number, islands?: readonly Area[]): void;
  setWind(strength: number): void;
  /** What grows here: heights, flowers, dryness and so on. Cheap: no new shaders, no new buffers. */
  setStyle(style: GrassStyle): void;
  /**
   * 0..1 share of the short blades to draw; the rest grow wider, so cover stays.
   * Tufts, seed heads and flowers of a meadow all stay: one would miss them.
   * `hold` >= 1 is how many times wider a pixel is than at rest: stems and heads
   * thinner than that keep the weight they had there, or they break into dots.
   */
  setDensity(share: number, hold?: number): void;
  setQuality(q: GrassQuality): void;
  setContactShade(shade: ContactShade | null, direct?: number): void;
  readonly stats: GrassStats;
  /** Leaves shapes that were handed in to their owner. */
  dispose(): void;
}

interface Shape {
  segs: number;
  /** Used up to this distance, mm at a 45 degree lens. */
  until: number;
}

/** What a blade of few segments lacks in area against a smooth one. */
const gainOf = (mode: GrassMode, segs: number): number => {
  const area = (n: number): number => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += (TAPER[mode](i / n) + (i + 1 < n ? TAPER[mode]((i + 1) / n) : 0)) / (2 * n);
    return sum;
  };
  return area(64) / area(segs);
};

interface LayerSpec {
  layer: Layer;
  part?: MeadowPart;
  /** Per tile at full density. */
  full: number;
  shapes: Shape[];
  /** Full density out to `near` mm, then falling with this power of the distance. */
  curve: { near: number; power: number };
  /** Shrink start and end, mm. */
  fade: [number, number];
}

interface ModeSpec {
  tile: number;
  /** Tallest plant and furthest lean from the tile as shares of the tall blade, and a fixed part of the lean (mm). */
  tall: number;
  reach: [number, number];
  flatten: [number, number];
  layers: LayerSpec[];
}

const HEAD_SHAPES: Shape[] = [
  { segs: 2, until: 5000 },
  { segs: 1, until: Infinity },
];

const MEADOW_BLADES: LayerSpec = {
  layer: 'blade', full: 26000, curve: { near: 2800, power: 1.3 }, fade: [62000, 100000],
  shapes: [
    { segs: 8, until: 2200 },
    { segs: 4, until: 6000 },
    { segs: 2, until: 16000 },
    { segs: 1, until: Infinity },
  ],
};

const MODES: Record<GrassMode, ModeSpec> = {
  lawn: {
    tile: 1000,
    tall: 1.3,
    reach: [1.1, 20],
    flatten: [3500, 18000],
    layers: [
      {
        layer: 'blade', full: 9600, curve: { near: 2200, power: 1 }, fade: [22000, 46000],
        shapes: [
          { segs: 4, until: 1700 },
          { segs: 2, until: 5200 },
          { segs: 1, until: Infinity },
        ],
      },
    ],
  },
  meadow: {
    tile: 3000,
    tall: 2.4,
    reach: [1.3, 120],
    flatten: [6000, 32000],
    layers: [
      { ...MEADOW_BLADES, part: 'tufts' },
      { ...MEADOW_BLADES, part: 'sward' },
      {
        layer: 'seed', full: 420, curve: { near: 15000, power: 1.5 }, fade: [50000, 85000],
        shapes: HEAD_SHAPES,
      },
      {
        layer: 'flower', full: 260, curve: { near: 20000, power: 1.4 }, fade: [60000, 100000],
        shapes: HEAD_SHAPES,
      },
    ],
  },
};

interface Share {
  blades: number;
  near: number;
  range: number;
  /** Power of the thinning, where it is not the layer's own. */
  power?: number;
  /** Widest blade, device pixels. */
  widest: number;
}
/**
 * What a laptop changes: blades in all, where thinning starts and how fast it
 * goes, and how far blades reach. A thinned blade never grows wider than
 * `widest`, or it looks like paper: the cover it then lacks is the ground's.
 */
const QUALITIES: Record<GrassQuality, Record<GrassMode, Share>> = {
  high: { lawn: { blades: 1, near: 1, range: 1, widest: 1.6 }, meadow: { blades: 1, near: 1, range: 1, widest: 1.6 } },
  laptop: {
    lawn: { blades: 0.42, near: 0.8, range: 0.36, widest: 2.2 },
    meadow: { blades: 0.3, near: 0.5, range: 0.6, power: 1.3, widest: 2.3 },
  },
};

/** Blades in a mirror. They stand thin and wide: the pane lets half of them through at most. */
const MIRROR_QUALITIES: Record<GrassQuality, Record<GrassMode, Share>> = {
  high: {
    lawn: { blades: 0.16, near: 0.6, range: 0.3, widest: 2.4 },
    meadow: { blades: 0.15, near: 0.5, range: 0.4, widest: 2.6 },
  },
  laptop: {
    lawn: { blades: 0, near: 1, range: 0.3, widest: 2.2 },
    meadow: { blades: 0.12, near: 0.5, range: 0.4, widest: 2.6 },
  },
};

/** Distances stretch by the lens, at most this much. */
const LENS_MAX = 2.2;

/** Blades sink at their own distance, up to this much beyond the stated one. */
const REACH_OUT = 1 / (1 - SINK / 2);

/** Draw counts come in steps of this ratio, one draw call per step in use. */
const STEP = 0.78;
const STRIDE = 9;
/** Tiles are drawn near to far in this many bins of distance. */
const BINS = 256;

const blade = (s: LayerSpec): boolean => s.layer === 'blade';

/**
 * While blades are thinned, those between the tufts of a meadow pay for the tufts
 * and heads that all stay: this share of the density asked for, and of their reach.
 */
const SWARD = { share: 0.35, reach: 0.4 };
/** And every blade changes to its plainer shapes at this share of the usual distance. */
const PLAIN_SHAPES = 0.4;

/** One draw call: the first `count` blades of a list of tiles. */
class Batch {
  readonly mesh: THREE.Mesh;
  private data: Float32Array;
  private buffer: THREE.InstancedInterleavedBuffer;
  private geometry: THREE.InstancedBufferGeometry;
  private readonly range = { start: 0, count: 0 };
  used = 0;

  constructor(
    private readonly t: Template,
    material: THREE.Material,
    readonly blades: number,
    /** Where the grass stands: the vertices are codes, not places. */
    private readonly bounds: THREE.Box3,
    samples: { value: number } | null,
  ) {
    this.data = new Float32Array(64 * STRIDE);
    [this.buffer, this.geometry] = this.build();
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.raycast = () => {};
    Object.assign(this.mesh.userData, ENGINE_FLAGS);
    if (samples) this.mesh.onBeforeRender = (renderer) => void (samples.value = targetSamples(renderer));
  }

  private build(): [THREE.InstancedInterleavedBuffer, THREE.InstancedBufferGeometry] {
    const b = new THREE.InstancedInterleavedBuffer(this.data, STRIDE);
    b.setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.InstancedBufferGeometry();
    g.setIndex(this.t.index);
    g.setAttribute('position', this.t.position);
    if (this.t.head) g.setAttribute('aHead', this.t.head);
    g.setAttribute('aTile', new THREE.InterleavedBufferAttribute(b, 2, 0));
    g.setAttribute('aGround', new THREE.InterleavedBufferAttribute(b, 4, 2));
    g.setAttribute('aClip', new THREE.InterleavedBufferAttribute(b, 3, 6));
    g.setDrawRange(0, this.blades * this.t.perBlade);
    g.boundingBox = this.bounds;
    g.boundingSphere = this.bounds.getBoundingSphere(new THREE.Sphere());
    return [b, g];
  }

  push(i: number, j: number, tiles: GrassTiles, s: number): void {
    if ((this.used + 1) * STRIDE > this.data.length) {
      const old = this.geometry;
      const bigger = new Float32Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
      [this.buffer, this.geometry] = this.build();
      this.mesh.geometry = this.geometry;
      releaseInstances(old);
    }
    const d = this.data;
    const o = this.used++ * STRIDE;
    const g = tiles.ground;
    const edge = tiles.state[s] === TILE_EDGE;
    d[o] = i;
    d[o + 1] = j;
    d[o + 2] = g[4 * s];
    d[o + 3] = g[4 * s + 1];
    d[o + 4] = g[4 * s + 2];
    d[o + 5] = g[4 * s + 3];
    d[o + 6] = edge ? tiles.first[s] : 0;
    d[o + 7] = edge ? tiles.areaEdges[s] * 4096 + tiles.holeEdges[s] : 0;
    d[o + 8] = edge ? tiles.sum[s] : 1;
  }

  /** `ready` lets the renderer prepare the batch although it has nothing to draw. */
  finish(ready: boolean): void {
    this.mesh.visible = this.used > 0 || ready;
    this.geometry.instanceCount = this.used;
    if (!this.used) return;
    this.range.count = this.used * STRIDE;
    this.buffer.updateRanges.length = 0;
    this.buffer.updateRanges.push(this.range);
    this.buffer.needsUpdate = true;
  }

  boundsChanged(): void {
    this.bounds.getBoundingSphere(this.geometry.boundingSphere!);
  }

  /** Frees what is this batch's own. */
  release(): void {
    this.mesh.removeFromParent();
    releaseInstances(this.geometry);
  }
}

/** Frees the instance buffer only; the blade template is shared with other batches. */
function releaseInstances(g: THREE.InstancedBufferGeometry): void {
  g.setIndex(null);
  g.deleteAttribute('position');
  g.deleteAttribute('aHead');
  g.dispose();
}

interface LayerState {
  spec: LayerSpec;
  materials: THREE.MeshStandardMaterial[];
  shapeUniforms: { value: THREE.Vector4 }[];
  /** Near, power, share at the eye, widest blade. */
  curve: { value: THREE.Vector4 };
  headCurve: { value: THREE.Vector3 };
  lod: { value: THREE.Vector4 };
  templates: (Template | undefined)[];
  /** Width gain per shape. */
  gains: number[];
  steps: number[];
  /** The ranks it draws of every PART_OF: the first, and how many. */
  part: { value: THREE.Vector2 };
}

/** What one viewer has of the blades: the eye, or a mirror. */
interface Viewer {
  group: THREE.Group;
  /** Per layer, per shape, per count step. */
  batches: (Batch | undefined)[][][];
  camera: THREE.PerspectiveCamera | null;
  px: number;
  share: Share;
}

export function createGrass(o: GrassOptions): Grass {
  const spec = MODES[o.mode];
  const look = o.share?.look ?? createGrassLook(o.mode, { seed: o.seed, ...o.look });
  const lod = o.share?.lod ?? createGrassLod();
  const shade = createShadeUniforms();
  const wind = o.wind ?? createWindUniform();
  const group = new THREE.Group();
  group.name = `grass-${o.mode}`;

  const shapes = o.shapes ?? new BladeShapes();
  if (!o.shapes) group.add(shapes.keeper);

  const samples = { value: 1 };
  const hold = { value: 1 };
  const corner = new THREE.Vector3();
  const bounds = new THREE.Box3();

  const furthest = Math.max(...spec.layers.map((l) => l.fade[1])) * LENS_MAX * REACH_OUT;
  /** Tallest plant and furthest lean, mm, by the heights in force. */
  const tall = (): number => look.style.heightMm[1] * spec.tall;
  const reach = (): number => look.style.heightMm[1] * spec.reach[0] + spec.reach[1];
  let heightAt = o.heightAt;
  const tiles = new GrassTiles(spec.tile, reach() + 50, 2 ** Math.ceil(Math.log2((2 * furthest) / spec.tile + 4)), (x, y) => heightAt?.(x, y) ?? 0);
  const viewers: Viewer[] = [];
  let outlines: [areas: Polygon[], holes: Polygon[], islands: Polygon[]] = [[], [], []];
  const layers: LayerState[] = [];
  const lay = (): void => {
    tiles.setOutlines(outlines[0], outlines[1], reach() + 50, outlines[2]);
    // Heights are read along the outline: enough for a box that only says where the grass is.
    bounds.makeEmpty();
    for (const ring of outlines[0]) for (const [x, y] of ring) bounds.expandByPoint(corner.set(x, y, heightAt?.(x, y) ?? 0));
    if (!bounds.isEmpty()) bounds.max.z += tall();
    for (const v of viewers) for (const b of v.batches.flat(2)) b?.boundsChanged();
  };
  const setArea: Grass['setArea'] = (area, holes = [], ground, islands = []) => {
    if (ground) heightAt = ground;
    outlines = [toPolygons(area), holes.map(toPolygon), islands.map(toPolygon)];
    lay();
  };
  setArea(o.area, o.holes, undefined, o.islands);
  const edgeTexture = (): THREE.DataTexture =>
    new THREE.DataTexture(tiles.edges, EDGE_ROW, tiles.edges.length / (4 * EDGE_ROW), THREE.RGBAFormat, THREE.FloatType);
  const edges = { value: edgeTexture() };

  layers.push(...spec.layers.map((l): LayerState => {
    const curve = { value: new THREE.Vector4(l.curve.near, l.curve.power, 1, 2) };
    const headCurve = { value: new THREE.Vector3(l.curve.near, l.curve.power, 1) };
    const layerLod = { value: new THREE.Vector4() };
    const part = { value: new THREE.Vector2(0, PART_OF) };
    const shapeUniforms = l.shapes.map(() => ({ value: new THREE.Vector4() }));
    const materials = l.shapes.map((_, k) =>
      bladeMaterial({
        mode: o.mode,
        layer: l.layer,
        part: l.part,
        uniforms: {
          ...look.uniforms,
          uVgPx: lod.uniforms.uVgPx,
          ...shade,
          uVegWind: wind,
          uVgEdges: edges,
          uVgTile: { value: spec.tile },
          uVgFull: { value: l.full },
          uVgShape: shapeUniforms[k],
          uVgCurve: l.layer === 'blade' ? curve : lod.uniforms.uVgCurve,
          uVgHeadCurve: headCurve,
          uVgLod: layerLod,
          uVgSamples: samples,
          uVgHold: hold,
          uVgPart: part,
        },
      }),
    );
    const steps: number[] = [l.full];
    while (steps[steps.length - 1] > 12) steps.push(Math.ceil(steps[steps.length - 1] * STEP));
    return {
      spec: l, materials, shapeUniforms, curve, headCurve, lod: layerLod, steps, part,
      templates: l.shapes.map(() => undefined),
      gains: l.shapes.map((s) => (l.layer === 'blade' ? gainOf(o.mode, s.segs) : 1)),
    };
  }));

  const template = (l: LayerState, k: number): Template => {
    let t = l.templates[k];
    if (!t) {
      const s = l.spec;
      const name = `${s.layer}-${s.shapes[k].segs}-${s.full}`;
      const { layer } = s;
      l.templates[k] = t = shapes.take(name, () => (layer === 'blade' ? bladeTemplate(s.shapes[k].segs, s.full) : headTemplate(layer, s.full, k > 0)));
    }
    return t;
  };

  const viewer = (share: Share): Viewer => {
    const v: Viewer = { group: new THREE.Group(), batches: spec.layers.map((l) => l.shapes.map(() => [])), camera: null, px: 1, share };
    v.group.name = 'view';
    viewers.push(v);
    group.add(v.group);
    return v;
  };
  let density = 1;
  let quality = o.quality ?? 'high';
  const own = viewer(QUALITIES[quality][o.mode]);
  const mirrors = new Map<THREE.Camera, Viewer>();
  let windStrength = 0;
  const stats: GrassStats = { tiles: 0, blades: 0, triangles: 0, drawCalls: 0, updateMs: 0 };
  const frustum = new THREE.Frustum();
  const matrix = new THREE.Matrix4();
  const box = new THREE.Box3();
  const eye = new THREE.Vector3();
  /** Tiles in view: their place, slot, distance and bin. */
  let room = 1024;
  let seenI = new Int32Array(room);
  let seenJ = new Int32Array(room);
  let seenSlot = new Int32Array(room);
  let seenD = new Float32Array(room);
  let order = new Int32Array(room);
  const bins = new Int32Array(BINS + 1);
  let first = true;

  const grow = (): void => {
    room *= 2;
    const wider = <T extends Int32Array | Float32Array>(a: T, b: T): T => (b.set(a), b);
    seenI = wider(seenI, new Int32Array(room));
    seenJ = wider(seenJ, new Int32Array(room));
    seenSlot = wider(seenSlot, new Int32Array(room));
    seenD = wider(seenD, new Float32Array(room));
    order = new Int32Array(room);
  };

  const batchOf = (v: Viewer, at: number, k: number, step: number): Batch => {
    const l = layers[at];
    const list = v.batches[at][k];
    let batch = list[step];
    if (!batch) {
      batch = new Batch(template(l, k), l.materials[k], l.steps[step], bounds, l.spec.layer === 'blade' ? null : samples);
      list[step] = batch;
      v.group.add(batch.mesh);
    }
    return batch;
  };

  /** Whether a viewer has any blades: those in tufts outlast every thinning. */
  const grows = (share: Share): boolean => share.blades > 0 && (density > 0 || o.mode === 'meadow');

  /** Sets the distances shared by blades and ground for a viewer; returns how far its blades reach. */
  const aim = ({ camera, px, share: s0 }: Viewer): number => {
    if (!camera) return 0;
    // Lens: distances count as seen through a 45 degree lens, so a long lens sees blades further out.
    const half = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom;
    const lens = Math.min(LENS_MAX, Math.max(0.4, 0.41421 / half));
    const range = lens * s0.range;
    // From the projection, which a mirror crops together with its target.
    lod.uniforms.uVgPx.value = 2 / (Math.abs(camera.projectionMatrix.elements[5]) * Math.max(1, px));
    lod.uniforms.uVgBlades.value = grows(s0) ? 1 : 0;
    const main = spec.layers[0];
    lod.uniforms.uVgLod.value.set(main.fade[0] * range, main.fade[1] * range, spec.flatten[0] * range, spec.flatten[1] * range);

    // Counted as the shader compares: the share in tufts, in whole ranks.
    const tufted = Math.min(PART_OF, Math.max(0, Math.ceil(PART_OF * look.uniforms.uVgTall.value.w - 1e-4)));
    const thin = density < 1;
    let far = 0;
    for (const l of layers) {
      const s = l.spec;
      if (s.part) l.part.value.set(s.part === 'tufts' ? 0 : tufted, s.part === 'tufts' ? tufted : PART_OF - tufted);
      const sward = thin ? density * SWARD.share : 1;
      const thinned = s.part === 'sward' ? sward : blade(s) && !s.part ? density : 1;
      const reach = range * (thin && s.part === 'sward' ? SWARD.reach : 1);
      far = Math.max(far, s.fade[1] * range);
      const power = (blade(s) && s0.power) || s.curve.power;
      const share = blade(s) ? s0.blades : Math.sqrt(s0.blades);
      l.curve.value.set(s.curve.near * lens * s0.near, power, thinned * share, s0.widest);
      l.headCurve.value.copy(l.curve.value as unknown as THREE.Vector3);
      // The ground answers for what all blades together leave open.
      if (blade(s)) lod.uniforms.uVgCurve.value.copy(l.curve.value).setZ(share * (s.part ? THREE.MathUtils.lerp(sward, 1, tufted / PART_OF) : density));
      l.lod.value.set(s.fade[0] * reach, s.fade[1] * reach, spec.flatten[0] * range, spec.flatten[1] * range);
      s.shapes.forEach((shape, k) =>
        l.shapeUniforms[k].value.set(shape.segs, Math.min(shape.until, 1e9) * lens * (thin ? PLAIN_SHAPES : 1), l.gains[k], l.gains[k + 1] ?? l.gains[k]),
      );
    }
    return far * REACH_OUT;
  };

  /** Chooses the tiles a viewer sees and fills its buffers. */
  const plan = (v: Viewer): void => {
    const camera = v.camera!;
    eye.setFromMatrixPosition(camera.matrixWorld);
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(matrix);
    const far = aim(v);
    for (const b of v.batches.flat(2)) if (b) b.used = 0;

    const t = spec.tile;
    const out = reach();
    const top = tall();
    const heads = look.uniforms.uVgHeads.value;
    const b = tiles.bounds;
    const i0 = Math.floor(Math.max(b.minX, eye.x - far) / t);
    const i1 = Math.floor(Math.min(b.maxX, eye.x + far) / t);
    const j0 = Math.floor(Math.max(b.minY, eye.y - far) / t);
    const j1 = Math.floor(Math.min(b.maxY, eye.y + far) / t);
    let seen = 0;
    let blades = 0;
    let triangles = 0;
    if (grows(v.share)) {
      bins.fill(0);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const dx = Math.max(i * t - out - eye.x, 0, eye.x - (i + 1) * t - out);
          const dy = Math.max(j * t - out - eye.y, 0, eye.y - (j + 1) * t - out);
          const flatD = dx * dx + dy * dy;
          if (flatD > far * far) continue;
          const s = tiles.at(i, j);
          if (tiles.state[s] === TILE_OUT) continue;
          const g = tiles.ground;
          const low = Math.min(g[4 * s], g[4 * s + 1], g[4 * s + 2], g[4 * s + 3]);
          const high = Math.max(g[4 * s], g[4 * s + 1], g[4 * s + 2], g[4 * s + 3]) + top;
          const dz = Math.max(low - eye.z, 0, eye.z - high);
          const d = Math.sqrt(flatD + dz * dz);
          if (d > far) continue;
          box.min.set(i * t - out, j * t - out, low);
          box.max.set((i + 1) * t + out, (j + 1) * t + out, high);
          if (!frustum.intersectsBox(box)) continue;
          if (seen === room) grow();
          seenI[seen] = i;
          seenJ[seen] = j;
          seenSlot[seen] = s;
          seenD[seen++] = d;
          bins[1 + Math.min(BINS - 1, Math.floor((d / far) * BINS))]++;
        }
      }
      // Near tiles first, so the depth test saves hidden blades behind them.
      for (let n = 1; n <= BINS; n++) bins[n] += bins[n - 1];
      for (let n = 0; n < seen; n++) order[bins[Math.min(BINS - 1, Math.floor((seenD[n] / far) * BINS))]++] = n;
      for (let m = 0; m < seen; m++) {
        const n = order[m];
        const d = seenD[n];
        for (let at = 0; at < layers.length; at++) {
          const l = layers[at];
          const s = l.spec;
          if (d > l.lod.value.y * REACH_OUT) continue;
          if ((s.layer === 'seed' && heads.x <= 0) || (s.layer === 'flower' && heads.y <= 0)) continue;
          const ranks = l.part.value.y;
          if (ranks <= 0) continue;
          const all = bladesNeeded(s.full, densityAt(l.curve.value.x, l.curve.value.y, d, l.curve.value.z));
          if (all <= 0) continue;
          const need = Math.ceil(all / PART_OF) * ranks;
          let step = 0;
          while (step + 1 < l.steps.length && l.steps[step + 1] >= need) step++;
          let k = 0;
          while (d > l.shapeUniforms[k].value.y) k++;
          const batch = batchOf(v, at, k, step);
          batch.push(seenI[n], seenJ[n], tiles, seenSlot[n]);
          blades += l.steps[step];
          triangles += (l.steps[step] * template(l, k).perBlade) / 3;
        }
      }
    }
    if (tiles.changed) {
      if (edges.value.image.data !== (tiles.edges as unknown)) {
        edges.value.dispose();
        edges.value = edgeTexture();
      }
      edges.value.needsUpdate = true;
      tiles.changed = false;
    }
    if (first) layers.forEach((l, at) => l.spec.shapes.forEach((_, k) => batchOf(v, at, k, l.steps.length - 1)));
    let drawCalls = 0;
    for (const batch of v.batches.flat(2)) {
      if (!batch) continue;
      batch.finish(first);
      if (batch.used) drawCalls++;
    }
    first = false;
    if (v !== own) return;
    stats.tiles = seen;
    stats.blades = blades;
    stats.triangles = triangles;
    stats.drawCalls = drawCalls;
  };

  const show = (v: Viewer): void => {
    for (const other of viewers) other.group.visible = other === v;
  };

  const update: Grass['update'] = (camera, viewportPx, _light, timeS) => {
    const began = performance.now();
    if (!o.wind) setWindUniform(wind, windStrength, timeS);
    camera.updateMatrixWorld();
    Object.assign(own, { camera, px: viewportPx });
    plan(own);
    show(own);
    stats.updateMs = performance.now() - began;
  };

  return {
    group,
    look,
    lod,
    stats,
    update,
    showMirror(camera, viewportPx) {
      let v = mirrors.get(camera);
      if (!v) mirrors.set(camera, (v = viewer(MIRROR_QUALITIES[quality][o.mode])));
      Object.assign(v, { camera, px: viewportPx });
      plan(v);
      show(v);
    },
    showEye() {
      aim(own);
      show(own);
    },
    forgetMirror(camera) {
      const v = mirrors.get(camera);
      if (!v) return;
      mirrors.delete(camera);
      viewers.splice(viewers.indexOf(v), 1);
      for (const b of v.batches.flat(2)) b?.release();
      v.group.removeFromParent();
    },
    setArea,
    setStyle(style) {
      const before = reach();
      look.setStyle(style);
      if (reach() !== before) lay();
    },
    setWind: (s) => {
      windStrength = s;
    },
    setDensity: (s, held = 1) => {
      density = Math.min(1, Math.max(0, s));
      hold.value = Math.max(1, held);
    },
    setQuality: (q) => {
      quality = q;
      own.share = QUALITIES[q][o.mode];
      for (const v of mirrors.values()) v.share = MIRROR_QUALITIES[q][o.mode];
    },
    setContactShade: (s, direct = 0) => setShade(shade, s, direct),
    dispose() {
      for (const v of viewers) for (const b of v.batches.flat(2)) b?.release();
      if (!o.shapes) shapes.dispose();
      for (const l of layers) for (const m of l.materials) m.dispose();
      edges.value.dispose();
      group.clear();
      group.removeFromParent();
    },
  };
}
