// @vitest-environment jsdom
/**
 * Wall node scope and the wall node pick (2026-11-13):
 *  - a node shared by several walls moves all of them when no wall is selected,
 *    and only the selected ones when walls were selected before the node pick
 *    (Alt still detaches the picked wall's end alone);
 *  - a wall node is a hover-pick candidate: the default right on it, reachable
 *    by Tab from the band corner area, absent mid-wall.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  createWall,
  wallNodeDragSet,
  wallNodeScope,
  moveWallNode,
  pickCandidatesAt,
  WALL_NODE_TAB_RANK,
  type SceneModel,
} from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** Three walls on the node (0,0): A east, B north, C west; D elsewhere. */
const tee = () => {
  const m = emptyModel();
  const a = createWall(m, [[0, 0], [3000, 0]], 'A', { thickness: 200 });
  const b = createWall(m, [[0, 0], [0, 3000]], 'B', { thickness: 200 });
  const c = createWall(m, [[0, 0], [-3000, 0]], 'C', { thickness: 200 });
  const d = createWall(m, [[0, 6000], [3000, 6000]], 'D', { thickness: 200 });
  return { m, a, b, c, d };
};
const ids = (m: SceneModel, a: string, idx: number, detach = false, only?: string[]) =>
  wallNodeDragSet(m, a, idx, detach, only).map((e) => e.wallId).sort();

describe('wall node drag set: the selection decides which walls follow', () => {
  it('no scope: every wall end on the node', () => {
    const { m, a, b, c } = tee();
    expect(ids(m, a, 0)).toEqual([a, b, c].sort());
  });

  it('one wall in scope: only it', () => {
    const { m, a } = tee();
    expect(ids(m, a, 0, false, [a])).toEqual([a]);
  });

  it('two of three in scope: those two', () => {
    const { m, a, b, c } = tee();
    expect(ids(m, a, 0, false, [a, b])).toEqual([a, b].sort());
    moveWallNode(m, a, 0, 100, 50, false, [a, b]);
    expect(m.walls[a].baseline[0]).toEqual([100, 50]);
    expect(m.walls[b].baseline[0]).toEqual([100, 50]);
    expect(m.walls[c].baseline[0]).toEqual([0, 0]);
  });

  it('Alt detach moves only the picked end, whatever the scope', () => {
    const { m, a, b } = tee();
    expect(ids(m, a, 0, true, [a, b])).toEqual([a]);
    expect(ids(m, a, 0, true)).toEqual([a]);
  });

  it('scope from the selection: none, some, or none on the node (all)', () => {
    const { m, a, b, c, d } = tee();
    expect(wallNodeScope(m, a, 0, [])?.wallIds.sort()).toEqual([a, b, c].sort());
    expect(wallNodeScope(m, a, 0, [a, b])?.wallIds.sort()).toEqual([a, b].sort());
    // Picked through A while only B is selected: B's end leads.
    expect(wallNodeScope(m, a, 0, [b])).toEqual({ wallId: b, index: 0, wallIds: [b] });
    // The selected wall is not on this node: fall back to all.
    expect(wallNodeScope(m, a, 0, [d])?.wallIds.sort()).toEqual([a, b, c].sort());
  });
});

describe('wall node move through the store', () => {
  const move = (dx: number, dy: number) => {
    const t = s().palette!.target;
    if (t.kind !== 'wallVertex') throw new Error('not a wall node palette');
    s().startMoveWallVertex(t.wallId, t.index, t.wallIds);
    const mv = s().move!;
    useStore.setState({ move: { ...mv, base: [0, 0], dx, dy, keyboard: true } });
    s().commitMove();
  };

  it('two walls selected, then their node picked: the selection is captured first and only they move', () => {
    const { m, a, b, c } = tee();
    useStore.setState({ model: m, multiSelection: [{ kind: 'wall', id: a }, { kind: 'wall', id: b }] });
    s().openPalette({ kind: 'wallVertex', wallId: a, index: 0 }, 0, 0);
    const t = s().palette!.target;
    expect(t.kind === 'wallVertex' && [...(t.wallIds ?? [])].sort()).toEqual([a, b].sort());
    // The user's selection stays as they made it.
    expect(s().currentSelectionRefs().wallIds.sort()).toEqual([a, b].sort());
    expect(s().wallNodePickId).toBeNull();
    move(200, 0);
    expect(s().model.walls[a].baseline[0]).toEqual([200, 0]);
    expect(s().model.walls[b].baseline[0]).toEqual([200, 0]);
    expect(s().model.walls[c].baseline[0]).toEqual([0, 0]);
    // One undo step.
    s().undo();
    expect(s().model.walls[a].baseline[0]).toEqual([0, 0]);
    expect(s().model.walls[b].baseline[0]).toEqual([0, 0]);
  });

  it('one wall selected (its handle clicked): only that wall moves', () => {
    const { m, a, b, c } = tee();
    useStore.setState({ model: m, selectedWallId: c });
    s().openPalette({ kind: 'wallVertex', wallId: c, index: 0 }, 0, 0);
    move(0, -300);
    expect(s().model.walls[c].baseline[0]).toEqual([0, -300]);
    expect(s().model.walls[a].baseline[0]).toEqual([0, 0]);
    expect(s().model.walls[b].baseline[0]).toEqual([0, 0]);
  });

  it('nothing selected, node reached by Tab: every wall on it moves', () => {
    const { m, a, b, c } = tee();
    useStore.setState({ model: m });
    // In the band corner area (off the node, inside A's band): wall first.
    s().updateHoverAt([60, 60], 20, [0, 0]);
    const cands = s().hover!.candidates;
    expect(cands[0].kind).toBe('wall');
    const at = cands.findIndex((x) => x.kind === 'wallVertex');
    expect(at).toBeGreaterThan(0);
    // Tab reveals the list, then steps to the node.
    s().cycleHover();
    for (let i = 0; i < at; i++) s().cycleHover();
    expect(s().hover!.candidates[s().hover!.index].kind).toBe('wallVertex');
    s().commitPick(false, 0, 0);
    expect(s().palette?.target.kind).toBe('wallVertex');
    move(0, 500);
    for (const id of [a, b, c]) expect(s().model.walls[id].baseline[0]).toEqual([0, 500]);
  });
});

describe('a selection made by a node pick is not a user selection (review fix)', () => {
  /** A(0,0-3000,0), B(3000,0-3000,3000), C(3000,3000-0,3000). */
  const room = () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [3000, 0]], 'A', { thickness: 200 });
    const b = createWall(m, [[3000, 0], [3000, 3000]], 'B', { thickness: 200 });
    const c = createWall(m, [[3000, 3000], [0, 3000]], 'C', { thickness: 200 });
    return { m, a, b, c };
  };
  const moveNode = (wallId: string, index: number, dx: number, dy: number) => {
    s().openPalette({ kind: 'wallVertex', wallId, index }, 0, 0);
    const t = s().palette!.target;
    if (t.kind !== 'wallVertex') throw new Error('not a wall node palette');
    s().startMoveWallVertex(t.wallId, t.index, t.wallIds);
    const mv = s().move!;
    useStore.setState({ move: { ...mv, base: [0, 0], dx, dy, keyboard: true } });
    s().commitMove();
  };

  it('moving room corners one after another keeps every corner joined', () => {
    const { m, a, b, c } = room();
    useStore.setState({ model: m });
    moveNode(a, 1, 100, 0); // corner (3000,0): A and B
    expect(s().model.walls[a].baseline[1]).toEqual([3100, 0]);
    expect(s().model.walls[b].baseline[0]).toEqual([3100, 0]);
    moveNode(b, 1, 0, 100); // corner (3000,3000): B and C, though the first pick selected A or B
    expect(s().model.walls[b].baseline[1]).toEqual([3000, 3100]);
    expect(s().model.walls[c].baseline[0]).toEqual([3000, 3100]);
  });

  it("a free end's pick does not narrow the next node's move", () => {
    const { m, a, b } = room();
    useStore.setState({ model: m });
    s().openPalette({ kind: 'wallVertex', wallId: a, index: 0 }, 0, 0); // A's free end
    moveNode(a, 1, 0, -100);
    expect(s().model.walls[a].baseline[1]).toEqual([3000, -100]);
    expect(s().model.walls[b].baseline[0]).toEqual([3000, -100]);
  });

  it('Delete after a node pick with nothing selected deletes one wall only', () => {
    const { m } = room();
    useStore.setState({ model: m });
    const a = Object.keys(m.walls)[0];
    s().openPalette({ kind: 'wallVertex', wallId: a, index: 1 }, 0, 0);
    expect(s().currentSelectionRefs().wallIds).toHaveLength(1);
    s().deleteSelection();
    expect(Object.keys(s().model.walls)).toHaveLength(2);
  });

  it('a real wall pick after a node pick is a user selection again', () => {
    const { m, a, b } = room();
    useStore.setState({ model: m });
    s().openPalette({ kind: 'wallVertex', wallId: a, index: 0 }, 0, 0);
    s().openPalette({ kind: 'wall', id: b }, 0, 0);
    expect(s().wallNodePickId).toBeNull();
    s().openPalette({ kind: 'wallVertex', wallId: a, index: 1 }, 0, 0);
    const t = s().palette!.target;
    expect(t.kind === 'wallVertex' && t.wallIds).toEqual([b]);
  });

  it('shift on a wall node adds its wall to the selection', () => {
    const { m, a, b } = room();
    useStore.setState({ model: m, selectedWallId: b });
    s().updateHoverAt([0, 0], 20, [0, 0]); // A's free end
    expect(s().hover!.candidates[s().hover!.index].kind).toBe('wallVertex');
    s().commitPick(true, 0, 0);
    expect(s().currentSelectionRefs().wallIds.sort()).toEqual([a, b].sort());
  });
});

describe('wall node pick candidate', () => {
  it('right on the node: the node is the default pick, one candidate for all its walls', () => {
    const { m, a, b, c } = tee();
    const ranked = pickCandidatesAt(m, [2, 3], 20, null);
    const nodes = ranked.filter((r) => r.candidate.kind === 'wallVertex');
    expect(nodes).toHaveLength(1);
    expect(ranked[0].candidate.kind).toBe('wallVertex');
    const n = nodes[0].candidate;
    expect(n.kind === 'wallVertex' && [...n.wallIds].sort()).toEqual([a, b, c].sort());
  });

  it('near the band corner: behind the wall, reachable by Tab', () => {
    const { m } = tee();
    const ranked = pickCandidatesAt(m, [-90, 95], 20, null); // corner of the B/C mitre
    expect(ranked[0].candidate.kind).toBe('wall');
    const node = ranked.find((r) => r.candidate.kind === 'wallVertex');
    expect(node?.rank).toBe(WALL_NODE_TAB_RANK);
  });

  it('near a shared node inside a wall band: the node is the first Tab', () => {
    const { m } = tee();
    // Inside a band, 75 mm off the node: the other walls and runs on the node
    // must not push the node to the back of the Tab list (live check, 3 walls).
    const ranked = pickCandidatesAt(m, [75, 50], 20, null);
    expect(ranked[0].candidate.kind).toBe('wall');
    expect(ranked[1].candidate.kind).toBe('wallVertex');
  });

  it('a free wall end is a node too', () => {
    const { m, a } = tee();
    const ranked = pickCandidatesAt(m, [3000, 0], 20, null);
    expect(ranked[0].candidate).toEqual({ kind: 'wallVertex', wallId: a, index: 1, wallIds: [a] });
  });

  it('mid-wall: no node, the wall stays the default', () => {
    const { m, a } = tee();
    const ranked = pickCandidatesAt(m, [1500, 50], 20, null);
    expect(ranked.some((r) => r.candidate.kind === 'wallVertex')).toBe(false);
    expect(ranked[0].candidate).toEqual({ kind: 'wall', id: a });
  });
});
