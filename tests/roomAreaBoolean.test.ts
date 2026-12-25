/**
 * Add area / Subtract area on a room (v85): the shared region boolean draw flow
 * on a `room` RegionTarget reshapes a drawn (or detached) room's outline in
 * place, keeping a cut inside as a hole; a result that splits the room is
 * refused with a notice, and a wall-bound room (with a seed) is refused since
 * its outline follows the walls.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  createRoom,
  createWall,
  LEVEL_0_ID,
  polygonArea,
  regionTargetNoun,
  roomAreaMm2,
  signedPolygonArea,
  type SceneModel,
} from '../src/core/index';
import { applyRegionBoolean } from '../src/core/region/dispatch';

const SQUARE: [number, number][] = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]];

const INITIAL_STATE = useStore.getState();
let roomId = '';
beforeEach(() => {
  const m = emptyModel();
  roomId = createRoom(m, { boundary: SQUARE, name: 'Living', number: '1', finishes: { floor: 'Oak' } });
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
});
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const room = () => s().model.rooms![roomId];

const SPLIT_OR_HOLE = 'That would split the outline into pieces, or cut a hole it cannot keep.';

describe('room Add area / Subtract area (store flow)', () => {
  it('Add area merges an overlapping shape into the outline, keeping the room values', () => {
    s().startRegionAdd({ kind: 'room', id: roomId });
    expect(s().draw?.mode).toBe('regionAdd');
    s().closeDraw([[3000, 1000], [6000, 1000], [6000, 2000], [3000, 2000]]);
    const r = room();
    expect(roomAreaMm2(s().model, r)).toBeCloseTo(4000 * 3000 + 2000 * 1000, 0);
    expect(signedPolygonArea(r.boundary)).toBeGreaterThan(0);
    expect(r.name).toBe('Living');
    expect(r.number).toBe('1');
    expect(r.finishes).toEqual({ floor: 'Oak' });
    expect(r.seed).toBeUndefined();
    expect(s().draw).toBeNull();
  });

  it('Subtract area notches the outline, one undo step', () => {
    const before = room();
    s().startRegionSubtract({ kind: 'room', id: roomId });
    s().closeDraw([[3000, -100], [4100, -100], [4100, 1000], [3000, 1000]]);
    expect(polygonArea(room().boundary)).toBeCloseTo(4000 * 3000 - 1000 * 1000, 0);
    s().undo();
    expect(room()).toEqual(before);
  });

  it('a cut fully inside makes a hole (CW), counted out of the area', () => {
    s().startRegionSubtract({ kind: 'room', id: roomId });
    s().closeDraw([[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]]);
    const r = room();
    expect(r.holes).toHaveLength(1);
    expect(signedPolygonArea(r.holes![0])).toBeLessThan(0);
    expect(roomAreaMm2(s().model, r)).toBeCloseTo(4000 * 3000 - 1000 * 1000, 0);
  });

  it('an add over a hole fills it back in', () => {
    s().startRegionSubtract({ kind: 'room', id: roomId });
    s().closeDraw([[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]]);
    s().startRegionAdd({ kind: 'room', id: roomId });
    s().closeDraw([[900, 900], [2100, 900], [2100, 2100], [900, 2100]]);
    expect(room().holes).toBeUndefined();
    expect(polygonArea(room().boundary)).toBeCloseTo(4000 * 3000, 0);
  });

  it('a cut through that would split the room is refused with a notice', () => {
    const m0 = s().model;
    s().startRegionSubtract({ kind: 'room', id: roomId });
    s().closeDraw([[1900, -100], [2100, -100], [2100, 3100], [1900, 3100]]);
    expect(s().notice).toBe(SPLIT_OR_HOLE);
    expect(s().model).toBe(m0);
  });

  it('an add that does not touch the room is refused and changes nothing', () => {
    const m0 = s().model;
    s().startRegionAdd({ kind: 'room', id: roomId });
    s().closeDraw([[6000, 6000], [7000, 6000], [7000, 7000], [6000, 7000]]);
    // The notice names the room, not a solid.
    expect(s().notice).toBe('Added area must overlap the room.');
    expect(s().model).toBe(m0);
  });
});

describe('regionTargetNoun', () => {
  it('names every target kind in prompts and notices', () => {
    expect(regionTargetNoun({ kind: 'extrusion', id: 'x' })).toBe('solid');
    expect(regionTargetNoun({ kind: 'filledRegion', id: 'x' })).toBe('fill');
    expect(regionTargetNoun({ kind: 'terrain', id: 'x' })).toBe('terrain');
    expect(regionTargetNoun({ kind: 'terrainRegion', terrainId: 't', id: 'x' })).toBe('region');
    expect(regionTargetNoun({ kind: 'textBox', id: 'x' })).toBe('text box');
    expect(regionTargetNoun({ kind: 'column', id: 'x' })).toBe('column');
    expect(regionTargetNoun({ kind: 'planRegion', id: 'x' })).toBe('region');
    expect(regionTargetNoun({ kind: 'room', id: 'x' })).toBe('room');
    expect(regionTargetNoun({ kind: 'referenceCrop', id: 'x' })).toBe('underlay');
    expect(regionTargetNoun({ kind: 'drawingCrop', sheetId: 's', viewportId: 'v' })).toBe('drawing');
    expect(regionTargetNoun(undefined)).toBe('solid');
  });
});

describe('applyRegionBoolean on a room target', () => {
  /** A 4 x 3 m box of walls with a wall-bound room inside. */
  const wallBound = (): { m: SceneModel; id: string } => {
    const m = emptyModel();
    SQUARE.forEach((p, i) => createWall(m, [p, SQUARE[(i + 1) % 4]], `W${i}`, { thickness: 200 }));
    const id = createRoom(m, { boundary: [[100, 100], [3900, 100], [3900, 2900], [100, 2900]], seed: [2000, 1500] });
    return { m, id };
  };

  it('a wall-bound room is refused and left untouched', () => {
    const { m, id } = wallBound();
    const before = JSON.stringify(m);
    const out = applyRegionBoolean(m, { kind: 'room', id }, 'add', [[3000, 1000], [6000, 1000], [6000, 2000], [3000, 2000]]);
    expect(out.ok).toBe(false);
    expect(JSON.stringify(m)).toBe(before);
  });

  it('a detached room reshapes', () => {
    const { m, id } = wallBound();
    delete m.rooms![id].seed;
    const out = applyRegionBoolean(m, { kind: 'room', id }, 'add', [[3000, 1000], [6000, 1000], [6000, 2000], [3000, 2000]]);
    expect(out).toEqual({ ok: true, createdIds: [] });
  });

  it('a result under the smallest room area is refused (empty)', () => {
    const m = emptyModel();
    const id = createRoom(m, { boundary: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]] });
    const out = applyRegionBoolean(m, { kind: 'room', id }, 'subtract', [[-10, -10], [1010, -10], [1010, 995], [-10, 995]]);
    expect(out).toEqual({ ok: false, reason: 'empty', createdIds: [] });
  });

  it('a missing room is degenerate', () => {
    expect(applyRegionBoolean(emptyModel(), { kind: 'room', id: 'nope' }, 'add', [[0, 0], [1, 0], [1, 1]]).ok).toBe(false);
  });
});
