// @vitest-environment jsdom
/**
 * Plants as elements (v124): the Plant tool, the pick under the cursor, move /
 * rotate / copy / array / paste / undo, how copies vary, the panel, the
 * planting tables and the conversion of placed landscape objects.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {
  LEVEL_0_ID,
  PLANT_SPECIES,
  VARY_HEIGHT,
  createWall,
  docScheduleTable,
  emptyModel,
  pickCandidatesAt,
  plantHit,
  plantSpecies,
  transformSelection,
  varyPlant,
  type Plant,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { toolDefaultsFromSaved } from '@state/slices/toolDefaults';
import { ToolProperties, activeCreateTool } from '@ui/panels/ToolProperties';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { SpeciesPicker } from '@ui/panels/SpeciesPicker';
import { getCommand } from '@ui/commands';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const plant = (p: Partial<Plant> = {}): Plant => ({ id: 'p1', speciesId: 'acer-nigrum', form: 'tree', position: [1000, 2000], height: 10_000, spread: 6000, seed: 1, levelId: LEVEL_0_ID, ...p });
const withPlants = (...list: Plant[]): SceneModel => {
  const m = emptyModel();
  m.plants = Object.fromEntries(list.map((p) => [p.id, p]));
  return m;
};
const load = (m: SceneModel, patch: object = {}) => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, ...patch });
const select = (id: string) => useStore.setState({ selection: { kind: 'plant', id } });
const plants = () => Object.values(s().model.plants ?? {});
const commitNum = (el: HTMLElement, value: string) => {
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};

describe('the Plant tool', () => {
  it('places one plant per click with the tool values, layer and status, and stays on', () => {
    load(emptyModel(), { workingRenovationStatus: 'proposed' });
    s().setToolDefaults('plant', { species: 'betula-pendula', height: 9000, spread: 4000 });
    act(() => getCommand('model.plant')!.run(s()));
    s().clickPlantTool([100, 200]);
    s().clickPlantTool([5000, 200]);
    expect(s().plantTool).not.toBeNull();
    const [a, b] = plants();
    expect(a).toMatchObject({ speciesId: 'betula-pendula', form: 'tree', position: [100, 200], height: 9000, spread: 4000, renovation: 'proposed', levelId: LEVEL_0_ID });
    // Each has its own picture and heading.
    expect(a.seed).not.toBe(b.seed);
    expect(a.rotation).not.toBe(b.rotation);
    s().undo();
    expect(plants()).toHaveLength(1);
    act(() => getCommand('model.plant')!.run(s()));
    expect(s().plantTool).toBeNull();
  });

  it('gives way to another tool, and the Object tool gives way to it', () => {
    load(emptyModel());
    act(() => getCommand('model.plant')!.run(s()));
    act(() => getCommand('model.column')!.run(s()));
    expect(s().plantTool).toBeNull();
    act(() => getCommand('insert.place')!.run(s()));
    render(<ToolProperties />);
    fireEvent.click(screen.getByRole('button', { name: 'Plant' }));
    expect(activeCreateTool(s())).toBe('plant');
    expect(s().placePanelOpen).toBe(false);
  });

  it('its card takes a species with its usual size', () => {
    load(emptyModel());
    act(() => s().startPlantTool());
    render(<ToolProperties />);
    commitNum(screen.getByLabelText('Height'), '7500');
    expect(s().toolDefaults.plant.height).toBe(7500);
    fireEvent.click(screen.getByRole('button', { name: 'Species' }));
    fireEvent.change(screen.getByLabelText('Search species'), { target: { value: 'silver birch' } });
    expect(screen.getByRole('listbox').querySelectorAll('[role=option]')).toHaveLength(1);
    fireEvent.keyDown(screen.getByLabelText('Search species'), { key: 'Enter' });
    const birch = plantSpecies('betula-pendula')!;
    expect(s().toolDefaults.plant).toMatchObject({ species: birch.id, height: birch.height[1], spread: birch.spread[1] });
  });

  it('a saved tool value that names no species or no vary mode reads as the default', () => {
    const read = toolDefaultsFromSaved({ plant: { species: 'nothing-known', height: -5, spread: 3000, vary: 'wild' } }, emptyModel());
    expect(read.plant).toMatchObject({ species: 'generic-tree', spread: 3000, vary: 'turn' });
    expect(read.plant.height).toBeGreaterThan(0);
  });
});

describe('picking a plant in plan', () => {
  it('trunk and crown outline pick firmly, the inside of a large crown gives way to what is under it', () => {
    const p = plant();
    expect(plantHit(p, [1000, 2000], 50)).toBe(0);
    expect(plantHit(p, [4020, 2000], 50)).toBeCloseTo(20);
    expect(plantHit(p, [2500, 2000], 50)).toBe('crown');
    expect(plantHit(p, [4200, 2000], 50)).toBeNull();
    const m = withPlants(p);
    const w = createWall(m, [[2500, 0], [2500, 4000]], 'W', { thickness: 200, levelId: LEVEL_0_ID });
    const at = (x: number, y: number) => pickCandidatesAt(m, [x, y], 50, null, null, LEVEL_0_ID).map((r) => r.candidate);
    expect(at(2500, 2000)[0]).toMatchObject({ kind: 'wall', id: w });
    expect(at(2500, 2000)).toContainEqual({ kind: 'plant', id: 'p1' });
    expect(at(1000, 2000)[0]).toEqual({ kind: 'plant', id: 'p1' });
  });

  it('a hidden layer and the Navigator eye take it off the pick', () => {
    const m = withPlants(plant({ layerId: 'L' }));
    m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Off' };
    const kinds = () => {
      s().updateHoverAt([1000, 2000], 50, [0, 0]);
      return s().hover?.candidates.map((c) => c.kind) ?? [];
    };
    load(m, { hiddenLayerIds: {} });
    expect(kinds()).toContain('plant');
    useStore.setState({ hiddenLayerIds: { L: true } });
    expect(kinds()).not.toContain('plant');
    useStore.setState({ hiddenLayerIds: {}, hiddenElementIds: { p1: true } });
    expect(kinds()).not.toContain('plant');
  });
});

describe('move, rotate, copy, array and paste', () => {
  const moveBy = (dx: number, dy: number, copy = false) => {
    s().startSelectionMove(undefined, copy);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', dx);
    s().setMoveDelta('y', dy);
    s().commitMove();
  };

  it('Move carries the plant and keeps everything else; undo brings it back', () => {
    load(withPlants(plant({ rotation: 1 })));
    select('p1');
    moveBy(500, -250);
    expect(s().model.plants!.p1).toEqual(plant({ rotation: 1, position: [1500, 1750] }));
    s().undo();
    expect(s().model.plants!.p1.position).toEqual([1000, 2000]);
  });

  it('Mirror reflects its place and heading', () => {
    load(withPlants(plant({ rotation: Math.PI / 6 })));
    const m = structuredClone(s().model);
    transformSelection(m, { ...s().currentSelectionRefs(), plantIds: ['p1'] }, { kind: 'mirror', a: [0, 0], b: [0, 1000] });
    const p = m.plants!.p1;
    expect(p.position[0]).toBeCloseTo(-1000);
    expect(p.position[1]).toBeCloseTo(2000);
    expect(Math.cos(p.rotation!)).toBeCloseTo(Math.cos(Math.PI - Math.PI / 6));
    expect(Math.sin(p.rotation!)).toBeCloseTo(Math.sin(Math.PI - Math.PI / 6));
  });

  it('Rotate turns it about the pivot and its own axis', () => {
    load(withPlants(plant({ position: [1000, 0] })));
    select('p1');
    s().startSelectionRotate();
    s().addRotatePoint([0, 0]);
    s().setRotateAngle(90);
    s().commitRotate();
    const p = s().model.plants!.p1;
    expect(p.position[0]).toBeCloseTo(0);
    expect(p.position[1]).toBeCloseTo(1000);
    expect(p.rotation).toBeCloseTo(Math.PI / 2);
  });

  it('a copy keeps species, height and spread and gets its own picture and heading', () => {
    load(withPlants(plant()));
    select('p1');
    moveBy(8000, 0, true);
    const c = plants().find((p) => p.id !== 'p1')!;
    expect(c).toMatchObject({ speciesId: 'acer-nigrum', height: 10_000, spread: 6000, position: [9000, 2000] });
    expect(c.seed).not.toBe(1);
    expect(c.rotation).toBeDefined();
    // The copy is the selection.
    expect(s().multiSelection.map((r) => r.id).concat(s().selection?.id ?? [])).toContain(c.id);
  });

  it('with Vary copies off a copy is exact; an array makes every member', () => {
    load(withPlants(plant({ rotation: 0.5 })));
    s().setToolDefaults('plant', { vary: 'none' });
    select('p1');
    moveBy(8000, 0, true);
    s().beginCopyArray('*');
    s().setCopyArrayValue('3');
    s().applyCopyArray();
    expect(plants().map((p) => p.position[0]).sort((a, b) => a - b)).toEqual([1000, 9000, 17000, 25000]);
    for (const p of plants()) expect(p).toMatchObject({ seed: 1, rotation: 0.5, height: 10_000 });
  });

  it('Copy and Paste land a new plant on the active storey', () => {
    load(withPlants(plant()));
    select('p1');
    s().copySelection();
    s().pasteClipboard();
    expect(plants()).toHaveLength(2);
    expect(plants()[1]).toMatchObject({ position: [1000, 2000], height: 10_000, spread: 6000, levelId: LEVEL_0_ID });
  });

  it('vary is the same for the same plant, and Turn and size stays within its share', () => {
    expect(varyPlant(plant(), 'size')).toEqual(varyPlant(plant(), 'size'));
    const hs = Array.from({ length: 40 }, (_, i) => varyPlant(plant({ id: `c${i}` }), 'size').height);
    expect(new Set(hs).size).toBeGreaterThan(10);
    for (const h of hs) expect(Math.abs(h - 10_000)).toBeLessThanOrEqual(10_000 * VARY_HEIGHT + 5);
  });

  it('Delete removes it and clears the selection', () => {
    load(withPlants(plant(), plant({ id: 'p2', position: [9000, 0] })));
    select('p1');
    s().deleteSelection();
    expect(plants().map((p) => p.id)).toEqual(['p2']);
    expect(s().selection).toBeNull();
  });

  it('deleting its storey re-homes it', () => {
    const m = withPlants(plant({ levelId: 'up' }));
    m.levels.up = { id: 'up', name: 'First', elevation: 3000 };
    load(m);
    s().deleteLevel('up');
    expect(s().model.plants!.p1.levelId).toBe(LEVEL_0_ID);
  });
});

describe('Properties of a plant', () => {
  it('writes size, mark and status, and ends with Layer and Renovation', () => {
    load(withPlants(plant()));
    select('p1');
    render(<SelectionSettingsPanel />);
    commitNum(screen.getByLabelText('Height'), '12000');
    commitNum(screen.getByLabelText('Spread'), '7000');
    const mark = screen.getByLabelText('Mark');
    fireEvent.change(mark, { target: { value: 'T3' } });
    fireEvent.blur(mark);
    const reno = screen.getByLabelText('Renovation');
    expect([...reno.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Retain', 'Remove', 'Proposed']);
    fireEvent.change(reno, { target: { value: 'demolition' } });
    expect(s().model.plants!.p1).toMatchObject({ height: 12_000, spread: 7000, mark: 'T3', renovation: 'demolition' });
    const card = screen.getByLabelText('Plant');
    const labels = [...card.children].filter((c) => c.matches('.settings-field')).map((c) => c.firstElementChild?.textContent);
    expect(labels.slice(-2)).toEqual(['Layer', 'Renovation']);
  });

  it('a new species brings its form, and its usual size unless the plant has a size of its own', () => {
    const maple = plantSpecies('acer-nigrum')!;
    const shrub = PLANT_SPECIES.find((x) => x.form === 'shrub' && x.botanical)!;
    load(withPlants(plant({ height: maple.height[1], spread: maple.spread[1] }), plant({ id: 'p2' })));
    s().updatePlants(['p1', 'p2'], { speciesId: shrub.id });
    expect(s().model.plants!.p1).toMatchObject({ form: 'shrub', height: shrub.height[1], spread: shrub.spread[1] });
    expect(s().model.plants!.p2).toMatchObject({ form: 'shrub', height: 10_000, spread: 6000 });
    // One undo step for both.
    s().undo();
    expect(s().model.plants!.p1.speciesId).toBe('acer-nigrum');
    expect(s().model.plants!.p2.speciesId).toBe('acer-nigrum');
  });

  it('refuses a size that is not one', () => {
    load(withPlants(plant()));
    s().updatePlants(['p1'], { height: 0 });
    s().updatePlants(['p1'], { spread: Number.NaN });
    expect(s().model.plants!.p1).toEqual(plant());
  });

  it('the species list says so when nothing matches', () => {
    render(<SpeciesPicker value="acer-nigrum" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Species' }));
    fireEvent.change(screen.getByLabelText('Search species'), { target: { value: 'zzz' } });
    expect(screen.getByText('No species found')).toBeInTheDocument();
  });
});

describe('the planting schedule', () => {
  it('counts plants by species, size and status', () => {
    const m = withPlants(plant(), plant({ id: 'p2', position: [0, 0] }), plant({ id: 'p3', renovation: 'demolition' }));
    const rows = docScheduleTable(m, 'planting', ['name', 'size', 'status', 'qty']).rows;
    expect(rows).toEqual([
      ['Black Maple', '10 x 6', 'Retain', '2'],
      ['Black Maple', '10 x 6', 'Remove', '1'],
    ]);
  });
});

describe('Convert to Plants', () => {
  const placed = () => {
    load(emptyModel());
    const remove = s().placeCatalogObject('landscape-tree-remove-8m', [4000, 5000])!;
    const proposed = s().placeCatalogObject('landscape-tree-proposed-5m', [20000, 0])!;
    const shrub = s().placeCatalogObject('landscape-shrub-1m', [0, 0])!;
    return { remove, proposed, shrub };
  };
  const near = (x: number, y: number) => plants().find((p) => Math.hypot(p.position[0] - x, p.position[1] - y) < 5)!;

  it('turns every landscape object into a plant of its size, place and status, in one undo step', () => {
    placed();
    s().clearSelection();
    act(() => getCommand('model.convertToPlants')!.run(s()));
    expect(Object.keys(s().model.groups)).toHaveLength(0);
    expect(plants()).toHaveLength(3);
    const a = near(4000, 5000);
    expect(a).toMatchObject({ form: 'tree', renovation: 'demolition' });
    expect(a.name).toBeUndefined();
    expect(a.spread).toBe(8000);
    expect(near(20000, 0)).toMatchObject({ form: 'tree', renovation: 'proposed' });
    expect(near(0, 0)).toMatchObject({ form: 'shrub' });
    expect(getCommand('model.convertToPlants')!.enabled!(s())).toBe(false);
    s().undo();
    expect(Object.keys(s().model.groups)).toHaveLength(3);
    expect(plants()).toHaveLength(0);
  });

  it('takes the selected ones alone', () => {
    const { shrub } = placed();
    s().selectGroup(shrub);
    s().convertToPlants();
    expect(plants()).toHaveLength(1);
    expect(Object.keys(s().model.groups)).toHaveLength(2);
  });
});
