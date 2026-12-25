// @vitest-environment jsdom
/**
 * Starter door and window library and the opening demo room (v81, doors and
 * windows as object types, stage 6). The three starter types are built through
 * store actions as ordinary object Spaces; each is flexed on door widths
 * 700 / 920 / 1200 and window widths 600 / 1800 / 3000 at 90 and 270 mm walls,
 * and every part must stay inside the hole (along the opening and sill to
 * head; across the wall too, except the handle and the sill board, which
 * project past the wall faces by design) as a closed solid of positive volume.
 * Glass carries its opacity; Bars 0, 1 and 4 give that many glazing bars.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hostedOpenings } from './helpers/hostedOpening';
import { useStore } from '@state/store';
import { snapshotObjectType } from '@state/slices/objectSpace';
import { STARTER_NAMES, DEMO_WALL_NAME, isDemoWall, type StarterOpeningLibrary } from '@state/slices/openingLibrary';
import {
  buildExtrusionMesh,
  clearOpeningTypeCache,
  evaluateOpeningType,
  openingHostFrame,
  openingTypePlanLocal,
  resolveOpeningObject,
  type Id,
  type MeshData,
  type OpeningKind,
  type OpeningObjectType,
} from '@core/index';
import { closedFaults, volume } from './helpers/closedMesh';
import { LEAF_WIDTH_SLACK, leafOutlineStray, leafOutlineWidth } from './helpers/catalogFlex';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

let lib: StarterOpeningLibrary;
let home: Id;
let types: Record<keyof StarterOpeningLibrary, OpeningObjectType>;

const typeOf = (spaceId: Id, kind: OpeningKind): OpeningObjectType => {
  const sp = s().spaces[spaceId];
  const em = s().inactiveSpaceData[spaceId]?.model;
  expect(em).toBeDefined();
  const snap = snapshotObjectType(em!, sp.name)!;
  expect(snap).not.toBeNull();
  return { id: spaceId, name: sp.name, kind, rev: snap.rev, ...(kind === 'door' ? { operation: 'hinged' as const } : {}), def: snap.def };
};

beforeAll(() => {
  useStore.setState(INITIAL_STATE, true);
  home = s().activeSpaceId;
  lib = s().addStarterOpeningLibrary()!;
  types = {
    door: typeOf(lib.door, 'door'),
    fixed: typeOf(lib.fixed, 'window'),
    casement: typeOf(lib.casement, 'window'),
  };
});
afterEach(() => clearOpeningTypeCache());

type Box = { min: [number, number, number]; max: [number, number, number] };
const bboxOf = (mesh: MeshData): Box => {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], mesh.positions[i + k]);
      max[k] = Math.max(max[k], mesh.positions[i + k]);
    }
  return { min, max };
};

/** A def member's name from a part key (`memberId`, `memberId#copy` or `memberId:section`). */
const partName = (type: OpeningObjectType, key: string): string => {
  const id = key.split('#')[0].split(':')[0];
  return type.def.extrusions[id]?.name ?? type.def.revolves[id]?.name ?? id;
};

const varOf = (type: OpeningObjectType, name: string): Id => {
  const g = Object.values(type.def.groups)[0];
  const v = Object.values(g.variables ?? {}).find((x) => x.name === name);
  expect(v, name).toBeDefined();
  return v!.id;
};

const EPS = 1e-6;
const PROJECTING = new Set(['Handle', 'Sill Board']);

describe('starter opening library', () => {
  it('adds three hosted object Spaces, returns to the model and sets the tool types', () => {
    expect(s().activeSpaceId).toBe(home);
    expect(s().spaces[lib.door]).toMatchObject({ name: STARTER_NAMES.door, object: { host: 'door' } });
    expect(s().spaces[lib.fixed]).toMatchObject({ name: STARTER_NAMES.fixed, object: { host: 'window' } });
    expect(s().spaces[lib.casement]).toMatchObject({ name: STARTER_NAMES.casement, object: { host: 'window' } });
    expect(s().toolDefaults.openingType).toEqual({ door: lib.door, window: lib.fixed });
    // A second run reuses them.
    expect(s().addStarterOpeningLibrary()).toEqual(lib);
    expect(Object.values(s().spaces).filter((sp) => sp.object?.host)).toHaveLength(3);
  });

  it('the types carry the friendly per-opening variables', () => {
    const names = (t: OpeningObjectType) =>
      Object.values(Object.values(t.def.groups)[0].variables ?? {})
        .filter((v) => !v.hidden)
        .map((v) => v.name)
        .sort();
    expect(names(types.door)).toEqual(['Frame', 'Handle Height', 'Height', 'Leaf Thickness', 'OpenAngle', 'WallThickness', 'Width'].sort());
    expect(names(types.fixed)).toEqual(['Frame', 'Glass Thickness', 'Height', 'Overhang', 'Sill Board', 'WallThickness', 'Width'].sort());
    expect(names(types.casement)).toEqual(
      ['Bar Width', 'Bars', 'Frame', 'Glass Thickness', 'Height', 'OpenAngle', 'Sash', 'Sash Depth', 'WallThickness', 'Width'].sort(),
    );
  });

  const cases: { key: keyof StarterOpeningLibrary; widths: number[]; height: number; parts: number }[] = [
    { key: 'door', widths: [700, 920, 1200], height: 2100, parts: 5 },
    { key: 'fixed', widths: [600, 1800, 3000], height: 1200, parts: 6 },
    { key: 'casement', widths: [600, 1800, 3000], height: 1500, parts: 4 + 6 + 1 },
  ];
  for (const c of cases)
    it(`${c.key}: every part stays in the hole as a closed solid at each width and wall`, () => {
      const type = types[c.key];
      let done = 0;
      for (const width of c.widths)
        for (const thickness of [90, 270]) {
          const parts = evaluateOpeningType(type, { width, height: c.height, thickness }, undefined, s().model.parameters, { closed: true });
          expect(parts.length, `${c.key} ${width}/${thickness}`).toBe(c.parts);
          for (const p of parts) {
            const name = partName(type, p.key);
            const b = bboxOf(p.mesh);
            const where = `${c.key} ${name} at ${width}/${thickness}`;
            expect(b.min[0], where).toBeGreaterThanOrEqual(-EPS);
            expect(b.max[0], where).toBeLessThanOrEqual(width + EPS);
            expect(b.min[2], where).toBeGreaterThanOrEqual(-EPS);
            expect(b.max[2], where).toBeLessThanOrEqual(c.height + EPS);
            if (!PROJECTING.has(name)) {
              expect(b.min[1], where).toBeGreaterThanOrEqual(-thickness / 2 - EPS);
              expect(b.max[1], where).toBeLessThanOrEqual(thickness / 2 + EPS);
            }
            expect(closedFaults(p.mesh, true), where).toEqual([]);
            expect(volume(p.mesh), where).toBeGreaterThan(0);
          }
          done++;
        }
      expect(done).toBe(c.widths.length * 2);
    });

  it('the door leaf fills the frame closed and stands 30 degrees ajar in 3D', () => {
    const t = types.door;
    const host = { width: 920, height: 2040, thickness: 110 };
    const leafOf = (closed: boolean) => {
      const parts = evaluateOpeningType(t, host, undefined, s().model.parameters, { closed });
      return bboxOf(parts.find((p) => partName(t, p.key) === 'Leaf')!.mesh);
    };
    const shut = leafOf(true);
    expect(shut.min[0]).toBeCloseTo(50, 6);
    expect(shut.max[0]).toBeCloseTo(870, 6);
    expect(shut.min[1]).toBeCloseTo(-20, 6);
    expect(shut.max[2]).toBeCloseTo(1990, 6);
    const ajar = leafOf(false);
    expect(ajar.max[1]).toBeGreaterThan(400); // 820 * sin 30 = 410 past the hinge
    // The handle swings with the leaf.
    const handle = bboxOf(
      evaluateOpeningType(t, host, undefined, s().model.parameters).find((p) => partName(t, p.key) === 'Handle')!.mesh,
    );
    expect(handle.max[1]).toBeGreaterThan(300);
  });

  it('glass carries an opacity below 1', () => {
    for (const key of ['fixed', 'casement'] as const) {
      const parts = evaluateOpeningType(types[key], { width: 1200, height: 1200, thickness: 110 }, undefined, s().model.parameters);
      const glass = parts.filter((p) => partName(types[key], p.key) === 'Glass');
      expect(glass).toHaveLength(1);
      expect(glass[0].opacity).toBeLessThan(1);
      expect(glass[0].opacity).toBeCloseTo(0.3, 6);
      for (const p of parts.filter((q) => partName(types[key], q.key) !== 'Glass')) expect(p.opacity).toBe(1);
    }
  });

  it('Bars 0, 1 and 4 give that many glazing bars, spread evenly over the pane', () => {
    const t = types.casement;
    const bars = varOf(t, 'Bars');
    for (const n of [0, 1, 4]) {
      const parts = evaluateOpeningType(t, { width: 1800, height: 1500, thickness: 110 }, { [bars]: n }, s().model.parameters, {
        closed: true,
      });
      const barParts = parts.filter((p) => partName(t, p.key) === 'Glazing Bar');
      expect(barParts, `Bars ${n}`).toHaveLength(n);
      // Pane from 100 to 1700 (Frame 50 + Sash 50 each side): bar centres at 100 + i * 1600 / (n + 1).
      const centres = barParts.map((p) => {
        const b = bboxOf(p.mesh);
        return (b.min[0] + b.max[0]) / 2;
      });
      centres.sort((a, b) => a - b);
      centres.forEach((cx, i) => expect(cx).toBeCloseTo(100 + ((i + 1) * 1600) / (n + 1), 4));
    }
  });

  it('the casement sash swings as one about the hinge jamb', () => {
    const t = types.casement;
    const open = varOf(t, 'OpenAngle');
    const parts = evaluateOpeningType(t, { width: 1200, height: 1200, thickness: 110 }, { [open]: 90 }, s().model.parameters);
    const sash = parts.filter((p) => !partName(t, p.key).startsWith('Jamb') && !['Head', 'Sill'].includes(partName(t, p.key)));
    expect(sash).toHaveLength(7); // 2 stiles, 2 rails, glass, 2 bars
    let reach = -Infinity;
    for (const p of sash) {
      const b = bboxOf(p.mesh);
      // Turned a quarter about the hinge (x = Frame, y = -Sash Depth / 2): the
      // sash depth now lies along X behind the hinge line, its width out on +Y.
      expect(b.min[0]).toBeGreaterThanOrEqual(-EPS);
      expect(b.max[0]).toBeLessThanOrEqual(50 + EPS);
      reach = Math.max(reach, b.max[1]);
    }
    expect(reach).toBeCloseTo(1100 - 25, 4); // the far stile, a sash width (1100) out
    const right = bboxOf(sash.find((p) => partName(t, p.key) === 'Sash Stile Right')!.mesh);
    expect(right.max[1]).toBeCloseTo(1075, 4);
  });
});

describe('starter types stay editable', () => {
  it('flexing the door editor moves its leaf and handle with Width', () => {
    s().switchSpace(lib.door);
    const MODEL = { kind: 'model' } as const;
    const v = (name: string) => Object.values(s().model.variables!).find((x) => x.name === name)!.id;
    const member = (name: string) => Object.values(s().model.extrusions).find((e) => e.name === name)!;
    s().setVariableValue(MODEL, v('OpenAngle'), 0);
    s().setVariableValue(MODEL, v('Width'), 1000);
    const leaf = bboxOf(buildExtrusionMesh(s().model, member('Leaf'))!);
    const handle = bboxOf(buildExtrusionMesh(s().model, member('Handle'))!);
    expect(leaf.min[0]).toBeCloseTo(50, 6);
    expect(leaf.max[0]).toBeCloseTo(950, 6);
    expect(handle.min[0]).toBeCloseTo(950 - 180, 6);
    expect(handle.max[0]).toBeCloseTo(950 - 60, 6);
    expect(handle.min[2]).toBeCloseTo(1000, 6);
    s().switchSpace(home);
    // The rev moved, so a model that uses the type would re-snapshot it.
    expect(typeOf(lib.door, 'door').rev).not.toBe(types.door.rev);
  });
});

describe('opening demo room', () => {
  it('inserts one room with a typed door and three typed windows, in one undo step', () => {
    clearOpeningTypeCache();
    const before = s().history.past.length;
    const wallId = s().insertOpeningDemo()!;
    expect(wallId).toBeTruthy();
    expect(s().history.past.length).toBe(before + 1);
    const m = s().model;
    // Four single-run walls in one chain (v77), named 'Opening demo room 1..4'.
    const room = Object.values(m.walls).filter(isDemoWall);
    expect(room.map((w) => w.name).sort()).toEqual([1, 2, 3, 4].map((i) => `${DEMO_WALL_NAME} ${i}`));
    expect(room.every((w) => w.baseline.length === 2 && w.chainId === wallId)).toBe(true);
    const roomIds = new Set(room.map((w) => w.id));
    const openings = hostedOpenings(m).filter((o) => roomIds.has(o.wallId));
    expect(openings.map((o) => o.kind).sort()).toEqual(['door', 'window', 'window', 'window']);
    expect(new Set(openings.map((o) => o.width)).size).toBe(4);
    expect(new Set(openings.map((o) => o.typeId))).toEqual(new Set([lib.door, lib.fixed, lib.casement]));
    expect(Object.keys(m.openingTypes ?? {}).sort()).toEqual([lib.door, lib.fixed, lib.casement].sort());
    for (const o of openings) {
      const parts = resolveOpeningObject(m, o);
      expect(parts, o.id).not.toBeNull();
      expect(parts!.length).toBeGreaterThan(0);
    }
    // The starter door's plan leaf is its slab with a handle bump, never a hull across the handle.
    const door = openings.find((o) => o.kind === 'door')!;
    const f = openingHostFrame(m, door)!;
    const local = openingTypePlanLocal(m.openingTypes![door.typeId!], { width: f.width, height: f.height, thickness: f.thickness }, door.values, m.parameters, 'door');
    expect(local.leaves).toHaveLength(1);
    expect(leafOutlineStray(local.leaves[0])).toBeNull();
    expect(leafOutlineWidth(local.leaves[0]).excess).toBeLessThan(LEAF_WIDTH_SLACK);
    // A second insert is refused while the room is there; undo takes the room away.
    expect(s().insertOpeningDemo()).toBeNull();
    s().undo();
    expect(s().model.walls[wallId]).toBeUndefined();
  });

  it('a save and load keeps the room, and a second insert is still refused', () => {
    s().insertOpeningDemo();
    const names = Object.values(s().model.walls).filter(isDemoWall).map((w) => w.name).sort();
    expect(names).toHaveLength(4);
    s().loadJson(s().exportJson());
    const after = Object.values(s().model.walls).filter(isDemoWall);
    expect(after.map((w) => w.name).sort()).toEqual(names);
    const typed = Object.values(s().model.openings ?? {}).filter((o) => o.typeId);
    expect(typed).toHaveLength(4);
    expect(s().insertOpeningDemo()).toBeNull();
    expect(Object.values(s().model.walls).filter(isDemoWall)).toHaveLength(4);
  });
});
