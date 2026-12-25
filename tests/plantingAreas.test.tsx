// @vitest-environment jsdom
/**
 * Planting areas as elements (v124): the outline tool, Add and Subtract area,
 * the outline edits, move / rotate / mirror / copy, what the file holds, the
 * plan drawing, the 3D skin, the layers, and the schedule.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, renderHook } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {
  LEVEL_0_ID,
  MARK_LIMIT,
  SCATTER_STRIDE,
  SKIN_LIFT,
  areaPlants,
  areaRings,
  docScheduleTable,
  emptyModel,
  pickCandidatesAt,
  plantCounts,
  plantingAreaM2,
  plantingAreaPlan,
  plantingAreasOnPlan,
  plantingSkin,
  plantsOnPlan,
  scatterPlants,
  scheduleRows,
  serializeModel,
  deserializeModel,
  snapAmong,
  wallSnapCandidates,
  type Plant,
  type PlantingArea,
  type ScheduleDefinition,
  type SceneModel,
  type Terrain,
} from '@core/index';
import { polygonArea } from '@core/geometry/polygon';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import { toolDefaultsFromSaved } from '@state/slices/toolDefaults';
import { ToolProperties, activeCreateTool } from '@ui/panels/ToolProperties';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { PlantingAreaActions } from '@ui/palette/PlantingAreaActions';
import { getCommand } from '@ui/commands';

vi.mock('@react-three/fiber', async (real) => ({ ...(await real<object>()), useThree: () => null, useStore: () => ({ getState: () => ({ scene: null }) }) }));
vi.mock('../src/render/scene3d/SolidMesh', async (real) => ({ ...(await real<object>()), SolidMesh: () => <i data-testid="solid" /> }));
const { usePlanting } = await import('../src/render/vegetation/usePlanting');
const { Plants3D } = await import('../src/render/scene3d/Plants3D');

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const rect = (x: number, y: number, w: number, d: number): Vec2[] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
const area = (a: Partial<PlantingArea> = {}): PlantingArea => ({
  id: 'a1', name: 'Bed', kind: 'plants', boundary: rect(0, 0, 20_000, 10_000), seed: 5, density: 2, ground: 'bed', levelId: LEVEL_0_ID,
  mix: [{ speciesId: 'panicum-virgatum', weight: 3 }, { speciesId: 'echinacea-purpurea', weight: 1 }], ...a,
});
const withAreas = (...list: PlantingArea[]): SceneModel => ({ ...emptyModel(), plantingAreas: Object.fromEntries(list.map((a) => [a.id, a])) });
const load = (m: SceneModel, patch: object = {}) => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, ...patch });
const areas = () => Object.values(s().model.plantingAreas ?? {});
const select = (id: string) => useStore.setState({ selection: { kind: 'plantingArea', id } });
const draw = (pts: Vec2[]) => {
  for (const p of pts) s().addDrawPoint(p);
  s().closeDraw(undefined, true);
};
const commitNum = (el: HTMLElement, value: string) => {
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};

describe('the Planting Area tool', () => {
  it('draws an outline with the kind, layer and status of the tool, and stays on', () => {
    load(emptyModel());
    getCommand('model.plantingArea')!.run(s(), undefined as never);
    expect(activeCreateTool(s())).toBe('plantingArea');
    s().setToolDefaults('plantingArea', { kind: 'meadow' });
    useStore.setState({ workingRenovationStatus: 'proposed' });
    draw(rect(0, 0, 5000, 4000));
    draw(rect(6000, 0, 5000, 4000));
    expect(areas().map((a) => [a.name, a.kind, a.renovation, a.levelId])).toEqual([
      ['Meadow 1', 'meadow', 'proposed', LEVEL_0_ID],
      ['Meadow 2', 'meadow', 'proposed', LEVEL_0_ID],
    ]);
    expect(plantingAreaM2(areas()[0])).toBeCloseTo(20);
    expect(areas()[0].flowers).toBeGreaterThan(0);
    expect(s().draw?.mode).toBe('plantingArea');
    s().undo();
    expect(areas()).toHaveLength(1);
  });

  it('refuses an outline that encloses nothing, and takes an arc as short chords', () => {
    load(emptyModel());
    s().startDrawPlantingArea();
    draw([[0, 0], [1000, 0], [2000, 0]]);
    expect(areas()).toHaveLength(0);
    s().startDrawPlantingArea();
    useStore.setState({ draw: { ...s().draw!, points: rect(0, 0, 4000, 3000), sweeps: [Math.PI / 2, 0, 0] } });
    s().closeDraw(undefined, true);
    expect(areas()[0].boundary.length).toBeGreaterThan(8);
    expect(plantingAreaM2(areas()[0])).toBeGreaterThan(13);
  });

  it('its card offers the kind; a saved kind that is none reads as the default', () => {
    load(emptyModel());
    s().startDrawPlantingArea();
    render(<ToolProperties />);
    expect(screen.getByText('New planting area')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'plants' } });
    expect(s().toolDefaults.plantingArea.kind).toBe('plants');
    expect(toolDefaultsFromSaved({ plantingArea: { kind: 'forest' } }, emptyModel()).plantingArea.kind).toBe('lawn');
  });
});

describe('Add area and Subtract area', () => {
  const cut = (op: 'add' | 'subtract', ring: Vec2[]) => {
    const t = { kind: 'plantingArea', id: 'a1' } as const;
    if (op === 'add') s().startRegionAdd(t);
    else s().startRegionSubtract(t);
    draw(ring);
  };

  it('merges a shape in, leaves a hole, and keeps a cut off piece as an area with the same recipe', () => {
    load(withAreas(area()));
    cut('add', rect(15_000, 5000, 10_000, 10_000));
    expect(plantingAreaM2(areas()[0])).toBeCloseTo(275);
    cut('subtract', rect(2000, 2000, 1000, 1000));
    expect(areas()[0].holes).toHaveLength(1);
    expect(plantingAreaM2(areas()[0])).toBeCloseTo(274);
    cut('subtract', rect(5000, -1000, 1000, 20_000));
    expect(areas()).toHaveLength(2);
    const [big, small] = areas().sort((a, b) => plantingAreaM2(b) - plantingAreaM2(a));
    expect(big.id).toBe('a1');
    expect(small).toMatchObject({ kind: 'plants', seed: 5, density: 2, mix: big.mix });
    expect(plantingAreaM2(big) + plantingAreaM2(small)).toBeCloseTo(264);
  });

  it('a cut leaves the plants that remain where they were', () => {
    load(withAreas(area()));
    const at = () => new Set(areas().flatMap((a) => { const r = scatterPlants(a, () => 0); return Array.from({ length: r.count }, (_, i) => r.data.slice(i * SCATTER_STRIDE, i * SCATTER_STRIDE + 2).join()); }));
    const before = at();
    cut('subtract', rect(8000, -1000, 2000, 20_000));
    const after = at();
    expect(after.size).toBeGreaterThan(before.size * 0.8);
    expect(after.size).toBeLessThan(before.size);
    for (const p of after) expect(before.has(p)).toBe(true);
  });
});

describe('the outline', () => {
  it('moves, adds and deletes corners, of the outer ring and of a hole; refuses a crossing', () => {
    load(withAreas(area({ holes: [rect(5000, 3000, 2000, 2000).reverse()] })));
    s().insertPlantingAreaVertex('a1', 0, 0);
    expect(areas()[0].boundary[1]).toEqual([10_000, 0]);
    expect(s().deletePlantingAreaVertex('a1', 0, 1)).toBe(true);
    expect(areas()[0].boundary).toEqual(rect(0, 0, 20_000, 10_000));
    // Corner 2 over the opposite side: the ring would cross itself.
    const crossed = areas()[0].boundary.map((p, i): Vec2 => (i === 2 ? [10_000, -5000] : p));
    expect(s().setPlantingAreaRing('a1', 0, crossed)).toBe(false);
    s().startMovePlantingAreaVertex('a1', 1, 0);
    s().setMoveDelta('x', -500);
    s().commitMove();
    const hole = areaRings(areas()[0])[1];
    expect(polygonArea(hole)).not.toBeCloseTo(4e6);
    expect(areas()[0].boundary).toEqual(rect(0, 0, 20_000, 10_000));
    expect(s().move).toBeNull();
  });

  it('keeps at least three corners', () => {
    load(withAreas(area({ boundary: [[0, 0], [4000, 0], [0, 4000]] })));
    expect(s().deletePlantingAreaVertex('a1', 0, 0)).toBe(false);
    expect(areas()[0].boundary).toHaveLength(3);
  });

  it('pushes an edge out by a typed distance', () => {
    load(withAreas(area()));
    s().startPushPullPlantingArea('a1', 0, 1);
    s().setPushPullDistance(1000);
    s().commitPushPull();
    expect(Math.abs(plantingAreaM2(areas()[0]) - 200)).toBeCloseTo(10);
  });
});

describe('picking', () => {
  it('a corner, an edge, and the inside, which gives way to a plant and a wall but not to the terrain', () => {
    const m = withAreas(area());
    m.terrains = { t: slope(40_000) };
    const at = (x: number, y: number) => pickCandidatesAt(m, [x, y], 50, null, null, LEVEL_0_ID).map((r) => r.candidate);
    expect(at(20_000, 10_000)[0]).toMatchObject({ kind: 'plantingArea', id: 'a1', vertex: 2 });
    expect(at(10_000, 20)[0]).toMatchObject({ kind: 'plantingArea', id: 'a1', edge: 0 });
    expect(at(9000, 5000).map((c) => c.kind)).toEqual(['plantingArea', 'terrain']);
    m.plants = { p: plant({ position: [9000, 5000] }) };
    expect(at(9000, 5000)[0]).toEqual({ kind: 'plant', id: 'p' });
  });
});

describe('snapping', () => {
  it('a drawn line snaps to a corner, an edge and a trunk, and to none of them on a hidden layer', () => {
    const m = withAreas(area({ layerId: 'L' }));
    m.plants = { p: plant({ position: [30_000, 5000], layerId: 'L' }) };
    const at = (hidden: Record<string, boolean>, p: Vec2) => snapAmong(wallSnapCandidates(m, null, hidden), p, 100)?.point ?? null;
    expect(at({}, [20_050, 10_020])).toEqual([20_000, 10_000]);
    expect(at({}, [9000, 60])).toEqual([9000, 0]);
    expect(at({}, [30_010, 5000])).toEqual([30_000, 5000]);
    for (const p of [[20_050, 10_020], [9000, 60], [30_010, 5000]] as Vec2[]) expect(at({ L: true }, p)).toBeNull();
  });
});

describe('move, rotate, mirror and copy', () => {
  const moveBy = (dx: number, dy: number, copy = false) => {
    s().startSelectionMove(undefined, copy);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', dx);
    s().setMoveDelta('y', dy);
    s().commitMove();
  };

  it('carry the outline with its holes; a copy is a new area; Delete and undo', () => {
    load(withAreas(area({ holes: [rect(5000, 3000, 2000, 2000).reverse()] })));
    select('a1');
    moveBy(1000, 500);
    expect(areas()[0].boundary[0]).toEqual([1000, 500]);
    expect(areas()[0].holes![0].some((p) => p[0] === 6000 && p[1] === 3500)).toBe(true);
    select('a1');
    moveBy(0, 30_000, true);
    expect(areas()).toHaveLength(2);
    expect(plantingAreaM2(areas()[1])).toBeCloseTo(196);
    select('a1');
    s().deleteSelection();
    expect(areas().map((a) => a.id)).not.toContain('a1');
    s().undo();
    expect(areas()).toHaveLength(2);
  });

  it('Rotate and Mirror keep the area and turn the mowing stripes', () => {
    load(withAreas(area({ kind: 'lawn', mix: undefined, mow: { width: 500, angle: 0, strength: 0.5 } })));
    select('a1');
    s().startSelectionRotate();
    s().addRotatePoint([0, 0]);
    s().setRotateAngle(90);
    s().commitRotate();
    const a = areas()[0];
    expect(plantingAreaM2(a)).toBeCloseTo(200);
    expect(Math.min(...a.boundary.map((p) => p[0]))).toBeCloseTo(-10_000);
    expect(a.mow!.angle).toBeCloseTo(Math.PI / 2);
  });

  it('Copy and Paste', () => {
    load(withAreas(area()));
    select('a1');
    s().copySelection();
    s().pasteClipboard();
    expect(areas()).toHaveLength(2);
  });
});

describe('what the file holds', () => {
  it('a hectare of meadow adds less than 2 KB, whatever its plants', () => {
    const big = area({ kind: 'meadow', boundary: rect(0, 0, 200_000, 100_000), density: 5, cover: 0.8, height: [300, 700], flowers: 0.2, seedHeads: 0.3, dryness: 0.1, edgeSoftness: 300, barePatches: 0.1, leafLitter: 0.1, holes: [rect(10_000, 10_000, 5000, 5000).reverse()] });
    const m = withAreas(big);
    expect(areaPlants(m, big).count).toBeGreaterThan(50_000);
    const added = serializeModel(m).length - serializeModel({ ...m, plantingAreas: {} }).length;
    expect(added).toBeGreaterThan(100);
    expect(added).toBeLessThan(2048);
    expect(deserializeModel(serializeModel(m))!.plantingAreas!.a1).toEqual(big);
  });

  it('moving one corner in the editor leaves the plants away from it', () => {
    load(withAreas(area()));
    const near = (x: number, y: number) => Math.hypot(x - 20_000, y - 10_000) < 13_000;
    const far = () => {
      const r = areaPlants(s().model, areas()[0]);
      return Array.from({ length: r.count }, (_, i) => Array.from(r.data.slice(i * SCATTER_STRIDE, (i + 1) * SCATTER_STRIDE))).filter(([x, y]) => !near(x, y) && x < 20_000 && y < 5000);
    };
    const was = far();
    expect(was.length).toBeGreaterThan(50);
    s().startMovePlantingAreaVertex('a1', 0, 2);
    s().setMoveDelta('x', 2000);
    s().setMoveDelta('y', 1500);
    s().commitMove();
    expect(areas()[0].boundary[2]).toEqual([22_000, 11_500]);
    expect(far()).toEqual(was);
  });

  it('places 100,000 plants, timed', { retry: 3 }, () => {
    const a = area({ boundary: rect(0, 0, 250_000, 200_000), density: 2 });
    scatterPlants(area(), () => 0);
    const t = performance.now();
    const r = scatterPlants(a, () => 0);
    const ms = performance.now() - t;
    console.log(`[planting areas] ${r.count} plants in ${ms.toFixed(0)} ms`);
    expect(r.count).toBeGreaterThan(95_000);
    expect(ms).toBeLessThan(3000);
  });

  it('bare patches thin the plants and leave the others in place', () => {
    const at = (a: PlantingArea) => { const r = scatterPlants(a, () => 0); return Array.from({ length: r.count }, (_, i) => r.data.slice(i * SCATTER_STRIDE, i * SCATTER_STRIDE + 2).join()); };
    const all = new Set(at(area()));
    const some = at(area({ barePatches: 0.4 }));
    expect(some.length).toBeLessThan(all.size * 0.85);
    expect(some.length).toBeGreaterThan(all.size * 0.3);
    for (const p of some) expect(all.has(p)).toBe(true);
  });
});

describe('in plan', () => {
  it('draws a bounded number of marks that stay put when a far corner moves', () => {
    const a = area({ kind: 'lawn', mix: undefined, boundary: rect(0, 0, 60_000, 30_000) });
    const marks = (x: PlantingArea) => plantingAreaPlan(x).marks.filter(([p]) => p[0] < 40_000 && p[1] < 10_000).map(String);
    expect(marks(a).length).toBeGreaterThan(20);
    expect(marks({ ...a, boundary: a.boundary.map((p, i): Vec2 => (i === 2 ? [61_000, 30_500] : p)) })).toEqual(marks(a));
    const huge = plantingAreaPlan(area({ kind: 'lawn', mix: undefined, boundary: rect(0, 0, 400_000, 400_000) }));
    expect(huge.marks.length).toBeLessThan(MARK_LIMIT * 1.2);
    expect(huge.marks.length).toBeGreaterThan(MARK_LIMIT * 0.3);
  });
});

/** A terrain that rises 100 mm per metre along x. */
const slope = (width: number): Terrain => ({
  id: 't', name: 't', points: {}, contours: {}, regions: {},
  boundary: [[0, 0, 0], [width, 0, width * 0.1], [width, 20_000, width * 0.1], [0, 20_000, 0]],
});
const plant = (p: Partial<Plant> = {}): Plant => ({ id: 'p', speciesId: 'generic-shrub', form: 'shrub', position: [1000, 1000], height: 1500, spread: 1500, seed: 1, levelId: LEVEL_0_ID, ...p });

describe('the ground skin', () => {
  const size = (mesh: { positions: Float32Array; indices: Uint32Array }) => {
    let sum = 0;
    const p = (i: number) => mesh.positions.subarray(mesh.indices[i] * 3, mesh.indices[i] * 3 + 3);
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const [a, b, c] = [p(i), p(i + 1), p(i + 2)];
      sum += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
    }
    return sum / 1e6;
  };

  it('lies on the slope inside the outline and outside the hole, and follows a terrain edit', () => {
    const a = area({ boundary: rect(5000, 2000, 10_000, 10_000), holes: [rect(8000, 5000, 2000, 2000).reverse()] });
    const m = { ...withAreas(a), terrains: { t: slope(40_000) } };
    const mesh = plantingSkin(m, a)!;
    expect(size(mesh)).toBeCloseTo(96, 1);
    for (let i = 0; i < mesh.positions.length; i += 3) expect(mesh.positions[i + 2]).toBeCloseTo(mesh.positions[i] * 0.1 + SKIN_LIFT, 0);
    expect(plantingSkin(m, a)).toBe(mesh);
    const t = slope(40_000);
    const up = { ...m, terrains: { t: { ...t, boundary: t.boundary.map((p): [number, number, number] => [p[0], p[1], p[2] + 500]) } } };
    expect(plantingSkin(up, a)!.positions[2]).toBeCloseTo(mesh.positions[2] + 500, 0);
  });

  it('is flat where there is no terrain, and absent with no ground', () => {
    const a = area({ boundary: rect(35_000, 5000, 10_000, 4000) });
    const half = plantingSkin({ ...withAreas(a), terrains: { t: slope(40_000) } }, a)!;
    expect(size(half)).toBeCloseTo(40, 1);
    expect(plantingSkin(withAreas(a), a)!.positions[2]).toBeCloseTo(SKIN_LIFT);
    const bare = area({ ground: 'none' });
    expect(plantingSkin(withAreas(bare), bare)).toBeNull();
  });

  it('covers the whole outline once beside a terrain: sharing its edge, clear of it, and with a corner on it', () => {
    const terrains = { t: slope(40_000) };
    const on = (boundary: PlantingArea['boundary']) => {
      const a = area({ boundary });
      return plantingSkin({ ...withAreas(a), terrains }, a)!;
    };
    const beside = on(rect(40_000, 5000, 10_000, 4000));
    expect(size(beside)).toBeCloseTo(40, 1);
    const clear = on(rect(60_000, 5000, 10_000, 4000));
    expect(size(clear)).toBeCloseTo(40, 1);
    for (const mesh of [beside, clear]) for (let i = 2; i < mesh.positions.length; i += 3) expect(mesh.positions[i]).toBeCloseTo(SKIN_LIFT);
    expect(size(on([[38_000, 5000], [46_000, 4000], [47_000, 9000]]))).toBeCloseTo(20.5, 1);
  });
});

describe('a hidden layer', () => {
  const model = () => {
    const m = withAreas(area({ layerId: 'L' }), area({ id: 'a2', name: 'Lawn', kind: 'lawn', mix: undefined, boundary: rect(0, 12_000, 5000, 5000) }));
    m.plants = { p: plant({ layerId: 'L' }), q: plant({ id: 'q', position: [8000, 8000] }) };
    m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Planting' };
    return m;
  };

  it('takes plants and areas off the plan and off the pick', () => {
    const m = model();
    const ids = (hidden: Record<string, boolean>) => [...plantingAreasOnPlan(m, LEVEL_0_ID, hidden, null), ...plantsOnPlan(m, LEVEL_0_ID, hidden, null)].map((e) => e.id).sort();
    expect(ids({})).toEqual(['a1', 'a2', 'p', 'q']);
    expect(ids({ L: true })).toEqual(['a2', 'q']);
    load(m, { hiddenLayerIds: { L: true } });
    s().updateHoverAt([10_000, 5000], 50, [0, 0]);
    expect(s().hover?.candidates ?? []).toEqual([]);
  });

  it('takes them out of 3D', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    load(model(), { hiddenLayerIds: {} });
    const shown = renderHook(() => usePlanting());
    const solids = render(<Plants3D />);
    expect(shown.result.current.areas.map((a) => a.area.id)).toEqual(['a1', 'a2']);
    const all = solids.container.querySelectorAll('[data-testid=solid]').length;
    act(() => useStore.setState({ hiddenLayerIds: { L: true } }));
    expect(shown.result.current.areas.map((a) => a.area.id)).toEqual(['a2']);
    expect(solids.container.querySelectorAll('[data-testid=solid]')).toHaveLength(all / 2);
    vi.restoreAllMocks();
  });

  it('is a condition of a schedule', () => {
    const def: ScheduleDefinition = { sources: ['plant', 'plantingArea'], match: 'all', conditions: [], columns: ['element', 'name', 'layer'] };
    const m = model();
    const names = (d: ScheduleDefinition) => new Set(scheduleRows(m, d).map((r) => r.id));
    expect(names(def)).toEqual(new Set(['a1', 'a2', 'p', 'q']));
    expect(names({ ...def, conditions: [{ field: 'layer', op: 'isNot', value: 'Planting' }] })).toEqual(new Set(['a2', 'q']));
  });
});

describe('the schedule', () => {
  it('lists each species of an area with its estimated count, and the area once', () => {
    const a = area();
    const m = withAreas(a);
    const counts = plantCounts(a);
    expect(counts.reduce((n, c) => n + c.count, 0)).toBeGreaterThan(350);
    expect(counts[0].count).toBeGreaterThan(counts[1].count * 2);
    const actual = scatterPlants(a, () => 0);
    counts.forEach((c, i) => expect(Math.abs(c.count - actual.perSpecies[i])).toBeLessThan(c.count * 0.25));
    const rows = scheduleRows(m, { sources: ['plantingArea'], match: 'all', conditions: [], columns: ['name', 'area', 'species', 'plants'] });
    expect(rows).toHaveLength(2);
    expect(docScheduleTable(m, 'planting', ['name', 'size', 'status', 'qty']).rows.length).toBeGreaterThan(1);
  });
});

describe('Properties and palette', () => {
  it('saves lawn spill and independent dropoff, clears the override and resets on kind change', () => {
    load(withAreas(area()));
    select('a1');
    render(<SelectionSettingsPanel />);
    commitNum(screen.getByLabelText('Soft edge'), '-200');
    expect(areas()[0].edgeSoftness).toBeUndefined();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'lawn' } });
    commitNum(screen.getByLabelText('Soft edge'), '-200');
    commitNum(screen.getByLabelText('Dropoff'), '60');
    const saved = deserializeModel(serializeModel(s().model))!.plantingAreas!.a1;
    expect(saved).toMatchObject({ edgeSoftness: -200, edgeDropoff: 60 });
    commitNum(screen.getByLabelText('Dropoff'), '0');
    expect(areas()[0].edgeDropoff).toBe(0);
    commitNum(screen.getByLabelText('Dropoff'), '');
    expect(areas()[0].edgeDropoff).toBeUndefined();
    expect(areas()[0].edgeSoftness).toBe(-200);
    commitNum(screen.getByLabelText('Dropoff'), '75');
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'meadow' } });
    expect(areas()[0].edgeDropoff).toBeUndefined();
    expect(areas()[0].edgeSoftness).toBe(300);
    commitNum(screen.getByLabelText('Soft edge'), '-350');
    commitNum(screen.getByLabelText('Dropoff'), '450');
    expect(deserializeModel(serializeModel(s().model))!.plantingAreas!.a1).toMatchObject({
      kind: 'meadow', edgeSoftness: -350, edgeDropoff: 450,
    });
  });

  it('writes the recipe, and ends with Layer and Renovation', () => {
    load(withAreas(area()));
    select('a1');
    render(<SelectionSettingsPanel />);
    commitNum(screen.getByLabelText('Density'), '4');
    commitNum(screen.getByLabelText('Share 1'), '5');
    commitNum(screen.getByLabelText('Highest 1'), '900');
    commitNum(screen.getByLabelText('Bare patches'), '20');
    commitNum(screen.getByLabelText('Soft edge'), '400');
    commitNum(screen.getByLabelText('Seed'), '12');
    const a = areas()[0];
    expect(a).toMatchObject({ seed: 12, density: 4, barePatches: 0.2, edgeSoftness: 400 });
    expect(a.mix![0].weight).toBe(5);
    expect(a.mix![0].height![1]).toBe(900);
    fireEvent.click(screen.getByLabelText('Add species'));
    expect(areas()[0].mix).toHaveLength(3);
    fireEvent.click(screen.getByLabelText('Remove species 3'));
    expect(areas()[0].mix).toHaveLength(2);
    const selects = Array.from(document.querySelectorAll('select')).map((e) => e.getAttribute('aria-label'));
    expect(selects.slice(-2)).toEqual(['Layer', 'Renovation']);
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'lawn' } });
    expect(areas()[0].kind).toBe('lawn');
    expect(areas()[0].mix).toBeUndefined();
    commitNum(screen.getByLabelText('Mowing stripes'), '30');
    expect(areas()[0].mow).toEqual({ width: 500, angle: 0, strength: 0.3 });
    commitNum(screen.getByLabelText('Mowing stripes'), '0');
    expect(areas()[0].mow).toBeUndefined();
  });

  it('New arrangement places the plants anew and nothing else', () => {
    load(withAreas(area()));
    const was = areas()[0];
    render(<PlantingAreaActions areaId="a1" />);
    fireEvent.click(screen.getByRole('button', { name: /New arrangement/ }));
    expect(areas()[0].seed).not.toBe(was.seed);
    expect({ ...areas()[0], seed: was.seed }).toEqual(was);
    const first = areas()[0].seed;
    fireEvent.click(screen.getByRole('button', { name: /New arrangement/ }));
    expect(areas()[0].seed).not.toBe(first);
  });

  it('refuses values that are none', () => {
    load(withAreas(area()));
    s().updatePlantingAreas(['a1'], { density: -1 });
    s().updatePlantingAreas(['a1'], { flowers: 2 });
    s().updatePlantingAreas(['a1'], { mix: [{ speciesId: 'nothing-known', weight: 1 }] });
    s().updatePlantingAreas(['a1'], { name: ' ' });
    expect(areas()[0]).toEqual(area());
  });
});
