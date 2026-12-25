// @vitest-environment jsdom
/**
 * Add vertex with two distance boxes, and Divide (store): box A is the
 * distance to the edge's start, box B to its end; typing in either sets the
 * vertex from that end. Tab moves between the boxes, Enter commits one undo
 * step, Escape changes nothing. A vertex on an end is refused. Divide cuts an
 * edge into equal parts through the link cascade, one undo step. Also the
 * screen placement maths of the boxes.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import type { Edge, Reference, SceneModel } from '@core/index';
import { sampleModel } from '@core/sampleModel';
import { useStore } from '@state/store';
import { DIVIDE_COUNT_NOTICE, DIVIDE_SHORT_NOTICE, SPLIT_INSIDE_NOTICE, splitBoxValues } from '@state/slices/split';
import { handleGlobalKey } from '@ui/globalKeys';
import { SPLIT_BOX_GAP_PX, SPLIT_BOX_HEIGHT_PX, splitBoxPlacement, uprightScreenDeg } from '@render/splitBoxLayout';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

const load = (m: SceneModel = sampleModel()) =>
  useStore.setState({ model: m, history: { past: [], future: [] }, linkWarnings: null, glueWarnings: null, notice: null });

const press = (key: string, shiftKey = false): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key, shiftKey, cancelable: true });
  handleGlobalKey(s(), e);
  return e;
};

/** The edges of a profile on the line y = `y`, ordered by x. */
const onLine = (profileId: string, y: number): Edge[] =>
  s()
    .model.profiles[profileId].edgeIds.map((id) => s().model.edges[id])
    .filter((e) => Math.abs(e.start[1] - y) < 1e-6 && Math.abs(e.end[1] - y) < 1e-6)
    .sort((a, b) => Math.min(a.start[0], a.end[0]) - Math.min(b.start[0], b.end[0]));

const boxes = () => splitBoxValues(s().split!, 8000);

describe('the two distance boxes', () => {
  it('box A is the distance to the start, box B to the end; typing B sets the vertex from the end', () => {
    load();
    s().startSplit('edge_outer_01'); // (0, 0) -> (8000, 0)
    s().splitCursor([3000, 40]);
    expect(boxes()).toEqual({ start: 3000, end: 5000 });
    s().setSplitBox('end', 2000);
    expect(s().split).toMatchObject({ fromEnd: 'end', distance: 2000, keyboard: true });
    expect(boxes()).toEqual({ start: 6000, end: 2000 });
    s().setSplitBox('start', 1500);
    expect(s().split).toMatchObject({ fromEnd: 'start', distance: 1500 });
    expect(boxes()).toEqual({ start: 1500, end: 6500 });
    s().setSplitBox('end', 2000);
    s().commitSplit();
    expect(s().split).toBeNull();
    const parts = onLine('outer_profile', 0);
    expect(parts.map((e) => [e.start[0], e.end[0]])).toEqual([[0, 6000], [6000, 8000]]);
  });

  it('Tab cycles start, end, start and stops the cursor; Shift+Tab goes back', () => {
    load();
    s().startSplit('edge_outer_01');
    expect(s().split?.focus).toBeNull();
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(s().split).toMatchObject({ focus: 'start', keyboard: true });
    press('Tab');
    expect(s().split?.focus).toBe('end');
    press('Tab');
    expect(s().split?.focus).toBe('start');
    press('Tab', true);
    expect(s().split?.focus).toBe('end');
    // A blur clears the focus only while the store still names that box.
    s().focusSplitBox('start', false);
    expect(s().split?.focus).toBe('end');
    s().focusSplitBox('end', false);
    expect(s().split?.focus).toBeNull();
  });

  it('a typed box freezes the cursor; an emptied box hands the vertex back to it', () => {
    load();
    s().startSplit('edge_outer_01');
    s().setSplitBox('start', 1000);
    s().splitCursor([3000, 40]);
    expect(s().split?.distance).toBe(1000);
    s().setSplitBox('start', null);
    expect(s().split?.keyboard).toBe(false);
    s().splitCursor([3000, 40]);
    expect(boxes().start).toBeCloseTo(3000);
  });

  it.each([0, 0.3, 8000, 9000, -50])('a vertex %s mm from the start is refused: still armed, a notice, the model unchanged', (d) => {
    load();
    const before = s().model;
    s().startSplit('edge_outer_01');
    s().setSplitBox('start', d);
    s().commitSplit();
    expect(s().split).not.toBeNull();
    expect(s().notice).toBe(SPLIT_INSIDE_NOTICE);
    expect(s().model).toBe(before);
    expect(s().history.past).toHaveLength(0);
  });

  it('Enter commits one undo step; undo restores the edge', () => {
    load();
    s().startSplit('edge_outer_01');
    s().setSplitBox('end', 3000);
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(s().split).toBeNull();
    expect(s().history.past).toHaveLength(1);
    expect(onLine('outer_profile', 0)).toHaveLength(2);
    expect(onLine('inner_profile', 300)).toHaveLength(2); // the dependent is cut to match
    s().undo();
    expect(onLine('outer_profile', 0)).toHaveLength(1);
    expect(s().model.profiles.outer_profile.edgeIds).toHaveLength(4);
  });

  it('Escape cancels and leaves the model unchanged', () => {
    load();
    const before = s().model;
    s().startSplit('edge_outer_01');
    s().setSplitBox('start', 2500);
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(s().split).toBeNull();
    expect(s().model).toBe(before);
    expect(s().history.past).toHaveLength(0);
  });
});

describe('Divide', () => {
  it.each([2, 3, 7])('into %i parts: equal parts, the linked dependent cut to match, one undo step', (n) => {
    load();
    s().startDivide({ kind: 'edge', edgeId: 'edge_outer_01' });
    expect(s().split).toMatchObject({ parts: 2, focus: null });
    press('Tab');
    expect(s().split?.focus).toBe('parts');
    press('Tab');
    expect(s().split?.focus).toBe('parts');
    s().setDivideParts(n);
    s().splitCursor([3000, 40]); // the cursor drives nothing
    expect(s().split?.distance).toBe(0);
    press('Enter');
    expect(s().split).toBeNull();
    expect(s().history.past).toHaveLength(1);
    const refs = onLine('outer_profile', 0);
    expect(refs).toHaveLength(n);
    refs.forEach((e, k) => {
      expect(e.start[0]).toBeCloseTo((8000 * k) / n);
      expect(e.end[0]).toBeCloseTo((8000 * (k + 1)) / n);
    });
    const deps = onLine('inner_profile', 300);
    expect(deps).toHaveLength(n);
    for (const r of refs) expect(Object.values(s().model.links).filter((l) => l.referenceEdgeId === r.id)).toHaveLength(1);
    s().undo();
    expect(onLine('outer_profile', 0)).toHaveLength(1);
    expect(onLine('inner_profile', 300)).toHaveLength(1);
  });

  it('a dependent edge: every part keeps the same reference', () => {
    load();
    s().startDivide({ kind: 'edge', edgeId: 'edge_inner_01' });
    s().setDivideParts(3);
    s().commitSplit();
    const deps = onLine('inner_profile', 300);
    expect(deps).toHaveLength(3);
    for (const d of deps) {
      const links = Object.values(s().model.links).filter((l) => l.dependentEdgeId === d.id);
      expect(links.map((l) => l.referenceEdgeId)).toEqual(['edge_outer_01']);
    }
    expect(s().history.past).toHaveLength(1);
  });

  it.each([1, 2.5, 101, NaN])('%s parts is refused: still armed, a notice', (n) => {
    load();
    const before = s().model;
    s().startDivide({ kind: 'edge', edgeId: 'edge_outer_01' });
    s().setDivideParts(n);
    s().commitSplit();
    expect(s().split).not.toBeNull();
    expect(s().notice).toBe(DIVIDE_COUNT_NOTICE);
    expect(s().model).toBe(before);
  });

  it('the distance boxes take no input in Divide', () => {
    load();
    s().startDivide({ kind: 'edge', edgeId: 'edge_outer_01' });
    s().setSplitBox('start', 1000);
    expect(s().split?.distance).toBe(0);
  });
});

describe('an underlay boundary edge', () => {
  const IMAGE = { mime: 'image/jpeg', data: 'aGVsbG8=', width: 400, height: 300 };
  /** A 400 x 300 px image at 0.5 mm per px from (1000, 500): world corners (1000, 500) to (1200, 650). */
  const seedImage = (placement: Reference['placement'] = { x: 1000, y: 500, scale: 0.5, rotation: 0 }) => {
    s().addItem('drawing-2d');
    return s().addReference({ name: 'aerial.png', kind: 'image', image: { ...IMAGE }, placement });
  };
  const clip = (id: string) => s().model.references[id].clip;

  it('typing box B places the corner from the edge end', () => {
    const id = seedImage();
    s().startSplitReferenceEdge(id, 0, 0); // (1000, 500) -> (1200, 500), 200 mm
    s().setSplitBox('end', 50);
    s().commitSplit();
    expect(clip(id)?.outer).toEqual([[0, 0], [300, 0], [400, 0], [400, 300], [0, 300]]);
  });

  it('Divide into 4 is one crop edit', () => {
    const id = seedImage();
    s().startDivide({ kind: 'referenceEdge', id, ring: 0, edge: 0 });
    s().setDivideParts(4);
    s().commitSplit();
    expect(s().split).toBeNull();
    expect(clip(id)?.outer).toEqual([[0, 0], [100, 0], [200, 0], [300, 0], [400, 0], [400, 300], [0, 300]]);
    s().undo();
    expect(clip(id)).toBeUndefined();
  });

  it('Divide refuses parts shorter than the gap Add vertex keeps: still armed, a notice, no crop', () => {
    const id = seedImage({ x: 1000, y: 500, scale: 0.01, rotation: 0 }); // edge 0 is 4 mm long
    s().startDivide({ kind: 'referenceEdge', id, ring: 0, edge: 0 });
    s().setDivideParts(100); // 0.04 mm parts
    s().commitSplit();
    expect(s().split).not.toBeNull();
    expect(s().notice).toBe(DIVIDE_SHORT_NOTICE);
    expect(clip(id)).toBeUndefined();
    s().setDivideParts(4); // 1 mm parts
    s().commitSplit();
    expect(s().split).toBeNull();
    expect(clip(id)?.outer).toHaveLength(7);
  });

  it('Divide on the closing edge puts the corners in order before the first corner', () => {
    const id = seedImage();
    s().startDivide({ kind: 'referenceEdge', id, ring: 0, edge: 3 }); // (0, 300) -> (0, 0) local
    s().setDivideParts(3);
    s().commitSplit();
    expect(clip(id)?.outer).toEqual([[0, 0], [400, 0], [400, 300], [0, 300], [0, 200], [0, 100]]);
  });
});

describe('box placement on screen', () => {
  it('turns along the edge and stays upright', () => {
    expect(uprightScreenDeg([0, 0], [10, 0])).toBeCloseTo(0);
    expect(uprightScreenDeg([10, 0], [0, 0])).toBeCloseTo(0); // right to left reads left to right
    expect(uprightScreenDeg([0, 0], [10, -10])).toBeCloseTo(-45); // up and right (y down)
    expect(uprightScreenDeg([0, 0], [0, 10])).toBeCloseTo(90);
    expect(uprightScreenDeg([0, 10], [0, 0])).toBeCloseTo(90);
  });

  it('a long part keeps its box on its middle', () => {
    const p = splitBoxPlacement([50, 0], [60, 0], 56, { near: [100, 0], far: [0, 0], side: -1 });
    expect(p).toEqual({ offset: [0, 0], angleDeg: 0, pushed: false });
  });

  it('a short part pushes its box past its far end', () => {
    // Start part from the split point (100, 0) back to the start (80, 0): 20 px, shorter than 56 + 8.
    const a = splitBoxPlacement([90, 0], [100, 0], 56, { near: [100, 0], far: [80, 0], side: -1 });
    expect(a.pushed).toBe(true);
    expect(a.offset[0]).toBeCloseTo(80 - 36 - 90);
    expect(a.offset[1]).toBeCloseTo(0);
    // End part with no length on screen: pushed along the edge direction.
    const b = splitBoxPlacement([100, 0], [110, 0], 56, { near: [100, 0], far: [100, 0], side: 1 });
    expect(b.pushed).toBe(true);
    expect(b.offset[0]).toBeCloseTo(36);
  });

  it('a box with no part (Divide) sits beside the edge, clear of the middle cut', () => {
    // A level edge: the box sits above it, by half its height plus the gap.
    const flat = splitBoxPlacement([0, 0], [10, 0], 56);
    expect(flat.pushed).toBe(false);
    expect(flat.offset[0]).toBeCloseTo(0);
    expect(flat.offset[1]).toBeCloseTo(-(SPLIT_BOX_HEIGHT_PX / 2 + SPLIT_BOX_GAP_PX));
    // A vertical edge: the box sits beside it, never on it.
    const up = splitBoxPlacement([0, 0], [0, 10], 56);
    expect(Math.abs(up.offset[0])).toBeCloseTo(SPLIT_BOX_HEIGHT_PX / 2 + SPLIT_BOX_GAP_PX);
    expect(up.offset[1]).toBeCloseTo(0);
  });

  it('a box whose anchor is off the tile is drawn whole inside it', () => {
    // An 800 x 600 tile; the end part's middle lies far to the right.
    const p = splitBoxPlacement([5000, 300], [5010, 300], 56, { near: [400, 300], far: [9600, 300], side: 1 }, [800, 600]);
    const x = 5000 + p.offset[0];
    const y = 300 + p.offset[1];
    expect(x).toBeCloseTo(800 - 28 - SPLIT_BOX_GAP_PX);
    expect(y).toBeCloseTo(300);
    // A box inside the tile stays where it is.
    expect(splitBoxPlacement([50, 300], [60, 300], 56, { near: [100, 300], far: [0, 300], side: -1 }, [800, 600]).offset).toEqual([0, 0]);
  });
});
