/**
 * Light that comes off floors, walls, terraces and lawns: what makes a room
 * lighter than the sky it sees, and what stands round a thing that mirrors
 * under a roof. No React.
 *
 * When the model changes, what stands round a few dozen places in rooms, under
 * roofs and close to walls (`roomPlaces.ts`) is drawn once as small pictures of
 * colour, distance and the way each piece faces: without light, a few views at
 * a time between frames, and used only when all are there. Until then a frame
 * has what it had. An orbit draws none.
 *
 * Light is put on these pictures afterwards, in one go: the sun with its
 * shadow, the sky each piece sees, the lamps, and what came off everything else
 * a moment before, three times round. So another hour or another cloud shows in
 * the same frame and needs no new pictures.
 *
 * The result lies on the points of the sky's grid, each with the eight places
 * that it can see (`roomPasses.ts`), so light stays on its side of a wall.
 * `roomShader.ts` reads it in the light shader.
 */
import * as THREE from 'three';
import type { Quality3D } from '@state/realLight';
import { CASTER_LAYER, createCasterDepth, keepRenderer } from './casterDepth';
import { SUN_BOUNCE } from './daySky';
import { isCloth, type Finish } from './realGloss';
import { isHelper } from './mirrorStage';
import { programGateOf } from './programGate';
import { FLAT_VERTEX, copyFragment, foldFragment, gatherFragment, healFragment, pictureFragment, relightFragment, spreadFragment, weighFragment, meterFragment } from './roomPasses';
import { cutHeights, placeMirrors, placeRooms, type RoomSpot } from './roomPlaces';
import { ROOM_HEAD, ROOM_MIRRORS } from './roomShader';
import type { SkyOpen } from './skyOpen';

interface Cost {
  /** Places, and how many of them keep a picture for mirrors. */
  places: number;
  mirrors: number;
  /** Side of one of the six views and of the folded picture: of a place, and of a picture for mirrors. */
  face: number;
  tile: number;
  mirrorFace: number;
  mirrorTile: number;
}
const COST: Record<Quality3D, Cost> = {
  high: { places: 96, mirrors: ROOM_MIRRORS, face: 48, tile: 24, mirrorFace: 128, mirrorTile: 96 },
  laptop: { places: 32, mirrors: 4, face: 32, tile: 16, mirrorFace: 64, mirrorTile: 48 },
};

/** How far a place lights the points round it, and how far its picture serves mirrors, m. */
const REACH = 9;
const MIRROR_REACH = 11;
/** Times the light goes round. */
const ROUNDS = 3;
/** Depth of the views, mm. */
const NEAR = 25;
const FAR = 400000;
/** Level cuts: side of their picture, and the most of them. */
const CUT = 48;
const CUTS = 24;
/** Cuts side by side. */
const CUT_COLS = 8;
/** The plants are drawn as seen from this high, with pieces of this size on them, mm: coarse, and the same for every place. */
const PLANT_EYE = 100000;
const PLANT_PIECE = 600;

const FACES = (
  [
    [[1, 0, 0], [0, 1, 0]],
    [[-1, 0, 0], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 1]],
    [[0, -1, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0]],
    [[0, 0, -1], [1, 0, 0]],
  ] as const
).map(([d, u]) => {
  const dir = new THREE.Vector3(...d);
  const up = new THREE.Vector3(...u);
  return { dir, up, right: new THREE.Vector3().crossVectors(dir, up) };
});

/** Rows the light of rooms takes below the sky's grid: its two blocks, the pictures for mirrors and the last row (pure). */
export const roomRows =
  (quality: Quality3D) =>
  ([width, rows]: [number, number]): number => {
    const { mirrors, mirrorTile } = COST[quality];
    return 2 * rows + Math.ceil(mirrors / Math.floor(width / (2 * mirrorTile))) * mirrorTile + 1;
  };

/** What the pictures are drawn from. */
export interface RoomWorld {
  scene: THREE.Scene;
  /** What is built and casts, with world matrices up to date, its bounds, and the ground it stands on. */
  casters: readonly THREE.Mesh[];
  ground: readonly THREE.Mesh[];
  built: THREE.Box3;
  /** Plants prepare themselves for a camera before it draws (`mirrorHooks.ts`), and for the eye again after. */
  before(camera: THREE.Camera): void;
  after(): void;
  /** The lights of the canvas that must not shine while the pictures are drawn. */
  quiet: readonly THREE.DirectionalLight[];
}

/** The light of now. */
export interface RoomSun {
  direction: readonly number[];
  /** Colour times strength. */
  light: readonly [number, number, number];
  /** The lights that carry the sun's shadow maps, when shadows are on: the first round what is built, the second round the whole model. */
  near: THREE.DirectionalLight | null;
  far: THREE.DirectionalLight | null;
  open: THREE.DirectionalLight;
  lamp: THREE.DirectionalLight | null;
  environment: THREE.Texture;
  environmentIntensity: number;
  environmentRotation: THREE.Euler;
}

/** A set of pictures, folded: colour and distance, and the way things face. */
interface Skins {
  skin: THREE.WebGLRenderTarget;
  facing: THREE.WebGLRenderTarget;
  lit: THREE.WebGLRenderTarget;
  cols: number;
  tile: number;
  count: number;
  /** World places, m. */
  places: THREE.DataTexture;
}
interface Surround {
  near: Skins;
  wide: Skins;
  mirrors: THREE.Vector3[];
  places: RoomSpot[];
}
const nearest = { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter } as const;

const createSkins = (at: readonly THREE.Vector3[], tile: number): Skins => {
  const count = at.length;
  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  const size = [cols * tile, Math.max(1, Math.ceil(count / cols)) * tile] as const;
  const data = new Float32Array(Math.max(1, count) * 4);
  at.forEach((p, i) => data.set([p.x / 1000, p.y / 1000, p.z / 1000, 1], i * 4));
  const places = new THREE.DataTexture(data, Math.max(1, count), 1, THREE.RGBAFormat, THREE.FloatType);
  places.needsUpdate = true;
  const target = (type: THREE.TextureDataType) => new THREE.WebGLRenderTarget(size[0], size[1], { ...nearest, type });
  return { skin: target(THREE.HalfFloatType), facing: target(THREE.HalfFloatType), lit: target(THREE.HalfFloatType), cols, tile, count, places };
};
const disposeSkins = (s: Skins): void => [s.skin, s.facing, s.lit, s.places].forEach((t) => t.dispose());
const disposeSurround = (s: Surround): void => [s.near, s.wide].forEach(disposeSkins);

/** The textures `weigh` fills, by the names the passes read them. */
const pointTextures = ({ textures: [uPlace, uShare, uPlace2, uShare2, uOpen] }: THREE.WebGLRenderTarget): Record<string, THREE.Texture> => ({ uPlace, uShare, uPlace2, uShare2, uOpen });

/** Three's numbers for looking up a prefiltered environment of this height (WebGLProgram.js). */
const environmentDefines = (height: number): Record<string, unknown> => {
  const top = Math.log2(height) - 2;
  return { ENVMAP_TYPE_CUBE_UV: '', CUBEUV_TEXEL_WIDTH: 1 / (3 * Math.max(2 ** top, 112)), CUBEUV_TEXEL_HEIGHT: 1 / height, CUBEUV_MAX_MIP: `${top.toFixed(1)}` };
};

/** Whether a drawn object belongs in the pictures: the faces of the model and its plants, no lines, no glass, no helpers. */
const belongs = (o: THREE.Object3D): boolean => {
  if (isHelper(o) || o.name === 'sky') return false;
  const any = o as THREE.Mesh & { isLine?: boolean; isPoints?: boolean; isSprite?: boolean; isLineSegments2?: boolean };
  if (any.isLine || any.isSprite || any.isLineSegments2) return false;
  if (!any.isMesh || any.userData.vegetation || Array.isArray(any.material)) return true;
  const m = any.material as THREE.MeshStandardMaterial;
  if (m.colorWrite === false) return false;
  if (!m.transparent || m.opacity >= 1 || any.userData.mirror === 'water' || m.userData.mirror === 'water') return true;
  return m.isMeshStandardMaterial === true && isCloth((m.userData.finish as Finish | undefined) ?? {});
};

/** Changes when what the pictures show of the finishes does: colours and images, not a highlight. */
export const lookKey = (scene: THREE.Object3D): string => {
  let h = 0;
  let n = 0;
  const mix = (v: number): void => void (h = (Math.imul(h, 31) + (Math.round(v) | 0)) | 0);
  const walk = (o: THREE.Object3D): void => {
    if (!o.visible || o.userData.notModel || isHelper(o)) return;
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if ((o as THREE.Mesh).isMesh && m?.isMeshStandardMaterial) {
      n++;
      mix(m.color.getHex());
      mix(m.metalness * 1000);
      mix(m.opacity * 1000);
      mix(m.map ? m.map.id * 64 + m.map.source.version : 0);
    }
    for (const c of o.children) walk(c);
  };
  walk(scene);
  return `${n}:${h}`;
};

export interface RoomStats {
  places: number;
  mirrors: number;
  /** Sets of pictures completed, and times light was put on them. */
  pictures: number;
  relights: number;
  /** Time spent drawing the last set, and on the last light, ms. */
  drawMs: number;
  lightMs: number;
}

/** Coarse points the camera is measured at, across and up the grid's box. */
const METER = [40, 32, 12] as const;
/** How much of the drop in light a camera makes up for when it comes in from the open, and the most it opens up (a factor). */
const ROOM_ADAPTS = 0.7;
const ROOM_MOST = 5;

/** The factor a camera opens up by where it is `light` times as light as in the open (pure). Where lamps carry the picture it stays as it is. */
export const roomExposure = (light: number, lamps: number): number => Math.min(ROOM_MOST, Math.max(1, Math.max(light, 1e-3) ** -ROOM_ADAPTS)) ** (1 - lamps);

export class RoomLight {
  readonly stats: RoomStats = { places: 0, mirrors: 0, pictures: 0, relights: 0, drawMs: 0, lightMs: 0 };
  private readonly cost: Cost;
  private shown: Surround | null = null;
  private next: { world: RoomWorld; set: Surround; wide: number[]; places: RoomSpot[]; view: number; ms: number } | null = null;
  private weights: THREE.WebGLRenderTarget | null = null;
  /** Calls off a search that waits for its programs. */
  private again: (() => void) | null = null;
  private meet: THREE.WebGLRenderTarget;
  private readonly faces = new Map<number, THREE.WebGLRenderTarget>();
  private readonly head = new THREE.DataTexture(new Float32Array((ROOM_HEAD + ROOM_MIRRORS) * 4), ROOM_HEAD + ROOM_MIRRORS, 1, THREE.RGBAFormat, THREE.FloatType);
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly flat = new THREE.Scene();
  private readonly flatCamera = new THREE.Camera();
  private readonly eye = new THREE.PerspectiveCamera(90, 1, NEAR, FAR);
  private readonly plants = new THREE.PerspectiveCamera(160, 1, 1000, 2e6);
  private readonly white = new THREE.AmbientLight(0xffffff, Math.PI);
  private readonly passes = new Map<string, THREE.ShaderMaterial>();
  private readonly meter = new THREE.WebGLRenderTarget(METER[0], METER[1] * METER[2], { ...nearest, type: THREE.FloatType });
  /** How light it is at the points of `METER` against the open, and the box they fill. */
  private measured: { box: THREE.Box3; light: Float32Array } | null = null;

  constructor(
    private readonly gl: THREE.WebGLRenderer,
    private readonly sky: SkyOpen,
    quality: Quality3D,
    /** Called when the places were found after all, once the programs for it were there. */
    private readonly found: () => void = () => {},
  ) {
    this.cost = COST[quality];
    this.meet = new THREE.WebGLRenderTarget(this.cost.places, 2, { ...nearest, type: THREE.HalfFloatType });
    this.quad.frustumCulled = false;
    this.flat.add(this.quad);
    this.eye.matrixAutoUpdate = false;
    this.plants.position.z = PLANT_EYE;
  }

  /** True while pictures are still to be drawn. */
  get busy(): boolean {
    return this.next !== null;
  }
  /** True once a frame has the light of rooms. */
  get ready(): boolean {
    return this.shown !== null && this.weights !== null;
  }

  /** Starts a new set of pictures; the old ones stay until it is complete. */
  begin(world: RoomWorld): void {
    this.drop();
    const places = world.casters.length ? placeRooms(this.look(world), world.built, this.cost.places, this.shown?.places) : [];
    const wide = placeMirrors(places, this.cost.mirrors);
    const at = places.map((s) => s.at);
    const set: Surround = {
      near: createSkins(at, this.cost.tile),
      wide: createSkins(wide.map((i) => at[i]), this.cost.mirrorTile),
      mirrors: wide.map((i) => at[i]),
      places,
    };
    this.next = { world, set, wide, places, view: 0, ms: 0 };
  }

  /** Gives up the set being drawn. */
  drop(): void {
    if (this.next) disposeSurround(this.next.set);
    this.next = null;
  }

  /** Draws on for about `ms`; true when the set has just been completed and taken over. */
  step(ms: number): boolean {
    const { next } = this;
    if (!next) return false;
    const t0 = performance.now();
    const all = next.set.near.count + next.set.wide.count;
    if (next.view < all) {
      keepRenderer(this.gl, () =>
        this.unlit(next.world, () => {
          const gate = programGateOf(this.gl);
          const place = (): void => this.drawPlace(next.world.scene, next.set, next.view);
          do {
            // One that lacks a program is drawn again in a later step.
            if (gate && !gate.run(place)) break;
            if (!gate) place();
          } while (++next.view < all && performance.now() - t0 < ms);
        }),
      );
    }
    next.ms += performance.now() - t0;
    if (next.view < all) return false;
    this.next = null;
    if (this.shown) disposeSurround(this.shown);
    this.shown = next.set;
    Object.assign(this.stats, { places: next.set.near.count, mirrors: next.set.wide.count, drawMs: next.ms });
    this.stats.pictures++;
    this.weigh();
    return true;
  }

  /** Finds anew which places light which points: the pictures or the grid changed. Light has to be put on again after it. */
  weigh(): void {
    const { shown, gl, sky } = this;
    const grid = sky.grid;
    this.weights?.dispose();
    this.weights = null;
    if (!shown || !grid || !shown.near.count) return;
    const size = [grid.width, grid.height] as const;
    const target = () => new THREE.WebGLRenderTarget(size[0], size[1], { ...nearest, count: 5 });
    const first = target();
    const healed = target();
    const box = grid.box.getSize(new THREE.Vector3());
    const points = {
      uLow: grid.box.min.clone().divideScalar(1000),
      uSize: box.divideScalar(1000),
      uCount: new THREE.Vector3(...grid.n),
      uAcross: Math.floor(grid.width / grid.n[0]),
    };
    const gate = programGateOf(gl);
    const find = () => keepRenderer(gl, () => {
      this.paint('weigh', () => weighFragment(this.cost.places, REACH), { ...points, uSkin: shown.near.skin.texture, uPlaces: shown.near.places, uSky: sky.atlas.texture, uMost: shown.near.count, uTile: shown.near.tile, uCols: shown.near.cols }, first);
      this.paint('heal', () => healFragment, { ...points, ...pointTextures(first) }, healed);
    });
    const done = gate ? gate.run(find) : (find(), true);
    first.dispose();
    this.weights = done ? healed : null;
    if (done) return;
    healed.dispose();
    this.again?.();
    this.again = gate!.whenReady(() => {
      this.weigh();
      this.found();
    });
  }

  /** Puts the light of now on the pictures and hands the result to the frame. All at once: nothing half done shows. */
  relight(sun: RoomSun): void {
    const { shown, weights, gl, sky } = this;
    const grid = sky.grid;
    if (!grid) return;
    const t0 = performance.now();
    const { atlas, rows } = sky;
    const env = sun.environment;
    const image = env.image as { height?: number } | undefined;
    const ready = !!shown && !!weights && !!image?.height;
    if (ready) {
      const defines = environmentDefines(image.height!);
      const lamps = !!sun.lamp?.shadow.map;
      const lights = [sun.near ?? sun.open, sun.far ?? sun.open, sun.open, ...(lamps ? [sun.lamp!] : [])];
      const turn = new THREE.Euler(-sun.environmentRotation.x, -sun.environmentRotation.y, -sun.environmentRotation.z, sun.environmentRotation.order);
      const lift = Math.max(1, SUN_BOUNCE * sun.environmentIntensity);
      const common = {
        directionalLightShadows: lights.map(({ shadow }) => ({
          shadowIntensity: shadow.intensity,
          shadowBias: shadow.bias,
          shadowNormalBias: shadow.normalBias,
          shadowRadius: shadow.radius,
          shadowMapSize: shadow.mapSize,
        })),
        directionalShadowMap: lights.map(({ shadow }) => shadow.map?.texture ?? null),
        uShadow: lights.map(({ shadow }) => shadow.matrix),
        envMap: env,
        envMapRotation: new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromEuler(turn)),
        envMapIntensity: sun.environmentIntensity,
        uSun: new THREE.Vector3(...sun.direction),
        uSunLight: new THREE.Vector3(...sun.light).multiplyScalar(lift),
        uShadows: sun.near?.shadow.map && sun.far?.shadow.map ? 1 : 0,
        uRow: rows,
      };
      const skins = (s: Skins) => ({ uSkin: s.skin.texture, uFacing: s.facing.texture, uPlaces: s.places, uMost: s.count, uTile: s.tile, uCols: s.cols });
      const key = `${image.height}:${lamps}`;
      keepRenderer(gl, () => {
        for (let round = 0; round < ROUNDS; round++) {
          this.paint(`relight:${key}`, () => relightFragment(lamps), { ...common, ...skins(shown.near), uBounce: round ? 1 : 0, uPicture: 0 }, shown.near.lit, defines);
          this.paint('gather', () => gatherFragment, { uLit: shown.near.lit.texture, uTile: shown.near.tile, uCols: shown.near.cols }, this.meet, undefined, [0, 0, shown.near.count, 2]);
          this.paint(
            `spread:${image.height}`,
            () => spreadFragment,
            { envMap: env, envMapRotation: common.envMapRotation, envMapIntensity: common.envMapIntensity, ...pointTextures(weights), uMeet: this.meet.texture, uRows: rows },
            atlas,
            defines,
            [0, rows, atlas.width, 2 * rows],
          );
        }
        if (shown.wide.count) {
          this.paint(`relight:${key}`, () => relightFragment(lamps), { ...common, ...skins(shown.wide), uBounce: 1, uPicture: 1 }, shown.wide.lit, defines);
          const across = Math.floor(atlas.width / (2 * shown.wide.tile));
          this.paint('picture', () => pictureFragment, { uLit: shown.wide.lit.texture, uMost: shown.wide.count, uTile: shown.wide.tile, uCols: shown.wide.cols, uAcross: across, uRow: 3 * rows }, atlas, undefined, [
            0,
            3 * rows,
            atlas.width,
            atlas.height - 1 - 3 * rows,
          ]);
        }
      });
      this.measure(grid.box, { ...common, uCoarse: new THREE.Vector3(...METER) }, defines);
      this.stats.relights++;
    } else this.measured = null;
    this.label(ready);
    this.stats.lightMs = performance.now() - t0;
  }

  private measure(box: THREE.Box3, values: Record<string, unknown>, defines: Record<string, unknown>): void {
    const texels = new Float32Array(METER[0] * METER[1] * METER[2] * 4);
    keepRenderer(this.gl, () => this.paint('meter', () => meterFragment, values, this.meter, defines));
    this.gl.readRenderTargetPixels(this.meter, 0, 0, this.meter.width, this.meter.height, texels);
    this.measured = { box: box.clone(), light: texels.filter((_, i) => i % 4 === 0) };
  }

  /** How light it is at `p` against open ground: 1 in the open and before the rooms are known. */
  lightAt(p: THREE.Vector3): number {
    const m = this.measured;
    if (!m || !m.box.containsPoint(p)) return 1;
    const size = m.box.getSize(new THREE.Vector3());
    const at = p.clone().sub(m.box.min).divide(size).toArray().map((v, i) => Math.min(METER[i] - 1.001, Math.max(0, v * METER[i] - 0.5)));
    let sum = 0;
    for (let k = 0; k < 8; k++) {
      let w = 1;
      const q = at.map((v, i) => {
        const up = (k >> i) & 1;
        const f = v - Math.floor(v);
        w *= up ? f : 1 - f;
        return Math.floor(v) + up;
      });
      sum += w * m.light[(q[2] * METER[1] + q[1]) * METER[0] + q[0]];
    }
    return sum;
  }

  /** The last row: what a frame reads first. */
  private label(ready: boolean): void {
    const { atlas, rows, grid } = this.sky;
    const d = this.head.image.data as unknown as Float32Array;
    d.fill(0);
    if (ready && grid) {
      const size = grid.box.getSize(new THREE.Vector3());
      const mirrors = this.shown!.mirrors;
      d.set([size.x / 1000, size.y / 1000, size.z / 1000, 1, rows, 3 * rows, this.cost.mirrorTile, mirrors.length]);
      mirrors.forEach((p, i) => d.set([(p.x - grid.box.min.x) / 1000, (p.y - grid.box.min.y) / 1000, (p.z - grid.box.min.z) / 1000, MIRROR_REACH], (ROOM_HEAD + i) * 4));
    }
    this.head.needsUpdate = true;
    keepRenderer(this.gl, () => this.paint('copy', () => copyFragment, { uFrom: this.head }, atlas, undefined, [0, atlas.height - 1, this.head.image.width, 1]));
  }

  dispose(): void {
    this.again?.();
    this.drop();
    if (this.shown) disposeSurround(this.shown);
    this.shown = null;
    this.weights?.dispose();
    this.weights = null;
    this.meet.dispose();
    this.meter.dispose();
    this.faces.forEach((t) => {
      t.depthTexture?.dispose();
      t.dispose();
    });
    this.faces.clear();
    this.passes.forEach((m) => m.dispose());
    this.passes.clear();
    this.quad.geometry.dispose();
    this.head.dispose();
    this.white.dispose();
  }

  /** One full draw of a pass into a part of `target` (all of it when `part` is left out). */
  private paint(key: string, source: () => string, values: Record<string, unknown>, target: THREE.WebGLRenderTarget, defines?: Record<string, unknown>, part?: readonly [number, number, number, number]): void {
    let m = this.passes.get(key);
    if (!m) {
      const fragmentShader = source();
      m = new THREE.ShaderMaterial({
        uniforms: Object.fromEntries(Object.keys(values).map((k) => [k, { value: null }])),
        defines: defines ? { ...defines } : {},
        vertexShader: FLAT_VERTEX,
        fragmentShader,
        ...(fragmentShader.includes('layout( location') ? { glslVersion: THREE.GLSL3 } : {}),
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
      m.name = `room ${key}`;
      this.passes.set(key, m);
    }
    for (const [k, v] of Object.entries(values)) (m.uniforms[k] ??= { value: null }).value = v;
    this.quad.material = m;
    const [x, y, w, h] = part ?? [0, 0, target.width, target.height];
    target.viewport.set(x, y, w, h);
    target.scissor.copy(target.viewport);
    target.scissorTest = true;
    this.gl.autoClear = false;
    this.gl.setRenderTarget(target);
    this.gl.render(this.flat, this.flatCamera);
    // Nothing keeps a texture alive that its owner lets go.
    for (const k of Object.keys(values)) m.uniforms[k].value = null;
  }

  private facesOf(px: number): THREE.WebGLRenderTarget {
    let t = this.faces.get(px);
    if (!t) {
      t = new THREE.WebGLRenderTarget(px * 3, px * 2, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, type: THREE.HalfFloatType });
      t.depthTexture = new THREE.DepthTexture(px * 3, px * 2, THREE.FloatType);
      this.faces.set(px, t);
    }
    return t;
  }

  /** Six views round one place, folded into its tiles. */
  private drawPlace(scene: THREE.Scene, set: Surround, view: number): void {
    const { gl, eye } = this;
    const wide = view >= set.near.count;
    const skins = wide ? set.wide : set.near;
    const i = wide ? view - set.near.count : view;
    const data = skins.places.image.data as unknown as Float32Array;
    const at = new THREE.Vector3(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]).multiplyScalar(1000);
    const px = wide ? this.cost.mirrorFace : this.cost.face;
    const faces = this.facesOf(px);
    faces.scissorTest = true;
    gl.autoClear = true;
    gl.setClearColor(0x000000, 0);
    FACES.forEach((f, k) => {
      eye.matrix.makeBasis(f.right, f.up, f.dir.clone().negate()).setPosition(at);
      eye.matrixWorld.copy(eye.matrix);
      eye.matrixWorldInverse.copy(eye.matrixWorld).invert();
      faces.viewport.set((k % 3) * px, Math.floor(k / 3) * px, px, px);
      faces.scissor.copy(faces.viewport);
      gl.setRenderTarget(faces);
      gl.render(scene, eye);
    });
    const part = [(i % skins.cols) * skins.tile, Math.floor(i / skins.cols) * skins.tile, skins.tile, skins.tile] as const;
    const values = {
      uColour: faces.texture,
      uDepth: faces.depthTexture,
      uAt: new THREE.Vector2(part[0], part[1]),
      uSide: skins.tile,
      uPixels: px,
      uRange: new THREE.Vector2(NEAR / 1000, FAR / 1000),
      uDir: FACES.map((f) => f.dir),
      uRight: FACES.map((f) => f.right),
      uUp: FACES.map((f) => f.up),
    };
    this.paint('fold', () => foldFragment, { ...values, uFacing: 0 }, skins.skin, undefined, part);
    this.paint('fold', () => foldFragment, { ...values, uFacing: 1 }, skins.facing, undefined, part);
  }

  /** Runs `draw` with the scene as its colours are: no sun, no sky, no haze, one even light on everything, and nothing that is not the model. */
  private unlit(world: RoomWorld, draw: () => void): void {
    const { scene, quiet } = world;
    const hidden: THREE.Object3D[] = [];
    const walk = (o: THREE.Object3D): void => {
      if (!o.visible) return;
      if (!belongs(o)) {
        o.visible = false;
        hidden.push(o);
        return;
      }
      for (const c of o.children) walk(c);
    };
    const fog = scene.fog as THREE.FogExp2 | null;
    const was = { environment: scene.environmentIntensity, fog: fog?.density ?? 0, walks: scene.matrixWorldAutoUpdate, background: scene.background };
    const lights = quiet.map((l) => ({ l, intensity: l.intensity, radius: l.shadow.radius }));
    walk(scene);
    scene.environmentIntensity = 0;
    scene.background = null;
    if (fog) fog.density = 0;
    scene.matrixWorldAutoUpdate = false;
    scene.children.push(this.white);
    for (const { l } of lights) {
      l.intensity = 0;
      // The grid of the sky and the lamps read as if there were none; the sun's maps do not matter without a sun.
      l.shadow.radius = 0;
    }
    this.aimPlants(world);
    world.before(this.plants);
    try {
      draw();
    } finally {
      world.after();
      scene.children.splice(scene.children.indexOf(this.white), 1);
      for (const { l, intensity, radius } of lights) {
        l.intensity = intensity;
        l.shadow.radius = radius;
      }
      scene.environmentIntensity = was.environment;
      scene.background = was.background;
      if (fog) fog.density = was.fog;
      scene.matrixWorldAutoUpdate = was.walks;
      for (const o of hidden) o.visible = true;
    }
  }

  /** The plants plan their detail for a camera: one high over the buildings that sees them all, at the grain the pictures need. */
  private aimPlants({ built }: RoomWorld): void {
    const { plants, gl } = this;
    const middle = built.getCenter(new THREE.Vector3());
    plants.position.set(middle.x, middle.y, built.max.z + PLANT_EYE);
    plants.updateMatrixWorld();
    // Pixels to a unit at distance 1: three to a piece of a plant right below.
    const px = Math.round((2 * 3 * PLANT_EYE) / (PLANT_PIECE * plants.projectionMatrix.elements[5]));
    const faces = this.facesOf(this.cost.face);
    faces.viewport.set(0, 0, px, px);
    gl.setRenderTarget(faces);
  }

  /** Every cut's columns: how far up and down from it the next face is. */
  private look({ casters, ground, built }: RoomWorld): RoomSpot[] {
    const { gl } = this;
    const low = built.min.clone().sub(new THREE.Vector3(4000, 4000, 0));
    const high = built.max.clone().add(new THREE.Vector3(4000, 4000, 0));
    const heights = cutHeights(low.z, high.z, CUTS);
    const rows = Math.ceil((2 * heights.length) / CUT_COLS);
    const depth = createCasterDepth();
    const views = new THREE.WebGLRenderTarget(CUT * CUT_COLS, CUT * rows, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const cam = new THREE.OrthographicCamera((low.x - high.x) / 2, (high.x - low.x) / 2, (high.y - low.y) / 2, (low.y - high.y) / 2, 0, 1);
    cam.matrixAutoUpdate = false;
    cam.layers.set(CASTER_LAYER);
    const reach = high.z - low.z + 4000;
    cam.far = reach;
    cam.updateProjectionMatrix();
    const x = new THREE.Vector3(1, 0, 0);
    const bytes = new Uint8Array(views.width * views.height * 4);
    keepRenderer(gl, () => {
      gl.setClearColor(0xffffff, 1);
      gl.autoClear = true;
      views.scissorTest = true;
      depth.borrow([...casters, ...ground], (stage) =>
        heights.forEach((z, k) =>
          [1, -1].forEach((way, s) => {
            // It looks along -Z of its own: up with x to the right, the rows run down; down, they run up.
            const back = new THREE.Vector3(0, 0, -way);
            cam.matrix.makeBasis(x, new THREE.Vector3().crossVectors(back, x), back).setPosition((low.x + high.x) / 2, (low.y + high.y) / 2, z);
            cam.matrixWorld.copy(cam.matrix);
            cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
            const i = 2 * k + s;
            views.viewport.set((i % CUT_COLS) * CUT, Math.floor(i / CUT_COLS) * CUT, CUT, CUT);
            views.scissor.copy(views.viewport);
            gl.setRenderTarget(views);
            gl.render(stage, cam);
          }),
        ),
      );
      gl.readRenderTargetPixels(views, 0, 0, views.width, views.height, bytes);
    });
    views.dispose();
    depth.dispose();
    const away = (i: number, c: number, r: number): number => {
      const o = 4 * ((Math.floor(i / CUT_COLS) * CUT + r) * views.width + (i % CUT_COLS) * CUT + c);
      const v = bytes[o] / 256 + bytes[o + 1] / 65536 + bytes[o + 2] / 16777216;
      return v > 0.996 ? Infinity : v * reach;
    };
    const spots: RoomSpot[] = [];
    heights.forEach((z, k) => {
      for (let r = 0; r < CUT; r++)
        for (let c = 0; c < CUT; c++) {
          const at = new THREE.Vector3(low.x + ((c + 0.5) / CUT) * (high.x - low.x), low.y + ((r + 0.5) / CUT) * (high.y - low.y), z);
          spots.push({ at, up: away(2 * k, c, CUT - 1 - r), down: away(2 * k + 1, c, r) });
        }
    });
    return spots;
  }
}
