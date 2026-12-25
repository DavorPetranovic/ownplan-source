// @vitest-environment jsdom
/**
 * Doors and windows as object types (v81), stage 2: types in the store. An
 * object Space hosted as a door is assigned to an opening (snapshot into
 * `model.openingTypes`), edited in its editor and brought back by the Space
 * switch in one undoable commit; a deleted type Space leaves the snapshot
 * drawing; copy-paste keeps the type; the schedule tells types apart; the
 * Door tool stamps its type; overrides; a load rebuilds snapshots.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  clearOpeningTypeCache,
  cloneInto,
  collectClipboard,
  createOpening,
  createWall,
  emptyModel,
  openingDocRows,
  resolveOpeningObject,
  type Id,
  type SceneModel,
} from '@core/index';
import { openingTypeEditableVariables, openingVariableLabel } from '@state/slices/openingTypes';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

let fx: OpeningTypeFixture;
let wallId: Id;

/** Home model: one 6 m wall along +X, 200 thick, 3 m high. */
const homeWithWall = (): void => {
  const m = emptyModel();
  wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
  m.walls[wallId].height = 3000;
  useStore.setState({ model: m, history: { past: [], future: [] }, openingTool: null, hiddenLayerIds: {}, notice: null });
};

const addDoor = (distance = 1000, width = 920): Id =>
  s().addOpening({ wallId, segIndex: 0, distance, width, kind: 'door', headHeight: 2100 })!;

const drawBox = (pts: [number, number][]): void => {
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
};

beforeEach(() => {
  useStore.setState(INITIAL_STATE, true);
  clearOpeningTypeCache();
  fx = buildOpeningTypeFixture();
  s().setSpaceObjectHost(fx.spaceId, 'door');
  homeWithWall();
});
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  clearOpeningTypeCache();
});

describe('opening types in the store', () => {
  it('assigns a type: snapshot in the model, typeId on the opening, parts resolve', () => {
    const id = addDoor();
    expect(resolveOpeningObject(s().model, s().model.openings![id])).toBeNull();
    s().setOpeningType(id, fx.spaceId);
    const m = s().model;
    expect(m.openings![id].typeId).toBe(fx.spaceId);
    expect(m.openingTypes?.[fx.spaceId]).toMatchObject({ id: fx.spaceId, kind: 'door', operation: 'hinged', rev: fx.type.rev });
    expect(m.openings![id].doorStyle).toBeUndefined(); // hinged is the absent default
    expect(resolveOpeningObject(m, m.openings![id])).toHaveLength(2);
    // Untyping drops the reference and the now unused snapshot.
    s().setOpeningType(id, null);
    expect(s().model.openings![id].typeId).toBeUndefined();
    expect(s().model.openingTypes).toBeUndefined();
  });

  it('refuses a type of the other kind', () => {
    const id = s().addOpening({ wallId, segIndex: 0, distance: 1000, width: 1200, kind: 'window', sillHeight: 900 })!;
    s().setOpeningType(id, fx.spaceId);
    expect(s().model.openings![id].typeId).toBeUndefined();
    expect(s().notice).toMatch(/door type/);
  });

  it('an edit in the type editor reaches the opening on switching back, in one undoable commit', () => {
    const id = addDoor();
    s().setOpeningType(id, fx.spaceId);
    const rev0 = s().model.openingTypes![fx.spaceId].rev;
    const home = s().activeSpaceId;
    const past0 = s().history.past.length;

    s().switchSpace(fx.spaceId);
    drawBox([[0, -300], [100, -300], [100, -200], [0, -200]]); // a third member (a handle block)
    s().switchSpace(home);

    const m = s().model;
    expect(s().history.past.length).toBe(past0 + 1);
    expect(m.openingTypes![fx.spaceId].rev).not.toBe(rev0);
    expect(resolveOpeningObject(m, m.openings![id])).toHaveLength(3);

    s().undo();
    expect(s().model.openingTypes![fx.spaceId].rev).toBe(rev0);
    expect(resolveOpeningObject(s().model, s().model.openings![id])).toHaveLength(2);
  });

  it('a value-only or material-only edit in the type editor reaches the opening too', () => {
    const MODEL = { kind: 'model' } as const;
    const id = addDoor();
    s().setOpeningType(id, fx.spaceId);
    const home = s().activeSpaceId;
    // Set up: a plain Lift variable driving the lining's Z offset, and a lining material.
    s().switchSpace(fx.spaceId);
    const lift = s().addVariable(MODEL, { target: 'memberOffsetZ', memberId: fx.lining }, 'Lift')!;
    s().setVariableValue(MODEL, lift, 0);
    const mat = s().addMaterial('Lining paint');
    s().setExtrusionMaterial(fx.lining, mat);
    s().switchSpace(home);

    const liningPart = () => {
      const m = s().model;
      const parts = resolveOpeningObject(m, m.openings![id])!;
      return parts.find((p) => p.materialId === mat)!;
    };
    const minZ = (mesh: { positions: Float32Array }) => {
      let z = Infinity;
      for (let i = 2; i < mesh.positions.length; i += 3) z = Math.min(z, mesh.positions[i]);
      return z;
    };
    const rev0 = s().model.openingTypes![fx.spaceId].rev;
    const z0 = minZ(liningPart().mesh);
    expect(liningPart().opacity).toBe(1);

    // A value change only (no edge moves): new rev, the lining lifts.
    s().switchSpace(fx.spaceId);
    s().setVariableValue(MODEL, lift, 100);
    s().switchSpace(home);
    const rev1 = s().model.openingTypes![fx.spaceId].rev;
    expect(rev1).not.toBe(rev0);
    expect(minZ(liningPart().mesh)).toBeCloseTo(z0 + 100, 6);

    // A material change only: new rev, the part takes the new opacity.
    s().switchSpace(fx.spaceId);
    s().updateMaterial(mat, { opacity: 0.5 });
    s().switchSpace(home);
    expect(s().model.openingTypes![fx.spaceId].rev).not.toBe(rev1);
    expect(liningPart().opacity).toBeCloseTo(0.5, 6);
  });

  it('OpenAngle is set per opening; Width stays the opening\'s own', () => {
    const id = addDoor();
    s().setOpeningType(id, fx.spaceId);
    const editable = openingTypeEditableVariables(s().model.openingTypes![fx.spaceId]);
    const open = editable.find((v) => v.id === fx.vars.openAngle);
    expect(open).toBeDefined();
    expect(openingVariableLabel(open!)).toBe('Open Angle');
    expect(editable.map((v) => v.id)).not.toContain(fx.vars.width);
    s().setOpeningValue(id, fx.vars.openAngle, 45);
    expect(s().model.openings![id].values).toEqual({ [fx.vars.openAngle]: 45 });
  });

  it('a switch with nothing changed records no step', () => {
    const id = addDoor();
    s().setOpeningType(id, fx.spaceId);
    const home = s().activeSpaceId;
    const past0 = s().history.past.length;
    s().switchSpace(fx.spaceId);
    s().switchSpace(home);
    expect(s().history.past.length).toBe(past0);
  });

  it('deleting the type Space leaves openings drawing from the last snapshot', () => {
    const id = addDoor();
    s().setOpeningType(id, fx.spaceId);
    const rev0 = s().model.openingTypes![fx.spaceId].rev;
    s().deleteSpace(fx.spaceId);
    expect(s().spaces[fx.spaceId]).toBeUndefined();
    s().syncOpeningTypes();
    const m = s().model;
    expect(m.openings![id].typeId).toBe(fx.spaceId);
    expect(m.openingTypes![fx.spaceId].rev).toBe(rev0);
    expect(resolveOpeningObject(m, m.openings![id])).toHaveLength(2);
  });

  it('copy-pasting a wall keeps the type, in the same model and into another', () => {
    const id = addDoor();
    s().setOpeningType(id, fx.spaceId);
    useStore.setState({ selectedWallId: wallId });
    s().copySelection();
    s().pasteClipboard();
    const typed = Object.values(s().model.openings!).filter((o) => o.typeId === fx.spaceId);
    expect(typed).toHaveLength(2);
    for (const o of typed) expect(resolveOpeningObject(s().model, o)).toHaveLength(2);

    // Into a model that has never seen the type: the snapshot rides along.
    const data = collectClipboard(s().model, { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [] }, s().model.walls[wallId].levelId ?? 'level-0');
    const other: SceneModel = emptyModel();
    cloneInto(other, data, Object.keys(other.levels)[0]);
    const pasted = Object.values(other.openings!)[0];
    expect(pasted.typeId).toBe(fx.spaceId);
    expect(other.openingTypes?.[fx.spaceId]?.rev).toBe(s().model.openingTypes![fx.spaceId].rev);
  });

  it('two openings of one size with different types get different schedule marks', () => {
    const m = emptyModel();
    const w = createWall(m, [[0, 0], [8000, 0]], 'W', { thickness: 200 });
    const a = createOpening(m, { wallId: w, segIndex: 0, distance: 500, width: 920, kind: 'door' })!;
    const b = createOpening(m, { wallId: w, segIndex: 0, distance: 2500, width: 920, kind: 'door' })!;
    const c = createOpening(m, { wallId: w, segIndex: 0, distance: 4500, width: 920, kind: 'door' })!;
    expect(openingDocRows(m)).toHaveLength(1);
    m.openings![a].typeId = 'type-a';
    m.openings![b].typeId = 'type-b';
    m.openings![c].typeId = 'type-b';
    const rows = openingDocRows(m);
    expect(rows.map((r) => [r.mark, r.count])).toEqual([
      ['D1', 1],
      ['D2', 2],
    ]);
  });

  it('the Door tool stamps its type on the door it places', () => {
    s().setToolDefaults('openingType', { door: fx.spaceId });
    s().startOpeningTool('door');
    s().placeOpeningAt([3000, 0]);
    const id = s().placeOpeningAt([3400, 600])!;
    const m = s().model;
    expect(m.openings![id].typeId).toBe(fx.spaceId);
    expect(m.openingTypes?.[fx.spaceId]).toBeDefined();
    expect(resolveOpeningObject(m, m.openings![id])).toHaveLength(2);
    // A window takes no door type.
    s().setToolDefaults('openingType', { window: fx.spaceId });
    s().startOpeningTool('window');
    const wid = s().placeOpeningAt([5200, 0])!;
    expect(s().model.openings![wid].typeId).toBeUndefined();
  });

  it('per-opening values: plain non-reserved variables only; null clears', () => {
    const id = addDoor();
    s().setOpeningType(id, fx.spaceId);
    s().setOpeningValue(id, fx.vars.leafInset, 80);
    expect(s().model.openings![id].values).toEqual({ [fx.vars.leafInset]: 80 });
    s().setOpeningValue(id, fx.vars.width, 500); // reserved: the opening's own width rules
    expect(s().model.openings![id].values).toEqual({ [fx.vars.leafInset]: 80 });
    s().setOpeningValue(id, fx.vars.leafInset, null);
    expect(s().model.openings![id].values).toBeUndefined();
  });

  it('addOpeningObjectSpace makes a hosted editor with its host variables', () => {
    const sid = s().addOpeningObjectSpace('window');
    expect(s().activeSpaceId).toBe(sid);
    expect(s().spaces[sid].object?.host).toBe('window');
    expect(Object.values(s().model.variables ?? {}).map((v) => [v.name, v.value]).sort()).toEqual([
      ['Height', 1200],
      ['WallThickness', 110],
      ['Width', 1200],
    ]);
    const did = s().addOpeningObjectSpace('door');
    expect(s().spaces[did].object?.host).toBe('door');
    expect(Object.values(s().model.variables ?? {}).map((v) => v.name).sort()).toEqual(['Height', 'OpenAngle', 'WallThickness', 'Width']);
  });

  it('a load rebuilds each snapshot from its Space', () => {
    const id = addDoor();
    s().setOpeningType(id, fx.spaceId);
    const rev = s().model.openingTypes![fx.spaceId].rev;
    const saved = JSON.parse(s().exportJson());
    // A stale snapshot in the file (as an old migration would leave it).
    const host = saved.models[saved.activeSpaceId];
    host.openingTypes[fx.spaceId].rev = 'stale';
    s().loadJson(JSON.stringify(saved));
    const m = s().model;
    expect(m.openings![id].typeId).toBe(fx.spaceId);
    expect(m.openingTypes![fx.spaceId].rev).toBe(rev);
    expect(resolveOpeningObject(m, m.openings![id])).toHaveLength(2);
    expect(s().history.past).toHaveLength(0);
  });
});
