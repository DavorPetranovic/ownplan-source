/**
 * Which slab is a floor for planting (v124): none where the terrain covers it,
 * and none one can walk under. The ground skin where outlines cross, and the
 * time it takes with thousands of slabs on one storey.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import Module from 'manifold-3d';
import {
  LEVEL_0_ID,
  SKIN_LIFT,
  areaGround,
  areaPlants,
  createGroup,
  createSolidOp,
  emptyModel,
  groundReader,
  keptReader,
  plantZ,
  plantingSkin,
  plantingStandsOn,
  setBooleanEngine,
  type Plant,
  type PlantingArea,
  type SceneModel,
  type Terrain,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import '@state/slices/objectCatalog'; // registers the catalog types
import { addSlab } from './helpers/slab';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const L1 = 'l1';
const rect = (x: number, y: number, w: number, d: number): Vec2[] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
const plant = (x: number, y: number, p: Partial<Plant> = {}): Plant => ({ id: 'p1', speciesId: 'acer-nigrum', form: 'tree', position: [x, y], height: 5000, spread: 3000, seed: 1, ...p });
const area = (boundary: Vec2[], a: Partial<PlantingArea> = {}): PlantingArea => ({
  id: 'a1', name: 'Bed', kind: 'plants', boundary, seed: 5, density: 2, ground: 'bed', mix: [{ speciesId: 'panicum-virgatum', weight: 1 }], ...a,
});
/** Ground over `ring`, at the height `z(x)`. */
const terrain = (ring: Vec2[], z: (x: number) => number, patch: Partial<Terrain> = {}): Terrain => ({
  id: 't', name: 'Site', points: {}, contours: {}, regions: {}, boundary: ring.map(([x, y]): [number, number, number] => [x, y, z(x)]), ...patch,
});
const at = (m: SceneModel, x: number, y: number, levelId?: string): number => plantZ(m, plant(x, y, { levelId }));
const on = (m: SceneModel, x: number, y: number) => plantingStandsOn(m, plant(x, y));

/** The square metres of a skin per height, and in all. */
const skinOf = (m: SceneModel, a: PlantingArea): { all: number; at: Record<string, number> } => {
  const { positions: p, indices } = plantingSkin(m, a)!;
  const out: Record<string, number> = {};
  let all = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [q, r, t] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const m2 = ((p[r] - p[q]) * (p[t + 1] - p[q + 1]) - (p[t] - p[q]) * (p[r + 1] - p[q + 1])) / 2e6;
    const z = Math.round((p[q + 2] + p[r + 2] + p[t + 2]) / 3 - SKIN_LIFT);
    out[z] = (out[z] ?? 0) + m2;
    all += m2;
  }
  return { all, at: out };
};

describe('a slab the terrain covers is no floor', () => {
  /** Water at -3900 from x = 0 to 40 m, whose outline runs on under banks that rise to -2000 from x = 20 m. */
  const river = (): SceneModel => {
    const m = addSlab(emptyModel(), 'water', rect(0, 0, 40_000, 20_000), { baseOffset: -4900, height: 1000 });
    m.terrains.t = terrain([[0, 0], [20_000, 0], [40_000, 0], [40_000, 20_000], [20_000, 20_000], [0, 20_000]], (x) => (x < 20_000 ? -5000 : x < 40_000 ? -4000 : -2000));
    return m;
  };

  it('a tree on the bank stands on the terrain, one over open water on the water', () => {
    const m = river();
    expect([10_000, 30_000, 38_000].map((x) => [Math.round(at(m, x, 5000)), on(m, x, 5000)])).toEqual([[-3900, 'slab'], [-3000, 'terrain'], [-2200, 'terrain']]);
    // With no storey to fall back on: a tree the user put on the storey still stands there.
    expect(plantZ(m, plant(30_000, 5000, { ground: 'level' }))).toBe(0);
  });

  it.each([[50, 0, 'slab'], [51, 51, 'terrain'], [-300, 0, 'slab']] as const)('terrain %i mm over the slab: at %i, on the %s', (over, z, what) => {
    const m = addSlab(emptyModel(), 'floor', rect(0, 0, 10_000, 10_000));
    m.terrains.t = terrain(rect(-5000, -5000, 20_000, 20_000), () => over);
    const bed = area(rect(1000, 1000, 4000, 4000));
    expect([at(m, 2000, 2000), on(m, 2000, 2000)]).toEqual([z, what]);
    expect([areaPlants(m, bed).data[2], plantingStandsOn(m, bed)]).toEqual([z, what]);
    expect(Object.keys(skinOf(m, bed).at)).toEqual([`${z}`]);
  });

  it('finished ground that lies lower uncovers the slab', () => {
    const m = addSlab(emptyModel(), 'floor', rect(0, 0, 10_000, 10_000));
    m.terrains.t = terrain(rect(-5000, -5000, 20_000, 20_000), () => 800);
    expect(at(m, 2000, 2000)).toBe(800);
    m.terrains.dug = terrain(rect(0, 0, 5000, 5000), () => -250, { id: 'dug', ground: 'finished' });
    expect([at(m, 2000, 2000), at(m, 8000, 8000)]).toEqual([0, 800]);
    const bed = area(rect(1000, 1000, 7000, 4000));
    expect(plantingStandsOn(m, bed)).toBe('slab');
    const { all, at: share } = skinOf(m, bed);
    expect([all, share[0], share[800]].map((v) => +v.toFixed(3))).toEqual([28, 16, 12]);
  });

  it('an area is judged by what of it the slab carries, and its covered part lies on the terrain', () => {
    const m = river();
    // The terrain passes the water plus 50 mm at x = 21.5 m: a bed from 10 to 22 m is mostly on water, one from 20 to 32 m is on the bank.
    const [wet, dry] = [area(rect(10_000, 5000, 12_000, 4000)), area(rect(20_000, 5000, 12_000, 4000), { id: 'a2' })];
    expect([plantingStandsOn(m, wet), plantingStandsOn(m, dry)]).toEqual(['slab', 'terrain']);
    const ground = areaGround(wet, groundReader(m));
    expect([ground(12_000, 6000), ground(21_900, 6000)].map((z) => Math.round(z!))).toEqual([-3900, -3810]);
    const { data, count } = areaPlants(m, wet);
    for (let i = 0; i < count; i++) {
      const [x, , z] = data.slice(i * 8, i * 8 + 3);
      expect(z).toBeCloseTo(x > 21_500 ? -4000 + (x - 20_000) / 10 : -3900, 0);
    }
    const skin = skinOf(m, wet);
    expect(skin.all).toBeCloseTo(48, 3);
    expect(skin.at[-3900]).toBeCloseTo(46, 3);
    expect(skinOf(m, dry).all).toBeCloseTo(48, 3);
  });

  it('the terrain raised over a slab moves what stands on it; one far below moves nothing and reads nothing again', () => {
    const m = addSlab(emptyModel(), 'roof', rect(0, 0, 10_000, 10_000), { levelId: L1 });
    m.levels[L1] = { id: L1, name: 'First', elevation: 3000 };
    const bed = area(rect(1000, 1000, 4000, 4000), { levelId: L1 });
    const over = (z: number): SceneModel => ({ ...m, terrains: { t: terrain(rect(-5000, -5000, 20_000, 20_000), () => z) } });
    const before = areaPlants(over(-500), bed);
    expect(areaPlants(over(-900), bed)).toBe(before);
    expect([before.data[2], areaPlants(over(3400), bed).data[2], at(over(3400), 2000, 2000, L1)]).toEqual([3000, 3400, 3400]);
  });
});

describe('a slab one can walk under is no floor', () => {
  /** A one storey house: a floor, and a flat roof with eaves drawn on the same storey. */
  const house = (): SceneModel => {
    const m = addSlab(emptyModel(), 'floor', rect(0, 0, 10_000, 8000));
    addSlab(m, 'roof', rect(-600, -600, 11_200, 9200), { baseOffset: 2700, height: 250 });
    m.terrains.t = terrain(rect(-20_000, -20_000, 50_000, 50_000), () => -200);
    return m;
  };

  it('a plant in the room stands on its floor, a shrub and a bed under the eaves on the ground', () => {
    const m = house();
    expect([at(m, 5000, 4000), at(m, -300, 4000)]).toEqual([0, -200]);
    const bed = area(rect(-600, 0, 600, 8000));
    expect(plantingStandsOn(m, bed)).toBe('terrain');
    expect(Object.keys(skinOf(m, bed).at)).toEqual(['-200']);
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().placeCatalogObject('landscape-shrub-1m', [5000, 4000]);
    s().clearSelection();
    s().convertToPlants();
    const [made] = Object.values(s().model.plants!);
    expect([plantZ(s().model, made), made.ground]).toEqual([0, undefined]);
  });

  it.each([[1999, 2249], [2000, 0]])('an underside %i above the storey: the plant stands at %i', (baseOffset, z) => {
    const m = addSlab(emptyModel(), 'floor', rect(0, 0, 10_000, 8000));
    addSlab(m, 'deck', rect(0, 0, 4000, 4000), { baseOffset, height: 250 });
    expect([at(m, 1000, 1000), at(m, 6000, 6000)]).toEqual([z, 0]);
    addSlab(m, 'deck', rect(0, 0, 4000, 4000), { baseOffset, height: 250, taperAngle: 0.01 });
    expect([at(m, 1000, 1000), at(m, 6000, 6000)]).toEqual([z, 0]);
  });

  it('it is judged from its own storey, or that of its group; a roof garden on a storey of its own stays', () => {
    const m = house();
    m.levels[L1] = { id: L1, name: 'Roof', elevation: 2950 };
    m.extrusions.roof = { ...m.extrusions.roof, levelId: L1, baseOffset: -250 };
    expect([at(m, 5000, 4000), at(m, 5000, 4000, L1)]).toEqual([0, 2950]);
    const gid = createGroup(m, ['roof'], 'Roof');
    m.groups[gid].levelId = LEVEL_0_ID;
    expect([at(m, 5000, 4000), at(m, 5000, 4000, L1)]).toEqual([0, -200]);
  });

  it('a body cut so that one can walk under a part of it carries on the rest alone', async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
    const m = addSlab(emptyModel(), 'block', rect(0, 0, 10_000, 8000), { baseOffset: 0, height: 3000 });
    addSlab(m, 'porch', rect(5000, -1000, 6000, 10_000), { baseOffset: -1000, height: 3500 });
    createSolidOp(m, 'subtract', 'block', ['porch']);
    expect([at(m, 2000, 4000), at(m, 8000, 4000)]).toEqual([3000, 0]);
  });
});

describe('the ground skin where outlines cross', () => {
  const bed = area(rect(0, 0, 4000, 4000));
  const check = (m: SceneModel, want: Record<string, number>) => {
    const { all, at: share } = skinOf(m, bed);
    expect(all).toBeCloseTo(16, 3);
    expect(Object.fromEntries(Object.entries(share).map(([z, v]) => [z, +v.toFixed(3)]))).toEqual(want);
  };
  const terrace = (holes: Vec2[][] = []) => addSlab(emptyModel(), 'terrace', rect(-1000, -1000, 8000, 8000), {}, holes);

  it('a step that passes the edge of the bed', () => {
    check(addSlab(terrace(), 'step', rect(1000, -500, 1500, 3000), { baseOffset: 0, height: 150 }), { 0: 12.25, 150: 3.75 });
  });

  it('two steps that cross each other', () => {
    const m = addSlab(terrace(), 'step', rect(1000, -500, 1500, 3000), { baseOffset: 0, height: 150 });
    addSlab(m, 'second', rect(-500, 1000, 5000, 1000), { baseOffset: 0, height: 300 });
    check(m, { 0: 9.75, 150: 2.25, 300: 4 });
  });

  it('a hole in the terrace that a step crosses, open to the storey', () => {
    const m = addSlab(terrace([rect(500, 500, 2000, 1000)]), 'step', rect(1000, 200, 500, 3000), { baseOffset: 0, height: 150 });
    m.levels[LEVEL_0_ID].elevation = 400;
    check(m, { 400: 14.5, 550: 1.5 });
    m.extrusions.terrace = { ...m.extrusions.terrace, baseOffset: -300 };
    check(m, { 300: 13, 400: 1.5, 550: 1.5 });
  });

  it('terrains that cross each other and the edge of the bed', () => {
    const m = emptyModel();
    m.terrains.t = terrain(rect(-1000, 1000, 3000, 2000), () => -500);
    m.terrains.dug = terrain(rect(1000, -1000, 2000, 3000), () => -900, { id: 'dug', ground: 'finished' });
    check(m, { '-500': 3, '-900': 4, 0: 9 });
  });
});

describe('6000 slabs on one storey', () => {
  const garden = () => {
    const m = emptyModel();
    for (let i = 0; i < 6000; i++) addSlab(m, `s${i}`, rect((i % 80) * 3000, Math.floor(i / 80) * 3000, 2900, 2900), { baseOffset: i % 50 });
    m.plants = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`p${i}`, plant((i % 40) * 1500 + 700, Math.floor(i / 40) * 1200 + 700, { id: `p${i}` })]));
    m.plantingAreas = { a1: area(rect(0, 0, 8000, 8000)) };
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
  };
  it('an edit of what is not under planting reads the same ground and builds nothing again; a rename takes no time', () => {
    garden();
    const read = () => {
      const { model } = s();
      const start = performance.now();
      const ground = groundReader(model);
      for (const p of Object.values(model.plants!)) plantZ(model, p, ground);
      const scatter = areaPlants(model, model.plantingAreas!.a1, ground);
      return { ms: performance.now() - start, parts: ground.parts, scatter };
    };
    const first = read();
    expect(first.parts.length).toBeGreaterThan(60);
    const quickest = (edit: (i: number) => void): number => {
      let best = Infinity;
      for (let i = 0; i < 12; i++) {
        edit(i);
        const next = read();
        expect(next.parts.length === first.parts.length && next.parts.every((p, k) => p === first.parts[k])).toBe(true);
        expect(next.scatter).toBe(first.scatter);
        best = Math.min(best, next.ms);
      }
      return best;
    };
    expect(quickest((i) => s().renameLevel(LEVEL_0_ID, `Ground ${i}`))).toBeLessThan(5);
    // About a sixth of the first read; measured against it, so a busy PC does not fail it.
    expect(quickest((i) => s().setExtrusionHeight('s5999', 300 + i))).toBeLessThan(Math.max(25, first.ms / 2));
    s().setExtrusionHeight('s0', 999);
    const after = read();
    expect(after.scatter).not.toBe(first.scatter);
    expect(after.parts.some((p, k) => p !== first.parts[k])).toBe(true);
  }, 60_000);

  it('a kept reader answers from the newest slabs, also for a plant that moves over one that changed before', () => {
    const m = addSlab(addSlab(emptyModel(), 'near', rect(0, 0, 4000, 4000)), 'far', rect(50_000, 0, 4000, 4000));
    m.plants = { p1: plant(1000, 1000) };
    const kept = groundReader(m);
    const raised = { ...m, extrusions: { ...m.extrusions, far: { ...m.extrusions.far, height: 700 } } };
    expect(keptReader(kept, groundReader(raised))).toBe(kept);
    expect(plantZ(raised, plant(51_000, 1000), kept)).toBe(500);
    const under = { ...m, extrusions: { ...m.extrusions, near: { ...m.extrusions.near, height: 700 } } };
    expect(keptReader(kept, groundReader(under))).not.toBe(kept);
  });
});
