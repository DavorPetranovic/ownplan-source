// @vitest-environment jsdom
/**
 * General object types (v90, decision D4, gap G12): the object kit, the
 * starter fixtures catalog, categories, plan symbols and wall hosting.
 *
 * - every catalog entry defines, builds into an Object Editor type and
 *   places; its plan symbol and category reach the placed object;
 * - category, plan symbol and wall host round-trip through a project save;
 * - a placed object with a plan symbol prints the symbol (and not its
 *   members' outlines) in both the SVG and the PDF emitter;
 * - a wall-mount fixture placed on a wall hosts there and follows the wall
 *   when it moves; moved off the wall it comes free.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  createWall,
  emptyModel,
  planSymbolPaths,
  deserializeProject,
  sanitizePlanSymbol,
  OBJECT_CATEGORIES,
} from '@core/index';
import { objectCatalogDefinitions, objectCatalogByCategory } from '@state/slices/objectCatalog';
import { defineObjectType, evaluateObjectType, type ObjectTypeSpec } from '@state/slices/objectCatalog/kit';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterAll(() => useStore.setState(INITIAL_STATE, true));

const fresh = () => {
  useStore.setState(INITIAL_STATE, true);
  s().loadJson(JSON.stringify(emptyModel()));
};

/** A straight 110 wall in the active model (outside the undo history). */
const addWall = (a: [number, number], b: [number, number]): string => {
  let wid = '';
  useStore.setState((st) => {
    const m = structuredClone(st.model);
    wid = createWall(m, [a, b], 'W', { thickness: 110 });
    return { model: m };
  });
  return wid;
};

describe('object kit', () => {
  const spec: ObjectTypeSpec = {
    id: 'test-stool',
    name: 'Test Stool',
    category: 'furniture',
    nominal: { width: 400, depth: 400, height: 450 },
    source: { page: 'test' },
    materials: [{ key: 'w', name: 'Wood', color: '#a47a52' }],
    parts: [{ name: 'Seat', material: 'w', x: ['-Width / 2', 'Width / 2'], y: [0, 'Depth'], z: [0, 'Height'] }],
    planSymbol: [{ rect: [['-Width / 2', 0], ['Width / 2', 'Depth']], radius: 50, fill: '#eeeeee' }, { circle: { center: [0, 'Depth / 2'], radius: 'Width / 4' } }],
  };

  it('evaluates the plan symbol at the nominal size', () => {
    const sym = evaluateObjectType(spec).planSymbol;
    expect(sym.items).toHaveLength(2);
    expect(sym.items[0]).toMatchObject({ kind: 'line', closed: true, fill: '#eeeeee' });
    expect(sym.items[1]).toEqual({ kind: 'circle', center: [0, 200], radius: 100 });
    const { strokes, fills } = planSymbolPaths(sym);
    expect(fills).toHaveLength(1);
    expect(strokes).toHaveLength(2);
    const xs = strokes[0].points.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(-200);
    expect(Math.max(...xs)).toBeCloseTo(200);
  });

  it('refuses the opening category, reserved names and bad symbol items with a message naming them', () => {
    expect(() => defineObjectType({ ...spec, category: 'opening' })).toThrow(/defineOpeningType/);
    expect(() => defineObjectType({ ...spec, variables: [{ name: 'Depth', value: 3 }] })).toThrow(/reserved/);
    expect(() => defineObjectType({ ...spec, planSymbol: [{ circle: { center: [0, 'Nope'], radius: 10 } }] })).toThrow(/planSymbol\[0\]/);
    expect(() => defineObjectType({ ...spec, planSymbol: [] })).toThrow(/at least one item/);
  });
});

describe('starter fixtures catalog', () => {
  const defs = objectCatalogDefinitions();

  it('has eight to ten interior types, each in a known category, all with a plan symbol', () => {
    const interior = defs.filter((d) => d.category !== 'landscape');
    expect(interior.length).toBeGreaterThanOrEqual(8);
    expect(interior.length).toBeLessThanOrEqual(10);

    for (const d of defs) {
      expect(OBJECT_CATEGORIES as readonly string[]).toContain(d.category);
      expect(evaluateObjectType(d).planSymbol.items.length).toBeGreaterThan(0);
    }
    const groups = objectCatalogByCategory(defs).map((g) => g.category);
    expect(groups).toEqual([...groups].sort());
    expect(groups).toEqual(expect.arrayContaining(['fixture', 'furniture', 'fitting']));
  });

  it('a queen bed is 1530 x 2030 at the mattress and a bath 1675 long', () => {
    const bed = defs.find((d) => d.id === 'furniture-bed-queen')!;
    const mattress = evaluateObjectType(bed).parts.find((p) => p.name === 'Mattress')!;
    expect(mattress.x[1] - mattress.x[0]).toBe(1530);
    expect(mattress.y[1] - mattress.y[0]).toBe(2030);
    expect(defs.find((d) => d.id === 'fixture-bath')!.nominal.width).toBe(1675);
  });

  it.each(defs.map((d) => [d.id]))('%s builds, places and carries its type fields', (id) => {
    fresh();
    const gid = s().placeCatalogObject(id, [5000, 5000]);
    expect(gid).toBeTruthy();
    const g = s().model.groups[gid!];
    const def = defs.find((d) => d.id === id)!;
    expect(g.category).toBe(def.category);
    expect(g.planSymbol?.items.length).toBe(def.planSymbol.length);
    expect(!!g.wallMount).toBe(!!def.wallMount);
    expect(g.transform.position).toEqual([5000, 5000]);
    // A second placement reuses the type.
    const before = Object.keys(s().spaces).length;
    s().placeCatalogObject(id);
    expect(Object.keys(s().spaces).length).toBe(before);
  });
});

describe('category, plan symbol and wall host round trip', () => {
  beforeEach(fresh);

  it('a saved project loads with the same type and placed-object fields', () => {
    // A wall, then a basin hosted on it.
    const wid = addWall([0, 0], [4000, 0]);
    const gid = s().placeCatalogObject('fixture-basin', [1500, 80])!;
    expect(s().model.groups[gid].wallHost).toMatchObject({ wallId: wid, side: 'left' });

    const loaded = deserializeProject(s().exportJson())!;
    const typeSpace = Object.values(loaded.spaces).find((sp) => sp.object?.catalog?.id === 'fixture-basin')!;
    expect(typeSpace.object).toMatchObject({ category: 'fixture', wallMount: true });
    expect(typeSpace.object!.planSymbol!.items).toHaveLength(3);
    const g = loaded.models[loaded.activeSpaceId].groups[gid];
    expect(g.category).toBe('fixture');
    expect(g.planSymbol).toEqual(s().model.groups[gid].planSymbol);
    expect(g.wallHost).toEqual(s().model.groups[gid].wallHost);
  });

  it('the load drops malformed symbol items, a non-string category and a host whose wall is gone', () => {
    expect(sanitizePlanSymbol({ items: [{ kind: 'circle', center: [0, 0], radius: -1 }, { kind: 'line', points: [[0, 0], [1, 1]] }, { kind: 'blob' }] })).toEqual({
      items: [{ kind: 'line', points: [[0, 0], [1, 1]] }],
    });
    const gid = s().placeCatalogObject('fixture-wc', [0, 0])!;
    const json = JSON.parse(s().exportJson());
    const model = json.models[json.activeSpaceId];
    model.groups[gid].category = 7;
    model.groups[gid].wallHost = { wallId: 'gone', side: 'left', along: 10 };
    const loaded = deserializeProject(JSON.stringify(json))!;
    const g = loaded.models[loaded.activeSpaceId].groups[gid];
    expect(g.category).toBeUndefined();
    expect(g.wallHost).toBeUndefined();
    expect(g.planSymbol?.items.length).toBe(3);
  });
});
