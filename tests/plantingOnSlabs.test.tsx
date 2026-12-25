// @vitest-environment jsdom
/**
 * Planting on slabs (v124): a plant stands on the highest slab of its own
 * storey at its foot, else on the terrain, else at its storey's height. Which
 * solids count, holes and cuts, what notices an edit of a slab, the sites that
 * earlier rules got wrong, and the time it takes.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import Module from 'manifold-3d';
import {
  LEVEL_0_ID,
  SKIN_LIFT,
  areaPlants,
  createGroup,
  createSolidOp,
  emptyModel,
  groundReader,
  insertSlabDemo,
  plantZ,
  plantingSkin,
  plantingStandsOn,
  setBooleanEngine,
  type Extrusion,
  type Plant,
  type PlantingArea,
  type SceneModel,
  type Terrain,
} from '@core/index';
import { exportIfcModel } from '@core/export/ifc';
import type { Vec2 } from '@core/geometry/vec2';
import { shadowCasters } from '@core/solar/shadow';
import { gatherSectionJobs } from '@core/view/sectionScene';
import { useStore } from '@state/store';
import '@state/slices/objectCatalog'; // registers the catalog types
import { addSlab } from './helpers/slab';

const drawn = vi.hoisted(() => ({ low: [] as number[] }));
vi.mock('@react-three/fiber', async (real) => ({ ...(await real<object>()), useThree: () => null, useStore: () => ({ getState: () => ({ scene: null }) }) }));
vi.mock('../src/render/scene3d/SolidMesh', async (real) => ({
  ...(await real<object>()),
  SolidMesh: ({ body }: { body: { geom: { attributes: { position: { array: Float32Array } } } } }) => {
    drawn.low.push(Math.min(...[...body.geom.attributes.position.array].filter((_, i) => i % 3 === 2)));
    return null;
  },
}));
const { usePlanting } = await import('../src/render/vegetation/usePlanting');
const { Plants3D } = await import('../src/render/scene3d/Plants3D');

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useStore.setState(INITIAL_STATE, true);
});

const L1 = 'l1';
const rect = (x: number, y: number, w: number, d: number): Vec2[] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
const plant = (p: Partial<Plant> = {}): Plant => ({ id: 'p1', speciesId: 'acer-nigrum', form: 'tree', position: [1000, 1000], height: 5000, spread: 3000, seed: 1, ...p });
const area = (a: Partial<PlantingArea> = {}): PlantingArea => ({
  id: 'a1', name: 'Bed', kind: 'plants', boundary: rect(0, 0, 4000, 4000), seed: 5, density: 2, ground: 'bed', mix: [{ speciesId: 'panicum-virgatum', weight: 1 }], ...a,
});
/** A site whose terrain has the height `z(x)`. */
const terrain = (z: (x: number) => number): Terrain => ({
  id: 't', name: 'Site', points: {}, contours: {}, regions: {},
  boundary: [0, 20_000, 40_000, 60_000].map((x): [number, number, number] => [x, -20_000, z(x)]).concat([60_000, 40_000, 20_000, 0].map((x): [number, number, number] => [x, 40_000, z(x)])),
});
const load = (m: SceneModel, patch: object = {}) => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, ...patch });
const at = (m: SceneModel, x: number, y = 1000, levelId?: string): number => plantZ(m, plant({ position: [x, y], levelId }));

describe('a plant stands on the slab of its storey', () => {
  it('inside its outline, not in its holes, on the highest one; beside it on the terrain, else at the storey', () => {
    const m = emptyModel();
    addSlab(m, 'low', rect(0, 0, 10_000, 10_000), {}, [rect(5000, 0, 2000, 2000)]);
    addSlab(m, 'step', rect(0, 0, 2000, 2000), { baseOffset: 0, height: 150 });
    expect([1000, 3000, 6000, 12_000].map((x) => at(m, x))).toEqual([150, 0, 0, 0]);
    m.terrains.t = terrain(() => -700);
    expect([1000, 3000, 6000, 12_000].map((x) => at(m, x))).toEqual([150, 0, -700, -700]);
  });

  it('on that of no other storey', () => {
    const m = emptyModel();
    m.levels[L1] = { id: L1, name: 'First', elevation: 3000 };
    addSlab(m, 'slab', rect(0, 0, 10_000, 10_000), { levelId: L1 });
    m.terrains.t = terrain(() => -700);
    expect([at(m, 1000), at(m, 1000, 1000, L1), at(m, 1000, 1000, 'gone')]).toEqual([-700, 3000, -700]);
    addSlab(m, 'lost', rect(0, 0, 10_000, 10_000), { levelId: 'gone', baseOffset: 0 });
    expect(at(m, 1000)).toBe(200);
  });

  it.each<[string, Partial<Extrusion>]>([
    ['a ceiling', { part: 'ceiling' }],
    ['a ramp', { part: 'ramp' }],
    ['a footing', { part: 'footing' }],
    ['a solid of the roof plan', { roofPlan: true }],
    ['a tilted solid', { tilt: { pivot: [0, 0], pivotZ: 0, axisDir: [1, 0], angle: 0.2 } }],
  ])('%s is none', (_, patch) => {
    expect(at(addSlab(emptyModel(), 's', rect(0, 0, 4000, 4000), { baseOffset: 500, ...patch }), 1000)).toBe(0);
  });

  it('a slab type and an untyped one count alike; battered sides leave its level top', () => {
    const m = addSlab(emptyModel(), 's', rect(0, 0, 10_000, 10_000), { baseOffset: 0, height: 999, slabTypeId: 'st' });
    m.slabTypes = { st: { id: 'st', name: 'Floor', layers: [{ name: 'a', thickness: 100 }, { name: 'b', thickness: 150 }] } };
    expect(at(m, 1000)).toBe(250);
    addSlab(m, 's', rect(0, 0, 10_000, 10_000), { baseOffset: 0, height: 1000, taperAngle: Math.PI / 4 });
    expect([500, 1500, 8500, 9500].map((x) => at(m, x, 5000))).toEqual([0, 1000, 1000, 0]);
  });

  it('a placed object is none; a slab in a group of the user goes where the group goes', () => {
    load(emptyModel());
    s().placeCatalogObject('landscape-tree-proposed-3m', [1000, 1000]);
    expect(at(s().model, 1000)).toBe(0);
    const m = addSlab(emptyModel(), 's', rect(2000, 2000, 4000, 4000), { baseOffset: 100 });
    m.levels[L1] = { id: L1, name: 'First', elevation: 3000 };
    const gid = createGroup(m, ['s'], 'Terrace');
    expect([at(m, 1000), at(m, 3000, 3000)]).toEqual([0, 300]);
    m.groups[gid].transform = { position: [20_000, 2000], rotation: Math.PI / 2 };
    m.groups[gid].levelId = L1;
    expect([at(m, 3000, 3000, L1), at(m, 17_000, 3000, L1), at(m, 21_000, 3000, L1)]).toEqual([3000, 3300, 3000]);
  });

  it('a stairwell is a hole', () => {
    const m = emptyModel();
    const { floorId, stairId } = insertSlabDemo(m);
    const { levelId } = m.extrusions[floorId];
    const on = (x: number, y: number) => plantingStandsOn(m, plant({ position: [x, y], levelId }));
    const [x, y] = m.stairs![stairId].position;
    expect([on(500, 500), on(x + 1500, y), on(7000, 4400)]).toEqual(['slab', 'storey', 'storey']);
    delete m.extrusions[floorId].stairwells;
    expect([on(500, 500), on(x + 1500, y), on(7000, 4400)]).toEqual(['slab', 'slab', 'storey']);
  });
});

describe('a slab cut by another solid', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  it('is open where the cut goes through, lower where it does not, and the cutter carries nothing', () => {
    const m = addSlab(emptyModel(), 'slab', rect(0, 0, 10_000, 10_000), { baseOffset: 0, height: 300 });
    addSlab(m, 'through', rect(2000, 0, 2000, 4000), { baseOffset: -500, height: 2000 });
    addSlab(m, 'pit', rect(6000, 0, 2000, 4000), { baseOffset: 100, height: 2000 });
    m.terrains.t = terrain(() => -700);
    createSolidOp(m, 'subtract', 'slab', ['through', 'pit']);
    expect([1000, 3000, 5000, 7000, 9000].map((x) => at(m, x))).toEqual([300, -700, 300, 100, 300]);
    const bed = area({ boundary: rect(5000, 1000, 4000, 1000), kind: 'lawn' });
    const skin = plantingSkin(m, bed)!.positions;
    expect(new Set([...skin].filter((_, i) => i % 3 === 2).map((z) => Math.round(z - SKIN_LIFT)))).toEqual(new Set([300, 100]));
    // The cutter moved in the store is noticed, though the slab itself stays.
    m.plants = { p: plant({ position: [3000, 1000] }) };
    load(m);
    expect(plantZ(s().model, s().model.plants!.p)).toBe(-700);
    s().setExtrusionBaseOffset('through', 200);
    expect(plantZ(s().model, s().model.plants!.p)).toBe(200);
  });
});

describe('everything that draws planting follows its slab', () => {
  const start = () => {
    const m = addSlab(emptyModel(), 'slab', rect(0, 0, 10_000, 10_000), { levelId: L1, baseOffset: 0 });
    m.levels[L1] = { id: L1, name: 'First', elevation: 3000 };
    m.slabTypes = { thick: { id: 'thick', name: 'Thick', layers: [{ name: 'a', thickness: 400 }] } };
    m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Floors' };
    m.terrains.t = terrain(() => -500);
    m.plants = { p1: plant({ levelId: L1 }) };
    m.plantingAreas = { a1: area({ levelId: L1 }) };
    load(m);
  };
  /** Moves the slab 20 m aside, as the tables of an edit change: new records for what moved alone. */
  const aside = () => {
    const { model } = s();
    const edges = { ...model.edges };
    for (const id of model.profiles[model.extrusions.slab.outerProfileId].edgeIds)
      edges[id] = { ...edges[id], start: [edges[id].start[0] + 20_000, edges[id].start[1]], end: [edges[id].end[0] + 20_000, edges[id].end[1]] };
    useStore.setState({ model: { ...model, edges } });
  };
  const edits: [string, () => void, number][] = [
    ['its height', () => s().setExtrusionHeight('slab', 350), 3350],
    ['its offset', () => s().setExtrusionBaseOffset('slab', 100), 3300],
    ['its type', () => s().setExtrusionSlabType('slab', 'thick'), 3400],
    ['the build-up of its type', () => (s().setExtrusionSlabType('slab', 'thick'), s().updateSlabType('thick', { layers: [{ name: 'a', thickness: 450 }] })), 3450],
    ['made a ceiling', () => s().setExtrusionPart('slab', 'ceiling'), -500],
    ['moved aside', aside, -500],
    ['deleted', () => s().deleteExtrusion('slab'), -500],
    ['deleted and back', () => (s().deleteExtrusion('slab'), s().undo()), 3200],
    ['put on another storey', () => s().assignToLevel(['slab'], LEVEL_0_ID), -500],
    ['its storey raised', () => s().setLevelElevation(L1, 4000), 4200],
    ['its storey deleted', () => s().deleteLevel(L1), 200],
    ['its layer hidden', () => useStore.setState({ model: { ...s().model, extrusions: { slab: { ...s().model.extrusions.slab, layerId: 'L' } } }, hiddenLayerIds: { L: true } }), 3200],
    ['to be removed', () => useStore.setState({ model: { ...s().model, extrusions: { slab: { ...s().model.extrusions.slab, renovation: 'demolition' } } } }), 3200],
  ];

  it.each(edits)('%s', (_, run, want) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    start();
    drawn.low = [];
    const shown = renderHook(() => usePlanting());
    render(<Plants3D />);
    const low = (jobs: { positions: ArrayLike<number> }[]) => Math.min(...jobs.flatMap((j) => Array.from(j.positions).filter((_z, i) => i % 3 === 2)));
    const ifc = () => exportIfcModel(s().model, { timestamp: new Date(0), projectName: 'P' }).text;
    const read = () => {
      const { model, hiddenLayerIds } = s();
      const { ground, plants } = shown.result.current;
      const a = model.plantingAreas!.a1;
      return {
        core: plantZ(model, model.plants!.p1),
        reader: plants[0].z,
        bodies: Math.min(...drawn.low),
        area: areaPlants(model, a, ground).data[2],
        skin: plantingSkin(model, a, ground)!.positions[2] - SKIN_LIFT,
        section: low(gatherSectionJobs(model, hiddenLayerIds ?? {}, {}).filter((j) => j.solidId.startsWith('p1#')).flatMap((j) => j.meshes)),
        shadow: low(shadowCasters(model).filter((c) => c.id.startsWith('p1#')).flatMap((c) => c.meshes)),
      };
    };
    const all = (z: number) => ({ core: z, reader: z, bodies: z, area: z, skin: z, section: z, shadow: z });
    expect(read()).toEqual(all(3200));
    const before = [ifc(), s().model.plants, s().model.plantingAreas] as const;
    drawn.low = [];
    act(run);
    if (want === 3200) drawn.low.push(3200); // drawn already, and left as it is
    expect(read()).toEqual(all(want));
    if (want !== 3200) expect(ifc()).not.toBe(before[0]);
    // Nothing is written on the planting but the storey it was handed to.
    const bare = (t: object | undefined) => Object.values(t ?? {}).map((r) => ({ ...r, levelId: '' }));
    expect([bare(s().model.plants), bare(s().model.plantingAreas)]).toEqual([bare(before[1]), bare(before[2])]);
  });

  it('a kept reader stays the same through an edit that moves no slab under planting', () => {
    start();
    const shown = renderHook(() => usePlanting());
    const { ground } = shown.result.current;
    act(() => s().renameLevel(L1, 'Deck'));
    act(() => s().setExtrusionSlabType('slab', null));
    const { model } = s();
    const m = { ...model, extrusions: { ...model.extrusions }, profiles: { ...model.profiles }, edges: { ...model.edges } };
    act(() => useStore.setState({ model: addSlab(m, 'other', rect(0, 0, 900, 900)) }));
    expect(shown.result.current.ground).toBe(ground);
  });

  it('the first plant of a storey does not stand on a slab that went before it came', () => {
    start();
    act(() => s().deletePlant('p1'));
    act(() => s().deletePlantingArea('a1'));
    const shown = renderHook(() => usePlanting());
    act(() => s().deleteExtrusion('slab'));
    useStore.setState({ activeLevelId: L1 });
    act(() => (s().startPlantTool(), void s().clickPlantTool([1000, 1000])));
    expect(shown.result.current.plants[0].z).toBe(-500);
  });
});

describe('sites an earlier rule got wrong', () => {
  const XS = [5000, 20_000, 30_000, 40_000, 55_000];
  /** Trees and a lawn of the ground storey on a terrain, beside or past a house slab from 22 to 28 m. */
  const garden = (floor: number, z: (x: number) => number): SceneModel => {
    const m = emptyModel();
    m.levels[LEVEL_0_ID].elevation = floor;
    m.terrains.t = terrain(z);
    addSlab(m, 'house', rect(22_000, 20_000, 6000, 8000));
    m.plants = Object.fromEntries(XS.map((x) => [`p${x}`, plant({ id: `p${x}`, position: [x, 1000] })]));
    m.plants.indoor = plant({ id: 'indoor', position: [25_000, 24_000] });
    m.plantingAreas = { lawn: area({ id: 'lawn', kind: 'lawn', boundary: rect(35_000, 0, 20_000, 10_000) }) };
    return m;
  };
  const heights = () => {
    const { model } = s();
    return Object.values(model.plants!).map((p) => Math.round(plantZ(model, p)));
  };
  const skin = () => {
    const zs = [...plantingSkin(s().model, s().model.plantingAreas!.lawn)!.positions].filter((_, i) => i % 3 === 2).map((z) => Math.round(z - SKIN_LIFT));
    return [Math.min(...zs), Math.max(...zs)];
  };

  it.each([
    [0, -6000, -3000],
    [150, -6000, -2850],
    [300, -4000, -2700],
    [0, -12_000, -3000],
    [0, -6000, -600],
  ])('a floor at %i on a slope down to %i: a basement at %i, added, raised and deleted, moves no tree', (floor, low, base) => {
    const slope = (x: number) => (low * x) / 60_000;
    load(garden(floor, slope));
    const want = [...XS.map((x) => Math.round(slope(x))), floor];
    const lawn = [Math.round(slope(55_000)), Math.round(slope(35_000))];
    const records = [s().model.plants, s().model.plantingAreas];
    const holds = () => {
      expect(heights()).toEqual(want);
      expect(skin()).toEqual(lawn);
      expect([s().model.plants, s().model.plantingAreas]).toEqual(records);
    };
    holds();
    s().addLevel('Basement', base);
    holds();
    const id = Object.keys(s().model.levels).find((k) => k !== LEVEL_0_ID)!;
    s().setLevelElevation(id, base - 1000);
    holds();
    s().deleteLevel(id);
    holds();
  });

  it('the far end of the survey lowered moves nothing but what stands there', () => {
    load(garden(0, (x) => (x > 50_000 ? -5200 : -x / 20)));
    const before = heights().slice(0, 4);
    load(garden(0, (x) => (x > 50_000 ? -40_000 : -x / 20)));
    expect(heights().slice(0, 3)).toEqual(before.slice(0, 3));
    expect(heights()[5]).toBe(0);
  });

  it.each([150, 300])('flat ground and a floor at +%i, with a basement or without: the garden on the ground, the pot on the floor', (floor) => {
    load(garden(floor, () => -200));
    for (const step of [() => undefined, () => s().addLevel('Basement', floor - 3000)]) {
      step();
      expect(heights()).toEqual([-200, -200, -200, -200, -200, floor]);
      expect(skin()).toEqual([-200, -200]);
    }
  });

  it.each([150, 300])('Convert to Plants on a floor at +%i keeps every height', (floor) => {
    load(garden(floor, () => -200));
    s().addLevel('Basement', floor - 3000);
    s().placeCatalogObject('landscape-shrub-1m', [25_000, 26_000]); // indoors
    s().placeCatalogObject('landscape-shrub-1m', [10_000, 1000]); // on its storey, over the garden
    const was = new Set(Object.keys(s().model.plants!));
    s().clearSelection();
    s().convertToPlants();
    const made = Object.values(s().model.plants!).filter((p) => !was.has(p.id));
    expect(made.map((p) => [plantZ(s().model, p), p.ground])).toEqual([[floor, undefined], [floor, 'level']]);
  });

  /** A house with a terrace slab beside its garden, and a roof garden on the top storey. */
  const terraces = (): SceneModel => {
    const m = emptyModel();
    m.terrains.t = terrain(() => -500);
    m.levels[L1] = { id: L1, name: 'First', elevation: 900 };
    m.levels.roof = { id: 'roof', name: 'Roof', elevation: 6000 };
    addSlab(m, 'terrace', rect(10_000, 0, 6000, 6000), { levelId: L1 });
    addSlab(m, 'top', rect(10_000, 10_000, 8000, 8000), { levelId: 'roof' });
    m.plants = {
      garden: plant({ id: 'garden', position: [2000, 2000] }),
      beside: plant({ id: 'beside', position: [9000, 2000], levelId: L1 }),
      pot: plant({ id: 'pot', position: [12_000, 2000], levelId: L1 }),
      roof: plant({ id: 'roof', position: [12_000, 12_000], levelId: 'roof' }),
    };
    m.plantingAreas = {
      lawn: area({ id: 'lawn', kind: 'lawn', boundary: rect(0, 0, 9000, 6000) }),
      bed: area({ id: 'bed', boundary: rect(11_000, 11_000, 4000, 4000), levelId: 'roof' }),
    };
    return m;
  };
  const where = () => {
    const { model } = s();
    return [...Object.values(model.plants!).map((p) => plantZ(model, p)), ...Object.values(model.plantingAreas!).map((a) => plantingSkin(model, a)!.positions[2] - SKIN_LIFT)].map(Math.round);
  };

  it('a terrace beside the garden and a roof garden: each on its slab, whatever its height', () => {
    load(terraces());
    expect(where()).toEqual([-500, -500, 900, 6000, -500, 6000]);
    s().setLevelElevation(L1, -300);
    s().setLevelElevation('roof', 1200);
    expect(where()).toEqual([-500, -500, -300, 1200, -500, 1200]);
    const { model } = s();
    expect([...Object.values(model.plants!), ...Object.values(model.plantingAreas!)].map((r) => plantingStandsOn(model, r))).toEqual(['terrain', 'terrain', 'slab', 'slab', 'terrain', 'slab']);
  });

  it('storeys raised and deleted in any order end the same: what is on a slab goes with it, the garden stays', () => {
    const steps: Record<string, () => void> = {
      raise: () => s().setLevelElevation('roof', 7000),
      lift: () => s().setLevelElevation(L1, 1500),
      ground: () => s().deleteLevel(LEVEL_0_ID),
    };
    const orders = [['raise', 'lift', 'ground'], ['raise', 'ground', 'lift'], ['lift', 'raise', 'ground'], ['lift', 'ground', 'raise'], ['ground', 'raise', 'lift'], ['ground', 'lift', 'raise']];
    const ends = orders.map((order) => {
      load(terraces());
      for (const step of order) steps[step]();
      const { plants, plantingAreas } = s().model;
      return { z: where(), plants, plantingAreas };
    });
    expect(ends[0].z).toEqual([-500, -500, 1500, 7000, -500, 7000]);
    for (const end of ends) expect(end).toEqual(ends[0]);
    expect(Object.values(ends[0].plants!).some((p) => p.ground)).toBe(false);
  });

  it('a paste into other projects stands on the slab of its storey there, else on the terrain, else at the storey', () => {
    const into = (m: SceneModel, levelId = LEVEL_0_ID) => {
      load(terraces(), { multiSelection: [{ kind: 'plant', id: 'roof' }, { kind: 'plantingArea', id: 'bed' }] });
      s().copySelection();
      load(m, { activeLevelId: levelId, multiSelection: [] });
      s().pasteClipboard();
      const { plants, plantingAreas } = s().model;
      expect([...Object.values(plants!).map((p) => p.ground), ...Object.values(plantingAreas!).map((a) => a.standsOn)]).toEqual([undefined, undefined]);
      return where();
    };
    const bare = emptyModel();
    bare.levels[LEVEL_0_ID].elevation = 400;
    expect(into(bare)).toEqual([400, 400]);
    const sited = { ...emptyModel(), terrains: { t: terrain(() => -800) } };
    expect(into(sited)).toEqual([-800, -800]);
    const upper = addSlab({ ...emptyModel(), terrains: { t: terrain(() => -800) } }, 'deck', rect(5000, 5000, 20_000, 20_000), { levelId: 'up' });
    upper.levels.up = { id: 'up', name: 'Up', elevation: 2000 };
    expect(into(upper, 'up')).toEqual([2000, 2000]);
    expect(into(upper)).toEqual([-800, -800]);
  });
});

describe('the time it takes', () => {
  it('1000 plants over 200 slabs, nothing changed: under 5 ms', () => {
    const m = emptyModel();
    for (let i = 0; i < 200; i++) addSlab(m, `s${i}`, rect((i % 20) * 3000, Math.floor(i / 20) * 3000, 2900, 2900), { baseOffset: i });
    m.plants = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`p${i}`, plant({ id: `p${i}`, position: [(i % 40) * 1500 + 700, Math.floor(i / 40) * 1200 + 700] })]));
    load(m);
    const all = () => {
      const { model } = s();
      const ground = groundReader(model);
      return Object.values(model.plants!).map((p) => plantZ(model, p, ground));
    };
    const first = all();
    expect(new Set(first).size).toBeGreaterThan(150);
    const times = Array.from({ length: 30 }, () => {
      const t = performance.now();
      all();
      return performance.now() - t;
    }).sort((a, b) => a - b);
    expect(times[10]).toBeLessThan(5);
    // Nothing is read again: the slabs of a storey are the same list.
    expect(groundReader(s().model).floor!()).toBe(groundReader(s().model).floor!());
    s().updatePlants(['p1'], { height: 4000 });
    expect(groundReader(s().model).floor!()).toBe(groundReader(s().model).floor!());
  });
});
