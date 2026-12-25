import './ui/indexedDBStub'; // must load before @state/store
/**
 * The store side of rooms (v85): the Room tool (place inside walls, refuse
 * with a reason), Room by outline, the derived outline following a wall edit,
 * edits, detach, picking and the palette, delete, undo, the storey delete,
 * the Navigator rows and the room schedule command.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEVEL_0_ID,
  emptyModel,
  createWall,
  pickCandidatesAt,
  roomAreaMm2,
  roomTagPoint,
  resolveRoomBoundary,
  ROOM_INTERIOR_RANK,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { getCommand } from '@ui/commands';
import { modelElements } from '../src/ui/navigator/treeLenses';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const rooms = () => Object.values(s().model.rooms ?? {});

/** A 4 x 3 m box of 200 mm walls, open on the active storey. */
const start = (): void => {
  const m: SceneModel = emptyModel();
  const c: [number, number][] = [
    [0, 0],
    [4000, 0],
    [4000, 3000],
    [0, 3000],
  ];
  c.forEach((p, i) => createWall(m, [p, c[(i + 1) % 4]], `W${i}`, { thickness: 200 }));
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
};

describe('Room tool', () => {
  it('places a wall-bound room with a click inside walls and stays armed', () => {
    start();
    getCommand('model.room')!.run(s());
    expect(s().roomTool).not.toBeNull();
    const id = s().clickRoomTool([2000, 1500]);
    expect(id).toBeTruthy();
    const r = s().model.rooms![id!];
    expect(r).toMatchObject({ name: 'Room', number: '1', levelId: LEVEL_0_ID, seed: [2000, 1500] });
    expect(roomAreaMm2(s().model, r)).toBeCloseTo(3800 * 2800, 0);
    expect(s().roomTool).not.toBeNull();
    // The command toggles the tool off.
    getCommand('model.room')!.run(s());
    expect(s().roomTool).toBeNull();
  });

  it('refuses a click the walls do not enclose, with the reason', () => {
    start();
    s().startRoomTool();
    expect(s().clickRoomTool([-3000, 0])).toBeNull();
    expect(s().notice).toMatch(/do not enclose/);
    expect(s().clickRoomTool([0, 1500])).toBeNull();
    expect(s().notice).toMatch(/inside a wall/);
    expect(rooms()).toHaveLength(0);
  });

  it('Room by outline draws a room without walls', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    getCommand('model.roomOutline')!.run(s());
    expect(s().draw?.mode).toBe('room');
    s().closeDraw([
      [0, 0],
      [2000, 0],
      [2000, 1000],
      [0, 1000],
    ]);
    expect(s().draw).toMatchObject({ mode: 'room', points: [] });
    expect(rooms()).toHaveLength(1);
    expect(rooms()[0].seed).toBeUndefined();
    expect(s().selectedRoomId).toBeNull();
  });
});

describe('room edits', () => {
  it('follows a wall edit, edits through updateRoom, detaches, deletes and undoes', () => {
    start();
    s().startRoomTool();
    const id = s().clickRoomTool([2000, 1500])!;
    s().cancelRoomTool();
    // Thicker walls shrink the room: the outline is derived from the walls.
    s().setWallThickness(Object.keys(s().model.walls), 400);
    expect(roomAreaMm2(s().model, s().model.rooms![id])).toBeCloseTo(3600 * 2600, 0);
    s().updateRoom(id, { name: 'Study', number: 'G.02', finishes: { floor: 'Carpet' } });
    expect(s().model.rooms![id]).toMatchObject({ name: 'Study', number: 'G.02', finishes: { floor: 'Carpet' } });
    s().updateRoom(id, { seed: null });
    expect(resolveRoomBoundary(s().model, s().model.rooms![id]).source).toBe('drawn');
    s().undo();
    expect(s().model.rooms![id].seed).toEqual([2000, 1500]);
    // Delete through the selection, then undo.
    s().openPalette({ kind: 'room', id }, 0, 0);
    expect(s().selectedRoomId).toBe(id);
    s().deleteSelection();
    expect(s().model.rooms![id]).toBeUndefined();
    expect(s().selectedRoomId).toBeNull();
    s().undo();
    expect(s().model.rooms![id]).toBeDefined();
  });

  it('moves rooms of a deleted storey to the one below', () => {
    start();
    const m = structuredClone(s().model);
    m.levels['level-1'] = { ...m.levels[LEVEL_0_ID], id: 'level-1', name: 'L1', elevation: 3000 };
    useStore.setState({ model: m, activeLevelId: 'level-1' });
    const id = s().addRoom({ boundary: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]] });
    expect(s().model.rooms![id].levelId).toBe('level-1');
    s().deleteLevel('level-1');
    expect(s().model.rooms![id].levelId).toBe(LEVEL_0_ID);
  });
});

describe('room picking and listing', () => {
  it('picks a room on its tag ahead of the walls, and inside it as a last resort', () => {
    start();
    s().startRoomTool();
    const id = s().clickRoomTool([2000, 1500])!;
    const m = s().model;
    const tag = roomTagPoint(m, m.rooms![id]);
    const onTag = pickCandidatesAt(m, tag, 50, null, null, LEVEL_0_ID);
    expect(onTag[0]?.candidate).toEqual({ kind: 'room', id });
    const inside = pickCandidatesAt(m, [600, 600], 50, null, null, LEVEL_0_ID);
    const hit = inside.find((c) => c.candidate.kind === 'room');
    expect(hit?.rank).toBe(ROOM_INTERIOR_RANK);
    // Another storey does not pick it.
    expect(pickCandidatesAt(m, tag, 50, null, null, 'level-x').some((c) => c.candidate.kind === 'room')).toBe(false);
  });

  it('lists rooms in the Navigator and places a room schedule', () => {
    start();
    s().startRoomTool();
    const id = s().clickRoomTool([2000, 1500])!;
    s().updateRoom(id, { name: 'Living' });
    const row = modelElements(s().model).find((e) => e.ref.id === id);
    expect(row).toMatchObject({ ref: { kind: 'room', id }, label: '1 Living', storeyId: LEVEL_0_ID });
    getCommand('document.roomSchedule')!.run(s());
    const sched = Object.values(s().model.annotations).find((a) => a.kind === 'schedule');
    expect(sched).toMatchObject({ kind: 'schedule', table: 'rooms', title: 'Room schedule' });
  });
});

describe('room review fixes (store)', () => {
  it('selects the room a click lands in instead of placing a second one', () => {
    start();
    s().startRoomTool();
    const id = s().clickRoomTool([2000, 1500])!;
    expect(s().clickRoomTool([2100, 1500])).toBeNull();
    expect(rooms().length).toBe(1);
    expect(s().selectedRoomId).toBe(id);
    expect(s().notice).toMatch(/already has a room/);
    expect(s().roomTool).not.toBeNull();
  });

  it('moves a drawn room and a wall-bound room with the shared Move, one undo step each', () => {
    start();
    const drawn = s().addRoom({ boundary: [[10000, 0], [11000, 0], [11000, 1000], [10000, 1000]] });
    s().startMoveRoom(drawn);
    s().setMoveBase([10000, 0]);
    s().setMoveDelta('x', 500);
    s().commitMove();
    expect(s().model.rooms![drawn].boundary[0]).toEqual([10500, 0]);
    s().undo();
    expect(s().model.rooms![drawn].boundary[0]).toEqual([10000, 0]);
    // A wall-bound room moved out of its walls keeps its moved outline.
    s().startRoomTool();
    const bound = s().clickRoomTool([2000, 1500])!;
    s().cancelRoomTool();
    s().startMoveRoom(bound);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 20000);
    s().commitMove();
    const r = s().model.rooms![bound];
    expect(r.seed).toEqual([22000, 1500]);
    expect(resolveRoomBoundary(s().model, r).source).toBe('kept');
    expect(roomTagPoint(s().model, r)).toEqual([22000, 1500]);
  });
});
