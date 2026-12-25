// @vitest-environment jsdom
/**
 * Planting when its storeys change (v124): a storey moved, copied onto another,
 * deleted or replaced in the Levels window, and the undo of each; Cut and Paste
 * across an undo, into another Space and another project; what Convert to Plants
 * leaves out; which areas lie over which; the height of plants in a section.
 * What planting stands on is worked out on read unless the user chose it: the
 * slab of its storey at its foot, else the terrain, else the storey. So no edit
 * here has a stored value to keep in step.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEVEL_0_ID,
  SCATTER_STRIDE,
  SKIN_LIFT,
  areaGround,
  areaPlants,
  deserializeModel,
  emptyModel,
  groundReader,
  plantLevelZ,
  plantZ,
  plantingSkin,
  plantingStandsOn,
  serializeModel,
  stackAreas,
  type Level,
  type Plant,
  type PlantingArea,
  type SceneModel,
  type Terrain,
} from '@core/index';
import { gatherSectionJobs } from '@core/view/sectionScene';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import '@state/slices/objectCatalog'; // registers the catalog types
import { addSlab } from './helpers/slab';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const L1 = 'l1';
const rect = (x: number, y: number, w: number, d: number): Vec2[] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
const plant = (p: Partial<Plant> = {}): Plant => ({ id: 'p1', speciesId: 'acer-nigrum', form: 'tree', position: [1000, 2000], height: 10_000, spread: 6000, seed: 1, levelId: LEVEL_0_ID, ...p });
const area = (a: Partial<PlantingArea> = {}): PlantingArea => ({
  id: 'a1', name: 'Bed', kind: 'plants', boundary: rect(0, 0, 10_000, 10_000), seed: 5, density: 1, ground: 'bed', levelId: LEVEL_0_ID,
  mix: [{ speciesId: 'panicum-virgatum', weight: 1 }], ...a,
});
const terrain = (z: number, ring = rect(-50_000, -50_000, 200_000, 200_000), id = 't'): Terrain => ({ id, name: 'Site', points: {}, contours: {}, regions: {}, boundary: ring.map(([x, y]) => [x, y, z]) });
const storey = (id: string, elevation: number): Level => ({ id, name: id, elevation });

/**
 * A site 500 mm below the ground floor and a storey at +3000 with a slab.
 * `garden` and `lawn` are homed on the ground storey, beside the house. `roof`
 * and `terrace` are on the slab, nothing chosen. Up there too are `seen` and
 * `below`, for which the user chose the terrain, and `deck`, for which the user
 * chose the storey.
 */
const site = (upper = 3000): SceneModel => {
  const m = emptyModel();
  m.terrains.t = terrain(-500);
  m.levels[L1] = storey(L1, upper);
  addSlab(m, 'slab', rect(-2000, -2000, 14_000, 14_000), { levelId: L1 });
  m.plants = {
    garden: plant({ id: 'garden', position: [31_000, 2000] }),
    roof: plant({ id: 'roof', levelId: L1 }),
    seen: plant({ id: 'seen', levelId: L1, ground: 'drape' }),
    deck: plant({ id: 'deck', levelId: L1, ground: 'level' }),
  };
  m.plantingAreas = {
    lawn: area({ id: 'lawn', boundary: rect(30_000, 0, 10_000, 10_000) }),
    terrace: area({ id: 'terrace', levelId: L1 }),
    below: area({ id: 'below', levelId: L1, standsOn: 'drape' }),
  };
  return m;
};
const load = (m: SceneModel, patch: object = {}) => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, ...patch });

/** Where every plant and area stands: skin and scattered plants of an area must agree. */
const stands = (): Record<string, number> => {
  const { model } = s();
  const out: Record<string, number> = {};
  for (const p of Object.values(model.plants ?? {})) out[p.id] = plantZ(model, p);
  for (const a of Object.values(model.plantingAreas ?? {})) {
    out[a.id] = areaPlants(model, a).data[2];
    expect(plantingSkin(model, a)!.positions[2]).toBe(out[a.id] + SKIN_LIFT);
  }
  return out;
};
const START = { garden: -500, roof: 3000, seen: -500, deck: 3000, lawn: -500, terrace: 3000, below: -500 };

/** Run one edit, read where things stand, then undo it and find the records as they were. */
const edited = (run: () => void): { z: Record<string, number>; model: SceneModel } => {
  const before = structuredClone({ p: s().model.plants, a: s().model.plantingAreas, l: s().model.levels });
  run();
  const out = { z: stands(), model: s().model };
  s().undo();
  expect({ p: s().model.plants, a: s().model.plantingAreas, l: s().model.levels }).toEqual(before);
  expect(stands()).toEqual(START);
  s().redo();
  expect(stands()).toEqual(out.z);
  return out;
};

describe('a storey moved up or down', () => {
  it.each([[4200], [2100], [900], [-1500, -500]])('to %i: what stands on its slab goes with it unless the terrain covers it, the garden stays, nothing is written', (z, on = z) => {
    load(site());
    expect(stands()).toEqual(START);
    const { z: at, model } = edited(() => s().setLevelElevation(L1, z));
    expect(at).toEqual({ ...START, roof: on, terrace: on, deck: z });
    expect([model.plants, model.plantingAreas]).toEqual([site().plants, site().plantingAreas]);
  });

  it('by the height of the storey below, and in the Levels window', () => {
    load(site());
    expect(edited(() => s().setLevelHeight(LEVEL_0_ID, 3600)).z).toEqual({ ...START, roof: 3600, terrace: 3600, deck: 3600 });
    useStore.setState(INITIAL_STATE, true);
    load(site());
    const levels = Object.values(s().model.levels).map((l) => (l.id === L1 ? { ...l, elevation: 5000 } : l));
    expect(edited(() => s().applyLevels(levels)).z).toEqual({ ...START, roof: 5000, terrace: 5000, deck: 5000 });
  });
});

describe('a storey deleted', () => {
  it('the upper one: its planting comes down with its slab', () => {
    load(site());
    const { z, model } = edited(() => s().deleteLevel(L1));
    expect(z).toEqual({ ...START, roof: 0, terrace: 0, deck: 0 });
    expect(Object.values(model.plants!).map((p) => [p.levelId, p.ground])).toEqual([undefined, undefined, 'drape', 'level'].map((g) => [LEVEL_0_ID, g]));
  });

  it.each([900, 2100, 4200])('moved to %i first: its planting ends up where deleting it alone leaves it', (elevation) => {
    load(site());
    s().deleteLevel(L1);
    const alone = { z: stands(), plants: s().model.plants, areas: s().model.plantingAreas };
    useStore.setState(INITIAL_STATE, true);
    load(site());
    s().setLevelElevation(L1, elevation);
    s().deleteLevel(L1);
    expect({ z: stands(), plants: s().model.plants, areas: s().model.plantingAreas }).toEqual(alone);
    s().undo();
    s().undo();
    expect(stands()).toEqual(START);
    s().redo();
    s().redo();
    expect(stands()).toEqual(alone.z);
  });

  it('the upper one without its slab: its planting comes down to the terrain', () => {
    const m = site();
    m.extrusions = {};
    load(m);
    expect(stands()).toMatchObject({ roof: -500, terrace: -500, deck: 3000 });
    s().deleteLevel(L1);
    expect(stands()).toMatchObject({ roof: -500, terrace: -500, deck: 0 });
  });

  it('the ground storey: the garden stays on the terrain', () => {
    load(site());
    const { z, model } = edited(() => s().deleteLevel(LEVEL_0_ID));
    expect(z).toEqual(START);
    expect(model.plants!.garden).toEqual({ ...site().plants!.garden, levelId: L1 });
    expect(model.plantingAreas!.lawn).toEqual({ ...site().plantingAreas!.lawn, levelId: L1 });
    expect(model.plants!.roof).toEqual(site().plants!.roof);
    expect(model.plantingAreas!.terrace).toEqual(site().plantingAreas!.terrace);
  });

  it('the ground storey in the Levels window: the garden stays on the terrain', () => {
    load(site());
    expect(edited(() => s().applyLevels([s().model.levels[L1]])).z).toEqual(START);
  });
});

describe('no storey is the ground by itself', () => {
  const garden = (elevation = 900): SceneModel => {
    const m = site(elevation);
    const { garden: tree } = m.plants!;
    const { lawn } = m.plantingAreas!;
    m.plants = { garden: tree };
    m.plantingAreas = { lawn };
    return m;
  };

  it('deleted and the next one raised, in either order: the garden stays on the terrain, the same records', () => {
    const runs = [
      () => (s().deleteLevel(LEVEL_0_ID), s().setLevelElevation(L1, 3000)),
      () => (s().setLevelElevation(L1, 3000), s().deleteLevel(LEVEL_0_ID)),
    ].map((run) => {
      useStore.setState(INITIAL_STATE, true);
      load(garden());
      run();
      return { z: stands(), plants: s().model.plants, areas: s().model.plantingAreas };
    });
    expect(runs[0].z).toEqual({ garden: -500, lawn: -500 });
    expect(runs[1]).toEqual(runs[0]);
  });

  it.each([LEVEL_0_ID, L1])('the only storey, %s, raised: its garden stays on the terrain', (id) => {
    const m = garden();
    m.levels = { [id]: storey(id, 900) };
    m.plants!.garden.levelId = id;
    m.plantingAreas!.lawn.levelId = id;
    load(m, { activeLevelId: id });
    s().setLevelElevation(id, 2100);
    expect(stands()).toEqual({ garden: -500, lawn: -500 });
  });

  it('on a site below zero: a roof garden keeps its floor when the storey below it is deleted', () => {
    const m = site(-2000);
    m.terrains.t = terrain(-5500);
    m.levels[LEVEL_0_ID].elevation = -5000;
    load(m);
    const at = { garden: -5500, roof: -2000, seen: -5500, deck: -2000, lawn: -5500, terrace: -2000, below: -5500 };
    expect(stands()).toEqual(at);
    s().deleteLevel(LEVEL_0_ID);
    expect(stands()).toEqual(at);
    s().undo();
    expect(stands()).toEqual(at);
  });

  it('a new one added below the first: the garden of the first stays on the terrain', () => {
    load(garden());
    const first = s().model.levels[LEVEL_0_ID];
    s().applyLevels([storey('new', 0), { ...first, elevation: 3000 }]);
    expect(stands()).toEqual({ garden: -500, lawn: -500 });
  });

  it.each([
    ['a basement under it', { base: -3000 }, terrain(-2800)],
    ['two basements', { base: -3000, low: -6000 }, terrain(-2000)],
    ['a deep basement on a low site', { base: -6100 }, terrain(-3500)],
  ])('%s: a garden of the storey at zero stays on the terrain', (_, below, t) => {
    const m = garden(3000);
    // High at the far side, and low where the garden is.
    m.terrains = { t, hill: terrain(1500, rect(60_000, 0, 10_000, 10_000), 'hill') };
    for (const [id, z] of Object.entries(below)) m.levels[id] = storey(id, z!);
    load(m);
    const z = t.boundary[0][2];
    expect(stands()).toEqual({ garden: z, lawn: z });
  });

  it('on a slope above it, a terrace of the next storey keeps its floor where the terrain is low', () => {
    const m = site();
    m.terrains.hill = terrain(6000, rect(60_000, 0, 10_000, 10_000), 'hill');
    load(m);
    expect(stands()).toEqual(START);
  });
});

describe('an area, judged by the points inside it', () => {
  /** An area of the storey `elevation`, whose slab, when `wide` says so, reaches that far from x = 0. */
  const on = (elevation: number, a: Partial<PlantingArea>, terrains: SceneModel['terrains'], wide = 0) => {
    const m = emptyModel();
    m.terrains = terrains;
    m.levels[L1] = storey(L1, elevation);
    if (wide) addSlab(m, 'slab', rect(-1000, -1000, wide + 1000, 40_000), { levelId: L1 });
    m.plantingAreas = { a: area({ id: 'a', levelId: L1, ...a }) };
    load(m, { activeLevelId: L1 });
  };
  const is = () => plantingStandsOn(s().model, s().model.plantingAreas!.a);
  const heights = () => [...plantingSkin(s().model, s().model.plantingAreas!.a)!.positions].filter((_, i) => i % 3 === 2).map((z) => z - SKIN_LIFT);

  it.each([
    ['terrain', 14_500],
    ['terrain', 15_500], // half and half
    ['slab', 16_500],
  ] as const)('corners added on its straight edges leave it on its %s (%i of 31 m)', (want, wide) => {
    for (const edge of [0, 1, 2, 3]) {
      useStore.setState(INITIAL_STATE, true);
      on(900, { boundary: rect(0, 0, 31_000, 10_000) }, { t: terrain(0) }, wide);
      expect(is()).toBe(want);
      for (let i = 0; i < 5; i++) {
        s().insertPlantingAreaVertex('a', 0, edge);
        expect(is()).toBe(want);
      }
      expect(s().model.plantingAreas!.a.boundary.length).toBe(9);
    }
  });

  it('is the same one from any first corner, either way round', () => {
    const ring: Vec2[] = [[0, 0], [31_000, 2000], [28_000, 12_000], [9000, 7000], [3000, 15_000]];
    const all = new Set<string>();
    for (const wide of [9000, 13_000, 15_000, 16_000, 17_000, 19_000, 24_000]) {
      const said = ring.flatMap((_, i) => {
        const turned = [...ring.slice(i), ...ring.slice(0, i)];
        return [turned, [...turned].reverse()].map((boundary) => {
          on(900, { boundary }, { t: terrain(0) }, wide);
          return is();
        });
      });
      expect(new Set(said).size).toBe(1);
      all.add(said[0]);
    }
    expect(all).toEqual(new Set(['terrain', 'slab']));
  });

  it('a ring round a slab stays on the terrain: the slab is not under it', () => {
    const hole = [...rect(4000, 4000, 12_000, 12_000)].reverse();
    on(900, { boundary: rect(0, 0, 20_000, 20_000), holes: [hole] }, { t: terrain(-200) });
    load(addSlab(structuredClone(s().model), 'middle', rect(4000, 4000, 12_000, 12_000), { levelId: L1 }));
    expect(new Set(heights())).toEqual(new Set([-200]));
  });

  it('most of it on a slab: the part past the slab lies at the storey', () => {
    on(900, { boundary: rect(0, 0, 10_000, 10_000) }, { t: terrain(0) }, 7000);
    s().setExtrusionBaseOffset('slab', 100);
    expect(is()).toBe('slab');
    expect(new Set(heights())).toEqual(new Set([1200, 900]));
    const { data, count } = areaPlants(s().model, s().model.plantingAreas!.a);
    for (let i = 0; i < count; i++) expect(data[i * SCATTER_STRIDE + 2]).toBe(data[i * SCATTER_STRIDE] < 7000 ? 1200 : 900);
  });

  it('a ring round a pit stays beside the garden: the pit is not under it', () => {
    const pit: Terrain = { ...terrain(-3000, rect(5000, 5000, 10_000, 10_000), 'pit'), ground: 'finished' };
    const hole = [...rect(4000, 4000, 12_000, 12_000)].reverse();
    on(900, { boundary: rect(0, 0, 20_000, 20_000), holes: [hole] }, { t: terrain(-200), pit });
    expect(new Set(heights())).toEqual(new Set([-200]));
  });

  it('lies on the terrain where it has some, though its middle has none', () => {
    on(600, { boundary: rect(0, 0, 10_000, 10_000) }, { t: terrain(0, rect(-5000, -5000, 9000, 30_000)) });
    expect(is()).toBe('terrain');
    expect(new Set(heights())).toEqual(new Set([0, 600]));
    s().setLevelElevation(L1, 3000);
    expect(new Set(heights())).toEqual(new Set([0, 3000]));
  });
});

describe('a storey replaced in one edit of the Levels window', () => {
  it('by a new one at the same height: its planting stays up there', () => {
    load(site());
    const { z, model } = edited(() => s().applyLevels([s().model.levels[LEVEL_0_ID], storey('new', 3000)]));
    expect(z).toEqual(START);
    expect(model.plants!.roof).toEqual(plant({ id: 'roof', levelId: 'new' }));
    expect(model.plantingAreas!.terrace).toEqual(area({ id: 'terrace', levelId: 'new' }));
  });

  it('by one whose height changes in the same edit: judged at its new height', () => {
    const m = site();
    m.levels.mid = storey('mid', 1000);
    load(m);
    const ground = s().model.levels[LEVEL_0_ID];
    // 'mid' goes up, and the slab with its garden lands on it.
    expect(edited(() => s().applyLevels([ground, storey('mid', 2800)])).z).toEqual({ ...START, roof: 2800, terrace: 2800, deck: 2800 });
  });

  it('by one that comes down beside the garden: judged at its new height', () => {
    const m = site();
    m.levels.mid = storey('mid', 2800);
    load(m);
    const ground = s().model.levels[LEVEL_0_ID];
    expect(edited(() => s().applyLevels([ground, storey('mid', 1000)])).z).toEqual({ ...START, roof: 1000, terrace: 1000, deck: 1000 });
  });
});

describe('the planting of a storey copied onto another, and deleted', () => {
  it('a floor garden lands on the new floor, and undo takes it away', () => {
    const m = site();
    m.levels.l2 = storey('l2', 6000);
    addSlab(m, 'top', rect(-2000, -2000, 14_000, 14_000), { levelId: 'l2' });
    load(m, { activeLevelId: L1, multiSelection: [{ kind: 'plant', id: 'roof' }, { kind: 'plantingArea', id: 'terrace' }] });
    s().copySelection();
    useStore.setState({ activeLevelId: 'l2' });
    const { model } = edited(() => s().pasteClipboard());
    const copy = Object.values(model.plants!).find((p) => p.levelId === 'l2')!;
    const bed = Object.values(model.plantingAreas!).find((a) => a.levelId === 'l2')!;
    expect(plantZ(model, copy)).toBe(6000);
    expect(areaPlants(model, bed).data[2]).toBe(6000);
  });

  it('deleted with its content, all of it comes back with two undos', () => {
    load(site(), { activeLevelId: L1, multiSelection: ['roof', 'seen', 'deck'].map((id) => ({ kind: 'plant', id })).concat(['terrace', 'below'].map((id) => ({ kind: 'plantingArea', id }))) });
    s().deleteSelection();
    s().deleteLevel(L1);
    expect(stands()).toEqual({ garden: -500, lawn: -500 });
    s().undo();
    s().undo();
    expect(stands()).toEqual(START);
  });
});

describe('a paste where its source storey is not', () => {
  /** Copy or cut planting of a fresh site, change where the paste goes, paste there: the pasted records and their heights. */
  const pasted = (ids: string[], how: 'copySelection' | 'cutSelection', activeLevelId: string, before: () => void) => {
    const m = site();
    const sel = ids.map((id) => ({ kind: m.plants![id] ? 'plant' : 'plantingArea', id }));
    load(m, { multiSelection: sel });
    s()[how]();
    before();
    useStore.setState({ activeLevelId });
    const was = new Set([...Object.keys(s().model.plants ?? {}), ...Object.keys(s().model.plantingAreas ?? {})]);
    s().pasteClipboard();
    const { model } = s();
    const p = Object.values(model.plants ?? {}).filter((x) => !was.has(x.id));
    const a = Object.values(model.plantingAreas ?? {}).filter((x) => !was.has(x.id));
    expect(p.length + a.length).toBe(ids.length);
    expect([...p, ...a].every((x) => x.levelId === activeLevelId)).toBe(true);
    return { z: [...p.map((x) => plantZ(model, x)), ...a.map((x) => areaPlants(model, x).data[2])], chosen: [...p.map((x) => x.ground), ...a.map((x) => x.standsOn)] };
  };
  /** Another Space with a terrain and `levels`, each with a slab. */
  const otherSpace = (levels: Level[] = []) => () => {
    s().addSpace('Other', '2d3d');
    const m = structuredClone(s().model);
    m.terrains = { t: terrain(-500) };
    for (const l of levels) addSlab(m, `slab ${l.id}`, rect(-2000, -2000, 50_000, 14_000), { levelId: l.id }).levels[l.id] = l;
    useStore.setState({ model: m });
  };

  it('roof planting into another Space lands on the terrain from its ground storey', () => {
    expect(pasted(['roof', 'terrace'], 'copySelection', LEVEL_0_ID, otherSpace())).toEqual({ z: [-500, -500], chosen: [undefined, undefined] });
  });

  it('and on the slab of an upper storey there; a garden does the same', () => {
    expect(pasted(['roof', 'terrace'], 'copySelection', 'up', otherSpace([storey('up', 4000)])).z).toEqual([4000, 4000]);
    useStore.setState(INITIAL_STATE, true);
    expect(pasted(['garden', 'lawn'], 'copySelection', 'up', otherSpace([storey('up', 4000)])).z).toEqual([4000, 4000]);
  });

  it('what the user chose comes along', () => {
    expect(pasted(['seen', 'below'], 'copySelection', 'up', otherSpace([storey('up', 4000)]))).toEqual({ z: [-500, -500], chosen: ['drape', 'drape'] });
    useStore.setState(INITIAL_STATE, true);
    expect(pasted(['deck'], 'copySelection', LEVEL_0_ID, otherSpace())).toEqual({ z: [0], chosen: ['level'] });
  });

  it.each([LEVEL_0_ID, 'mid'])('into another project, on %s', (home) => {
    const project = () => {
      const m = emptyModel();
      m.terrains.t = terrain(-500);
      m.levels.mid = storey('mid', 900);
      load(m);
    };
    expect(pasted(['roof', 'terrace'], 'copySelection', home, project).z).toEqual([-500, -500]);
  });

  it('cut, its storey deleted, pasted on the ground storey: on the slab that came down too', () => {
    expect(pasted(['roof', 'terrace'], 'cutSelection', LEVEL_0_ID, () => s().deleteLevel(L1)).z).toEqual([0, 0]);
  });

  it('cut, its storey lowered and deleted, pasted on another upper storey: on its slab', () => {
    const z = pasted(['roof', 'terrace'], 'cutSelection', 'l2', () => {
      s().setLevelElevation(L1, 900);
      s().applyLevels([s().model.levels[LEVEL_0_ID], storey('l2', 6000)]);
      load(addSlab(structuredClone(s().model), 'top', rect(-2000, -2000, 14_000, 14_000), { levelId: 'l2' }));
    }).z;
    expect(z).toEqual([6000, 6000]);
  });
});

describe('what planting stands on, worked out on read', () => {
  it('a terrain that rises over a slab takes what stood on it; one just below it does not', () => {
    const m = site();
    m.terrains.t = terrain(4000);
    expect([plantZ(m, m.plants!.roof), plantZ(m, m.plants!.garden)]).toEqual([4000, 4000]);
    expect(areaPlants(m, m.plantingAreas!.terrace).data[2]).toBe(4000);
    m.terrains.t = terrain(2900);
    expect([plantZ(m, m.plants!.roof), areaPlants(m, m.plantingAreas!.terrace).data[2]]).toEqual([3000, 3000]);
  });

  it('is said of every record, also where no terrain lies', () => {
    const m = site();
    const said = () => [...Object.values(m.plants!), ...Object.values(m.plantingAreas!)].map((r) => [r.id, plantingStandsOn(m, r)]);
    expect(Object.fromEntries(said())).toEqual({ garden: 'terrain', roof: 'slab', seen: 'terrain', deck: 'storey', lawn: 'terrain', terrace: 'slab', below: 'terrain' });
    // A terrain under a corner of the lawn alone: that corner lies on it.
    m.terrains.t = terrain(-500, rect(29_000, -1000, 2000, 2000));
    expect(Object.fromEntries(said())).toMatchObject({ garden: 'storey', lawn: 'terrain', terrace: 'slab' });
    m.terrains = {};
    m.extrusions = {};
    expect(new Set(said().map(([, on]) => on))).toEqual(new Set(['storey']));
  });

  it('a kept reader is told from the one after a storey with a slab moved, and from no other edit of a storey', () => {
    const m = site();
    const before = groundReader(m);
    const renamed = { ...m, levels: { ...m.levels, [L1]: { ...m.levels[L1], name: 'Attic' } } };
    expect(groundReader(renamed).parts.every((p, i) => p === before.parts[i])).toBe(true);
    const lowered = { ...m, levels: { ...m.levels, [L1]: storey(L1, 900) } };
    expect(groundReader(lowered).parts.every((p, i) => p === before.parts[i])).toBe(false);
    // The ground of an area asked for twice is the same one.
    for (const a of Object.values(m.plantingAreas!)) expect(areaGround(a, areaGround(a, before))).toBe(areaGround(a, before));
  });

  it('a file of an earlier build, with the storey written into every roof plant, stands as it did', () => {
    const m = site();
    m.plants!.roof.ground = 'level';
    m.plantingAreas!.terrace.standsOn = 'level';
    load(deserializeModel(serializeModel(m)));
    expect(s().model.plants!.roof.ground).toBe('level');
    expect(stands()).toEqual(START);
  });
});

describe('Cut, Paste, Undo, Paste', () => {
  const cut = () => {
    load(emptyModel());
    s().setToolDefaults('plant', { vary: 'size' });
    const m = structuredClone(s().model);
    m.plants = { p1: plant({ rotation: 1, mark: 'T3' }) };
    load(m, { selection: { kind: 'plant', id: 'p1' } });
    s().cutSelection();
  };
  const as = { mark: 'T3', height: 10_000, rotation: 1, seed: 1 };
  const plants = () => Object.values(s().model.plants ?? {});

  it('puts the same plant back each time the paste before it was undone', () => {
    cut();
    for (let i = 0; i < 3; i++) {
      s().pasteClipboard();
      expect(plants()).toHaveLength(1);
      expect(plants()[0]).toMatchObject(as);
      s().undo();
      expect(plants()).toHaveLength(0);
    }
  });

  it('varies a paste beside the plant put back, and one beside the plant the undo of the cut brought back', () => {
    cut();
    s().pasteClipboard();
    s().pasteClipboard();
    expect(plants()[0]).toMatchObject(as);
    expect(plants()[1].seed).not.toBe(1);
    useStore.setState(INITIAL_STATE, true);
    cut();
    s().undo();
    s().pasteClipboard();
    expect(plants()[0]).toMatchObject(as);
    expect(plants()[1].seed).not.toBe(1);
  });
});

describe('Convert to Plants under a renovation filter', () => {
  it('leaves the objects the filter hides and counts them', () => {
    load(emptyModel());
    const ids = [0, 1].map((i) => s().placeCatalogObject('landscape-shrub-1m', [i * 5000, 0])!);
    const m = structuredClone(s().model);
    m.groups[ids[0]].renovation = 'demolition';
    const filter = Object.values(m.renovationFilters).find((f) => f.perStatus.demolition === 'hide' && f.perStatus.existing !== 'hide')!;
    load(m, { activeRenovationFilterId: filter.id });
    s().clearSelection();
    s().convertToPlants();
    expect(Object.keys(s().model.groups)).toEqual([ids[0]]);
    expect(Object.keys(s().model.plants ?? {})).toHaveLength(1);
    expect(s().notice).toContain('1 object');
    // Without the filter it is taken as well.
    useStore.setState({ activeRenovationFilterId: null });
    s().clearSelection();
    s().convertToPlants();
    expect(Object.keys(s().model.groups)).toEqual([]);
  });
});

describe('areas over one another', () => {
  const over = (m: SceneModel, ...areas: PlantingArea[]): Record<string, string[]> =>
    Object.fromEntries(stackAreas(areas, (a) => plantLevelZ(m, a.levelId), groundReader(m)).map((x) => [x.area.id, x.above.map((a) => a.id)]));
  const lawn = area({ id: 'lawn', kind: 'lawn', ground: 'grass' });
  const bed = (a: Partial<PlantingArea> = {}) => area({ id: 'bed', boundary: rect(2000, 2000, 3000, 3000), ...a });

  it('the smaller is cut out of the larger on the same terrain, from any storey', () => {
    const m = site();
    expect(over(m, bed(), lawn)).toEqual({ lawn: ['bed'], bed: [] });
    expect(over(m, bed({ levelId: L1, standsOn: 'drape' }), lawn)).toEqual({ lawn: ['bed'], bed: [] });
    expect(over(m, bed({ boundary: rect(60_000, 0, 10, 10) }), lawn)).toEqual({ lawn: [], bed: [] });
    expect(over(m, bed({ ground: 'none' }), lawn)).toEqual({ lawn: [], bed: [] });
  });

  it('a bed on a floor leaves the lawn below it whole', () => {
    const m = site();
    for (const standsOn of [undefined, 'level'] as const) expect(over(m, bed({ levelId: L1, standsOn }), lawn)).toEqual({ lawn: [], bed: [] });
    expect(over(m, bed({ standsOn: 'level' }), lawn)).toEqual({ lawn: [], bed: [] });
  });

  it('a strip across a lawn is cut out of it where the shared part is flush, whatever lies past the lawn', () => {
    const m = emptyModel();
    m.terrains = { t: terrain(0, rect(-500, -500, 11_000, 11_000)), low: terrain(-1000, rect(10_500, -5000, 10_000, 20_000), 'low') };
    const strip = bed({ boundary: rect(-2000, 4000, 14_000, 1000), standsOn: 'level' });
    expect(over(m, strip, lawn)).toEqual({ lawn: ['bed'], bed: [] });
    // Not where the terrain below the shared part falls away, though its corners are flush.
    m.terrains = { t: terrain(0), pit: { ...terrain(300, rect(4000, 4200, 2000, 600), 'pit'), ground: 'finished' } };
    expect(over(m, strip, lawn)).toEqual({ lawn: [], bed: [] });
  });

  it('two strips of different storeys cross on a small terrain, every corner of both off it', () => {
    const m = site();
    m.terrains.t = terrain(-500, rect(3000, 3000, 4000, 4000));
    const a = area({ id: 'a', boundary: rect(0, 4500, 10_000, 1000), standsOn: 'drape' });
    const b = area({ id: 'b', boundary: rect(4500, 0, 800, 10_000), levelId: L1, standsOn: 'drape' });
    expect(over(m, a, b)).toEqual({ a: ['b'], b: [] });
    // Both on their storeys where they cross: no shared ground.
    m.terrains.t = terrain(-500, rect(0, 4500, 1000, 1000));
    expect(over(m, a, b)).toEqual({ a: [], b: [] });
  });

  it('two on one floor are cut, two on different floors are not', () => {
    const m = site();
    const roof = { ...lawn, levelId: L1, standsOn: 'level' as const };
    expect(over(m, bed({ levelId: L1, standsOn: 'level' }), roof)).toEqual({ lawn: ['bed'], bed: [] });
    expect(over(m, bed({ standsOn: 'level' }), roof)).toEqual({ lawn: [], bed: [] });
    m.terrains = {};
    expect(over(m, bed({ levelId: L1 }), lawn)).toEqual({ lawn: [], bed: [] });
    expect(over(m, bed({ standsOn: 'level' }), lawn)).toEqual({ lawn: ['bed'], bed: [] });
  });

  it('a floor flush with the terrain is the same surface', () => {
    const m = site();
    m.terrains.t = terrain(0);
    expect(over(m, bed({ standsOn: 'level' }), lawn)).toEqual({ lawn: ['bed'], bed: [] });
  });

  it('the ground of an area on its storey reads nothing, that of one on a slab the slab', () => {
    const ground = groundReader(site());
    expect(areaGround(bed(), ground)(0, 0)).toBe(-500);
    expect(areaGround(bed({ standsOn: 'level' }), ground)(0, 0)).toBeNull();
    expect(areaGround(bed({ levelId: L1 }), ground)(0, 0)).toBe(3000);
    expect(areaGround(bed({ levelId: L1 }), ground)(20_000, 0)).toBeNull();
    expect(areaGround(bed({ levelId: L1, standsOn: 'drape' }), ground)(0, 0)).toBe(-500);
  });
});

describe('plants in a section', () => {
  it('stand at their storey or on the terrain, as in the model', () => {
    const m = site();
    const foot = (id: string) =>
      Math.min(...gatherSectionJobs(m, {}).filter((j) => j.solidId.startsWith(`${id}#`)).flatMap((j) => j.meshes.flatMap((x) => [...x.positions].filter((_, i) => i % 3 === 2))));
    expect(['garden', 'roof', 'seen'].map(foot)).toEqual([-500, 3000, -500]);
  });
});
