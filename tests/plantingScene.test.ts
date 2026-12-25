import './ui/indexedDBStub'; // must load before @state/store
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SCATTER_STRIDE, emptyModel, groundReader, stackAreas, type Plant, type PlantingArea, type ScatterResult, type SceneModel, type Terrain } from '@core/index';
import { parseVegetation3d } from '@state/vegetation3d';
import { areaBody, areaClicks, areaPieces, mergeBodies, raycastAreas } from '../src/render/vegetation/bodies';
import { createSyntheticPlant, createVegetation, INSTANCE_STRIDE, type PlantAsset } from '../src/render/vegetation/engine';
import { createGrass } from '../src/render/vegetation/engine/grass/grass';
import { bakeGrassField } from '../src/render/vegetation/engine/ground/field';
import { GrassTiles, REF_X, REF_Y, clipPoint } from '../src/render/vegetation/engine/grass/tiles';
import { createGround } from '../src/render/vegetation/engine/ground/ground';
import { setLift } from '../src/render/vegetation/engine/materials/lift';
import { coverOf, groundSoup, smoothGround } from '../src/render/vegetation/groundMesh';
import { buildInstances, pictureFor } from '../src/render/vegetation/instances';
import { MAX_LIVE_TILES, isLiveTile, releaseTile, touchTile } from '../src/render/vegetation/liveTiles';
import { packsFor, parsePackList } from '../src/state/plantPacks';
import { PlantingScene, styleOf } from '../src/render/vegetation/plantingScene';
import { sceneMeshBox } from '../src/render/scene3d/sceneBox';
import { installSunShadows, scanCasters } from '../src/render/scene3d/sunShadow';
import { addSlab } from './helpers/slab';

const model = emptyModel();
const flat = groundReader(model);
/** A level terrain over a square, its height as given. */
const terrain = (id: string, r: number, z: number, x = 0, ground?: 'finished'): Terrain =>
  ({ id, boundary: square(r, x).map(([px, py]) => [px, py, z]), points: [], contours: [], regions: {}, ...(ground ? { ground } : {}) }) as unknown as Terrain;
const onLand = (...list: Terrain[]): SceneModel => ({ ...model, terrains: Object.fromEntries(list.map((t) => [t.id, t])) });
/** Plan area of loose triangles, m2. */
const planM2 = (p: ArrayLike<number>): number => {
  let sum = 0;
  for (let i = 0; i < p.length; i += 9) sum += Math.abs((p[i + 3] - p[i]) * (p[i + 7] - p[i + 1]) - (p[i + 6] - p[i]) * (p[i + 4] - p[i + 1])) / 2;
  return sum / 1e6;
};
const area = (o: Partial<PlantingArea> & Pick<PlantingArea, 'id' | 'boundary'>): PlantingArea => ({ name: o.id, kind: 'lawn', seed: 1, ...o }) as PlantingArea;
const square = (r: number, x = 0, y = 0): [number, number][] => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]];
const tree = (i: number, over: Partial<Plant> = {}): Plant =>
  ({ id: `t${i}`, speciesId: 'quercus-rubra', form: 'tree', position: [i * 9000, 0], height: 12000, spread: 8000, seed: i * 7919, ...over }) as Plant;
const small = createSyntheticPlant({ id: 'a', kind: 'tree', heightMm: 12000, seed: 3, cards: 200 });
const other = createSyntheticPlant({ id: 'b', kind: 'tree', heightMm: 12000, seed: 5, cards: 200 });

describe('grass spill', () => {
  it.each(['lawn', 'meadow'] as const)('keeps both sides of a shared %s edge regardless of stacking order', (kind) => {
    for (const id of ['a', 'z']) {
      const left = area({ id, kind, boundary: square(1000, -1000), edgeSoftness: -300, edgeDropoff: 125 });
      const right = area({ id: 'b', boundary: square(1000, 1000) });
      const stack = stackAreas([left, right], () => 0, flat);
      expect(stack.every((s) => !s.above.length)).toBe(true);
      expect(new Set(stack.map((s) => s.layer)).size).toBe(2);
      for (const s of stack) {
        const field = bakeGrassField({ areas: [s.area.boundary], holes: coverOf(s.above).holes });
        expect(field.at(150, 0).edgeMm).toBeGreaterThan(0);
        field.dispose();
      }
      expect(styleOf(left).edgeSoftnessMm).toBe(125);
    }
  });

  it('blends two spilling meadows but preserves a cut where the drawn areas overlap', () => {
    const left = area({ id: 'a', kind: 'meadow', boundary: square(1000, -1000), edgeSoftness: -300 });
    const right = { ...left, id: 'b', boundary: square(1000, 1000) };
    expect(stackAreas([left, right], () => 0, flat)[0].above).toHaveLength(0);
    const inset = { ...right, boundary: square(400, -1000) };
    expect(stackAreas([left, inset], () => 0, flat)[0].above[0].id).toBe('b');
    expect(styleOf(left).edgeSoftnessMm).toBe(300);
    expect(styleOf({ ...left, edgeSoftness: undefined }).edgeSoftnessMm).toBe(700);
  });

  it('fills a narrow notch without crossing the outline or growing spikes at corners', () => {
    const lawn = area({ id: 'a', edgeSoftness: -200, boundary: [
      [0, 0], [2000, 0], [2000, 2000], [1100, 2000], [1100, 500], [900, 500], [900, 2000], [0, 2000],
    ] });
    const [{ area: footprint }] = stackAreas([lawn], () => 0, flat);
    const field = bakeGrassField({ areas: [footprint.boundary], holes: footprint.holes, texelMm: 25 });
    expect(field.at(1000, 1400).edgeMm).toBeGreaterThan(0);
    expect(field.at(-175, -175).edgeMm).toBeLessThan(0);
    field.dispose();
  });

  it('extends only the rendered perimeter and keeps the fade independent of the clip', () => {
    const lawn = area({ id: 'a', boundary: square(1000), holes: [square(200).reverse()], edgeSoftness: -200 });
    const bed = area({ id: 'b', kind: 'plants', boundary: square(100, 1150) });
    const first = stackAreas([lawn, bed], () => 0, flat)[0];
    expect(first.above).toEqual([bed]);
    expect(first.area.holes).toBe(lawn.holes);
    expect(lawn.boundary).toEqual(square(1000));
    const field = bakeGrassField({ areas: [first.area.boundary], holes: [...first.area.holes!, bed.boundary] });
    expect(field.at(-1100, 0).edgeMm).toBeGreaterThan(0);
    expect(field.at(-1300, 0).edgeMm).toBeLessThan(0);
    expect(field.at(0, 0).edgeMm).toBeLessThan(0);
    expect(field.at(1150, 0).edgeMm).toBeLessThan(0);
    field.dispose();
    const changed = { ...lawn, edgeDropoff: 45 };
    expect(stackAreas([changed], () => 0, flat)[0].area.boundary).toBe(first.area.boundary);
    expect(styleOf(changed).edgeSoftnessMm).toBe(45);
    expect(styleOf(lawn).edgeSoftnessMm).toBe(200);
    expect(styleOf({ ...lawn, edgeSoftness: 300 }).edgeSoftnessMm).toBe(300);
    expect(styleOf({ ...lawn, edgeSoftness: undefined }).edgeSoftnessMm).toBe(120);
  });
});

describe('plant packs', () => {
  it('reads a list and leaves out names that are no pack', () => {
    expect(parsePackList({ species: { oak: ['oak-1', '../x', 4], elm: 'no', ash: [] } })).toEqual({ species: { oak: ['oak-1'] }, bundled: false });
    expect(parsePackList({ species: {}, bundled: true }).bundled).toBe(true);
    for (const bad of [null, 3, {}, { species: 'x' }]) expect(parsePackList(bad)).toEqual({ species: {}, bundled: false });
  });

  it('takes the packs of the species itself before those that may stand in', () => {
    const list = { species: { 'quercus-rubra': ['own'] } };
    expect(packsFor(list, 'quercus-rubra', 'tree')).toEqual(['own']);
    expect(packsFor({ species: {} }, 'quercus-rubra', 'tree')).toEqual([]);
  });
});

describe('plants as instances', () => {
  const pictures = new Map<string, readonly PlantAsset[]>([['quercus-rubra', [small, other]]]);
  const plants = Array.from({ length: 24 }, (_, i) => ({ plant: tree(i), z: 100 }));

  it('gives trees of one species and size their own turn, lean, tint and picture', () => {
    const { data, count, assets } = buildInstances(plants, [], pictures);
    expect(count).toBe(24);
    expect(assets).toHaveLength(2);
    const column = (k: number) => new Set(Array.from({ length: count }, (_, i) => data[i * INSTANCE_STRIDE + k].toFixed(3)));
    for (const k of [4, 6, 10]) expect(column(k).size).toBeGreaterThan(20);
    expect(column(7).size).toBe(2);
  });

  it('is the same for the same records, and stands at the stated height and size', () => {
    const a = buildInstances(plants, [], pictures);
    expect([...a.data]).toEqual([...buildInstances(plants, [], pictures).data]);
    expect([a.data[INSTANCE_STRIDE], a.data[INSTANCE_STRIDE + 2]]).toEqual([9000, 100]);
    expect(a.data[3] * a.assets[a.data[7]].manifest.heightMm).toBeCloseTo(12000, 0);
  });

  it('leaves a plant without a picture to its body', () => {
    expect(buildInstances(plants, [], new Map()).count).toBe(0);
  });

  it('prefers the picture that fits the size', () => {
    const tall = createSyntheticPlant({ id: 'tall', kind: 'tree', heightMm: 30000, seed: 3, cards: 200 });
    for (const pick of [0, 0.5, 0.99]) expect(pictureFor([small, tall], 30000, 0, pick)).toBe(tall);
  });

  it('draws scattered plants at their stated height', () => {
    const data = new Float32Array(SCATTER_STRIDE);
    data.set([10, 20, 30, 6000, 1, 0.5, 0, 0]);
    const scatter: ScatterResult = { data, count: 1, species: ['quercus-rubra'], perSpecies: [1], limited: false };
    const out = buildInstances([], [scatter], pictures);
    expect([...out.data.slice(0, 3)]).toEqual([10, 20, 30]);
    expect(out.data[3] * out.assets[out.data[7]].manifest.heightMm).toBeCloseTo(6000, 1);
  });
});

describe('the ground of an area', () => {
  it('lays the smaller of two areas on top, cut out of the larger', () => {
    const lawn = area({ id: 'lawn', boundary: square(20000) });
    const bed = area({ id: 'bed', kind: 'plants', boundary: square(2000) });
    const far = area({ id: 'far', boundary: square(1000, 90000) });
    const stack = stackAreas([bed, lawn, far], () => 0, flat);
    expect(stack.map((s) => [s.area.id, s.above.map((a) => a.id)])).toEqual([['lawn', ['bed']], ['bed', []], ['far', []]]);
  });

  it('has a place of its own among the areas it meets, however many lie elsewhere', () => {
    const lawn = area({ id: 'lawn', boundary: square(20000) });
    const bed = area({ id: 'bed', kind: 'plants', boundary: square(2000) });
    const tub = area({ id: 'tub', kind: 'plants', boundary: square(500) });
    const beside = area({ id: 'beside', boundary: square(9000, 29500) });
    const places = (list: PlantingArea[]): Record<string, number[]> =>
      Object.fromEntries(stackAreas(list, () => 0, flat).flatMap(({ area: a, layer, rims }) => (a.id.startsWith('far') ? [] : [[a.id, [layer, ...rims.map((r) => r.layer)]]])));
    const few = places([bed, lawn, tub, beside]);
    // Its own place, then those of the areas it meets.
    expect(few).toMatchObject({ lawn: [0, 1, 1, 2], bed: [1, 0, 2], tub: [2, 0, 1] });
    // Neighbours whose frayed rims run over one another lie in two planes.
    expect(few.beside[0]).not.toBe(few.lawn[0]);
    const far = Array.from({ length: 90 }, (_, i) => area({ id: `far${i}`, boundary: square(400 + 600 * i, 1e6 + 2e5 * i) }));
    expect(places([...far, bed, lawn, tub, beside])).toEqual(few);
  });

  it('gives every piece of plain ground a pull of its own', () => {
    const mesh = areaBody(model, area({ id: 'a', boundary: square(1000) }), flat);
    const n = mesh.positions.length / 3;
    const g = mergeBodies([{ id: 'one', mesh, color: '#fff', over: 1 }, { id: 'two', mesh, color: '#fff', over: 7 }]).geometry;
    const over = [...g.getAttribute('aOver').array];
    expect(over).toEqual([...Array<number>(n).fill(1), ...Array<number>(n).fill(7)]);
    expect(mergeBodies([{ id: 'one', mesh, color: '#fff' }]).geometry.getAttribute('aOver')).toBeUndefined();
  });

  it('is one smooth face at the storey where there is no terrain', () => {
    const g = smoothGround(groundSoup(model, area({ id: 'a', boundary: square(1000) }), flat, 250));
    expect(g.getAttribute('position').count).toBe(4);
    expect([...g.getAttribute('normal').array].filter((_, i) => i % 3 === 2)).toEqual([1, 1, 1, 1]);
  });

  it('leaves out a triangle with its corners on one line: without a normal it turned the whole picture black', () => {
    const line = [80000, 100000, 2439, 64000, 104000, 2571, 60000, 105000, 2604];
    const mesh = { positions: Float32Array.from([...line, 0, 0, 0, 1000, 0, 0, 0, 1000, 0]), indices: Uint32Array.from([0, 1, 2, 3, 4, 5]) };
    const merged = mergeBodies([{ id: 'one', mesh, color: '#fff', over: 0 }, { id: 'two', mesh, color: '#fff', over: 0 }]);
    expect(merged.geometry.getAttribute('position').count).toBe(6);
    expect([0, 1].map(merged.owner)).toEqual(['one', 'two']);
    const n = merged.geometry.getAttribute('normal');
    for (let i = 0; i < n.count; i++) expect(n.getZ(i)).toBe(1);
  });

  it('leaves out the holes of an area, and knows whose face is whose', () => {
    const m2 = (a: PlantingArea): number => {
      const { positions, indices } = areaBody(model, a, flat);
      return planM2([...indices].flatMap((v) => [...positions.slice(3 * v, 3 * v + 3)]));
    };
    const whole = area({ id: 'w', boundary: square(5000) });
    expect(m2(whole)).toBeCloseTo(100, 1);
    expect(m2(area({ id: 'h', boundary: square(5000), holes: [square(1000)] }))).toBeCloseTo(96, 1);
    const a = areaBody(model, whole, flat);
    const merged = mergeBodies([{ id: 'one', mesh: a, color: '#fff' }, { id: 'two', mesh: a, color: '#fff' }]);
    const faces = a.indices.length / 3;
    expect([merged.owner(0), merged.owner(faces - 1), merged.owner(faces), merged.owner(2 * faces - 1)]).toEqual(['one', 'one', 'two', 'two']);
  });
});

/** What an engine draws in shadow passes. */
const casterObjects = (g: THREE.Group) => g.getObjectByName('vegetation-casters')!.children as THREE.Mesh<THREE.InstancedBufferGeometry>[];

/** Where the first caster of an engine stands, x. */
const castRow = (g: THREE.Group): number => {
  const o = casterObjects(g)[0];
  return (o.geometry.getAttribute('aPlace') as THREE.InterleavedBufferAttribute).getX(0);
};

describe('areas over one another, and partly off the land', () => {
  const lawn = area({ id: 'lawn', boundary: square(5000) });
  const ring = area({ id: 'ring', kind: 'plants', boundary: square(3000), holes: [square(1000)] });
  const alone = area({ id: 'alone', kind: 'plants', ground: 'none', boundary: square(500, 4000) });
  /** Whose face a click straight down at (x, y) meets first. */
  const clicked = (list: PlantingArea[], x: number, y: number): string[] => {
    const body = mergeBodies(areaClicks(model, list.map((a) => ({ area: a, z: 0 })), flat));
    const ray = new THREE.Raycaster(new THREE.Vector3(x, y, 9000), new THREE.Vector3(0, 0, -1));
    const mesh = new THREE.Mesh(body.geometry);
    mesh.raycast = raycastAreas;
    return ray.intersectObject(mesh).map((h) => body.owner(h.faceIndex!));
  };

  it('a click goes to the smallest area there, whichever was drawn first', () => {
    for (const list of [[lawn, ring, alone], [alone, ring, lawn]]) {
      expect(clicked(list, 2011, 307)).toEqual(['ring']);
      expect(clicked(list, 111, 207)).toEqual(['lawn']);
      expect(clicked(list, 4111, 207)).toEqual(['alone']);
      expect(clicked(list, -4111, 207)).toEqual(['lawn']);
    }
  });

  it('draws no ground for plants alone, and the lawn runs on below them', () => {
    const pieces = areaPieces(model, [lawn, ring, alone].map((a) => ({ area: a, z: 0 })), flat);
    const m2 = Object.fromEntries(pieces.map((p) => [p.id, planM2([...p.mesh.indices].flatMap((v) => [...p.mesh.positions.slice(3 * v, 3 * v + 3)]))]));
    expect(Object.keys(m2).sort()).toEqual(['lawn', 'ring']);
    expect(m2.lawn).toBeCloseTo(100 - 36 + 4, 1);
    expect(m2.ring).toBeCloseTo(32, 1);
  });

  it('grows lawn in the open middle of a bed that lies on it', () => {
    const { holes, islands } = coverOf([ring]);
    const field = bakeGrassField({ areas: [lawn.boundary], holes, islands });
    const tiles = new GrassTiles(1000, 150, 64);
    tiles.setOutlines([lawn.boundary], holes, 150, islands);
    const inside = (x: number, y: number): boolean => {
      const [i, j] = [Math.floor(x / 1000), Math.floor(y / 1000)];
      return clipPoint(tiles, tiles.at(i, j), x - i * 1000 + REF_X, y - j * 1000 + REF_Y).inside;
    };
    for (const [x, y, grows] of [[80, 90, true], [870, 210, true], [1130, 210, false], [2870, 210, false], [3130, 40, true], [5130, 40, false]] as const) {
      expect([x, inside(x, y)]).toEqual([x, grows]);
      expect([x, field.at(x, y).edgeMm > 0]).toEqual([x, grows]);
    }
  });

  it('lies on the slab that carries it, up to its edge, and leaves the lawn below whole', () => {
    const roof = addSlab(onLand(terrain('t', 9000, -2000)), 'roof', [[0, 0], [6000, 0], [6000, 4000], [0, 4000]], { baseOffset: 0, height: 300 });
    const reader = groundReader(roof);
    const bed = area({ id: 'bed', kind: 'plants', boundary: [[0, 0], [6000, 0], [6000, 2000], [0, 2000]] });
    const below = area({ id: 'below', boundary: square(9000) });
    const soup = groundSoup(roof, bed, reader, 250);
    expect(planM2(soup)).toBeCloseTo(12, 1);
    expect(new Set(soup.filter((_, i) => i % 3 === 2).map(Math.round))).toEqual(new Set([300]));
    expect(groundSoup(roof, below, reader, 0).filter((_, i) => i % 3 === 2).every((z) => Math.abs(z + 2000) < 1)).toBe(true);
    const pieces = areaPieces(roof, [bed, below].map((x) => ({ area: x, z: 0 })), reader);
    const m2 = Object.fromEntries(pieces.map((x) => [x.id, planM2([...x.mesh.indices].flatMap((v) => [...x.mesh.positions.slice(3 * v, 3 * v + 3)]))]));
    expect(m2.below).toBeCloseTo(324, 1);
    expect(m2.bed).toBeCloseTo(12, 1);
  });

  it('lies flat at the storey where the land ends, and on the finished ground alone where two lie', () => {
    const soupM2 = (m: SceneModel, a: PlantingArea) => planM2(groundSoup(m, a, groundReader(m), 0));
    const land = onLand(terrain('t', 5000, 700));
    expect(soupM2(land, area({ id: 'half', boundary: square(5000, 5000) }))).toBeCloseTo(100, 1);
    expect(soupM2(land, area({ id: 'beside', boundary: square(5000, 10000) }))).toBeCloseTo(100, 1);
    const body = areaBody(land, area({ id: 'beside', boundary: square(5000, 10000) }), groundReader(land));
    expect(body.indices.length).toBeGreaterThan(0);
    const two = onLand(terrain('old', 9000, 0), terrain('new', 9000, -1500, 0, 'finished'));
    const heights = groundSoup(two, area({ id: 'a', boundary: square(2000) }), groundReader(two), 500).filter((_, i) => i % 3 === 2);
    expect(new Set(heights.map(Math.round))).toEqual(new Set([-1500]));
  });
});

describe('a planting in a scene', () => {
  const renderer = { domElement: { height: 900 } } as unknown as THREE.WebGLRenderer;
  const make = () => {
    const p = new PlantingScene(renderer, 'high');
    const scene = new THREE.Scene();
    scene.add(p.root);
    const input = {
      model,
      plants: [0, 1, 2].map((i) => ({ plant: tree(i), z: 0 })),
      areas: [] as PlantingArea[],
      scattered: [],
      pictures: new Map([['quercus-rubra', [small]]]),
      ground: flat,
      levelZ: () => 0,
    };
    return { p, scene, input };
  };
  const camera = new THREE.PerspectiveCamera(45, 1.6, 10, 1e7);
  camera.position.set(0, -30000, 1600);
  const sunLight = (radius: number): THREE.DirectionalLight => {
    const l = new THREE.DirectionalLight();
    l.castShadow = true;
    l.position.set(0, -10000, 40000);
    Object.assign(l.shadow.camera, { left: -radius, right: radius, top: radius, bottom: -radius, near: 0, far: 100000 });
    l.shadow.camera.updateProjectionMatrix();
    l.shadow.mapSize.set(2048, 2048);
    return l;
  };

  it('counts for the view only where nothing else stands', () => {
    const { p, scene, input } = make();
    p.sync(input);
    const box = sceneMeshBox(scene);
    expect([box.min.x, box.max.x, box.max.z]).toEqual([-4000, 22000, 12000]);
    const wall = new THREE.Mesh(new THREE.BoxGeometry(1000, 1000, 1000));
    scene.add(wall);
    expect(sceneMeshBox(scene).max.x).toBe(500);
    p.dispose();
  });

  it('asks for new shadow maps when what it casts changes, and only then', () => {
    const { p, scene, input } = make();
    p.sync(input);
    const suns = { sunDir: new THREE.Vector3(0, 0, 1), sun: sunLight(3000), sunFar: sunLight(60000) };
    expect(p.update(camera, suns, 0)).toBe(true);
    const key = scanCasters(scene).key;
    expect(p.update(camera, suns, 0)).toBe(false);
    expect(scanCasters(scene).key).toBe(key);
    // The same plants in another list are the same plants.
    p.sync({ ...input, plants: input.plants.map((s) => ({ ...s })) });
    expect(p.update(camera, suns, 0)).toBe(false);
    p.sync({ ...input, plants: input.plants.slice(1) });
    expect(p.update(camera, suns, 0)).toBe(true);
    expect(scanCasters(scene).key).not.toBe(key);
    p.dispose();
  });

  it('casts every plant when the sun has a second map', () => {
    const v = createVegetation();
    v.setSpecies([small]);
    const n = 5;
    const data = new Float32Array(n * INSTANCE_STRIDE);
    for (let i = 0; i < n; i++) data.set([i * 40000, 0, 0, 1], i * INSTANCE_STRIDE);
    v.setInstances(data, n);
    const cast = (l: THREE.DirectionalLight): { plants: number; points: number; mesh: boolean } => {
      const out = { plants: 0, points: 0, mesh: false };
      const target = { getRenderTarget: () => null } as unknown as THREE.WebGLRenderer;
      for (const o of casterObjects(v.group)) {
        if (!o.visible) continue;
        o.onBeforeShadow(target, o as never, null as never, l.shadow.camera, o.geometry, o.customDepthMaterial as THREE.Material, null as never);
        const here = o.geometry.instanceCount;
        out.plants = Math.max(out.plants, here);
        if (here > 0 && o.isMesh) out.mesh = true;
        if (here > 0 && !o.isMesh) out.points = o.geometry.drawRange.count;
      }
      return out;
    };
    const sunDir = new THREE.Vector3(0, 0, 1);
    const sun = sunLight(3000);
    v.update(camera, 900, { sunDir, sun }, 0);
    expect(cast(sun).plants).toBeLessThan(n);
    const sunFar = sunLight(200000);
    v.update(camera, 900, { sunDir, sun, sunFar }, 0);
    // The fine map draws only who stands in it, in detail; the coarse one everybody.
    expect(cast(sun)).toMatchObject({ plants: 1, mesh: true });
    const coarse = cast(sunFar);
    expect(coarse).toMatchObject({ plants: n, mesh: false });
    expect(coarse.points).toBeLessThan(small.manifest.voxels.levels[0].count);
    expect(cast(sun)).toMatchObject({ plants: 1, mesh: true });

    // The near map stands elsewhere: it is drawn anyway, the far one is still right. Whether the sun
    // moved before or after the plants had their turn, the map is drawn with who stands in it now.
    const version = v.casterVersion;
    const suns = { sunDir, sun, sunFar };
    const move = (): void => {
      sun.position.x += 40000;
      sun.target.position.x += 40000;
      v.aimCasters(suns);
    };
    const first = () => castRow(v.group);
    move();
    v.update(camera, 900, suns, 0);
    expect([cast(sun).plants, first()]).toEqual([1, 40000]);
    v.update(camera, 900, suns, 0);
    move();
    expect([cast(sun).plants, first()]).toEqual([1, 80000]);
    expect(v.casterVersion).toBe(version);
    v.dispose();
  });
});

describe('materials against the installed three', () => {
  /** The program three would build: the material's edits on the standard shader, every include resolved. */
  const program = (m: THREE.Material) => {
    const { vertexShader, fragmentShader } = THREE.ShaderLib.standard;
    const s = { vertexShader, fragmentShader, uniforms: {} as Record<string, THREE.IUniform> };
    m.onBeforeCompile(s as never, null as never);
    const resolve = (src: string): string =>
      src.replace(/^[ \t]*#include +<([\w\d./]+)>/gm, (_, name: string) => {
        const chunk = (THREE.ShaderChunk as unknown as Record<string, string>)[name];
        if (chunk === undefined) throw new Error(`no chunk ${name}`);
        return resolve(chunk);
      });
    return { vertex: resolve(s.vertexShader), fragment: resolve(s.fragmentShader), uniforms: s.uniforms, edited: [s.vertexShader, s.fragmentShader] };
  };
  const count = (s: string, c: string) => s.split(c).length - 1;

  const grass = createGrass({ mode: 'meadow', area: square(5000), heightAt: () => 0, seed: 1, quality: 'high' });
  const ground = createGround({ kind: 'meadow', grass, frayed: true });
  const engine = createVegetation();
  engine.setSpecies([small]);
  engine.setInstances(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0]), 1);
  engine.update(new THREE.PerspectiveCamera(), 900, { sunDir: new THREE.Vector3(0, 0, 1) }, 0);
  const meshes = [...grass.group.children[0].children, ...engine.group.children.filter((o) => (o as THREE.Mesh).isMesh && !o.castShadow || (o as THREE.Points).isPoints)] as THREE.Mesh[];
  const materials = [...new Set([...meshes.map((o) => o.material as THREE.Material), ground.material])];

  it('finds every chunk, and leaves balanced code with one output', () => {
    expect(materials.length).toBeGreaterThan(4);
    for (const m of materials) {
      const { vertex, fragment, edited } = program(m);
      for (const src of edited) expect(count(src, '{')).toBe(count(src, '}'));
      for (const src of [vertex, fragment]) {
        expect(src).not.toContain('undefined');
        expect((src.match(/^\s*#if/gm) ?? []).length).toBe((src.match(/^\s*#endif/gm) ?? []).length);
      }
      expect(count(fragment, 'outgoingLight *= uVgLift;')).toBe(1);
    }
  });

  it('takes the two sun maps of realistic light', () => {
    installSunShadows();
    for (const m of materials) {
      const { fragment } = program(m);
      expect(fragment).toContain('sunShadowQuick()');
      if (m !== ground.material) expect(m.defines).toHaveProperty('SUN_SHADOW_QUICK');
    }
    ground.setQuickShadow(true);
    expect(ground.material.defines).toHaveProperty('SUN_SHADOW_QUICK');
    ground.setQuickShadow(false);
    expect(ground.material.defines).not.toHaveProperty('SUN_SHADOW_QUICK');
  });

  it('shares one lift among all of them', () => {
    setLift(2);
    expect(materials.map((m) => program(m).uniforms.uVgLift.value)).toEqual(materials.map(() => 2));
    setLift(1);
  });
});

describe('which tiles draw plants in full', () => {
  it('holds the most recently used ones', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((n) => Symbol(n));
    [a, b, c].forEach(touchTile);
    expect(MAX_LIVE_TILES).toBe(2);
    expect([a, b, c].map(isLiveTile)).toEqual([false, true, true]);
    touchTile(a);
    expect([a, b, c].map(isLiveTile)).toEqual([true, false, true]);
    releaseTile(a);
    expect(isLiveTile(b)).toBe(true);
    [b, c].forEach(releaseTile);
  });
});

describe('the plant preferences', () => {
  it('start detailed and still, and survive anything stored', () => {
    const fresh = { detailed: true, wind: 0 };
    for (const raw of [null, '', 'null', '[', '{"wind":"x"}']) expect(parseVegetation3d(raw)).toEqual(fresh);
    expect(parseVegetation3d('{"detailed":false,"wind":7}')).toEqual({ detailed: false, wind: 1 });
  });
});
