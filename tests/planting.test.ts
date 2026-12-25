/** Plants and planting areas (v124): the records, the species list, the ground, the simple body and the scatter. */
import { describe, expect, it } from 'vitest';
import {
  PLANT_SPECIES,
  SCATTER_LIMIT,
  SCATTER_STRIDE,
  SCHEMA_VERSION,
  areaPlants,
  deserializeModel,
  emptyModel,
  groundReader,
  plantBodyParts,
  plantBounds,
  plantSymbol,
  plantSpecies,
  plantZ,
  scatterPlants,
  searchSpecies,
  serializeModel,
  speciesFallbacks,
  terrainSampler,
  sampleTerrainElevation,
  type Plant,
  type PlantingArea,
  type SceneModel,
  type Terrain,
} from '@core/index';
import { meshIsClosed } from '@core/terrain/solid';
import type { Vec2 } from '@core/geometry/vec2';

const plant = (p: Partial<Plant> = {}): Plant => ({ id: 'p1', speciesId: 'acer-nigrum', form: 'tree', position: [1000, 2000], height: 10_000, spread: 6000, seed: 1, ...p });
const rect = (x: number, y: number, w: number, d: number): Vec2[] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
const area = (a: Partial<PlantingArea> = {}): PlantingArea => ({
  id: 'a1', name: 'Bed', kind: 'plants', boundary: rect(0, 0, 60_000, 40_000), seed: 5, density: 0.5,
  mix: [{ speciesId: 'panicum-virgatum', weight: 1 }, { speciesId: 'echinacea-purpurea', weight: 1 }], ...a,
});
/** A sloping terrain: z rises 100 mm per metre along x. */
const slope = (id: string, x0: number, x1: number, dz = 0, extra: Partial<Terrain> = {}): Terrain => ({
  id, name: id, points: {}, contours: {}, regions: {},
  boundary: [[x0, 0, x0 * 0.1 + dz], [x1, 0, x1 * 0.1 + dz], [x1, 20_000, x1 * 0.1 + dz], [x0, 20_000, x0 * 0.1 + dz]],
  ...extra,
});
const rowsOf = (d: Float32Array): string[] => Array.from({ length: d.length / SCATTER_STRIDE }, (_, i) => Array.from(d.subarray(i * SCATTER_STRIDE, (i + 1) * SCATTER_STRIDE)).join(','));

describe('species list', () => {
  it('holds unique ids with ordered ranges, and every fallback names a species', () => {
    const ids = PLANT_SPECIES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of PLANT_SPECIES) {
      for (const r of [s.height, s.spread]) {
        expect(r[0], s.id).toBeGreaterThan(0);
        expect(r[0], s.id).toBeLessThanOrEqual(r[1]);
        expect(r[1], s.id).toBeLessThanOrEqual(r[2]);
      }
      expect(s.crownColor).toMatch(/^#[0-9a-f]{6}$/);
      for (const f of s.fallback) expect(plantSpecies(f), `${s.id} -> ${f}`).toBeDefined();
    }
  });

  it('finds a species by botanical and common words, and stand-ins nearest first', () => {
    expect(searchSpecies('maple sugar').map((s) => s.id)).toEqual(['acer-saccharum']);
    expect(searchSpecies('QUERCUS').length).toBeGreaterThan(4);
    expect(searchSpecies('')).toHaveLength(PLANT_SPECIES.length);
    expect(speciesFallbacks('acer-nigrum')).toEqual(['acer-nigrum', 'acer-saccharum', 'generic-tree']);
    expect(speciesFallbacks('unknown')).toEqual(['unknown']);
  });
});

describe('records on load', () => {
  const load = (m: object): SceneModel => deserializeModel(JSON.stringify({ ...emptyModel(), ...m }))!;

  it('a valid plant and area pass a save and load unchanged', () => {
    const m = { ...emptyModel(), plants: { p1: plant({ mark: 'T1', lean: { angle: 0.1, direction: 2 }, renovation: 'proposed' }) }, plantingAreas: { a1: area({ holes: [rect(10, 10, 100, 100).reverse()] }) } };
    const back = deserializeModel(serializeModel(m))!;
    expect(back.plants).toEqual(m.plants);
    expect(back.plantingAreas).toEqual(m.plantingAreas);
    expect(back.version).toBe(SCHEMA_VERSION);
  });

  it('drops what cannot stand and repairs the rest', () => {
    const m = load({
      plants: {
        nowhere: plant({ position: [Number.NaN, 0] }),
        flat: plant({ height: 0 }),
        ok: { ...plant(), id: 'other', levelId: 'gone', form: 'bush', tint: 'red', seed: 'x' },
      },
      plantingAreas: {
        line: area({ boundary: [[0, 0], [10, 0]] }),
        ok: { ...area({ boundary: rect(0, 0, 1000, 1000).reverse(), holes: [rect(0, 0, 100, 100)], mix: [{ speciesId: '', weight: 1 }] }), kind: 'forest', name: '' },
      },
    });
    expect(Object.keys(m.plants!)).toEqual(['ok']);
    expect(m.plants!.ok).toMatchObject({ id: 'ok', form: 'tree', speciesId: 'acer-nigrum' });
    expect(m.plants!.ok.levelId).toBeUndefined();
    expect(m.plants!.ok.tint).toBeUndefined();
    expect(Number.isInteger(m.plants!.ok.seed)).toBe(true);
    expect(Object.keys(m.plantingAreas!)).toEqual(['ok']);
    const a = m.plantingAreas!.ok;
    expect(a).toMatchObject({ kind: 'plants', name: 'Planting 1', boundary: rect(0, 0, 1000, 1000) });
    expect(a.holes![0]).toEqual(rect(0, 0, 100, 100).reverse());
    expect(a.mix).toBeUndefined();
  });

  it('a file of an older version has none', () => {
    const { plants: _p, plantingAreas: _a, ...old } = emptyModel();
    const m = deserializeModel(JSON.stringify({ ...old, version: 120 }))!;
    expect(m.plants).toEqual({});
    expect(m.plantingAreas).toEqual({});
  });
});

describe('ground', () => {
  it('the sampler agrees with the one-off query', () => {
    const t = slope('t', 0, 30_000);
    const at = terrainSampler(t);
    for (const p of [[10, 10], [15_000, 9000], [29_000, 19_000], [31_000, 0]] as Vec2[]) {
      const one = sampleTerrainElevation(t, p);
      if (one === null) expect(at(p[0], p[1])).toBeNull();
      else expect(at(p[0], p[1])).toBeCloseTo(one, 2);
    }
    expect(terrainSampler(t)).toBe(at);
  });

  it('takes finished ground, then the highest, then the storey', () => {
    const m = emptyModel();
    m.levels['l1'] = { id: 'l1', name: 'L1', elevation: 3000 };
    m.terrains = { low: slope('low', 0, 20_000), high: slope('high', 10_000, 20_000, 500), done: slope('done', 15_000, 20_000, -300, { ground: 'finished' }) };
    const at = (position: Vec2, levelId?: string) => plantZ(m, plant({ position, levelId }));
    expect(at([5000, 5000])).toBeCloseTo(500, 1);
    expect(at([12_000, 5000])).toBeCloseTo(1700, 1);
    expect(at([16_000, 5000])).toBeCloseTo(1300, 1);
    expect(at([-5000, 5000], 'l1')).toBe(3000);
    expect(plantZ(m, plant({ position: [5000, 5000], baseOffset: 50 }))).toBeCloseTo(550, 1);
    expect(plantZ(m, plant({ position: [5000, 5000], ground: 'level', levelId: 'l1', baseOffset: 50 }))).toBe(3050);
  });
});

describe('body, symbol and bounds', () => {
  it('a tree is a trunk and a crown of its own height and spread, both closed', () => {
    const parts = plantBodyParts(plant(), 100);
    expect(parts.map((p) => p.part)).toEqual(['trunk', 'crown']);
    for (const { mesh } of parts) expect(meshIsClosed(mesh)).toBe(true);
    const zs = (m: Float32Array) => Array.from(m).filter((_, i) => i % 3 === 2);
    expect(Math.min(...zs(parts[0].mesh.positions))).toBe(100);
    expect(Math.max(...zs(parts[1].mesh.positions))).toBe(10_100);
    const xs = Array.from(parts[1].mesh.positions).filter((_, i) => i % 3 === 0);
    expect(Math.max(...xs)).toBeLessThanOrEqual(4000);
    expect(Math.max(...xs)).toBeGreaterThan(3700);
  });

  it('a shrub has no trunk; a leaning tree stays inside its bounds', () => {
    expect(plantBodyParts(plant({ form: 'shrub' }), 0).map((p) => p.part)).toEqual(['crown']);
    const p = plant({ lean: { angle: 0.3, direction: 1 } });
    const { min, max } = plantBounds(p, 0);
    for (const { mesh } of plantBodyParts(p, 0))
      for (let i = 0; i < mesh.positions.length; i++) {
        expect(mesh.positions[i]).toBeGreaterThanOrEqual(min[i % 3] - 0.01);
        expect(mesh.positions[i]).toBeLessThanOrEqual(max[i % 3] + 0.01);
      }
  });

  it('keeps the body and the symbol of an unchanged record', () => {
    const p = plant();
    expect(plantBodyParts(p, 5)).toBe(plantBodyParts(p, 5));
    expect(plantSymbol(p)).toBe(plantSymbol(p));
  });

  it('the symbol says retain, remove or proposed, centred on the trunk', () => {
    const keep = plantSymbol(plant());
    const gone = plantSymbol(plant({ renovation: 'demolition' }));
    const next = plantSymbol(plant({ renovation: 'proposed' }));
    expect(keep.fills).toHaveLength(1);
    expect(gone.fills).toHaveLength(0);
    expect(gone.strokes.some((s) => s.dashed)).toBe(true);
    // One closed scalloped crown and the solid trunk.
    expect(next.fills).toHaveLength(2);
    expect(next.strokes[0].points.length).toBeGreaterThan(70);
    for (const s of [keep, gone, next]) {
      const xs = s.strokes.flatMap((k) => k.points.map((q) => q[0]));
      expect(Math.max(...xs)).toBeCloseTo(4000, -2);
      expect(Math.min(...xs)).toBeCloseTo(-2000, -2);
    }
  });
});

describe('scatter', () => {
  const flat = () => 0;

  it('gives the same plants every time, at the asked density, inside the outline and outside its holes', () => {
    const a = area({ holes: [rect(20_000, 10_000, 10_000, 10_000).reverse()] });
    const one = scatterPlants(a, flat);
    expect(scatterPlants(a, flat).data).toEqual(one.data);
    expect(one.count).toBeGreaterThan(1150 * 0.93);
    expect(one.count).toBeLessThan(1150 * 1.07);
    expect(one.perSpecies.reduce((x, y) => x + y)).toBe(one.count);
    for (let i = 0; i < one.count; i++) {
      const [x, y] = one.data.subarray(i * SCATTER_STRIDE);
      expect(x >= 0 && x <= 60_000 && y >= 0 && y <= 40_000).toBe(true);
      expect(x > 20_000 && x < 30_000 && y > 10_000 && y < 20_000).toBe(false);
    }
  });

  it('a lower density drops plants and leaves the others in place', () => {
    const full = new Set(rowsOf(scatterPlants(area({ density: 0.5 }), flat).data));
    const half = rowsOf(scatterPlants(area({ density: 0.25 }), flat).data);
    expect(half.length).toBeLessThan(full.size * 0.6);
    for (const r of half) expect(full.has(r)).toBe(true);
  });

  it('moving one corner leaves the plants away from it', () => {
    const a = area({ edgeSoftness: 1000 });
    const b = { ...a, boundary: a.boundary.map((p, i): Vec2 => (i === 2 ? [66_000, 44_000] : p)) };
    const far = (rows: string[]) => rows.filter((r) => { const [x, y] = r.split(',').map(Number); return x < 55_000 && y < 35_000; });
    const was = far(rowsOf(scatterPlants(a, flat).data));
    expect(was.length).toBeGreaterThan(500);
    expect(far(rowsOf(scatterPlants(b, flat).data))).toEqual(was);
  });

  it('two areas with one seed join without a seam', () => {
    const whole = new Set(rowsOf(scatterPlants(area(), flat).data));
    const left = rowsOf(scatterPlants(area({ boundary: rect(0, 0, 25_000, 40_000) }), flat).data);
    const right = rowsOf(scatterPlants(area({ boundary: rect(25_000, 0, 35_000, 40_000) }), flat).data);
    expect(left.length + right.length).toBe(whole.size);
    for (const r of [...left, ...right]) expect(whole.has(r)).toBe(true);
  });

  it('weights, heights and drifts follow the mix', () => {
    const a = area({ density: 2, mix: [{ speciesId: 'panicum-virgatum', weight: 3, height: [500, 700] }, { speciesId: 'echinacea-purpurea', weight: 1, clump: 1 }] });
    const r = scatterPlants(a, flat);
    expect(r.species).toEqual(['panicum-virgatum', 'echinacea-purpurea']);
    expect(r.perSpecies[0]).toBeGreaterThan(r.perSpecies[1] * 2);
    expect(r.perSpecies[1]).toBeGreaterThan(50);
    for (let i = 0; i < r.count; i++) {
      const o = i * SCATTER_STRIDE;
      if (r.data[o + 7] === 0) {
        expect(r.data[o + 3]).toBeGreaterThanOrEqual(500);
        expect(r.data[o + 3]).toBeLessThanOrEqual(700);
      }
      expect(r.data[o + 5]).toBeGreaterThanOrEqual(0);
      expect(r.data[o + 5]).toBeLessThan(1);
    }
  });

  it('thins a recipe over the limit evenly, and places 200,000 plants in seconds', { retry: 3 }, () => {
    const t = performance.now();
    const r = scatterPlants(area({ boundary: rect(0, 0, 200_000, 200_000), density: 20, edgeSoftness: 500 }), flat);
    const ms = performance.now() - t;
    expect(r.limited).toBe(true);
    expect(r.count).toBeGreaterThan(SCATTER_LIMIT * 0.97);
    expect(r.count).toBeLessThanOrEqual(SCATTER_LIMIT);
    let top = 0;
    for (let i = 0; i < r.count; i++) if (r.data[i * SCATTER_STRIDE + 1] > 180_000) top++;
    expect(top / r.count).toBeGreaterThan(0.07);
    expect(ms).toBeLessThan(5000);
  });

  it('stands on the terrain and follows a terrain edit', () => {
    const m = emptyModel();
    m.terrains = { t: slope('t', 0, 60_000) };
    const a = area({ boundary: rect(0, 0, 60_000, 20_000) });
    const one = areaPlants(m, a);
    expect(areaPlants(m, a)).toBe(one);
    for (let i = 0; i < one.count; i++) expect(one.data[i * SCATTER_STRIDE + 2]).toBeCloseTo(one.data[i * SCATTER_STRIDE] * 0.1, 0);
    const moved = { ...m, terrains: { t: slope('t', 0, 60_000, 1000) } };
    expect(areaPlants(moved, a).data[2]).toBeCloseTo(one.data[2] + 1000, 0);
    expect(groundReader(moved).parts).not.toEqual(groundReader(m).parts);
  });
});
