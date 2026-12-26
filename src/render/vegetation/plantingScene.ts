/**
 * The planting of a model in one WebGL context: the plant engine, and a ground
 * skin with its blades per planting area. Plain three.js: the component
 * (scene3d/Vegetation3D.tsx) hands it what to show and calls `update` per frame.
 */
import * as THREE from 'three';
import { SCATTER_STRIDE, areaGround, grassDropoff, stackAreas, type GroundReader, type PlantingArea, type SceneModel, type ScatterResult } from '@core/index';
import { MIRROR_QUALITY, MOVING_QUALITY, QUALITY, STILL_QUALITY, createVegetation, type LightState, type Vegetation } from './engine';
import { BladeShapes } from './engine/grass/bladeShapes';
import { createGrass, type Grass, type GrassQuality, type GrassStyle } from './engine/grass/grass';
import { bakeContactShade, type ContactShade, type ShadePlant } from './engine/ground/contactShade';
import { bakeGrassField, FIELD_REACH_MM, type GrassField } from './engine/ground/field';
import { createGround, type Ground } from './engine/ground/ground';
import { createGrassLod, createGrassLook, type GrassLod } from './engine/ground/look';
import type { Polygon } from './engine/ground/polygon';
import { renderScaleOf, underPressure } from '../scene3d/renderScale';
import { setLift } from './engine/materials/lift';
import { PutAway } from './engine/putAway';
import { ENGINE_FLAGS } from './engine/gpu/draw';
import { coverOf, groundSoup, ringBox, smoothGround } from './groundMesh';
import { buildInstances, shadePlants, type PlantInstances, type SpeciesPictures, type StandingPlant } from './instances';

export interface PlantingInput {
  /** Read for the ground alone; what of it counts is in `ground` and `levelZ`. */
  model: SceneModel;
  plants: readonly StandingPlant[];
  areas: readonly PlantingArea[];
  /** Areas that someone else draws (a renovation colour): the ones below give way to them all the same. */
  covers?: readonly PlantingArea[];
  /** Plants scattered in the areas. */
  scattered: readonly ScatterResult[];
  pictures: SpeciesPictures;
  ground: GroundReader;
  levelZ: (area: PlantingArea) => number;
}

/** What an area's record says about its sward; what it leaves out keeps the engine's own value. */
export const styleOf = (a: PlantingArea): GrassStyle => ({
  heightMm: a.height,
  flowers: a.flowers,
  seedHeads: a.seedHeads,
  dryness: a.dryness,
  edgeSoftnessMm: a.kind !== 'plants' ? grassDropoff(a) : a.edgeSoftness,
  ...(a.cover === undefined ? {} : { bare: (a.kind === 'lawn' ? 0 : 0.12) + 0.85 * (1 - a.cover) }),
});

/** How much brighter plants draw under the plain rig of a working view (engine/materials/lift.ts). */
const PLAIN_LIFT = 2.4;

const grow = (box: THREE.Box3, x: number, y: number, z: number, r: number, h: number): void => {
  box.min.set(Math.min(box.min.x, x - r), Math.min(box.min.y, y - r), Math.min(box.min.z, z));
  box.max.set(Math.max(box.max.x, x + r), Math.max(box.max.y, y + r), Math.max(box.max.z, z + h));
};

const polygon = (ring: PlantingArea['boundary']): Polygon => ring as Polygon;

interface DrawnArea {
  /** The record and all that its ground and outline came from. */
  area: PlantingArea;
  parts: readonly object[];
  z: number;
  grass: Grass | null;
  ground: Ground | null;
  /** The distances of a ground without blades. */
  lod: GrassLod | null;
  skin: THREE.Mesh | null;
  /** What its outline came from (cutKey). */
  cut: readonly unknown[];
  /** The distances to the outline: as it is now, then as it was before. */
  fields: { cut: readonly unknown[]; field: GrassField }[];
  setField: (f: GrassField) => void;
}
/** An area keeps this many: what covers it is a layer, switched off and on. */
const FIELDS = 3;
/** Fewer new areas than this are built as they are shown, like one that was just drawn. */
const AT_ONCE = 4;
/** So many plantings are remembered, each with its shade. */
const PLANTINGS = 2;

/** All that the outline of what is left of an area comes from. */
const cutKey = (area: PlantingArea, above: readonly PlantingArea[]): unknown[] => [area, ...above].flatMap((a) => [a.boundary, a.holes]);

/** A set of plants as it stands in the engine. */
interface Planting {
  key: unknown[];
  built: PlantInstances;
  trees: ShadePlant[];
  shade: ContactShade | null;
}

const viewport = new THREE.Vector4();

/** The ground skin runs on this far past the outline, under its fraying rim, mm. */
const SKIN_PAD = 2000;

const same = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Share of the short blades during navigation; the rest
 * stand wider, so a lawn keeps its cover. Tufts, seed heads and flowers all stay.
 */
const MOVING_BLADES = 0.3;

/** Changes when plants or areas stand elsewhere or are others, not when the same ones are handed over again. */
const placedKey = ({ plants, areas, covers = [], scattered, pictures, ground }: PlantingInput): string => {
  let h = 0;
  const mix = (v: number): void => void (h = (Math.imul(h, 31) + (Math.round(v) | 0)) | 0);
  const text = (s: string): void => {
    for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i));
  };
  for (const { plant: p, z } of plants) [p.position[0], p.position[1], z, p.height, p.spread, (p.rotation ?? 0) * 1000].forEach(mix), text(p.speciesId);
  for (const a of [...areas, ...covers]) text(`${a.kind}${a.ground}${a.seed}`), a.boundary.forEach((b) => b.forEach(mix));
  for (const s of scattered) for (let i = 0; i < s.count * SCATTER_STRIDE; i++) mix(s.data[i]);
  for (const part of ground.parts) mix(partId(part));
  return `${plants.length}:${areas.length}:${[...pictures].filter(([, l]) => l.length).length}:${h}`;
};
const partIds = new WeakMap<object, number>();
let partCount = 0;
const partId = (part: object): number => {
  const known = partIds.get(part) ?? ++partCount;
  partIds.set(part, known);
  return known;
};

export class PlantingScene {
  readonly root = new THREE.Group();
  /**
   * Draws nothing. It speaks for the engine's objects, whose geometry says
   * nothing of their place, to whoever reads the scene's meshes: where the
   * planting stands, and when what it casts has changed (sunShadow.ts).
   */
  private readonly witness = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  private readonly drawn = new THREE.Group();
  readonly engine: Vegetation;
  private areas = new Map<string, DrawnArea>();
  /** Areas of hidden layers, with all that was built for them. */
  private readonly hidden = new PutAway<string, DrawnArea>((d) => this.free(d));
  /** Of all areas, shown or hidden. */
  private readonly shapes = new BladeShapes();
  /** The planting that stands first, then those before it. */
  private plantings: Planting[] = [];
  /** The one that the areas being prepared are for. */
  private coming: Planting | null = null;
  private wind = 0;
  private placed = '';
  /** A sync has run to its end. */
  private synced = false;
  private held = false;
  private assets: readonly object[] = [];

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private quality: GrassQuality,
  ) {
    this.engine = createVegetation({ quality: QUALITY[quality] });
    this.root.name = 'planting';
    this.root.add(this.drawn, this.witness);
    this.drawn.userData.notModel = true;
    this.drawn.add(this.engine.group, this.shapes.keeper);
    const { witness } = this;
    witness.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    witness.geometry.boundingBox = new THREE.Box3();
    witness.geometry.boundingSphere = new THREE.Sphere();
    witness.frustumCulled = false;
    witness.castShadow = true;
    witness.raycast = () => {};
    Object.assign(witness.userData, ENGINE_FLAGS, { shadowLoose: true, shadowVersion: 0, placedVersion: 0, shadowBox: new THREE.Box3() });
  }

  /**
   * Builds the areas of `input` that were never shown, or not for long, one
   * per step, as seen by `camera`. They wait out of the picture for the `sync`
   * that shows them, which then has little to do.
   */
  *prepare(input: PlantingInput, camera: THREE.Camera, light: LightState): Generator<void, void> {
    const missing = new Set(input.areas.filter(({ id }) => !this.areas.has(id) && !this.hidden.has(id)).map((a) => a.id));
    if (missing.size < AT_ONCE) return;
    // Kept for the sync: it finds the fields made here in the shade of the same trees.
    const { trees } = (this.coming = this.plantingOf(input));
    yield;
    for (const { area, above } of stackAreas([...input.areas, ...(input.covers ?? [])], input.levelZ, input.ground)) {
      const stands = missing.has(area.id) ? undefined : this.areas.get(area.id);
      if (stands) {
        // It gives way to one that comes: its new outline is ready when that one is shown.
        const cut = cutKey(area, above);
        if ((!stands.grass && !stands.ground) || stands.fields.some((f) => same(f.cut, cut))) continue;
        yield;
        stands.fields.splice(1, 0, this.bakeField(area, above, cut, trees));
        for (const f of stands.fields.splice(FIELDS)) f.field.dispose();
      }
      if (!missing.has(area.id)) continue;
      yield;
      const { grass } = this.syncArea(area, above, input, trees);
      if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) grass?.update(camera as THREE.PerspectiveCamera, this.pictureHeight(), light, 0);
      this.hide(area.id);
    }
  }

  /** Shows `input`; parts that did not change keep their buffers. */
  sync(input: PlantingInput): void {
    const steps = this.syncing(input);
    while (!steps.next().done);
  }

  /** {@link sync} in steps. One that is dropped half way is made good by the next. Nothing is drawn before the first has run to its end. */
  *syncing(input: PlantingInput): Generator<void, void> {
    this.drawn.visible = this.synced && !this.held;
    const placed = placedKey(input);
    if (placed !== this.placed) this.witness.userData.placedVersion++;
    this.placed = placed;
    const { trees, shade } = this.syncPlants(input);
    const gone = new Set(this.areas.keys());
    const others = new Set(input.covers?.map((a) => a.id));
    for (const { area, above, layer } of stackAreas([...input.areas, ...(input.covers ?? [])], input.levelZ, input.ground)) {
      if (others.has(area.id)) continue;
      yield;
      gone.delete(area.id);
      const { ground } = this.syncArea(area, above, input, trees);
      // Skins lie in the plane of the terrain; a smaller area lies over the larger ones it meets.
      ground?.setLayer(layer);
      ground?.setQuickShadow(this.quality === 'laptop');
    }
    yield;
    for (const id of gone) this.hide(id);
    for (const d of this.areas.values()) {
      d.grass?.setContactShade(shade, 0);
      d.ground?.setContactShade(shade, 0);
    }
    const box = this.witness.userData.shadowBox as THREE.Box3;
    box.makeEmpty();
    for (const { plant, z } of input.plants) grow(box, plant.position[0], plant.position[1], z, plant.spread / 2, plant.height);
    for (const { data, count } of input.scattered) {
      for (let o = 0; o < count * SCATTER_STRIDE; o += SCATTER_STRIDE) grow(box, data[o], data[o + 1], data[o + 2], data[o + 3] / 2, data[o + 3]);
    }
    for (const { skin } of this.areas.values()) if (skin) box.union(skin.geometry.boundingBox ?? (skin.geometry.computeBoundingBox(), skin.geometry.boundingBox!));
    this.synced = true;
    this.drawn.visible = !this.held;
  }

  /** Keeps everything from being drawn while its programs are compiled. */
  hold(on: boolean): void {
    this.held = on;
    this.drawn.visible = this.synced && !on;
  }

  /** The plants of `input` as the engine takes them: those that stand, those before them, or new ones. */
  private plantingOf(input: PlantingInput): Planting {
    const species = new Set([...input.plants.map(({ plant }) => plant.speciesId), ...input.scattered.flatMap((s) => s.species)]);
    const key = [...[...species].flatMap((id) => [id, input.pictures.get(id)]), ...input.plants.flatMap(({ plant, z }) => [plant, z]), ...input.scattered];
    const known = [...this.plantings, ...(this.coming ? [this.coming] : [])].find((p) => same(p.key, key));
    if (known) return known;
    const built = buildInstances(input.plants, input.scattered, input.pictures);
    return { key, built, trees: shadePlants(built), shade: null };
  }

  /** The plants, and the footprints that shade the ground. */
  private syncPlants(input: PlantingInput): Planting {
    const [now] = this.plantings;
    const next = this.plantingOf(input);
    this.coming = null;
    if (next === now) return now;
    const { trees } = next;
    // A few plants changed: the same shade goes on with them.
    if (!this.plantings.includes(next)) {
      next.shade = this.plantings.find((p) => p.shade?.shows(trees))?.shade ?? (trees.length && now?.shade?.update(trees) ? now.shade : trees.length ? bakeContactShade(trees) : null);
    }
    if (next.shade && !next.shade.shows(next.trees) && !next.shade.update(next.trees)) next.shade = bakeContactShade(next.trees);
    const { built } = next;
    if (!same(built.assets, this.assets)) {
      this.engine.setSpecies(built.assets);
      this.assets = built.assets;
    }
    this.engine.setInstances(built.data, built.count);
    const before = this.plantings;
    this.plantings = [next, ...before.filter((p) => p !== next)].slice(0, PLANTINGS);
    this.freeShades(before, this.plantings);
    return next;
  }

  /** Frees the shades that `was` had and `is` has not: several plantings may share one. */
  private freeShades(was: readonly Planting[], is: readonly Planting[]): void {
    const kept = new Set(is.map((p) => p.shade));
    for (const shade of new Set(was.map((p) => p.shade))) if (!kept.has(shade)) shade?.dispose();
  }

  private syncArea(area: PlantingArea, above: readonly PlantingArea[], input: PlantingInput, trees: ShadePlant[]): DrawnArea {
    const z = input.levelZ(area);
    const ground = areaGround(area, input.ground);
    let was = this.areas.get(area.id) ?? this.unhide(area.id);
    if (was && (was.area.kind !== area.kind || was.area.ground !== area.ground || was.area.seed !== area.seed)) {
      this.areas.delete(area.id);
      this.free(was);
      was = undefined;
    }
    const cut = cutKey(area, above);
    const outlined = !!was && same(was.cut, cut);
    const grounded = !!was && was.z === z && same(was.parts, ground.parts);
    const heightAt = (x: number, y: number): number => ground(x, y) ?? z;
    const outline = polygon(area.boundary);
    const cover = coverOf(above);
    const holes = [...(area.holes ?? []), ...cover.holes].map(polygon);
    const islands = cover.islands.map(polygon);
    const d = was ?? this.create(area, outline, heightAt);
    if (!(outlined && grounded)) d.grass?.setArea(outline, holes, heightAt, islands);

    if (d.grass && was?.area !== area) {
      d.grass.setStyle(styleOf(area));
      const { width = 560, angle = 0.35, strength = 0 } = area.mow ?? {};
      d.grass.look.uniforms.uVgMow.value.set(Math.cos(angle), Math.sin(angle), width, area.kind === 'lawn' ? strength : 0);
    }
    if (d.ground && !(grounded && was!.area.boundary === area.boundary)) {
      const geometry = smoothGround(groundSoup(input.model, area, input.ground, SKIN_PAD));
      if (d.skin) {
        d.skin.geometry.dispose();
        d.skin.geometry = geometry;
      } else {
        d.skin = new THREE.Mesh(geometry, d.ground.material);
        d.skin.name = `ground-${area.kind}`;
        d.skin.receiveShadow = true;
        // After blades and plants, which hide much of it.
        d.skin.renderOrder = 1;
        d.skin.raycast = () => {};
        // `plantingGround`: no face to pick a plane on, but ground the wheel zoom slows at (freeformScenePick.ts).
        Object.assign(d.skin.userData, ENGINE_FLAGS, { plantingGround: true });
        this.drawn.add(d.skin);
      }
    }
    if (!outlined && (d.grass || d.ground)) {
      const kept = d.fields.find((f) => same(f.cut, cut)) ?? this.bakeField(area, above, cut, trees);
      d.fields = [kept, ...d.fields.filter((f) => f !== kept)];
      for (const f of d.fields.splice(FIELDS)) f.field.dispose();
      d.setField(kept.field);
    }
    d.fields[0]?.field.setTrees(this.treesBy(area, trees));
    Object.assign(d, { area, parts: ground.parts, z, cut });
    this.areas.set(area.id, d);
    return d;
  }

  /** The trees whose shade reaches an area. */
  private treesBy(area: PlantingArea, trees: ShadePlant[]): ShadePlant[] {
    const box = ringBox(area.boundary, FIELD_REACH_MM);
    return trees.filter(({ x, y, crownRadiusMm: r }) => r > 900 && x + r > box.minX && x - r < box.maxX && y + r > box.minY && y - r < box.maxY);
  }

  private bakeField(area: PlantingArea, above: readonly PlantingArea[], cut: readonly unknown[], trees: ShadePlant[]): DrawnArea['fields'][number] {
    const cover = coverOf(above);
    const holes = [...(area.holes ?? []), ...cover.holes].map(polygon);
    return { cut, field: bakeGrassField({ areas: [polygon(area.boundary)], holes, islands: cover.islands.map(polygon), trees: this.treesBy(area, trees) }) };
  }

  private create(area: PlantingArea, outline: Polygon, heightAt: (x: number, y: number) => number): DrawnArea {
    const base = { area, parts: [], z: NaN, skin: null, fields: [], cut: [] };
    const seed = area.seed >>> 0;
    if (area.kind !== 'plants') {
      const grass = createGrass({ mode: area.kind, area: outline, heightAt, seed, quality: this.quality, shapes: this.shapes });
      grass.setWind(this.wind);
      this.drawn.add(grass.group);
      const ground = area.ground === 'none' ? null : createGround({ kind: area.ground === 'bed' ? 'bed' : area.kind, grass, frayed: true });
      return { ...base, grass, ground, lod: null, setField: (f) => grass.look.setField(f) };
    }
    if (area.ground === 'none') return { ...base, grass: null, ground: null, lod: null, setField: () => {} };
    const look = createGrassLook('lawn', { seed, style: { edgeSoftnessMm: area.edgeSoftness ?? 300 } });
    const lod = createGrassLod();
    const ground = createGround({ kind: area.ground === 'grass' ? 'lawn' : 'bed', grass: { look, lod }, frayed: true });
    return { ...base, grass: null, ground, lod, setField: (f) => look.setField(f) };
  }

  /** Takes an area out of the picture and keeps it: its layer may come back on. */
  private hide(id: string): void {
    const d = this.areas.get(id);
    if (!d) return;
    this.areas.delete(id);
    d.grass?.group.removeFromParent();
    d.skin?.removeFromParent();
    this.hidden.put(id, d);
  }

  private unhide(id: string): DrawnArea | undefined {
    const d = this.hidden.take(id);
    if (d?.grass) {
      this.drawn.add(d.grass.group);
      d.grass.setQuality(this.quality);
      d.grass.setWind(this.wind);
    }
    if (d?.skin) this.drawn.add(d.skin);
    return d;
  }

  private free(d: DrawnArea): void {
    d.grass?.dispose();
    d.ground?.dispose();
    for (const { field } of d.fields) field.dispose();
    d.skin?.geometry.dispose();
    d.skin?.removeFromParent();
  }

  setQuality(q: GrassQuality): void {
    if (q === this.quality) return;
    this.quality = q;
    this.engine.setQuality(QUALITY[q]);
    for (const d of this.areas.values()) {
      d.grass?.setQuality(q);
      d.ground?.setQuickShadow(q === 'laptop');
    }
  }

  setWind(strength: number): void {
    this.wind = strength;
    this.engine.setWind(strength);
    for (const d of this.areas.values()) d.grass?.setWind(strength);
  }

  /** Size of a pixel at distance 1, for grounds without blades. */
  private aimGrounds(camera: THREE.PerspectiveCamera, px: number): void {
    for (const { lod } of this.areas.values()) if (lod) lod.uniforms.uVgPx.value = 2 / (Math.abs(camera.projectionMatrix.elements[5]) * Math.max(1, px));
  }

  /** Height of the picture being drawn, pixels. */
  private pictureHeight(): number {
    return Math.round(this.renderer.domElement.height * renderScaleOf(this.renderer));
  }

  /** Planting as one mirror sees it, until `showEye`. The mirror's target is set. */
  showMirror(camera: THREE.PerspectiveCamera): void {
    const px = this.renderer.getCurrentViewport(viewport).w;
    this.engine.showMirror(camera, px, MIRROR_QUALITY[this.quality]);
    for (const d of this.areas.values()) d.grass?.showMirror(camera, px);
    this.aimGrounds(camera, px);
  }

  /** Back to what `update` planned for `camera`. */
  showEye(camera: THREE.PerspectiveCamera): void {
    this.engine.showEye();
    for (const d of this.areas.values()) d.grass?.showEye();
    this.aimGrounds(camera, this.pictureHeight());
  }

  /** Whether the canvas takes a picture for a sheet: full detail, however long a frame takes. */
  still = false;

  /** That mirror is gone: what was planned for it goes too. */
  forgetMirror(camera: THREE.Camera): void {
    this.engine.forgetMirror(camera);
    for (const d of [...this.areas.values(), ...this.hidden.values()]) d.grass?.forgetMirror(camera);
  }

  /**
   * Casters for where the shadow maps stand now. Whoever moves a map that is
   * drawn once and kept calls this before the frame is drawn. Returns true when
   * a map drawn before is out of date.
   */
  aimCasters(light: LightState): boolean {
    this.engine.aimCasters(light);
    const { userData } = this.witness;
    const recast = userData.shadowVersion !== this.engine.casterVersion;
    userData.shadowVersion = this.engine.casterVersion;
    return recast;
  }

  /** Returns true when a shadow map drawn before this is out of date. */
  update(camera: THREE.PerspectiveCamera, light: LightState, timeS: number, daylight = true): boolean {
    setLift(daylight ? 1 : PLAIN_LIFT);
    const px = this.pictureHeight();
    // Fewer pixels than the canvas has: the view is being manipulated (scene3d/renderScale.ts).
    const scale = renderScaleOf(this.renderer);
    const moving = scale < 1;
    this.engine.setViewQuality(this.still ? STILL_QUALITY : moving ? MOVING_QUALITY : null);
    const blades = underPressure(this.renderer) ? MOVING_BLADES * 0.5 : MOVING_BLADES;
    for (const d of this.areas.values()) d.grass?.setDensity(moving ? blades : 1, 1 / scale);
    this.engine.update(camera, px, light, timeS);
    const recast = this.aimCasters(light);
    for (const d of this.areas.values()) d.grass?.update(camera, px, light, timeS);
    this.aimGrounds(camera, px);
    return recast;
  }

  stats(): { plants: ReturnType<Vegetation['stats']>; grass: Grass['stats'][] } {
    return { plants: this.engine.stats(), grass: [...this.areas.values()].flatMap((d) => (d.grass ? [{ ...d.grass.stats }] : [])) };
  }

  dispose(): void {
    this.hidden.clear();
    for (const d of this.areas.values()) this.free(d);
    this.areas.clear();
    this.shapes.dispose();
    this.freeShades(this.plantings, []);
    this.plantings = [];
    this.coming = null;
    this.engine.dispose();
    this.witness.geometry.dispose();
    (this.witness.material as THREE.Material).dispose();
    this.root.removeFromParent();
  }
}
