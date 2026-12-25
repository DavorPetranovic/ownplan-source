/**
 * Free doors and windows (v118, Requests cb9573c0), the store side: the Door /
 * Window tool with Host None (two clicks, the catalog starter adopted in the
 * same undo step), the notice off a wall, Escape, the saved tool values,
 * Detach from wall / Host in wall, Rotate, Move, edits of a free opening and
 * the Navigator rows.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { emptyModel, createWall, isFreeOpening, LEVEL_0_ID, type SceneModel } from '../src/core/index';
import '@state/slices/openingCatalog'; // registers the catalog with the store
import { useStore } from '../src/state/store';
import { undoProject } from '../src/state/slices/spaces';
import { toolDefaultsFromSaved } from '../src/state/slices/toolDefaults';
import { openingMovePlacement } from '../src/state/slices/openings';
import { modelElements, hideable } from '../src/ui/navigator/treeLenses';

const INITIAL_STATE = useStore.getState();
const S = () => useStore.getState();
const openings = () => Object.values(S().model.openings ?? {});

let wallId = '';
beforeEach(() => {
  const m: SceneModel = emptyModel();
  wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
  useStore.setState({ model: m, openingTool: null, hiddenLayerIds: {}, notice: null, activeLevelId: LEVEL_0_ID });
});
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
});

const freeTool = (kind: 'door' | 'window') => {
  S().setToolDefaults(kind, { standalone: true });
  S().startOpeningTool(kind);
};

describe('the tool with Host None', () => {
  it('places a window with two clicks, on the active storey, typed with the starter', () => {
    freeTool('window');
    expect(S().placeOpeningAt([1000, 3000])).toBeNull();
    expect(S().openingTool?.pendingFree).toEqual({ at: [1000, 3000] });
    expect(openings()).toHaveLength(0);
    const id = S().placeOpeningAt([1000, 4000])!;
    const o = S().model.openings![id];
    expect(isFreeOpening(o)).toBe(true);
    if (!isFreeOpening(o)) return;
    expect(o.free.at).toEqual([1000, 3000]);
    expect(o.free.angle).toBeCloseTo(Math.PI / 2, 9);
    expect(o).toMatchObject({ kind: 'window', width: 1800, sillHeight: 900, headHeight: 2100, levelId: LEVEL_0_ID });
    expect(o.free.thickness).toBe(100);
    expect(o.typeId).toBeTruthy();
    expect(S().spaces[o.typeId!].object?.host).toBe('window');
    expect(S().openingTool).toMatchObject({ kind: 'window', pendingFree: null });
  });

  it('a door opens towards the second click', () => {
    freeTool('door');
    S().placeOpeningAt([2000, 3000]);
    const id = S().placeOpeningAt([2000, 2000])!; // below the centre
    const o = S().model.openings![id];
    if (!isFreeOpening(o)) throw new Error('not free');
    expect(o.free.angle).toBeCloseTo(0, 9);
    expect(o.flipSwing).toBe(true);
    expect(o.headHeight).toBe(2100);
  });

  it('the first free door and its adopted starter type are one undo step', () => {
    const steps = S().history.past.length;
    const spaces = Object.keys(S().spaces).length;
    freeTool('door');
    S().placeOpeningAt([2000, 3000]);
    const id = S().placeOpeningAt([2000, 4000])!;
    expect(S().history.past.length).toBe(steps + 1);
    expect(Object.keys(S().spaces).length).toBe(spaces + 1);
    const typeId = S().model.openings![id].typeId!;
    undoProject(useStore.getState, useStore.setState);
    expect(S().model.openings?.[id]).toBeUndefined();
    expect(S().spaces[typeId]).toBeUndefined();
    // A second door reuses the type it adopted.
    S().placeOpeningAt([2000, 3000]);
    const a = S().placeOpeningAt([2000, 4000])!;
    S().placeOpeningAt([4000, 3000]);
    const b = S().placeOpeningAt([4000, 4000])!;
    expect(S().model.openings![a].typeId).toBe(S().model.openings![b].typeId);
  });

  it('Escape drops the centre first, then ends the tool', () => {
    freeTool('window');
    S().placeOpeningAt([1000, 3000]);
    S().cancelOpeningTool(true);
    expect(S().openingTool).toMatchObject({ kind: 'window', pendingFree: null });
    S().cancelOpeningTool(true);
    expect(S().openingTool).toBeNull();
  });

  it('switching Host drops the click the tool was waiting on', () => {
    freeTool('window');
    S().placeOpeningAt([1000, 3000]);
    S().setToolDefaults('window', { standalone: false });
    expect(S().openingTool?.pendingFree).toBeNull();
  });

  it('with Host Wall, a click off any wall says how to place it free', () => {
    S().startOpeningTool('window');
    expect(S().placeOpeningAt([3000, 2500])).toBeNull();
    expect(openings()).toHaveLength(0);
    expect(S().notice).toMatch(/Set Host to None/);
  });

  it('Host and depth survive a save', () => {
    const saved = { window: { standalone: true, thickness: 140 }, door: { standalone: 'yes', thickness: -5 } };
    const d = toolDefaultsFromSaved(saved, S().model);
    expect(d.window).toMatchObject({ standalone: true, thickness: 140 });
    expect(d.door).toMatchObject({ standalone: false, thickness: 100 });
  });
});

describe('a placed free opening', () => {
  const placeFreeDoor = (): string => {
    freeTool('door');
    S().placeOpeningAt([3000, 2000]);
    const id = S().placeOpeningAt([3000, 3000])!;
    S().cancelOpeningTool();
    return id;
  };

  it('edits its place, depth, heights, storey, layer and renovation, and refuses an offset', () => {
    const id = placeFreeDoor();
    S().updateOpening(id, { free: { at: [100, 200], angle: 0.5, thickness: 150 }, sillHeight: 50, headHeight: 2200, renovation: 'proposed' });
    const o = S().model.openings![id];
    if (!isFreeOpening(o)) throw new Error('not free');
    expect(o.free).toEqual({ at: [100, 200], angle: 0.5, thickness: 150 });
    expect(o).toMatchObject({ sillHeight: 50, headHeight: 2200, renovation: 'proposed' });
    S().updateOpening(id, { distance: 10 });
    expect(S().notice).toMatch(/no offset/);
    S().updateOpening(id, { free: { thickness: 0 } });
    expect((S().model.openings![id] as typeof o).free.thickness).toBe(150);
    S().updateOpening(id, { renovation: 'existing' });
    expect(S().model.openings![id].renovation).toBeUndefined();
  });

  it('keeps a type: clearing it is refused, a kind change gives the window starter', () => {
    const id = placeFreeDoor();
    S().setOpeningType(id, null);
    expect(S().model.openings![id].typeId).toBeTruthy();
    S().setOpeningKind(id, 'window');
    const o = S().model.openings![id];
    expect(o).toMatchObject({ kind: 'window', sillHeight: 900, headHeight: 2100 });
    expect(S().model.openingTypes?.[o.typeId!]?.kind).toBe('window');
    expect(isFreeOpening(o)).toBe(true);
  });

  it('turns a quarter about its centre', () => {
    const id = placeFreeDoor();
    S().rotateOpening(id, Math.PI / 2);
    const o = S().model.openings![id];
    if (!isFreeOpening(o)) throw new Error('not free');
    expect(o.free.at).toEqual([3000, 2000]);
    expect(o.free.angle).toBeCloseTo(Math.PI / 2, 9);
  });

  it('Move translates it and never hosts it, even over a wall', () => {
    const id = placeFreeDoor();
    const placed = openingMovePlacement(S(), id, 0, -2000)!;
    expect(placed.reason).toBeNull();
    expect(isFreeOpening(placed.opening)).toBe(true);
    if (isFreeOpening(placed.opening)) expect(placed.opening.free.at).toEqual([3000, 0]);
  });

  it('Host in wall and Detach from wall are one undo step each and keep the id and type', () => {
    const id = placeFreeDoor();
    const typeId = S().model.openings![id].typeId;
    // Off any wall: refused with a notice, nothing changes.
    S().hostOpening(id);
    expect(S().notice).toMatch(/Not hosted/);
    expect(isFreeOpening(S().model.openings![id])).toBe(true);
    S().updateOpening(id, { free: { at: [3000, 0] } });
    const steps = S().history.past.length;
    S().hostOpening(id);
    const hosted = S().model.openings![id];
    expect(hosted).toMatchObject({ id, wallId, typeId });
    expect(S().history.past.length).toBe(steps + 1);
    S().detachOpening(id);
    const back = S().model.openings![id];
    expect(isFreeOpening(back)).toBe(true);
    expect(back.typeId).toBe(typeId);
    if (isFreeOpening(back)) {
      expect(back.free.at[0]).toBeCloseTo(3000, 6);
      expect(back.free.at[1]).toBeCloseTo(0, 6);
      expect(back.free.thickness).toBe(200);
    }
    S().undo();
    expect(isFreeOpening(S().model.openings![id])).toBe(false);
  });

  it('survives deleting the wall', () => {
    const id = placeFreeDoor();
    S().deleteWall(wallId);
    expect(S().model.openings?.[id]).toBeTruthy();
  });

  it('is listed on its own storey in the Navigator, with an eye', () => {
    const id = placeFreeDoor();
    S().updateOpening(id, { free: { at: [3000, 0] } });
    S().hostOpening(id);
    placeFreeDoor();
    const rows = modelElements(S().model).filter((e) => e.ref.kind === 'opening');
    expect(rows).toHaveLength(2);
    const free = rows.find((e) => e.ref.id !== id)!;
    const hosted = rows.find((e) => e.ref.id === id)!;
    expect(free.storeyId).toBe(LEVEL_0_ID);
    expect(hideable(free)).toBe(true);
    expect(hideable(hosted)).toBe(false);
  });
});
