// @vitest-environment jsdom
/**
 * Review fixes on the AI-authored door and window catalog (v81):
 *  - a commit shares the opening type snapshots instead of cloning them, and
 *    the kit mints one helper per distinct formula;
 *  - the opening card keeps OpenAngle and the type's `card` variables on its
 *    main surface, folds the rest, and warns outside the type's size range;
 *  - the Object Editor folds hidden calculated helpers and mounts them only
 *    when opened;
 *  - a visible setting without limits is refused, and the flex gate tries
 *    every setting at its limits;
 *  - a project type is tied to its catalog definition by id and revision:
 *    rename, a user Space of the same name, delete and re-add, and Update.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import { createWall, emptyModel, type Id } from '@core/index';
import { defineOpeningType, definitionRevision, evaluateDefinition, partFault, type OpeningTypeSpec } from '@state/slices/openingCatalog/kit';
import { CATALOG_UPDATE_PREFIX, catalogTypeOptions, setCatalogSource } from '@state/slices/openingCatalog/slice';
import { OpeningProperties } from '@ui/panels/ToolProperties';
import { EditorVariablesSection } from '@ui/panels/VariablesSection';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

const spec: OpeningTypeSpec = {
  id: 'test-review-door',
  name: 'Test - Review Door',
  kind: 'door',
  nominal: { width: 900, height: 2040, wallThickness: 110 },
  range: { width: [700, 1000], height: [1900, 2400] },
  source: { page: 'test' },
  variables: [
    { name: 'Frame', value: 40, min: 20, max: 80, card: true },
    { name: 'Leaf', value: 40, min: 30, max: 60 },
    { name: 'Inset', value: 100, min: 50, max: 'Width / 4' },
  ],
  materials: [{ key: 'm', name: 'Timber', color: '#8a5a3c' }],
  parts: [
    // Two jambs of the same depth: their depth helpers share one formula.
    { name: 'Jamb Left', material: 'm', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'm', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    {
      name: 'Leaf',
      material: 'm',
      x: ['Frame', 'Width - Frame'],
      y: ['-Leaf / 2', 'Leaf / 2'],
      z: [0, 'Height - Inset / 10'],
      hinge: { about: ['Frame', 'Leaf / 2'], angle: 'OpenAngle' },
    },
  ],
};
const def = defineOpeningType(spec);

let wallId: Id;
beforeEach(() => {
  useStore.setState(INITIAL_STATE, true);
  setCatalogSource(() => [def]);
  const m = emptyModel();
  wallId = createWall(m, [[0, 0], [8000, 0]], 'W', { thickness: 110 });
  m.walls[wallId].height = 3000;
  useStore.setState({ model: m, history: { past: [], future: [] }, notice: null });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const addDoor = (distance = 1000, width = 900): Id =>
  s().addOpening({ wallId, segIndex: 0, distance, width, kind: 'door', headHeight: 2040 })!;
const editorModel = (spaceId: Id) => (spaceId === s().activeSpaceId ? s().model : s().inactiveSpaceData[spaceId]!.model);

describe('snapshots are shared, helpers are minted once per formula', () => {
  it('a commit keeps every opening type snapshot by reference (frozen in dev)', () => {
    const door = addDoor();
    const spaceId = s().adoptCatalogType(def.id, door)!;
    const before = s().model.openingTypes![spaceId];
    s().updateOpening(door, { width: 950 });
    expect(s().model.openings![door].width).toBe(950);
    expect(s().model.openingTypes![spaceId]).toBe(before);
    expect(s().history.past[s().history.past.length - 1].openingTypes![spaceId]).toBe(before);
    expect(Object.isFrozen(before.def)).toBe(true);
  });

  it('no two hidden helpers of a built type share a unit and a formula', () => {
    const spaceId = s().addCatalogType(def.id)!;
    const vars = Object.values(editorModel(spaceId).variables ?? {}).filter((v) => v.hidden && v.expr);
    const keys = vars.map((v) => `${v.unit}|${v.expr}`);
    expect(new Set(keys).size).toBe(keys.length);
    // The jambs' equal depths are one helper driving both links.
    const depth = vars.find((v) => v.bindings.filter((b) => b.target === 'linkDistance').length >= 2);
    expect(depth).toBeTruthy();
  });
});

describe('the opening card', () => {
  it('shows OpenAngle and the card variables, folds the rest, and warns outside the range', () => {
    const door = addDoor(1000, 1200);
    s().adoptCatalogType(def.id, door);
    const { container } = render(<OpeningProperties openingId={door} />);
    const fold = container.querySelector('details.sp-grp') as HTMLDetailsElement;
    expect(fold).toBeTruthy();
    expect(fold.querySelector('summary')!.textContent).toMatch(/Settings\s*2/);
    const labelsIn = (root: Element) => [...root.querySelectorAll('input[aria-label]')].map((i) => i.getAttribute('aria-label'));
    expect(labelsIn(fold)).toEqual(['Leaf', 'Inset']);
    const main = labelsIn(container).filter((l) => !labelsIn(fold).includes(l));
    expect(main).toEqual(expect.arrayContaining(['Open Angle', 'Frame', 'Width']));
    expect(screen.getByText(/Outside the type's sizes: Width 1200 \(made 700 to 1000\) mm\./)).toBeTruthy();
  });

  it('refuses more than three card variables', () => {
    const vars = [1, 2, 3, 4].map((i) => ({ name: `V${i}`, value: 10, min: 1, max: 20, card: true }));
    expect(() => defineOpeningType({ ...spec, variables: [...spec.variables!, ...vars] })).toThrow(/marked card/);
  });
});

describe('the Object Editor variable list', () => {
  it('folds hidden calculated helpers and mounts them only when opened', () => {
    const spaceId = s().addCatalogType(def.id)!;
    s().switchSpace(spaceId);
    const helpers = Object.values(s().model.variables ?? {}).filter((v) => v.hidden && v.expr);
    const { container } = render(<EditorVariablesSection />);
    const rows = () => container.querySelectorAll('.variable-row-group').length;
    const visible = Object.values(s().model.variables ?? {}).filter((v) => !(v.hidden && v.expr)).length;
    expect(rows()).toBe(visible);
    const fold = [...container.querySelectorAll('details.sp-grp')].find((d) => /Helpers/.test(d.textContent ?? '')) as HTMLDetailsElement;
    expect(fold.querySelector('summary')!.textContent).toMatch(new RegExp(`Helpers\\s*${helpers.length}`));
    act(() => {
      fold.open = true;
      fireEvent(fold, new Event('toggle'));
    });
    expect(rows()).toBe(visible + helpers.length);
  });
});

describe('limits on every setting', () => {
  it('refuses a visible mm or count variable without min and max; deg and hidden ones may go without', () => {
    expect(() => defineOpeningType({ ...spec, variables: [{ name: 'Rail', value: 100 }] })).toThrow(/"Rail" is set per opening, so it needs both min and max/);
    expect(() => defineOpeningType({ ...spec, variables: [{ name: 'Rail', value: 100, min: 50 }] })).toThrow(/needs both min and max/);
    expect(() =>
      defineOpeningType({ ...spec, variables: [{ name: 'Tilt', value: 10, unit: 'deg' }, { name: 'Inset', value: 100, hidden: true }, { name: 'Leaf', value: 40, min: 30, max: 60 }, { name: 'Frame', value: 40, min: 20, max: 80 }] }),
    ).not.toThrow();
  });

  it('a limit that lets a part invert is found by evaluating the setting at its max', () => {
    // Inset up to Width / 4 lowers the leaf head by Inset / 10: fine. A fixed max of 30000 inverts the leaf.
    const loose = defineOpeningType({ ...spec, variables: spec.variables!.map((v) => (v.name === 'Inset' ? { ...v, max: 30000 } : v)) });
    const at = (d: typeof loose) => evaluateDefinition(d, { width: 900, height: 2040, thickness: 110 }, { closed: true, values: { Inset: 1e9 } });
    expect(at(def).parts.every((p) => partFault(p) === null)).toBe(true);
    expect(at(loose).parts.map(partFault).some((f) => f && /inverted/.test(f))).toBe(true);
  });
});

describe('a project type is tied to its catalog definition', () => {
  it('matches by catalog id: a rename keeps it out of the Catalog group, and a user Space of that name is not taken for it', () => {
    const user = s().addOpeningObjectSpace('door');
    s().renameSpace(user, def.name);
    s().switchSpace(Object.keys(s().spaces).find((id) => !s().spaces[id].object)!);
    expect(catalogTypeOptions(s().spaces, 'door').map((o) => o.name)).toEqual([def.name]);
    const door = addDoor();
    const spaceId = s().adoptCatalogType(def.id, door)!;
    expect(spaceId).not.toBe(user);
    expect(s().model.openings![door].typeId).toBe(spaceId);
    expect(s().spaces[spaceId].object?.catalog).toEqual({ id: def.id, rev: definitionRevision(def) });
    expect(s().model.openingTypes![spaceId]).toMatchObject({ catalog: { id: def.id }, range: def.range });

    s().renameSpace(spaceId, 'Office front door');
    expect(catalogTypeOptions(s().spaces, 'door')).toEqual([]);
    const second = addDoor(4000);
    expect(s().adoptCatalogType(def.id, second)).toBe(spaceId);
  });

  it('re-adding a deleted type re-points the openings still drawing from its snapshot', () => {
    const door = addDoor();
    const old = s().adoptCatalogType(def.id, door)!;
    const frame = Object.values(s().model.openingTypes![old].def.groups)[0].variables!;
    const frameId = Object.values(frame).find((v) => v.name === 'Leaf')!.id;
    s().setOpeningValue(door, frameId, 50);
    s().deleteSpace(old);
    expect(s().spaces[old]).toBeUndefined();
    expect(s().model.openings![door].typeId).toBe(old); // still drawing from the snapshot
    expect(catalogTypeOptions(s().spaces, 'door').map((o) => o.name)).toEqual([def.name]);

    const fresh = s().adoptCatalogType(def.id)!;
    expect(fresh).not.toBe(old);
    const o = s().model.openings![door];
    expect(o.typeId).toBe(fresh);
    expect(s().model.openingTypes![old]).toBeUndefined();
    const leafId = Object.values(Object.values(s().model.openingTypes![fresh].def.groups)[0].variables!).find((v) => v.name === 'Leaf')!.id;
    expect(o.values).toEqual({ [leafId]: 50 });
  });

  it('offers Update from catalog when the definition changed, and the update rebuilds the type in place', () => {
    const door = addDoor();
    const spaceId = s().adoptCatalogType(def.id, door)!;
    const leafOld = Object.values(Object.values(s().model.openingTypes![spaceId].def.groups)[0].variables!).find((v) => v.name === 'Leaf')!.id;
    s().setOpeningValue(door, leafOld, 50);
    expect(catalogTypeOptions(s().spaces, 'door')).toEqual([]);

    // The type file is corrected: a deeper frame.
    const v2 = defineOpeningType({ ...spec, variables: spec.variables!.map((v) => (v.name === 'Frame' ? { ...v, value: 60 } : v)) });
    setCatalogSource(() => [v2]);
    expect(catalogTypeOptions(s().spaces, 'door')).toEqual([{ id: `${CATALOG_UPDATE_PREFIX}${spaceId}`, name: `Update ${def.name} from catalog` }]);

    expect(s().updateCatalogType(spaceId)).toBe(true);
    expect(s().spaces[spaceId].object?.catalog?.rev).toBe(definitionRevision(v2));
    expect(catalogTypeOptions(s().spaces, 'door')).toEqual([]);
    const snap = s().model.openingTypes![spaceId];
    const vars = Object.values(Object.values(snap.def.groups)[0].variables!);
    expect(vars.find((v) => v.name === 'Frame')!.value).toBe(60);
    const leafNew = vars.find((v) => v.name === 'Leaf')!.id;
    expect(s().model.openings![door].typeId).toBe(spaceId);
    expect(s().model.openings![door].values).toEqual({ [leafNew]: 50 });
  });
});
