// @vitest-environment jsdom
/**
 * Opening catalog in the Type picker, the type's operation, and the focused
 * demo (v81, AI-authored door and window types):
 *  - a kit definition states its operation; a door's reaches the opening's
 *    plan symbol through the type snapshot, a window's is recorded;
 *  - the Type select lists the project's types, then a Catalog group with the
 *    catalog types of that kind not yet in the project; picking one adds the
 *    Space once and assigns it in one undo step that Undo takes back whole;
 *  - `?demo=catalog&only=` lays out only the named types.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import { createWall, emptyModel, openingPlanSymbol, type Id } from '@core/index';
import { defineOpeningType, type OpeningTypeSpec } from '@state/slices/openingCatalog/kit';
import {
  CATALOG_DEMO_WALL_LENGTH,
  CATALOG_OPTION_PREFIX,
  catalogDemoLayout,
  catalogDemoOnly,
  catalogDemoPlan,
  catalogTypeOptions,
  isCatalogDemoWall,
  setCatalogSource,
} from '@state/slices/openingCatalog/slice';
import { redoProject, undoProject } from '@state/slices/spaces';
import { OpeningProperties, ToolProperties } from '@ui/panels/ToolProperties';
import fixedWindow from '@state/slices/openingCatalog/types/_example-fixed-window';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

const pairSpec: OpeningTypeSpec = {
  id: 'test-pair',
  name: 'Test - Door Pair',
  kind: 'door',
  operation: 'double',
  nominal: { width: 1600, height: 2040, wallThickness: 110 },
  source: { page: 'test' },
  variables: [{ name: 'Frame', value: 40, min: 20, max: 100 }],
  materials: [{ key: 'frame', name: 'Frame', color: '#8a5a3c' }],
  parts: [
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    // Two leaves, each turned by OpenAngle about its own jamb: the plan derives two swings from them.
    { name: 'Leaf Left', material: 'frame', x: ['Frame', 'Width / 2'], y: [-20, 20], z: [0, 'Height - Frame'], hinge: { about: ['Frame', 20], angle: 'OpenAngle' } },
    { name: 'Leaf Right', material: 'frame', x: ['Width / 2', 'Width - Frame'], y: [-20, 20], z: [0, 'Height - Frame'], hinge: { about: ['Width - Frame', 20], angle: '-OpenAngle' } },
  ],
};
const pair = defineOpeningType(pairSpec);
// A cased opening: the jambs alone.
const cased = defineOpeningType({ ...pairSpec, id: 'test-cased', name: 'Test - Cased Opening', operation: 'none', parts: pairSpec.parts.slice(0, 2) });

let wallId: Id;

/** Home model: one 8 m wall along +X, 200 thick, 3 m high, no history. */
beforeEach(() => {
  useStore.setState(INITIAL_STATE, true);
  setCatalogSource(() => [pair, cased, fixedWindow]);
  const m = emptyModel();
  wallId = createWall(m, [[0, 0], [8000, 0]], 'W', { thickness: 200 });
  m.walls[wallId].height = 3000;
  useStore.setState({ model: m, history: { past: [], future: [] }, notice: null });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const addDoor = (): Id => s().addOpening({ wallId, segIndex: 0, distance: 1000, width: 1600, kind: 'door', headHeight: 2100 })!;
const addWindow = (): Id =>
  s().addOpening({ wallId, segIndex: 0, distance: 4000, width: 1200, kind: 'window', sillHeight: 900, headHeight: 2100 })!;
const spacesNamed = (name: string) => Object.values(s().spaces).filter((sp) => sp.name === name);
const typeSelect = () => screen.getByLabelText('Type') as HTMLSelectElement;
const groupLabels = (sel: HTMLSelectElement) => [...sel.querySelectorAll('optgroup')].map((g) => g.label);
const groupOptions = (sel: HTMLSelectElement, label: string) =>
  [...(sel.querySelector(`optgroup[label="${label}"]`)?.querySelectorAll('option') ?? [])].map((o) => o.textContent);

describe('the type states its operation', () => {
  it('defineOpeningType takes an operation of its kind and refuses another', () => {
    expect(pair.operation).toBe('double');
    expect(() => defineOpeningType({ ...pairSpec, operation: 'casement' })).toThrow(/operation of a door must be one of hinged, double, sliding, sectional, none; got casement/);
    expect(() => defineOpeningType({ ...fixedWindow, operation: 'double' })).toThrow(/operation of a window/);
    const { operation: _drop, ...noOp } = pairSpec;
    expect(defineOpeningType(noOp).operation).toBeUndefined();
  });

  it("a door type's operation reaches the opening and its plan symbol; a window's is recorded on the type", () => {
    const door = addDoor();
    const win = addWindow();
    const pairSpace = s().adoptCatalogType(pair.id, door)!;
    const winSpace = s().adoptCatalogType(fixedWindow.id, win)!;
    expect(s().spaces[pairSpace].object?.operation).toBe('double');
    const m = s().model;
    expect(m.openingTypes![pairSpace].operation).toBe('double');
    expect(m.openings![door].doorStyle).toBe('double');
    // The plan comes from the 3D: two leaf outlines and two arcs, plus the two jambs cut.
    expect(openingPlanSymbol(m, m.openings![door])!.dashed).toHaveLength(2);
    expect(openingPlanSymbol(m, m.openings![door])!.solid).toHaveLength(4);
    expect(m.openingTypes![winSpace]).toMatchObject({ windowOperation: 'fixed' });
    expect(m.openingTypes![winSpace].operation).toBeUndefined();
    expect(m.openings![win].doorStyle).toBeUndefined();
    // A jambs-only type draws no leaf: its two jambs cut, no arc.
    s().adoptCatalogType(cased.id, door);
    expect(s().model.openings![door].doorStyle).toBe('none');
    const casedSym = openingPlanSymbol(s().model, s().model.openings![door])!;
    expect(casedSym.dashed).toEqual([]);
    expect(casedSym.solid).toHaveLength(2);
  });
});

describe('catalog types in the Type picker', () => {
  it('lists the catalog types of the kind the project does not hold yet', () => {
    expect(catalogTypeOptions(s().spaces, 'door').map((o) => o.id)).toEqual([`${CATALOG_OPTION_PREFIX}${cased.id}`, `${CATALOG_OPTION_PREFIX}${pair.id}`]);
    expect(catalogTypeOptions(s().spaces, 'window').map((o) => o.name)).toEqual([fixedWindow.name]);
    s().addCatalogType(pair.id);
    expect(catalogTypeOptions(s().spaces, 'door').map((o) => o.name)).toEqual([cased.name]);
  });

  it('picking a catalog entry on a door adds the Space once and assigns it; Undo takes back both, Redo brings both', () => {
    const door = addDoor();
    s().addCatalogType(cased.id); // a project type already there
    render(<OpeningProperties openingId={door} />);
    const sel = typeSelect();
    // Project types first (plain options), then the Catalog group with what is not in the project.
    expect([...sel.children].filter((c) => c.tagName === 'OPTION').map((o) => o.textContent)).toEqual(['None', cased.name]);
    expect(groupLabels(sel)).toEqual(['Catalog']);
    expect(groupOptions(sel, 'Catalog')).toEqual([pair.name]);

    const pastBefore = s().history.past.length;
    act(() => useStore.setState({ selectedOpeningId: door }));
    fireEvent.change(sel, { target: { value: `${CATALOG_OPTION_PREFIX}${pair.id}` } });
    expect(s().selectedOpeningId).toBe(door); // the build's Space switches leave the selection as it was
    expect(spacesNamed(pair.name)).toHaveLength(1);
    const spaceId = spacesNamed(pair.name)[0].id;
    expect(s().model.openings![door].typeId).toBe(spaceId);
    expect(s().model.openings![door].doorStyle).toBe('double');
    expect(s().history.past.length).toBe(pastBefore + 1);
    // Now a project type: listed with the project's, gone from the Catalog group, and selected.
    expect(typeSelect().value).toBe(spaceId);
    expect(groupLabels(typeSelect())).toEqual([]);

    act(() => undoProject(s, useStore.setState));
    expect(spacesNamed(pair.name)).toHaveLength(0);
    expect(s().model.openings![door].typeId).toBeUndefined();
    expect(s().model.openings![door].doorStyle).toBeUndefined();
    expect(s().model.openingTypes?.[spaceId]).toBeUndefined();
    expect(groupOptions(typeSelect(), 'Catalog')).toEqual([pair.name]);

    act(() => redoProject(s, useStore.setState));
    expect(spacesNamed(pair.name)).toHaveLength(1);
    expect(s().model.openings![door].typeId).toBe(spaceId);

    // Picking the same catalog type for a second door reuses the Space.
    const second = s().addOpening({ wallId, segIndex: 0, distance: 5000, width: 1600, kind: 'door', headHeight: 2100 })!;
    expect(s().adoptCatalogType(pair.id, second)).toBe(spaceId);
    expect(spacesNamed(pair.name)).toHaveLength(1);
  });

  it('on the Door tool card a catalog entry is added and becomes the tool type; Undo removes the new Space', () => {
    s().startOpeningTool('door');
    render(<ToolProperties />);
    expect(groupOptions(typeSelect(), 'Catalog')).toEqual([cased.name, pair.name]);
    fireEvent.change(typeSelect(), { target: { value: `${CATALOG_OPTION_PREFIX}${cased.id}` } });
    const spaceId = spacesNamed(cased.name)[0]?.id;
    expect(spaceId).toBeTruthy();
    expect(s().toolDefaults.openingType?.door).toBe(spaceId);
    expect(s().openingTool?.kind).toBe('door'); // still armed
    expect(typeSelect().value).toBe(spaceId);
    act(() => undoProject(s, useStore.setState));
    expect(spacesNamed(cased.name)).toHaveLength(0);
  });
});

describe('the focused catalog demo', () => {
  it('reads the only list from the query', () => {
    expect(catalogDemoOnly('?demo=catalog')).toBeUndefined();
    expect(catalogDemoOnly('?demo=catalog&only=')).toBeUndefined();
    expect(catalogDemoOnly('?demo=catalog&only=a,%20b,,c')).toEqual(['a', 'b', 'c']);
  });

  it('without only it is the full layout on four 44 m walls', () => {
    const plan = catalogDemoPlan([pair, cased, fixedWindow]);
    expect(plan.entries).toEqual(catalogDemoLayout([pair, cased, fixedWindow]));
    expect(plan.walls.map((w) => [w.row, w.y, w.length])).toEqual([
      [0, 0, CATALOG_DEMO_WALL_LENGTH],
      [1, 12000, CATALOG_DEMO_WALL_LENGTH],
      [2, 24000, CATALOG_DEMO_WALL_LENGTH],
      [3, 36000, CATALOG_DEMO_WALL_LENGTH],
    ]);
  });

  it('a row with more than ten entries gets a wall long enough for all of them, and every opening is placed', () => {
    const doors = Array.from({ length: 11 }, (_, i) =>
      defineOpeningType({ ...pairSpec, id: `test-door-${String(i).padStart(2, '0')}`, name: `Test - Door ${i}` }),
    );
    const plan = catalogDemoPlan([...doors, fixedWindow]);
    const row0 = plan.walls.find((w) => w.row === 0)!;
    expect(row0.length).toBe(2200 + 4400 * 11);
    expect(plan.walls.find((w) => w.row === 1)!.length).toBe(CATALOG_DEMO_WALL_LENGTH);
    for (const e of plan.entries) expect(e.x + e.width / 2, e.id).toBeLessThan(plan.walls.find((w) => w.row === e.row)!.length);

    setCatalogSource(() => [...doors, fixedWindow]);
    expect(s().insertCatalogDemo()).toBeTruthy();
    expect(s().notice).toBeNull();
    const openings = Object.values(s().model.openings ?? {});
    expect(openings).toHaveLength(24);
    expect(openings.every((o) => o.typeId)).toBe(true);
  });

  it('with only it lays the named types nominal and stretched on short packed walls and names unknown ids', () => {
    const one = catalogDemoPlan([pair, cased, fixedWindow], [pair.id]);
    expect(one.defs).toEqual([pair]);
    expect(one.missing).toEqual([]);
    expect(one.entries.map((e) => [e.id, e.row, e.x, e.y])).toEqual([
      [pair.id, 0, 2200, 0],
      [pair.id, 2, 2200, 6000],
    ]);
    expect(one.entries[1]).toMatchObject({ width: Math.round(1600 * 1.3), height: Math.round(2040 * 0.9) });
    expect(one.walls).toEqual([
      { row: 0, y: 0, length: 4400 },
      { row: 2, y: 6000, length: 4400 },
    ]);
    const mixed = catalogDemoPlan([pair, cased, fixedWindow], [cased.id, fixedWindow.id, pair.id, 'nope']);
    expect(mixed.missing).toEqual(['nope']);
    expect(mixed.walls.map((w) => [w.row, w.y, w.length])).toEqual([
      [0, 0, 8800],
      [1, 6000, 4400],
      [2, 12000, 8800],
      [3, 18000, 4400],
    ]);
    // Every opening sits inside its wall.
    for (const e of mixed.entries) {
      const w = mixed.walls.find((x) => x.row === e.row)!;
      expect(e.x + e.width / 2).toBeLessThan(w.length);
      expect(e.y).toBe(w.y);
    }
  });

  it('insertCatalogDemo(only) builds only those types', () => {
    expect(s().insertCatalogDemo([pair.id, 'nope'])).toBeTruthy();
    expect(s().notice).toMatch(/nope/);
    const walls = Object.values(s().model.walls).filter(isCatalogDemoWall);
    expect(walls).toHaveLength(2);
    const openings = Object.values(s().model.openings ?? {});
    expect(openings).toHaveLength(2);
    expect(openings.every((o) => o.typeId === spacesNamed(pair.name)[0].id && o.doorStyle === 'double')).toBe(true);
    expect(spacesNamed(cased.name)).toHaveLength(0);
    expect(spacesNamed(fixedWindow.name)).toHaveLength(0);
  });
});
