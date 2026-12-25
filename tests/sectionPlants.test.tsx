// @vitest-environment jsdom
/**
 * Plants and planting areas in sections and elevations: one light outline per
 * plant with its own height, spread and trunk, hidden by what stands before
 * it and hiding no part of the building; a planting area as a low line where
 * it is cut. The plan symbol's crown fill can be turned off.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  PLANT_SPECIES,
  buildSectionScene,
  createPolygonProfile,
  emptyModel,
  crownBase,
  plantElevation,
  plantShape,
  plantSymbol,
  plantTrunk,
  shownSectionPlants,
  type Plant,
  type PlantingArea,
  type SceneModel,
  type SectionLine,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { PLANT_LINE, PLANT_LINE_WEIGHT, plantingAreaHeight } from '../src/core/view/sectionPlants';
import { viewDrawingPrims } from '../src/core/export/dxfPrims';
import { normalizePlants } from '../src/core/planting/normalize';
import { useStore } from '../src/state/store';
import { plantPanel } from '../src/ui/panels/kinds/PlantPanel';
import { PlantFields } from '../src/ui/panels/MultiKindFields';

afterEach(cleanup);

const plant = (extra: Partial<Plant> = {}): Plant => ({
  id: 'p1',
  speciesId: 'generic-tree',
  form: 'tree',
  position: [5000, 4000],
  height: 6000,
  spread: 4000,
  seed: 7,
  ...extra,
});

type Box = { x0: number; x1: number; y0: number; y1: number };
const boxOf = (pts: readonly Vec2[]): Box => ({
  x0: Math.min(...pts.map((p) => p[0])),
  x1: Math.max(...pts.map((p) => p[0])),
  y0: Math.min(...pts.map((p) => p[1])),
  y1: Math.max(...pts.map((p) => p[1])),
});

describe('the side view of a plant', () => {
  it('is as tall and as wide as the plant, for every species', () => {
    for (const s of PLANT_SPECIES)
      for (const seed of [1, 2, 4294967295]) {
        const p = plant({ speciesId: s.id, form: s.form, height: s.height[1], spread: s.spread[1], seed });
        const runs = plantElevation(p);
        expect(runs.flat().every((q) => q.every(Number.isFinite)), s.id).toBe(true);
        const b = boxOf(runs.flat());
        expect(b.y0, s.id).toBeCloseTo(0, 3);
        expect(b.y1, s.id).toBeCloseTo(p.height, 3);
        expect(b.x0, s.id).toBeCloseTo(-p.spread / 2, 3);
        expect(b.x1, s.id).toBeCloseTo(p.spread / 2, 3);
      }
  });

  it('is the same for the same plant and differs with its seed', () => {
    expect(plantElevation(plant())).toEqual(plantElevation(plant()));
    expect(plantElevation(plant({ seed: 8 }))).not.toEqual(plantElevation(plant()));
  });

  it('a tree has a closed crown over a trunk of its own width that meets the crown', () => {
    const p = plant({ trunkDiameter: 400 });
    const [crown, left, right] = plantElevation(p);
    expect(crown[0][0]).toBeCloseTo(crown[crown.length - 1][0], 3);
    expect(crown[0][1]).toBeCloseTo(crown[crown.length - 1][1], 3);
    expect(boxOf(crown).y0).toBeCloseTo(crownBase(p), 3);
    expect(left[0][1]).toBe(0);
    const mean = (right[0][0] - left[0][0] + right[1][0] - left[1][0]) / 2;
    expect(mean).toBeCloseTo(plantTrunk(p), -1);
    expect(left[1][1]).toBeGreaterThanOrEqual(crownBase(p) - 1);
  });

  it('follows the habit: shape, stems, dome and tuft', () => {
    const shape = (speciesId: string) => {
      const s = PLANT_SPECIES.find((q) => q.id === speciesId)!;
      return plantShape({ speciesId, form: s.form });
    };
    expect(shape('generic-tree')).toBe('round');
    expect(shape('generic-conifer')).toBe('conical');
    expect(shape('cupressus-sempervirens')).toBe('upright');
    expect(shape('generic-shrub')).toBe('shrub');
    expect(shape('generic-grass')).toBe('tuft');
    // Three stems, two sides each, and the crown.
    expect(plantElevation(plant({ speciesId: 'cercis-canadensis' }))).toHaveLength(7);
    // A shrub is one open run, from the ground to the ground.
    const shrub = plantElevation(plant({ speciesId: 'generic-shrub', form: 'shrub', height: 1500, spread: 1500 }));
    expect(shrub).toHaveLength(1);
    expect(shrub[0][0][1]).toBeCloseTo(0, 3);
    expect(shrub[0][shrub[0].length - 1][1]).toBeCloseTo(0, 3);
    // A cone is widest low down and comes to a point.
    const cone = plantElevation(plant({ speciesId: 'generic-conifer' }))[0];
    const wide = (at: number) => boxOf(cone.filter((q) => Math.abs(q[1] - at) < 400)).x1;
    expect(wide(1200)).toBeGreaterThan(wide(4500) * 2);
  });
});

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const box = (m: SceneModel, id: string, r: Vec2[], z0: number, z1: number, materialId?: string): void => {
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: createPolygonProfile(m, r, id), holeProfileIds: [], height: z1 - z0, baseOffset: z0, ...(materialId ? { materialId } : {}) };
};

/** Looking along +y from the x axis. */
const LINE: SectionLine = { id: 'l', name: 'S', a: [0, 0], b: [20000, 0], side: 1, viewId: 'v' };
const scene = (plants: Plant[], line: Partial<SectionLine> = {}): SceneModel => {
  const m = emptyModel();
  m.plants = Object.fromEntries(plants.map((p) => [p.id, p]));
  m.sectionLines.l = { ...LINE, ...line };
  m.views.v = { id: 'v', name: 'S', kind: 'section', scale: 50, sectionLineId: 'l' };
  return m;
};
const build = (m: SceneModel, hidden = {}) => buildSectionScene({ ...m }, m.sectionLines.l, hidden);
const linesOf = (m: SceneModel, id = 'p1'): [Vec2, Vec2][] => (build(m).plants ?? []).filter((p) => p.id === id && !p.behindGlass).flatMap((p) => p.segments);
const length = (segs: readonly (readonly [Vec2, Vec2])[]): number => segs.reduce((n, [a, b]) => n + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);

describe('plants in a section', () => {
  it('draw as lines and never as bodies or cuts', () => {
    const m = scene([plant(), plant({ id: 'cut', position: [12000, 0] })]);
    const s = build(m);
    expect(s.bodies).toEqual([]);
    expect(s.cuts).toEqual([]);
    expect(s.plants!.map((p) => p.id)).toEqual(['p1', 'cut']);
    expect(s.plants!.every((p) => p.color === PLANT_LINE && !p.dashed)).toBe(true);
    const b = boxOf(linesOf(m).flat());
    expect(b.x0).toBeCloseTo(3000, 3);
    expect(b.x1).toBeCloseTo(7000, 3);
    expect(b.y0).toBeCloseTo(0, 3);
    expect(b.y1).toBeCloseTo(6000, 3);
    expect(s.bounds).toMatchObject({ vMax: expect.closeTo(6000, 3) });
  });

  it('look the same when the plane cuts them', () => {
    const at = (y: number) => linesOf(scene([plant({ position: [5000, y] })]));
    expect(at(0)).toEqual(at(4000));
    // Standing a little before the plane, it shows the part of its crown that reaches past.
    expect(length(at(-1500))).toBeLessThan(length(at(4000)) * 0.8);
    expect(at(-1500).length).toBeGreaterThan(0);
    expect(at(-2500)).toEqual([]);
  });

  it('stop at the depth of the view, at a hidden layer and at the eye of a filter', () => {
    expect(linesOf(scene([plant()], { depth: 3000 }))).toEqual([]);
    expect(linesOf(scene([plant()], { depth: 5000 })).length).toBeGreaterThan(0);
    const m = scene([plant({ layerId: 'trees' })]);
    m.layers.trees = { ...Object.values(m.layers)[0], id: 'trees', name: 'Trees' };
    expect(build(m, { trees: true }).plants).toBeUndefined();
  });

  it('are hidden exactly where a body stands nearer, and not by one behind', () => {
    const m = scene([plant()]);
    const whole = linesOf(m);
    box(m, 'wall', rect(0, 2000, 20000, 2200), 0, 3000);
    const seen = linesOf(m);
    expect(Math.min(...seen.flat().map((p) => p[1]))).toBeCloseTo(3000, 3);
    const above = whole.filter(([a, b]) => a[1] >= 3000 && b[1] >= 3000);
    expect(length(seen)).toBeGreaterThan(length(above));
    const behind = scene([plant()]);
    box(behind, 'wall', rect(0, 6000, 20000, 6200), 0, 3000);
    expect(linesOf(behind)).toEqual(whole);
    // The wall keeps its own body whole either way: a plant hides nothing.
    expect(build(m).bodies).toHaveLength(1);
  });

  it('are hidden by what the plane cuts', () => {
    const m = scene([plant()]);
    box(m, 'slab', rect(0, -1000, 20000, 1000), 2500, 3500);
    const ys = linesOf(m).map(([a, b]) => (a[1] + b[1]) / 2);
    expect(ys.some((y) => y > 2510 && y < 3490)).toBe(false);
    expect(ys.some((y) => y > 3500)).toBe(true);
    expect(ys.some((y) => y < 2500)).toBe(true);
  });

  it('show through glass only in a view that looks through it, in a lighter ink', () => {
    const m = scene([plant()]);
    m.materials.clear = { id: 'clear', name: 'Glass', color: '#ffffff', roughness: 0.05, metalness: 0, opacity: 0.2 };
    box(m, 'pane', rect(0, 2000, 20000, 2020), 0, 3000, 'clear');
    const s = build(m);
    const solid = shownSectionPlants(s, false);
    expect(Math.min(...solid.flatMap((p) => p.segments.flat()).map((p) => p[1]))).toBeCloseTo(3000, 3);
    const through = shownSectionPlants(s, true);
    const total = length(through.flatMap((p) => p.segments));
    expect(total).toBeCloseTo(length(linesOf(scene([plant()]))), 0);
    expect(through.find((p) => p.behindGlass)!.color).not.toBe(PLANT_LINE);
  });

  it('a nearer crown covers a farther plant; a tuft and a tree to remove do not', () => {
    const far = plant({ position: [6000, 8000] });
    const whole = length(linesOf(scene([far])));
    const near = (extra: Partial<Plant>) => length(linesOf(scene([far, plant({ id: 'near', ...extra })])));
    expect(near({})).toBeLessThan(whole * 0.8);
    expect(near({ renovation: 'demolition' })).toBeCloseTo(whole, 3);
    expect(near({ form: 'grass', speciesId: 'generic-grass' })).toBeCloseTo(whole, 3);
  });

  it('one to remove is dashed', () => {
    expect(build(scene([plant({ renovation: 'demolition' })])).plants![0].dashed).toBe(true);
  });

  it('stands on the storey and the ground it has in 3D', () => {
    const m = scene([plant({ ground: 'level', levelId: 'up', baseOffset: 100 })]);
    m.levels.up = { id: 'up', name: 'Up', elevation: 3000 };
    expect(boxOf(linesOf(m).flat()).y0).toBeCloseTo(3100, 3);
  });

  it('leans as far as the lean shows from the side', () => {
    const lean = (direction: number) => boxOf(linesOf(scene([plant({ lean: { angle: 0.3, direction } })])).flat());
    expect(lean(0).x1).toBeGreaterThan(lean(Math.PI / 2).x1 + 500);
  });

  it('is cut off at the frame of an elevation', () => {
    const m = scene([plant({ position: [0, 4000] })], { marker: 'elevation', depth: 20000 });
    expect(boxOf(linesOf(m).flat()).x0).toBeCloseTo(0, 3);
  });

  it('prints thin, on the layer of the plant', () => {
    const m = scene([plant({ layerId: 'trees' })]);
    m.layers.trees = { ...Object.values(m.layers)[0], id: 'trees', name: 'Trees' };
    const strokes = viewDrawingPrims(m, m.views.v)!.strokes.filter((s) => s.color === PLANT_LINE);
    expect(strokes.length).toBeGreaterThan(0);
    expect(strokes.every((s) => s.layer === 'Trees' && s.weight === PLANT_LINE_WEIGHT)).toBe(true);
  });
});

describe('planting areas in a section', () => {
  const area = (extra: Partial<PlantingArea> = {}): PlantingArea => ({
    id: 'pa',
    name: 'Meadow',
    kind: 'meadow',
    boundary: rect(2000, -3000, 9000, 3000),
    holes: [rect(4000, -1000, 5000, 1000).reverse()],
    height: [600, 1000],
    seed: 1,
    ...extra,
  });
  const withArea = (a: PlantingArea, line: Partial<SectionLine> = {}): SceneModel => ({ ...scene([], line), plantingAreas: { pa: a } });

  it('are one low line at their height, down to the ground at each end', () => {
    expect(linesOf(withArea(area()), 'pa')).toEqual([
      [[2000, 0], [2000, 800]],
      [[2000, 800], [4000, 800]],
      [[4000, 800], [4000, 0]],
      [[5000, 0], [5000, 800]],
      [[5000, 800], [9000, 800]],
      [[9000, 800], [9000, 0]],
    ]);
  });

  it('draw nothing when low, when not cut, or in an elevation', () => {
    expect(linesOf(withArea(area({ height: [40, 120] })), 'pa')).toEqual([]);
    expect(linesOf(withArea(area({ boundary: rect(2000, 1000, 9000, 3000), holes: undefined })), 'pa')).toEqual([]);
    expect(linesOf(withArea(area(), { marker: 'elevation', depth: 20000 }), 'pa')).toEqual([]);
  });

  it('take the height of their mix without its trees', () => {
    const mix = [
      { speciesId: 'generic-tree', weight: 1 },
      { speciesId: 'generic-shrub', weight: 1, height: [1000, 2000] as [number, number] },
    ];
    expect(plantingAreaHeight(area({ kind: 'plants', mix }))).toBe(1500);
    expect(plantingAreaHeight(area({ kind: 'plants', mix: mix.slice(0, 1) }))).toBe(0);
  });
});

describe('the crown fill of the plan symbol', () => {
  const fills = (p: Plant) => plantSymbol(p).fills.length;

  it('goes with No fill and leaves the lines', () => {
    for (const extra of [{}, { renovation: 'proposed' }, { form: 'shrub', speciesId: 'generic-shrub' }, { form: 'grass', speciesId: 'generic-grass' }] as Partial<Plant>[]) {
      const usual = plant(extra);
      const bare = plant({ ...extra, planFill: 'none' });
      expect(fills(bare)).toBe(fills(usual) - 1);
      expect(plantSymbol(bare).strokes).toEqual(plantSymbol(usual).strokes);
    }
  });

  it('survives a file, and an unreadable value reads as the default', () => {
    const read = (planFill: unknown) => normalizePlants({ p1: { ...plant(), planFill } }, {}).p1.planFill;
    expect(read('none')).toBe('none');
    expect(read('blue')).toBeUndefined();
  });

  it('is set from the properties of one plant and of several', () => {
    const m = emptyModel();
    m.plants = { p1: plant(), p2: plant({ id: 'p2' }) };
    useStore.setState({ model: m });
    const planFill = (id: string) => useStore.getState().model.plants![id].planFill;
    const { Panel } = plantPanel;
    render(<Panel id="p1" slot="head" ctx={{ isRevolveSpace: false, isEditorSpace: false }} />);
    fireEvent.change(screen.getByLabelText('Fill'), { target: { value: 'none' } });
    expect(planFill('p1')).toBe('none');
    expect(planFill('p2')).toBeUndefined();
    cleanup();
    render(<PlantFields ids={['p1', 'p2']} />);
    const both = screen.getByLabelText('Fill');
    fireEvent.change(both, { target: { value: 'none' } });
    expect([planFill('p1'), planFill('p2')]).toEqual(['none', 'none']);
    fireEvent.change(both, { target: { value: '' } });
    expect([planFill('p1'), planFill('p2')]).toEqual([undefined, undefined]);
  });
});
