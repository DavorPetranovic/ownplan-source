import './ui/indexedDBStub'; // must load before @state/store
/**
 * Weekly review 2026-11-28 (rooms-tags, major): the commit pass that keeps an
 * opened room's last outline (rooms.ts keepRoomOutlinesW) must stay cheap on
 * a storey of rooms whose stored outline lags their walls (the normal state
 * once walls are edited after rooms are placed). Before the fix, a rename near
 * such rooms re-tested their enclosure, and a wall delete that opened them
 * rebuilt the whole storey union on the writer's model: 50 to 100 times the
 * cost of the same edit with up-to-date rooms.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { LEVEL_0_ID, emptyModel, emptySelectionRefs, createWall, createRoom, computeRoomBoundary, resolveRoomBoundary, roomScheduleRows, type Id, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { withCommitEquivalence } from './helpers/commitEquivalence';

type Vec2 = [number, number];

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const CELL = 4000;

/**
 * An n x n grid of 4 m cells from long 200 mm walls, one wall-bound room per
 * cell. `lagging`: each room's stored outline is a smaller square than the one
 * its walls enclose (as after a wall edit); else it is the enclosed outline.
 */
const grid = (n: number, lagging: boolean): { m: SceneModel; bottom: Id; middle: Id } => {
  const m = emptyModel();
  const ids: { h: Id[]; v: Id[] } = { h: [], v: [] };
  for (let i = 0; i <= n; i++) {
    ids.h.push(createWall(m, [[0, i * CELL], [n * CELL, i * CELL]], `H${i}`, { thickness: 200 }));
    ids.v.push(createWall(m, [[i * CELL, 0], [i * CELL, n * CELL]], `V${i}`, { thickness: 200 }));
  }
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const x = i * CELL;
      const y = j * CELL;
      const inset = 500;
      const ring: Vec2[] = [[x + inset, y + inset], [x + CELL - inset, y + inset], [x + CELL - inset, y + CELL - inset], [x + inset, y + CELL - inset]];
      createRoom(m, { boundary: ring, seed: [x + CELL / 2, y + CELL / 2] });
    }
  if (!lagging) {
    const copy = { ...m };
    for (const r of Object.values(m.rooms!)) r.boundary = computeRoomBoundary(copy, r).outer.map((p): Vec2 => [p[0], p[1]]);
  }
  return { m, bottom: ids.h[0], middle: ids.h[Math.floor(n / 2)] };
};

const load = (m: SceneModel): void => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, history: { past: [], future: [] } });

/** Fastest wall-clock time (ms) of `edit`, undone each time: other work on the machine only ever adds time. */
const fastest = (edit: () => void, reps: number): number => {
  const t: number[] = [];
  for (let k = 0; k < reps; k++) {
    const t0 = performance.now();
    edit();
    t.push(performance.now() - t0);
    s().undo();
  }
  return Math.min(...t);
};

describe('room outline pass on a storey of lagging rooms', () => {
  it('the up-to-date grid really encloses every room (the comparison below is fair)', () => {
    const { m } = grid(3, false);
    load(m);
    for (const r of Object.values(s().model.rooms!)) {
      const b = resolveRoomBoundary(s().model, r);
      expect(b.source).toBe('walls');
      expect(b.outer).toEqual(r.boundary);
    }
  });

  // A wall-clock comparison on a machine that may be running every core (the CI runner on the owner's
  // PC): the fastest of several alternating runs of each side. The regression it guards slows every run.
  it('a rename and a delete that opens a row of rooms cost about what they cost with up-to-date rooms', { timeout: 120_000, retry: 2 }, () => {
    const n = 10;
    const time = (lagging: boolean) => {
      const { m, bottom, middle } = grid(n, lagging);
      load(m);
      roomScheduleRows(s().model); // warm the published model
      const rename = fastest(() => s().renameWall(middle, 'Renamed'), 5);
      const del = fastest(() => s().deleteWall(bottom), 5);
      return { rename, del };
    };
    time(false);
    const lag = { rename: Infinity, del: Infinity };
    const fresh = { rename: Infinity, del: Infinity };
    const keep = (best: typeof lag, t: typeof lag) => {
      best.rename = Math.min(best.rename, t.rename);
      best.del = Math.min(best.del, t.del);
    };
    for (let round = 0; round < 4; round++) {
      keep(lag, time(true));
      keep(fresh, time(false));
    }
    // Before the fix (n = 10): rename 30 ms against 2, delete 69 ms against 2.5.
    expect(lag.rename).toBeLessThan(2 * fresh.rename + 10);
    expect(lag.del).toBeLessThan(2 * fresh.del + 10);
  });

  it('a rename writes no room; a delete that opens lagging rooms keeps the outline their walls enclosed', () => {
    const { m, bottom, middle } = grid(3, true);
    load(m);
    const rooms = s().model.rooms!;
    s().renameWall(middle, 'Renamed');
    expect(s().model.rooms).toBe(rooms);
    s().deleteWall(bottom);
    const rows = roomScheduleRows(s().model);
    const open = rows.filter((r) => r.note === 'not enclosed');
    expect(open).toHaveLength(3);
    // 3.8 m x 3.8 m between the inner faces, not the stored 3 m x 3 m.
    for (const r of open) expect(r.area).toBe('14.44 m2');
    s().undo();
    expect(s().model.rooms).toBe(rooms);
  });

  it('a wall move near a lagging room stores its outline from before the move; rooms away from it are left alone', () => {
    const { m, middle } = grid(3, true);
    load(m);
    const rooms = s().model.rooms!;
    s().startSelectionMove({ ...emptySelectionRefs(), wallIds: [middle] });
    s().setMoveBase([0, 0]);
    s().setMoveDelta('y', 500);
    s().commitMove();
    const written = Object.values(s().model.rooms!).filter((r) => r !== rooms[r.id]);
    // The rows on either side of the middle wall (y = 4 m): rooms with seeds at y = 2 m and 6 m.
    expect(written.map((r) => r.seed![1]).sort((a, b) => a - b)).toEqual([2000, 2000, 2000, 6000, 6000, 6000]);
    for (const r of written) expect(r.boundary).toEqual(resolveRoomBoundary(useStore.getState().history.past.at(-1)!, rooms[r.id]).outer);
  });

  it('agrees with the plain oracle of the reference commit: rename, move, delete, undo, redo', () => {
    const { m, bottom, middle } = grid(3, true);
    load(m);
    const report = withCommitEquivalence((h) => {
      s().renameWall(middle, 'Renamed');
      s().startSelectionMove({ ...emptySelectionRefs(), wallIds: [middle] });
      s().setMoveBase([0, 0]);
      s().setMoveDelta('y', 500);
      s().commitMove();
      s().deleteWall(bottom);
      h.undo();
      h.redo();
      s().deleteWall(middle);
    });
    expect(report.mismatches).toEqual([]);
    expect(report.changed).toBe(4);
  });
});
