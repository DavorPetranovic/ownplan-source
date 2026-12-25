/**
 * Display order and picking (v106, Dev Note 78e75d34): of two equal
 * candidates the one drawn in front comes first (the model sits at 0, so a
 * fill in front of the walls beats a wall and one behind loses), and with an
 * order set, what an area in front covers drops behind it in the Tab list.
 * Also the placement helper the canvas draws stacked pieces with, and the
 * bracket shortcuts.
 */
import './ui/indexedDBStub'; // must load before @state/store (the command registry imports it)
import { describe, expect, it } from 'vitest';
import {
  applyStackOrder,
  createFilledRegion,
  createOpenPathProfile,
  createWall,
  emptyModel,
  occludeRanked,
  pickCandidatesAt,
  sortRanked,
  reorderStack,
  LEVEL_0_ID,
  type Id,
  type PickCandidate,
  type SceneModel,
} from '@core/index';
import { stackPlacement } from '../src/render/scene2d/annoStack';
import { eventToShortcut, commandForShortcut, shortcutCollisions } from '../src/ui/commands/shortcuts';
import '../src/ui/commands';

const pick = (m: SceneModel, p: [number, number]) => pickCandidatesAt(m, p, 50, null, null, LEVEL_0_ID);
const indexOf = (list: { candidate: PickCandidate }[], kind: string, id?: Id): number =>
  list.findIndex((r) => r.candidate.kind === kind && (id === undefined || ('id' in r.candidate && r.candidate.id === id)));
const reorder = (m: SceneModel, id: Id, op: 'front' | 'back') =>
  applyStackOrder(m, reorderStack(m, [{ kind: 'region', id }], op, { levelId: LEVEL_0_ID }));

describe('front first', () => {
  it('of two overlapping regions, the one drawn on top', () => {
    const m = emptyModel();
    const a = createFilledRegion(m, [[0, 0], [2_000, 0], [2_000, 2_000], [0, 2_000]], 'A');
    const b = createFilledRegion(m, [[1_000, 1_000], [3_000, 1_000], [3_000, 3_000], [1_000, 3_000]], 'B');
    const at: [number, number] = [1_500, 1_500];
    expect(indexOf(pick(m, at), 'filledRegion', b)).toBeLessThan(indexOf(pick(m, at), 'filledRegion', a));
    reorder(m, a, 'front');
    expect(indexOf(pick(m, at), 'filledRegion', a)).toBeLessThan(indexOf(pick(m, at), 'filledRegion', b));
  });

  it('a region in front of the walls beats the wall; one behind does not', () => {
    const m = emptyModel();
    const wall = createWall(m, [[0, 1_000], [4_000, 1_000]], 'W', { thickness: 200 });
    const r = createFilledRegion(m, [[-500, 0], [4_500, 0], [4_500, 2_000], [-500, 2_000]], 'R');
    const at: [number, number] = [2_000, 1_000];
    const before = pick(m, at);
    expect(indexOf(before, 'wall', wall)).toBeLessThan(indexOf(before, 'filledRegion', r));
    reorder(m, r, 'front');
    const after = pick(m, at);
    expect(indexOf(after, 'filledRegion', r)).toBeLessThan(indexOf(after, 'wall', wall));
  });
});

describe('covered candidates', () => {
  it('a line under a filled region in front drops behind it, and stays in the Tab list', () => {
    const m = emptyModel();
    const line = createOpenPathProfile(m, [[0, 1_000], [2_000, 1_000]], 'L', LEVEL_0_ID);
    const r = createFilledRegion(m, [[-500, 0], [2_500, 0], [2_500, 2_000], [-500, 2_000]], 'R');
    const at: [number, number] = [1_000, 1_000];
    // No order yet: the line (more specific) stays first.
    expect(occludeRanked(m, pick(m, at))[0].candidate).toMatchObject({ kind: 'openPath', id: line });
    reorder(m, r, 'front');
    const list = occludeRanked(m, pick(m, at));
    expect(list[0].candidate).toMatchObject({ kind: 'filledRegion', id: r });
    expect(indexOf(list, 'openPath', line)).toBeGreaterThan(0);
    // Sent behind the line again, the line leads.
    reorder(m, r, 'back');
    expect(occludeRanked(m, pick(m, at))[0].candidate).toMatchObject({ kind: 'openPath', id: line });
  });
});

describe('canvas placement', () => {
  it('behind the model: renderOrder -2, z between the fills and the room tints, rising', () => {
    let last = -Infinity;
    for (let slot = 0; slot < 20; slot++)
      for (let sub = 0; sub < 4; sub++) {
        const p = stackPlacement(-1, slot, sub);
        expect(p.renderOrder).toBe(-2);
        expect(p.z).toBeGreaterThan(-0.6);
        expect(p.z).toBeLessThan(-0.55);
        expect(p.z).toBeGreaterThan(last);
        last = p.z;
      }
  });

  it('over the model: renderOrder in [1, 2), z in [0.16, 0.19), both rising', () => {
    let lastZ = -Infinity;
    let lastR = -Infinity;
    for (let slot = 0; slot < 20; slot++)
      for (let sub = 0; sub < 4; sub++) {
        const p = stackPlacement(1, slot, sub);
        expect(p.renderOrder).toBeGreaterThanOrEqual(1);
        expect(p.renderOrder).toBeLessThan(2);
        expect(p.z).toBeGreaterThanOrEqual(0.16);
        expect(p.z).toBeLessThan(0.19);
        expect(p.z).toBeGreaterThan(lastZ);
        expect(p.renderOrder).toBeGreaterThan(lastR);
        lastZ = p.z;
        lastR = p.renderOrder;
      }
  });
});

describe('shortcuts', () => {
  it('reads the bracket keys by their place, whatever Shift types', () => {
    expect(eventToShortcut({ ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, key: '}', code: 'BracketRight' })).toBe('Ctrl+Shift+]');
    expect(eventToShortcut({ ctrlKey: false, metaKey: true, shiftKey: false, altKey: false, key: '[', code: 'BracketLeft' })).toBe('Ctrl+[');
    expect(commandForShortcut('Ctrl+Shift+]')?.id).toBe('edit.bringToFront');
    expect(commandForShortcut('Ctrl+Shift+[')?.id).toBe('edit.sendToBack');
    expect(commandForShortcut('Ctrl+]')?.id).toBe('edit.bringForward');
    expect(commandForShortcut('Ctrl+[')?.id).toBe('edit.sendBackward');
    expect([...shortcutCollisions().keys()]).toEqual([]);
  });
});

describe('without a display order', () => {
  it('only stacked candidates of a tie trade places; a model element keeps its place', () => {
    const m = emptyModel();
    const sq: [number, number][] = [[0, 0], [1_000, 0], [1_000, 1_000], [0, 1_000]];
    const a = createFilledRegion(m, sq, 'A');
    const b = createFilledRegion(m, sq, 'B');
    const list = [
      { candidate: { kind: 'filledRegion', id: a } as PickCandidate, rank: 4, dist: 0 },
      { candidate: { kind: 'wall', id: 'w' } as PickCandidate, rank: 4, dist: 0 },
      { candidate: { kind: 'filledRegion', id: b } as PickCandidate, rank: 4, dist: 0 },
    ];
    const ids = sortRanked(m, [...list]).map((r) => ('id' in r.candidate ? r.candidate.id : ''));
    expect(ids).toEqual([b, 'w', a]);
  });
});
