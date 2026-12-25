// @vitest-environment jsdom
/**
 * Planting on paper and on its storeys (v124): the drawing of a plan that holds
 * plants, their DXF layers and IFC status, what a converted, drawn, pasted or
 * re-homed plant or area stands on, the schedule's count beside a soft edge, Cut and Paste,
 * renaming from the Navigator, and the finish of imported parts on load (v125).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {
  LEVEL_0_ID,
  SKIN_LIFT,
  areaPlants,
  deserializeModel,
  docScheduleTable,
  emptyModel,
  plantCounts,
  plantZ,
  planPlacementOrigin,
  plantingSkin,
  serializeModel,
  sheetToSvg,
  viewToDxf,
  type ImportedPartFinish,
  type Plant,
  type PlantingArea,
  type SceneModel,
  type Terrain,
  type View,
} from '@core/index';
import { exportIfcModel } from '@core/export/ifc';
import { sheetsToPdf } from '@core/export/pdf';
import { planContentBounds } from '@core/layout/contentBounds';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import { typeLensNodes } from '@ui/navigator/treeLenses';
import type { NavNode } from '@ui/navigator/navModel';
import { RenameInput } from '@ui/navigator/NavRowDoc';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { SpeciesPicker } from '@ui/panels/SpeciesPicker';
import { getCommand } from '@ui/commands';
import { addSlab } from './helpers/slab';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const L1 = 'l1';
const rect = (x: number, y: number, w: number, d: number): Vec2[] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
const plant = (p: Partial<Plant> = {}): Plant => ({ id: 'p1', speciesId: 'acer-nigrum', form: 'tree', position: [1000, 2000], height: 10_000, spread: 6000, seed: 1, levelId: LEVEL_0_ID, ...p });
const area = (a: Partial<PlantingArea> = {}): PlantingArea => ({
  id: 'a1', name: 'Bed', kind: 'plants', boundary: rect(0, 0, 20_000, 10_000), seed: 5, density: 2, ground: 'bed', levelId: LEVEL_0_ID,
  mix: [{ speciesId: 'panicum-virgatum', weight: 3 }, { speciesId: 'echinacea-purpurea', weight: 1 }], ...a,
});
const flat = (z: number): Terrain => ({ id: 't', name: 'Site', points: {}, contours: {}, regions: {}, boundary: rect(-50_000, -50_000, 200_000, 200_000).map(([x, y]) => [x, y, z]) });
/** A site 500 mm below the ground floor and a first storey at +3000 with a slab. */
const site = (elevation = 3000): SceneModel => {
  const m = emptyModel();
  m.terrains.t = flat(-500);
  m.levels[L1] = { id: L1, name: 'First', elevation };
  return addSlab(m, 'slab', rect(-2000, -2000, 30_000, 14_000), { levelId: L1 });
};
const load = (m: SceneModel, patch: object = {}) => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, ...patch });
const plants = () => Object.values(s().model.plants ?? {});
const areas = () => Object.values(s().model.plantingAreas ?? {});
const plan = (patch: Partial<View> = {}): View => ({ id: 'v', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100, ...patch });

describe('a plan that holds only planting', () => {
  const planted = (): SceneModel => {
    const m = emptyModel();
    m.plants = { p1: plant({ position: [30_000, 5000] }) };
    m.plantingAreas = { a1: area() };
    return m;
  };

  it('has the bounds of its crowns and outlines, on their own storey', () => {
    const m = planted();
    const b = planContentBounds(m, LEVEL_0_ID)!;
    expect(b.min).toEqual([0, 0]);
    expect(b.max[0]).toBeCloseTo(33_000);
    expect(b.max[1]).toBeCloseTo(10_000);
    m.levels[L1] = { id: L1, name: 'First', elevation: 3000 };
    expect(planContentBounds(m, L1)).toBeNull();
  });

  it('prints on a sheet as SVG and PDF, and as DXF', () => {
    const m = planted();
    m.views.v = plan();
    m.sheets.s = { id: 's', name: 'A-101', size: 'A1', viewports: { vp: { id: 'vp', viewId: 'v', sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
    const bare = { ...m, plants: {}, plantingAreas: {} };
    expect(sheetToSvg(m, 's').length).toBeGreaterThan(sheetToSvg(bare, 's').length + 2000);
    const bytes = (x: SceneModel) => sheetsToPdf(x, ['s']).length;
    expect(bytes(m)).toBeGreaterThan(bytes(bare) + 1000);
    expect(viewToDxf(m, m.views.v)).toContain('LWPOLYLINE');
  });

  it('Convert to Plants leaves the placement of the drawing where it was', () => {
    load(emptyModel());
    s().placeCatalogObject('landscape-tree-proposed-5m', [40_000, 0]);
    s().placeCatalogObject('landscape-shrub-1m', [10_000, 8000]);
    const before = planPlacementOrigin(s().model, plan())!;
    s().clearSelection();
    s().convertToPlants();
    const after = planPlacementOrigin(s().model, plan())!;
    // The crown of the object is an octagon, the plant's a circle round it.
    expect(Math.hypot(after[0] - before[0], after[1] - before[1])).toBeLessThan(250);
  });
});

describe('the DXF layers of a plant', () => {
  it.each(['existing', 'proposed', 'demolition'] as const)('%s: fills and lines are on Objects under every renovation filter', (renovation) => {
    const m = emptyModel();
    m.plants = { p1: plant({ renovation }) };
    let drawn = 0;
    for (const renovationFilterId of [undefined, ...Object.keys(m.renovationFilters ?? {})]) {
      const dxf = viewToDxf(m, plan(renovationFilterId ? { renovationFilterId } : {}));
      const lines = dxf.split(/\r?\n/);
      const from = lines.indexOf('ENTITIES');
      const on = lines.flatMap((l, i) => (i > from && (l === 'HATCH' || l === 'LWPOLYLINE' || l === 'LINE') ? [lines.slice(i, i + 14)[lines.slice(i, i + 14).findIndex((x) => x.trim() === '8') + 1]] : []));
      drawn += on.length;
      expect([...new Set(on)].filter((l) => l !== 'Objects')).toEqual([]);
    }
    expect(drawn).toBeGreaterThan(5);
  });
});

describe('the status of planting in the IFC file', () => {
  it('a tree to remove says so, also when nothing else has a status', () => {
    const m = emptyModel();
    m.plants = { p1: plant({ renovation: 'demolition' }) };
    m.plantingAreas = { a1: area({ renovation: 'proposed' }) };
    const text = exportIfcModel(m, { timestamp: new Date(0), projectName: 'P' }).text;
    expect(text).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('DEMOLISH')");
    expect(text).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('NEW')");
    expect(text).toContain("'Ownplan_GeographicElement'");
    // Nothing is said of a model that uses no status.
    delete m.plants.p1.renovation;
    delete m.plantingAreas.a1.renovation;
    expect(exportIfcModel(m, { timestamp: new Date(0), projectName: 'P' }).text).not.toContain("'Status'");
  });
});

describe('what planting stands on', () => {
  it('an area on its storey lies at the floor, skin and plants, with a terrain below; a file keeps the choice', () => {
    const m = site();
    m.plantingAreas = { a1: area({ levelId: L1, standsOn: 'drape' }), a2: area({ id: 'a2', levelId: L1, standsOn: 'level' }) };
    const zs = (id: string) => {
      const skin = plantingSkin(m, m.plantingAreas![id])!.positions;
      return [areaPlants(m, m.plantingAreas![id]).data[2], skin[2]];
    };
    expect(zs('a1')).toEqual([-500, -500 + SKIN_LIFT]);
    expect(zs('a2')).toEqual([3000, 3000 + SKIN_LIFT]);
    const back = deserializeModel(serializeModel(m));
    expect([back.plantingAreas!.a1.standsOn, back.plantingAreas!.a2.standsOn]).toEqual(['drape', 'level']);
    (m.plantingAreas.a2 as { standsOn: unknown }).standsOn = 'air';
    expect(deserializeModel(serializeModel(m)).plantingAreas!.a2.standsOn).toBeUndefined();
  });

  it('what is drawn on an upper storey stands on its slab, on the ground storey on the terrain', () => {
    load(site(), { activeLevelId: L1 });
    s().startPlantTool();
    s().clickPlantTool([0, 0]);
    s().addPlantingArea(rect(0, 0, 5000, 5000));
    useStore.setState({ activeLevelId: LEVEL_0_ID });
    s().startPlantTool();
    s().clickPlantTool([0, 0]);
    s().addPlantingArea(rect(0, 0, 5000, 5000));
    expect(plants().map((p) => plantZ(s().model, p))).toEqual([3000, -500]);
    expect(areas().map((a) => plantingSkin(s().model, a)!.positions[2] - SKIN_LIFT)).toEqual([3000, -500]);
    // Nothing is written that the user did not choose.
    expect([...plants(), ...areas()].some((r) => ('boundary' in r ? r.standsOn : r.ground) !== undefined)).toBe(false);
  });

  it('beside the slab of its storey, or with none, what is drawn stands on the terrain', () => {
    load(site(1500), { activeLevelId: L1 });
    s().startPlantTool();
    for (const x of [0, -3000]) s().clickPlantTool([x, 0]);
    for (const x of [0, 40_000]) s().addPlantingArea(rect(x, 0, 5000, 5000));
    const at = () => [...plants().map((p) => plantZ(s().model, p)), ...areas().map((a) => plantingSkin(s().model, a)!.positions[2] - SKIN_LIFT)];
    expect(at()).toEqual([1500, -500, 1500, -500]);
    load({ ...s().model, extrusions: {} });
    expect(at()).toEqual([-500, -500, -500, -500]);
  });

  it('a paste on another storey stands there as what is drawn there; a choice of the user stays', () => {
    const m = site();
    m.plantingAreas = { a1: area() };
    m.plants = { p1: plant(), p2: plant({ id: 'p2', levelId: L1, ground: 'drape' }) };
    load(m);
    useStore.setState({ multiSelection: [{ kind: 'plantingArea', id: 'a1' }, { kind: 'plant', id: 'p1' }, { kind: 'plant', id: 'p2' }] });
    s().copySelection();
    useStore.setState({ activeLevelId: L1 });
    s().pasteClipboard();
    const bed = areas().find((a) => a.id !== 'a1')!;
    expect(bed.levelId).toBe(L1);
    expect(areaPlants(s().model, bed).data[2]).toBe(3000);
    expect(plants().slice(2).map((p) => plantZ(s().model, p))).toEqual([3000, -500]);
    // And back down.
    useStore.setState({ multiSelection: [{ kind: 'plantingArea', id: bed.id }], selection: null });
    s().copySelection();
    useStore.setState({ activeLevelId: LEVEL_0_ID });
    s().pasteClipboard();
    expect(areaPlants(s().model, areas()[2]).data[2]).toBe(-500);
  });

  it('follows a storey set in Properties and a deleted storey', () => {
    const m = site();
    m.plantingAreas = { a1: area() };
    m.plants = { p1: plant() };
    load(m, { multiSelection: [{ kind: 'plantingArea', id: 'a1' }, { kind: 'plant', id: 'p1' }] });
    s().assignSelectionLevel(L1);
    expect([areas()[0].levelId, plants()[0].levelId]).toEqual([L1, L1]);
    expect([areaPlants(s().model, areas()[0]).data[2], plantZ(s().model, plants()[0])]).toEqual([3000, 3000]);
    s().deleteLevel(L1);
    // The slab came down to the ground storey with them.
    expect([areaPlants(s().model, areas()[0]).data[2], plantZ(s().model, plants()[0])]).toEqual([0, 0]);
  });

  it.each(['plant', 'plantingArea'] as const)('the row of a %s names what it stands on, and takes a choice and its end', (kind) => {
    const m = site();
    m.plantingAreas = { a1: area({ levelId: L1 }) };
    m.plants = { p1: plant({ levelId: L1 }) };
    const id = kind === 'plant' ? 'p1' : 'a1';
    load(m, { selection: { kind, id } });
    render(<SelectionSettingsPanel />);
    const row = screen.getByLabelText<HTMLSelectElement>('Stands on');
    const shown = () => row.selectedOptions[0].textContent;
    const rec = () => (kind === 'plant' ? { on: plants()[0].ground, has: 'ground' in plants()[0] } : { on: areas()[0].standsOn, has: 'standsOn' in areas()[0] });
    expect([...row.options].map((o) => o.textContent)).toEqual(['Auto: slab', 'Terrain', 'Storey']);
    expect(shown()).toBe('Auto: slab');
    // The slab goes: the row says so, the record is untouched.
    act(() => s().deleteExtrusion('slab'));
    expect([shown(), rec().has]).toEqual(['Auto: terrain', false]);
    fireEvent.change(row, { target: { value: 'level' } });
    expect([shown(), rec().on]).toEqual(['Storey', 'level']);
    fireEvent.change(row, { target: { value: 'drape' } });
    expect([shown(), rec().on]).toEqual(['Terrain', 'drape']);
    act(() => s().undo());
    act(() => s().undo());
    act(() => s().undo());
    expect(shown()).toBe('Auto: slab');
    fireEvent.change(row, { target: { value: 'drape' } });
    expect([shown(), rec().on]).toEqual(['Terrain', 'drape']);
    fireEvent.change(row, { target: { value: '' } });
    expect([shown(), rec().has]).toEqual(['Auto: slab', false]);
  });
});

describe('Convert to Plants', () => {
  const stored = () => plants().map((p) => [plantZ(s().model, p), p.ground, p.baseOffset]);

  it.each([3000, 900])('writes nothing on a tree of the slab at %i, nor on one standing on the terrain', (elevation) => {
    const m = site(elevation);
    m.terrains.t = flat(40);
    load(m, { activeLevelId: L1 });
    s().placeCatalogObject('landscape-tree-proposed-3m', [0, 0]);
    useStore.setState({ activeLevelId: LEVEL_0_ID });
    s().placeCatalogObject('landscape-tree-proposed-3m', [40_000, 0]);
    s().clearSelection();
    s().convertToPlants();
    expect(stored()).toEqual([[elevation, undefined, undefined], [40, undefined, undefined]]);
  });

  it('names the storey for one that stood on it clear of the terrain, so that it stays up there', () => {
    load(site());
    s().placeCatalogObject('landscape-tree-proposed-3m', [40_000, 0]);
    s().clearSelection();
    s().convertToPlants();
    expect(stored()).toEqual([[0, 'level', undefined]]);
  });

  it('keeps the height of one set clear of the terrain', () => {
    load(site());
    const id = s().placeCatalogObject('landscape-tree-proposed-3m', [0, 0])!;
    const m = structuredClone(s().model);
    for (const mid of m.componentDefs[m.groups[id].defId].memberIds) if (m.extrusions[mid]) m.extrusions[mid].baseOffset = (m.extrusions[mid].baseOffset ?? 0) + 700;
    load(m);
    s().clearSelection();
    s().convertToPlants();
    expect(plants()[0]).toMatchObject({ ground: 'level', baseOffset: 700 });
  });

  it('leaves objects on locked and hidden layers, and hidden ones, as they are, and says how many', () => {
    load(emptyModel());
    const ids = [0, 1, 2, 3].map((i) => s().placeCatalogObject('landscape-shrub-1m', [i * 5000, 0])!);
    const m = structuredClone(s().model);
    const base = Object.values(m.layers)[0];
    m.layers.lock = { ...base, id: 'lock', name: 'Locked', locked: true };
    m.layers.off = { ...base, id: 'off', name: 'Off' };
    m.groups[ids[0]].layerId = 'lock';
    m.groups[ids[1]].layerId = 'off';
    load(m, { hiddenLayerIds: { off: true }, hiddenElementIds: { [ids[2]]: true } });
    s().clearSelection();
    const command = getCommand('model.convertToPlants')!;
    act(() => command.run(s()));
    expect(plants()).toHaveLength(1);
    expect(Object.keys(s().model.groups).sort()).toEqual(ids.slice(0, 3).sort());
    expect(s().notice).toContain('3 objects');
    expect(command.enabled!(s())).toBe(false);
  });
});

describe('the estimated number of plants', () => {
  it.each([
    ['a narrow bed', area({ boundary: rect(0, 0, 50_000, 1000), density: 4, edgeSoftness: 500 })],
    ['a wide field', area({ boundary: rect(0, 0, 141_000, 141_000), density: 2, edgeSoftness: 20_000 })],
    ['one with a hole, turned', area({ boundary: [[0, 0], [40_000, 20_000], [20_000, 60_000], [-20_000, 40_000]], holes: [[[0, 20_000], [0, 30_000], [10_000, 30_000], [10_000, 20_000]]], density: 4, edgeSoftness: 3000 })],
  ])('%s agrees with the plants of the model beside a soft edge', (_, a) => {
    const said = plantCounts(a).reduce((n, c) => n + c.count, 0);
    const held = areaPlants(emptyModel(), a).count;
    expect(Math.abs(said - held) / held).toBeLessThan(0.06);
  });
});

describe('the planting schedule without its size column', () => {
  it('counts the plants of one species on one row', () => {
    const m = emptyModel();
    m.plants = { p1: plant(), p2: plant({ id: 'p2', height: 7000 }), p3: plant({ id: 'p3', renovation: 'demolition' }) };
    expect(docScheduleTable(m, 'planting', ['name', 'qty']).rows).toEqual([['Black Maple', '3']]);
    expect(docScheduleTable(m, 'planting', ['name', 'status', 'qty']).rows).toEqual([['Black Maple', 'Retain', '2'], ['Black Maple', 'Remove', '1']]);
    expect(docScheduleTable(m, 'planting', ['name', 'size', 'qty']).rows).toHaveLength(2);
  });
});

describe('the species picker', () => {
  it('Enter takes the species and leaves the key to nothing else, so the list stays closed', () => {
    render(<SpeciesPicker value="acer-nigrum" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Species' }));
    // fireEvent answers false when the default action was prevented.
    expect(fireEvent.keyDown(screen.getByLabelText('Search species'), { key: 'Enter' })).toBe(false);
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('Cut and Paste', () => {
  it('puts the same plant back; a second paste varies as a copy does', () => {
    load(site());
    s().setToolDefaults('plant', { vary: 'size' });
    const m = structuredClone(s().model);
    m.plants = { p1: plant({ mark: 'T3', rotation: 1 }) };
    load(m, { selection: { kind: 'plant', id: 'p1' } });
    s().cutSelection();
    expect(plants()).toHaveLength(0);
    s().pasteClipboard();
    expect(plants()[0]).toMatchObject({ mark: 'T3', height: 10_000, rotation: 1, seed: 1 });
    s().pasteClipboard();
    expect(plants()[1].seed).not.toBe(1);
    expect(plants()[1].rotation).not.toBe(1);
  });
});

describe('renaming from the Navigator', () => {
  it('a plant and a room start from their own name, without the mark or number', () => {
    const m = emptyModel();
    m.plants = { p1: plant({ mark: 'T3' }) };
    m.rooms = { r1: { id: 'r1', name: 'Kitchen', number: '04', levelId: LEVEL_0_ID, at: [0, 0] } as never };
    const all = (ns: NavNode[]): NavNode[] => ns.flatMap((n) => [n, ...all(n.children ?? [])]);
    const rows = all(typeLensNodes(m));
    expect(rows.find((n) => n.key === 'el:p1')).toMatchObject({ label: 'T3 Black Maple', name: 'Black Maple' });
    expect(rows.find((n) => n.key === 'el:r1')).toMatchObject({ label: '04 Kitchen', name: 'Kitchen' });
    render(<RenameInput initial="Black Maple" onDone={() => {}} />);
    expect(screen.getByDisplayValue('Black Maple')).toBeInTheDocument();
  });
});

describe('the finish of imported parts on load', () => {
  it('drops or clamps what does not read and keeps a valid one unchanged', () => {
    const m = emptyModel();
    const mesh = { positions: '', indices: '' } as never;
    const good: ImportedPartFinish = { metalness: 0.5, roughness: 0.2, clearCoat: 1, emissive: '#ff8800', emissiveStrength: 4, maps: { normal: 0 } };
    const raw = [
      { mesh, finish: { roughness: 'x', emissive: 'nope' } },
      { mesh, material: 5, tint: 'red', finish: { metalness: 2, roughness: -1, emissive: 'nope', emissiveStrength: 'q', normalScale: null, maps: { normal: 3, occlusion: 0, metalRough: 'a' } } },
      { mesh, material: 'Paint', tint: '#102030', finish: good },
    ];
    m.importedModelDefs.d = { id: 'd', fileName: 'a.glb', format: 'glb', parts: raw as never, textures: [{ mime: 'image/png', data: '' }], rev: 'r' };
    const { parts } = deserializeModel(serializeModel(m)).importedModelDefs.d;
    expect(parts[0]).toEqual({ mesh });
    expect(parts[1]).toEqual({ mesh, finish: { metalness: 1, roughness: 0, maps: { occlusion: 0 } } });
    expect(parts[2]).toEqual(raw[2]);
  });
});
