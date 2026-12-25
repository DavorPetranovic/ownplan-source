// @vitest-environment jsdom
/**
 * A placed underlay selects and edits like a fill (Dev Note: "selecting the
 * placed should behave the same as selecting another object"): hover
 * pre-highlights it, a plain click selects it, and its boundary (the crop,
 * else its frame) picks by corner, edge, then the underlay, as a fill's
 * outline does. Edge palette: Move, Push/pull, Add vertex; corner palette:
 * Move, Delete vertex. Each edit is one crop edit in the underlay's own frame,
 * one undo step, refused when a ring would cross itself.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {
  underlayCandidatesAt,
  underlayRings,
  ROOF_INTERIOR_RANK,
  UNDERLAY_EDGE_RANK,
  UNDERLAY_IMAGE_RANK,
  UNDERLAY_LINE_RANK,
  UNDERLAY_OUTLINE_RANK,
  UNDERLAY_VERTEX_RANK,
  createWall,
  type PickCandidate,
  type Reference,
} from '@core/index';
import { useStore } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import type { PreparedDxf, Vec2 } from '@state/dxf/prepareDxf';
import { ReferenceActions } from '@ui/palette/ReferenceActions';
import { handleGlobalKey } from '@ui/globalKeys';
import { HoverPickList } from '@ui/HoverPickList';

const INITIAL_STATE = useStore.getState();
const INITIAL_DXF = useDxfDrawings.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDxfDrawings.setState(INITIAL_DXF, true);
});

const IMAGE = { mime: 'image/jpeg', data: 'aGVsbG8=', width: 400, height: 300 };
const SQUARE: Vec2[] = [
  [0, 0],
  [400, 0],
  [400, 300],
  [0, 300],
];

/**
 * A 2D drawing (a clean plan) holding a 400 x 300 px image at 0.5 mm per px
 * from (1000, 500): world corners (1000, 500), (1200, 500), (1200, 650), (1000, 650).
 */
const seedImage = (placement: Reference['placement'] = { x: 1000, y: 500, scale: 0.5, rotation: 0 }) => {
  s().addItem('drawing-2d');
  return s().addReference({ name: 'aerial.png', kind: 'image', image: { ...IMAGE }, placement });
};

const active = (): PickCandidate | undefined => s().hover?.candidates[s().hover!.index];
const clip = (id: string) => s().model.references[id].clip;

describe('the boundary picks like a fill outline (pure)', () => {
  const rings: Vec2[][] = [
    SQUARE,
    [
      [100, 100],
      [200, 100],
      [200, 200],
      [100, 200],
    ],
  ];

  it('a corner lists the corner, the edge, then the underlay', () => {
    const out = underlayCandidatesAt('r', rings, [400, 0], 5);
    expect(out.map((r) => r.candidate)).toEqual([
      { kind: 'reference', refId: 'r', index: -1, layer: '', ring: 0, vertex: 1 },
      { kind: 'reference', refId: 'r', index: -1, layer: '', ring: 0, edge: 0 },
      { kind: 'reference', refId: 'r', index: -1, layer: '' },
    ]);
    expect(out.map((r) => r.rank)).toEqual([UNDERLAY_VERTEX_RANK, UNDERLAY_EDGE_RANK, UNDERLAY_OUTLINE_RANK]);
  });

  it('an edge lists the edge, then the underlay; a hole edge names its ring', () => {
    expect(underlayCandidatesAt('r', rings, [200, 2], 5).map((r) => r.candidate)).toEqual([
      { kind: 'reference', refId: 'r', index: -1, layer: '', ring: 0, edge: 0 },
      { kind: 'reference', refId: 'r', index: -1, layer: '' },
    ]);
    expect(underlayCandidatesAt('r', rings, [150, 198], 5)[0].candidate).toMatchObject({ ring: 1, edge: 2 });
  });

  it('inside it is the underlay behind everything; in a hole or outside, nothing', () => {
    expect(underlayCandidatesAt('r', rings, [50, 50], 5)).toEqual([
      { candidate: { kind: 'reference', refId: 'r', index: -1, layer: '' }, rank: UNDERLAY_IMAGE_RANK, dist: 0 },
    ]);
    expect(underlayCandidatesAt('r', rings, [150, 150], 5)).toEqual([]);
    expect(underlayCandidatesAt('r', rings, [600, 150], 5)).toEqual([]);
  });

  it('model elements keep winning: the boundary ranks behind them and ahead of DXF lines and interiors', () => {
    expect(ROOF_INTERIOR_RANK).toBeLessThan(UNDERLAY_VERTEX_RANK);
    expect(UNDERLAY_VERTEX_RANK).toBeLessThan(UNDERLAY_EDGE_RANK);
    expect(UNDERLAY_EDGE_RANK).toBeLessThan(UNDERLAY_OUTLINE_RANK);
    expect(UNDERLAY_OUTLINE_RANK).toBeLessThan(UNDERLAY_LINE_RANK);
    expect(UNDERLAY_LINE_RANK).toBeLessThan(UNDERLAY_IMAGE_RANK);
  });

  it('underlayRings: crop, else the frame of each kind', () => {
    expect(underlayRings({ kind: 'image', image: { ...IMAGE } })).toEqual([SQUARE]);
    expect(underlayRings({ kind: 'pdf', page: 1 }, { bounds: { min: [0, 0], max: [210, 297] } })?.[0][2]).toEqual([210, 297]);
    expect(underlayRings({ kind: 'pdf' })).toBeNull(); // no page: metadata only
    expect(underlayRings({ kind: 'dxf' })).toBeNull(); // not read yet
    expect(underlayRings({ kind: 'dxf', clip: { outer: SQUARE, holes: [] } })).toEqual([SQUARE]);
  });
});

describe('hover and click', () => {
  it('Tab order on a corner: corner, edge, underlay; a click on each opens its palette, the underlay selected', () => {
    const id = seedImage();
    s().updateHoverAt([1200, 500], 2, [0, 0]);
    const ref = { kind: 'reference', refId: id, index: -1, layer: '' };
    expect(s().hover?.candidates).toEqual([
      { ...ref, ring: 0, vertex: 1 },
      { ...ref, ring: 0, edge: 0 },
      ref,
    ]);
    s().commitPick(false, 10, 10);
    expect(s().selection).toEqual({ kind: 'reference', id });
    expect(s().palette?.target).toEqual({ kind: 'reference', id, ring: 0, vertex: 1 });

    s().updateHoverAt([1200, 500], 2, [0, 0]);
    s().cycleHover();
    s().cycleHover();
    expect(active()).toEqual({ ...ref, ring: 0, edge: 0 });
    s().commitPick(false, 10, 10);
    expect(s().palette?.target).toEqual({ kind: 'reference', id, ring: 0, edge: 0 });
    expect(s().selection).toEqual({ kind: 'reference', id });
  });

  it('an edge picks without Tab; inside, a plain click selects the underlay', () => {
    const id = seedImage();
    s().updateHoverAt([1100, 501], 2, [0, 0]);
    expect(active()).toMatchObject({ refId: id, ring: 0, edge: 0 });
    s().updateHoverAt([1100, 575], 2, [0, 0]);
    s().commitPick(false, 10, 10);
    expect(s().palette?.target).toEqual({ kind: 'reference', id });
  });

  it('moving from inside the underlay onto a wall pre-selects the wall; a click selects it', () => {
    const id = seedImage();
    const m = structuredClone(s().model);
    const wall = createWall(m, [[1050, 575], [1150, 575]], 'W', { thickness: 20 });
    useStore.setState({ model: m });
    s().updateHoverAt([1100, 520], 2, [0, 0]);
    expect(active()).toEqual({ kind: 'reference', refId: id, index: -1, layer: '' });
    s().updateHoverAt([1100, 575], 2, [0, 0]);
    expect(active()).toMatchObject({ kind: 'wall', id: wall });
    s().commitPick(false, 10, 10);
    expect(s().selectedWallId).toBe(wall);
    expect(s().selection?.kind).not.toBe('reference');
  });

  it('a Tab choice survives a cursor move while it stays under the cursor', () => {
    const id = seedImage();
    const m = structuredClone(s().model);
    createWall(m, [[1050, 575], [1150, 575]], 'W', { thickness: 20 });
    useStore.setState({ model: m });
    s().updateHoverAt([1100, 575], 2, [0, 0]);
    const bare = { kind: 'reference', refId: id, index: -1, layer: '' };
    s().setHoverIndex(s().hover!.candidates.findIndex((c) => c.kind === 'reference'));
    s().updateHoverAt([1101, 575], 2, [0, 0]);
    expect(active()).toEqual(bare);
    s().commitPick(false, 10, 10);
    expect(s().selection).toEqual({ kind: 'reference', id });
  });

  it('the Tab list names the corner, the edge and the underlay apart, one key each', () => {
    seedImage();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    s().updateHoverAt([1200, 500], 2, [0, 0]);
    s().cycleHover();
    render(<HoverPickList />);
    const kinds = Array.from(document.querySelectorAll('.pick-row .pick-kind')).map((e) => e.textContent);
    expect(kinds).toEqual(['Underlay corner', 'Underlay edge', 'Underlay']);
    expect(err.mock.calls.some((a) => String(a[0]).includes('same key'))).toBe(false);
    err.mockRestore();
  });

  it('moving from inside onto the boundary pre-selects the edge', () => {
    const id = seedImage();
    s().updateHoverAt([1100, 520], 2, [0, 0]);
    s().updateHoverAt([1100, 501], 2, [0, 0]);
    expect(active()).toMatchObject({ refId: id, ring: 0, edge: 0 });
  });

  it('a hidden underlay is not picked', () => {
    const id = seedImage();
    useStore.setState({ hiddenElementIds: { [id]: true } });
    s().updateHoverAt([1100, 575], 2, [0, 0]);
    expect(s().hover).toBeNull();
  });

  it('a DXF picks inside its drawn bounds, and its lines only where the crop shows them', () => {
    s().addItem('drawing-2d');
    const id = s().addReference({ name: 'survey.dxf', kind: 'dxf', placement: { x: 0, y: 0, scale: 1, rotation: 0 } });
    const prepared = {
      polylines: [
        [
          [0, 0],
          [100, 100],
        ],
      ],
      polylineMeta: [{ layer: '0', color: null }],
      textLabels: [],
      layers: {},
      bounds: { min: [0, 0], max: [100, 100] },
      entityCount: 1,
      renderedCount: 1,
      skipped: {},
    } as unknown as PreparedDxf;
    useDxfDrawings.getState().primePrepared(id, prepared);
    s().updateHoverAt([20, 60], 2, [0, 0]);
    expect(active()).toEqual({ kind: 'reference', refId: id, index: -1, layer: '' });
    s().updateHoverAt([70, 70.5], 2, [0, 0]);
    expect(active()).toMatchObject({ refId: id, index: 0 });
    // Cropped to the lower-left quarter, the line past it no longer picks.
    s().setReferenceClip(id, { outer: [[0, 0], [50, 0], [50, 50], [0, 50]], holes: [] });
    s().updateHoverAt([70, 70.5], 2, [0, 0]);
    expect(s().hover).toBeNull();
  });
});

describe('edits: one crop edit in the local frame, one undo step', () => {
  it('a corner Move starts on the corner and materialises the frame as the crop', () => {
    const id = seedImage();
    s().startMoveReferenceVertex(id, 0, 2);
    expect(s().move).toMatchObject({ target: { kind: 'referenceVertex', id, ring: 0, index: 2 }, base: [1200, 650] });
    s().setMoveDelta('x', -100);
    s().setMoveDelta('y', 50);
    s().commitMove();
    expect(s().move).toBeNull();
    expect(clip(id)).toEqual({ outer: [[0, 0], [400, 0], [200, 400], [0, 300]], holes: [] });
    s().undo();
    expect(clip(id)).toBeUndefined();
  });

  it('a corner snaps back onto where it stood (its ghost)', () => {
    const id = seedImage();
    s().startMoveReferenceVertex(id, 0, 2);
    s().moveCursor([1201, 651], false, 5);
    expect(s().move?.snap?.point).toEqual([1200, 650]);
    expect([s().move?.dx, s().move?.dy]).toEqual([0, 0]);
  });

  it('an edge Move takes a base point, then the destination', () => {
    const id = seedImage();
    s().startMoveReferenceEdge(id, 0, 1);
    expect(s().move?.base).toBeNull();
    s().setMoveBase([1200, 600]);
    s().setMoveDelta('x', 50);
    s().commitMove();
    expect(clip(id)?.outer).toEqual([[0, 0], [500, 0], [500, 300], [0, 300]]);
    s().undo();
    expect(clip(id)).toBeUndefined();
  });

  it('Push/pull moves an edge along its normal, its corners sliding on their neighbours', () => {
    const id = seedImage();
    s().startPushPullReferenceEdge(id, 0, 1); // (1200, 500) -> (1200, 650): its left normal points -x
    s().setPushPullDistance(50);
    s().commitPushPull();
    expect(s().pushpull).toBeNull();
    expect(clip(id)?.outer).toEqual([[0, 0], [300, 0], [300, 300], [0, 300]]);
    s().undo();
    expect(clip(id)).toBeUndefined();
  });

  it('Add vertex is the split command: distance along the edge, from either end', () => {
    const id = seedImage();
    s().startSplitReferenceEdge(id, 0, 0); // (1000, 500) -> (1200, 500)
    s().setSplitDistance(50);
    s().setSplitFromEnd('end');
    expect(s().split?.distance).toBe(150);
    s().commitSplit();
    expect(s().split).toBeNull();
    expect(clip(id)?.outer).toEqual([[0, 0], [100, 0], [400, 0], [400, 300], [0, 300]]);
    s().undo();
    expect(clip(id)).toBeUndefined();
  });

  it('the split cursor runs along the edge', () => {
    const id = seedImage();
    s().startSplitReferenceEdge(id, 0, 0);
    s().splitCursor([1080, 530]);
    expect(s().split?.distance).toBeCloseTo(80);
  });

  it('a rotated, scaled underlay: the cursor works in world, the crop is stored local', () => {
    const id = seedImage({ x: 0, y: 0, scale: 2, rotation: 90 });
    // Local (400, 0) sits at world (0, 800).
    s().startMoveReferenceVertex(id, 0, 1);
    expect(s().move?.base?.[0]).toBeCloseTo(0);
    expect(s().move?.base?.[1]).toBeCloseTo(800);
    s().setMoveDelta('x', 10);
    s().setMoveDelta('y', 0);
    s().commitMove();
    const p = clip(id)!.outer[1];
    expect(p[0]).toBeCloseTo(400);
    expect(p[1]).toBeCloseTo(-5);
    expect(clip(id)!.outer[2]).toEqual([400, 300]); // the corners it did not move stay as stored
  });

  it('an edit that would cross the ring is refused and stays armed', () => {
    const id = seedImage();
    s().startMoveReferenceVertex(id, 0, 1); // local (400, 0) to (400, 400): past the top edge
    s().setMoveDelta('x', 0);
    s().setMoveDelta('y', 200);
    const before = s().model;
    s().commitMove();
    expect(s().model).toBe(before);
    expect(s().notice).toBe('Shape crosses itself.');
    expect(s().move?.target).toMatchObject({ kind: 'referenceVertex', id });
  });

  it('a Push/pull that would cross the ring is refused and stays armed', () => {
    const id = seedImage();
    // A V notch from the top: pushing the bottom edge up past the notch's tip crosses it.
    s().setReferenceClip(id, { outer: [[0, 0], [400, 0], [400, 300], [200, 100], [0, 300]], holes: [] });
    const before = s().model;
    s().startPushPullReferenceEdge(id, 0, 0);
    s().setPushPullDistance(100); // up by 200 px at scale 0.5: past the tip at 100
    s().commitPushPull();
    expect(s().model).toBe(before);
    expect(s().notice).toBe('Shape crosses itself.');
    expect(s().pushpull?.target).toMatchObject({ kind: 'referenceEdge', id, edge: 0 });
  });

  it('hole rings: a hole corner moves; Delete vertex on a hole of 3 drops the hole', () => {
    const id = seedImage();
    const hole: Vec2[] = [
      [100, 100],
      [200, 100],
      [200, 200],
      [100, 200],
    ];
    s().setReferenceClip(id, { outer: SQUARE, holes: [hole] });
    s().updateHoverAt([1075, 551], 2, [0, 0]); // on the hole's bottom edge (local y 100)
    expect(active()).toMatchObject({ ring: 1, edge: 0 });
    s().startMoveReferenceVertex(id, 1, 0);
    s().setMoveDelta('x', -10);
    s().setMoveDelta('y', 0);
    s().commitMove();
    expect(clip(id)?.holes[0][0]).toEqual([80, 100]);
    expect(s().deleteReferenceVertex(id, 1, 0)).toBe(true);
    expect(clip(id)?.holes[0]).toHaveLength(3);
    expect(s().deleteReferenceVertex(id, 1, 0)).toBe(true);
    expect(clip(id)?.holes).toEqual([]);
  });

  it('Delete vertex: the outer ring keeps 3 corners', () => {
    const id = seedImage();
    expect(s().deleteReferenceVertex(id, 0, 3)).toBe(true);
    expect(clip(id)?.outer).toEqual([[0, 0], [400, 0], [400, 300]]);
    const before = s().model;
    expect(s().deleteReferenceVertex(id, 0, 0)).toBe(false);
    expect(s().model).toBe(before);
    expect(s().notice).toBe('An underlay keeps at least 3 corners.');
  });

  it('clearing the crop ends a running part command', () => {
    const id = seedImage();
    s().setReferenceClip(id, { outer: SQUARE, holes: [] });
    s().startPushPullReferenceEdge(id, 0, 1);
    s().clearReferenceClip(id);
    expect(s().pushpull).toBeNull();
  });
});

describe('the Delete key', () => {
  it('on a picked corner deletes the corner; the underlay stays', () => {
    const id = seedImage();
    s().openPalette({ kind: 'reference', id, ring: 0, vertex: 0 }, 10, 10);
    expect(s().selection).toEqual({ kind: 'reference', id });
    handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(clip(id)?.outer).toHaveLength(3);
    expect(s().model.references[id]).toBeDefined();
  });

  it('on a picked edge deletes the underlay', () => {
    const id = seedImage();
    s().openPalette({ kind: 'reference', id, ring: 0, edge: 0 }, 10, 10);
    handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(s().model.references[id]).toBeUndefined();
  });
});

describe('the edge and corner palettes', () => {
  it('an edge: Move, Push/pull, Add vertex, Divide and the way back; no Delete edge', () => {
    const id = seedImage();
    s().openPalette({ kind: 'reference', id, ring: 0, edge: 1 }, 10, 10);
    const { rerender } = render(<ReferenceActions referenceId={id} ring={0} edge={1} />);
    for (const label of ['Move', 'Push/pull', 'Add vertex', 'Divide', 'aerial.png actions'])
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
    // The way back sits right after the verbs, as on the corner and drawing-boundary palettes.
    const row = Array.from(document.querySelectorAll('.pal-row button, .pal-row .pal-fill')).map((e) => e.getAttribute('aria-label') ?? 'fill');
    expect(row).toEqual(['Move', 'Push/pull', 'To distance', 'Add vertex', 'Divide', 'aerial.png actions']);

    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(s().move?.target).toEqual({ kind: 'referenceEdge', id, ring: 0, edge: 1 });
    expect(s().selection).toEqual({ kind: 'reference', id });
    rerender(<ReferenceActions referenceId={id} ring={0} edge={1} />);
    expect(screen.getByText('Move · underlay edge')).toBeInTheDocument();
    s().cancelMove();

    rerender(<ReferenceActions referenceId={id} ring={0} edge={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add vertex' }));
    expect(s().split?.target).toEqual({ kind: 'referenceEdge', id, ring: 0, edge: 1 });
    rerender(<ReferenceActions referenceId={id} ring={0} edge={1} />);
    expect(screen.getByText('Add vertex · underlay edge')).toBeInTheDocument();
    // The distances sit in boxes on the edge; the palette holds the verbs.
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add vertex' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    s().cancelSplit();

    rerender(<ReferenceActions referenceId={id} ring={0} edge={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Divide' }));
    expect(s().split).toMatchObject({ target: { kind: 'referenceEdge', id, ring: 0, edge: 1 }, parts: 2 });
    rerender(<ReferenceActions referenceId={id} ring={0} edge={1} />);
    expect(screen.getByText('Divide · underlay edge')).toBeInTheDocument();
    s().cancelSplit();

    rerender(<ReferenceActions referenceId={id} ring={0} edge={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Push/pull' }));
    expect(s().pushpull?.target).toEqual({ kind: 'referenceEdge', id, ring: 0, edge: 1 });
    s().cancelPushPull();

    rerender(<ReferenceActions referenceId={id} ring={0} edge={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'aerial.png actions' }));
    expect(s().palette?.target).toEqual({ kind: 'reference', id });
  });

  it('a corner: Move starts on it; Delete vertex is off once 3 corners are left', () => {
    const id = seedImage();
    s().openPalette({ kind: 'reference', id, ring: 0, vertex: 0 }, 10, 10);
    const { rerender } = render(<ReferenceActions referenceId={id} ring={0} vertex={0} />);
    expect(screen.getByRole('button', { name: 'Delete vertex' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(s().move).toMatchObject({ target: { kind: 'referenceVertex', id, ring: 0, index: 0 }, base: [1000, 500] });
    s().cancelMove();
    s().setReferenceClip(id, { outer: SQUARE.slice(0, 3), holes: [] });
    rerender(<ReferenceActions referenceId={id} ring={0} vertex={0} />);
    const del = screen.getByRole('button', { name: 'Delete vertex' });
    expect(del).toBeDisabled();
    expect(del).toHaveAttribute('title', 'An underlay keeps at least 3 corners');
  });
});
