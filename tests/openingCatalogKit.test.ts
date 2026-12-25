// @vitest-environment jsdom
/**
 * Opening catalog kit, registry and demo (v81, AI-authored door and window
 * types). A hinged door definition with an off-origin hinge, an arrayed
 * moulding that swings with the leaf and a handle flexes through the store and
 * the resolver; formula errors name the part and the formula; the registry
 * leaves underscore files out; the demo lays every type on its row.
 */
import { catalogOpeningType, describeCatalogType, expectCatalogTypeFlexes, resolveCatalogType } from './helpers/catalogFlex';
import { afterAll, describe, expect, it } from 'vitest';
import { hostedOpenings } from './helpers/hostedOpening';
import { useStore } from '@state/store';
import { defineOpeningType, evaluateDefinition, fitSize, type CatalogBoxPart, type OpeningTypeSpec } from '@state/slices/openingCatalog/kit';
import { catalogDemoLayout, isCatalogDemoWall, setCatalogSource, CATALOG_DEMO_WALL_HEIGHT } from '@state/slices/openingCatalog/slice';
import { catalogDefinitions } from '@state/slices/openingCatalog';
import example from '@state/slices/openingCatalog/types/_example-fixed-window';
import { resolveOpeningObject } from '@core/index';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterAll(() => useStore.setState(INITIAL_STATE, true));

const doorSpec: OpeningTypeSpec = {
  id: 'test-ledged-door',
  name: 'Test - Ledged Door',
  kind: 'door',
  nominal: { width: 920, height: 2040, wallThickness: 110 },
  source: { page: 'test' },
  variables: [
    { name: 'OpenAngle', value: 30 },
    { name: 'Frame', value: 40, min: 20, max: 100 },
    { name: 'Leaf', value: 40, min: 30, max: 60 },
    { name: 'Ledges', value: 3, unit: 'count', min: 2, max: 5 },
  ],
  materials: [
    { key: 'frame', name: 'Frame', color: '#8a5a3c' },
    { key: 'leaf', name: 'Boards', color: '#b58a5e' },
    { key: 'ledge', name: 'Ledges', color: '#9a7048' },
    { key: 'steel', name: 'Steel', color: '#7d848b', metalness: 0.8 },
  ],
  parts: [
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    // The leaf hinges on its +Y edge at the left jamb, not at the origin.
    { name: 'Leaf', material: 'leaf', x: ['Frame', 'Width - Frame'], y: ['-Leaf / 2', 'Leaf / 2'], z: [10, 'Height - Frame'], hinge: { about: ['Frame', 'Leaf / 2'], angle: 'OpenAngle' } },
    {
      name: 'Ledge',
      material: 'ledge',
      x: ['Frame + 60', 'Width - Frame - 60'],
      y: ['Leaf / 2', 'Leaf / 2 + 25'],
      z: [250, 400],
      array: { axis: 'z', count: 'Ledges', spacing: '(Height - Frame - 660) / max(1, Ledges - 1)' },
      hinge: { about: ['Frame', 'Leaf / 2'], angle: 'OpenAngle' },
    },
    { name: 'Handle', material: 'steel', x: ['Width - Frame - 140', 'Width - Frame - 40'], y: ['Leaf / 2', 'Leaf / 2 + 60'], z: [1000, 1030], hinge: { about: ['Frame', 'Leaf / 2'], angle: 'OpenAngle' } },
  ],
};
const door = defineOpeningType(doorSpec);
const jamb = doorSpec.parts[0] as CatalogBoxPart;

describe('defineOpeningType', () => {
  it('names the part and the formula when a formula references an unknown name', () => {
    const bad = { ...doorSpec, parts: [{ ...jamb, x: [0, 'Frme'] as [number, string] }] };
    expect(() => defineOpeningType(bad)).toThrow(/part "Jamb Left" x\[1\] formula "Frme": Unknown name "Frme"/);
  });

  it('names the part on a parse error and an unknown function', () => {
    const syntax = { ...doorSpec, parts: [{ ...jamb, z: [0, 'Height *'] as [number, string] }] };
    expect(() => defineOpeningType(syntax)).toThrow(/part "Jamb Left" z\[1\] formula "Height \*"/);
    const fn = { ...doorSpec, parts: [{ ...jamb, z: [0, 'atan(Height)'] as [number, string] }] };
    expect(() => defineOpeningType(fn)).toThrow(/Unknown function "atan"/);
  });

  it('refuses unknown materials, reserved names and inverted boxes', () => {
    expect(() => defineOpeningType({ ...doorSpec, parts: [{ ...jamb, material: 'oak' }] })).toThrow(/unknown material "oak"/);
    expect(() => defineOpeningType({ ...doorSpec, variables: [{ name: 'Width', value: 1 }] })).toThrow(/reserved/);
    expect(() => defineOpeningType({ ...doorSpec, parts: [{ ...jamb, x: ['Frame', 0] }] })).toThrow(/x is empty or inverted/);
    // A window has no OpenAngle unless it declares one.
    const win = { ...doorSpec, kind: 'window' as const, variables: doorSpec.variables!.filter((v) => v.name !== 'OpenAngle') };
    expect(() => defineOpeningType(win)).toThrow(/Unknown name "OpenAngle"/);
  });

  it('evaluates formulas without the store, the leaf turned about its hinge', () => {
    const ev = evaluateDefinition(door, { width: 1000, height: 2100, thickness: 110 });
    const leaf = ev.parts.find((p) => p.name === 'Leaf')!;
    expect(leaf.x).toEqual([40, 960]);
    expect(leaf.angle).toBe(30);
    expect(leaf.pivot).toEqual([40, 20]);
    expect(evaluateDefinition(door, { width: 1000, height: 2100, thickness: 110 }, { closed: true }).variables.OpenAngle).toBe(0);
  });

  it('clamps sizes into the range, under a 3000 head', () => {
    expect(fitSize(example, 5000, 3000)).toEqual({ width: 3000, height: 2100, sill: 900 });
    expect(fitSize(door, 200, 2000)).toEqual({ width: 300, height: 2000, sill: 0 });
  });
});

describe('a hinged definition built through the store', () => {
  it('flexes, open and closed, the hinge and the arrayed ledges following the formulas', () => {
    // Three standard sizes and the four range corners, on two walls.
    const r = expectCatalogTypeFlexes(defineOpeningType({ ...doorSpec, id: 'test-ledged-door-ranged', name: 'Test - Ledged Door Ranged', range: { width: [800, 1100], height: [1900, 2300] } }), { log: false });
    expect(r.cases).toBe(14);
  });

  it('swings the leaf about its hinge line: at 90 degrees it lies along +Y from the hinge', () => {
    const parts = resolveCatalogType(door, { open: true, values: { OpenAngle: 90 } });
    const leaf = parts.find((p) => p.name === 'Leaf')!.bounds;
    // Hinge at (40, 20), on the leaf's +Y face; the leaf (840 long, 40 deep)
    // turned a quarter toward +Y: its old -Y face now lies at x = 80.
    expect(leaf.x[0]).toBeCloseTo(40, 3);
    expect(leaf.x[1]).toBeCloseTo(80, 3);
    expect(leaf.y[0]).toBeCloseTo(20, 3);
    expect(leaf.y[1]).toBeCloseTo(860, 3);
    // The ledges (on the +Y face) stay on the leaf, now on its -X side, stacked up Z.
    const ledges = parts.filter((p) => p.name === 'Ledge');
    expect(ledges).toHaveLength(3);
    for (const l of ledges) {
      expect(l.bounds.x[0]).toBeCloseTo(15, 3);
      expect(l.bounds.x[1]).toBeCloseTo(40, 3);
    }
    expect(new Set(ledges.map((l) => Math.round(l.bounds.z[0])))).toEqual(new Set([250, 250 + 670, 250 + 1340]));
    expect(describeCatalogType(door, { open: true })).toMatch(/Ledge\s+2\s+Ledges/);
  });

  it('is an ordinary hosted object Space with the friendly variables on the card', () => {
    const type = catalogOpeningType(door);
    expect(s().spaces[type.id]).toMatchObject({ name: door.name, object: { host: 'door' } });
    const visible = Object.values(Object.values(type.def.groups)[0].variables ?? {})
      .filter((v) => !v.hidden && !v.expr)
      .map((v) => v.name)
      .sort();
    expect(visible).toEqual(['Frame', 'Height', 'Leaf', 'Ledges', 'OpenAngle', 'WallThickness', 'Width']);
    // A second add finds the Space by name.
    expect(s().addOpeningTypeFromDefinition(door)).toBe(type.id);
  });
});

describe('registry and demo', () => {
  it('leaves underscore files out of the registry', () => {
    expect(catalogDefinitions().some((d) => d.id === example.id)).toBe(false);
  });

  it('inserts the demo rows with every opening typed, once, in one undo step', () => {
    setCatalogSource(() => [example, door]);
    const layout = catalogDemoLayout();
    expect(layout.map((e) => [e.id, e.row, e.x, e.y])).toEqual([
      [door.id, 0, 2200, 0],
      [example.id, 1, 2200, 12000],
      [door.id, 2, 2200, 24000],
      [example.id, 3, 2200, 36000],
    ]);
    expect(layout[2]).toMatchObject({ width: Math.round(920 * 1.3), height: Math.round(2040 * 0.9) });
    expect(layout[3]).toMatchObject({ width: 900, height: 1500, sill: 900 });

    const ids = s().addAllCatalogTypes();
    expect(Object.keys(ids).sort()).toEqual([door.id, example.id].sort());
    const before = s().history.past.length;
    const first = s().insertCatalogDemo();
    expect(first).toBeTruthy();
    expect(s().history.past.length).toBe(before + 1);
    const m = s().model;
    const walls = Object.values(m.walls).filter(isCatalogDemoWall);
    expect(walls).toHaveLength(4);
    expect(walls.every((w) => w.height === CATALOG_DEMO_WALL_HEIGHT)).toBe(true);
    const wallIds = new Set(walls.map((w) => w.id));
    const openings = hostedOpenings(m).filter((o) => wallIds.has(o.wallId));
    expect(openings).toHaveLength(4);
    for (const o of openings) {
      expect(o.typeId, o.id).toBeTruthy();
      expect(resolveOpeningObject(m, o)?.length ?? 0).toBeGreaterThan(0);
    }
    expect(s().insertCatalogDemo()).toBeNull();
    s().undo();
    expect(Object.values(s().model.walls).some(isCatalogDemoWall)).toBe(false);
  });
});
