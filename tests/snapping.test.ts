/**
 * Unified move / push-pull snapping. Every move target and push-pull now snaps
 * against one comprehensive candidate set — any edge or vertex of any element
 * type, in any frame (`activeSnapCandidates`) — and push-pull depth-aligns its
 * 1-DOF distance to nearby geometry (`snapPushPullDistance`). These tests cover
 * the core helpers plus the store-slice integration (edge/vertex move locking
 * onto a wall; a push-pull edge snapping its offset onto a vertex's depth).
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createOpenPathProfile,
  activeSnapCandidates,
  allSnapCandidates,
  resolveSnap,
  snapPointWithAlignment,
  snapAmong,
  terrainSnapCandidates,
  type SceneModel,
  type SnapEdge,
} from '@core/index';
import { createMoveSlice } from '@state/slices/move';
import { createPushPullSlice } from '@state/slices/pushpull';
import { createSplitSlice } from '@state/slices/split';

type Vec2 = [number, number];

const approx = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const eqV = (a: Vec2, b: Vec2, eps = 1e-6) => approx(a[0], b[0], eps) && approx(a[1], b[1], eps);
const hasVertex = (cands: SnapEdge[], p: Vec2) =>
  cands.some((c) => eqV(c.start, p) || eqV(c.end, p));

/** A minimal store harness (mirrors tests/slices.test.ts). */
const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = { model, activeGroupId: null, history: { past: [], future: [] } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const set = (patch: any) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    state.model = fn(structuredClone(state.model));
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const install = (...slices: any[]) => {
    for (const slice of slices) Object.assign(state, slice(set, get, commit));
  };
  return { get, install, state: () => state };
};

describe('activeSnapCandidates — comprehensive, frame-aware candidate set', () => {
  it('at top level is the world set (every element type is a target)', () => {
    const m = emptyModel();
    m.walls['w1'] = { id: 'w1', name: 'W', baseline: [[0, 0], [2000, 0]], justification: 'center' };
    const cands = activeSnapCandidates(m, null);
    expect(cands).toEqual(allSnapCandidates(m));
    expect(hasVertex(cands, [0, 0])).toBe(true); // wall baseline / origin
    expect(hasVertex(cands, [2000, 0])).toBe(true); // wall baseline end
  });

  it('inside a group, folds world candidates into the group local frame', () => {
    const m = emptyModel();
    m.walls['w1'] = { id: 'w1', name: 'W', baseline: [[0, 0], [2000, 0]], justification: 'center' };
    // A group placed at (1000, 1000): its inverse shifts world geometry by (-1000,-1000).
    m.componentDefs['d1'] = { id: 'd1', name: 'G', memberIds: [] };
    m.groups['g1'] = { id: 'g1', name: 'G', transform: { position: [1000, 1000], rotation: 0 }, defId: 'd1' };
    const local = activeSnapCandidates(m, 'g1');
    // The wall (world) becomes snappable in the group's frame — so in-group edits
    // can lock onto out-of-group geometry, regardless of geometry type.
    expect(hasVertex(local, [-1000, -1000])).toBe(true); // wall start, folded
    expect(hasVertex(local, [1000, -1000])).toBe(true); // wall end, folded
  });
});

describe('resolveSnap (normal constraint) — push-pull offset around the cursor', () => {
  // A horizontal segment (0,0)->(1000,0); its left normal is +y, so the returned
  // offset (distance) is the y-depth of whatever the cursor is near.
  const a: Vec2 = [0, 0];
  const b: Vec2 = [1000, 0];
  const candidates: SnapEdge[] = [{ start: [200, 300], end: [800, 300] }]; // a run at y=300
  const normal = { kind: 'normal', a, b } as const;

  it('locks the offset to geometry the cursor is near (returns its depth)', () => {
    expect(resolveSnap(candidates, [500, 305], 20, { constrainTo: normal })?.distance).toBe(300);
  });

  it('returns null when nothing is near the cursor', () => {
    expect(resolveSnap(candidates, [500, 250], 20, { constrainTo: normal })).toBeNull();
  });

  it('locks onto a vertex off to the side when the mouse is near it', () => {
    const offToSide: SnapEdge[] = [{ start: [2500, 300], end: [2500, 300] }];
    expect(resolveSnap(offToSide, [2503, 305], 20, { constrainTo: { kind: 'normal', a, b } })?.distance).toBe(300);
    // Same geometry, but the cursor is NOT near it → no projecting search, no snap.
    expect(resolveSnap(offToSide, [500, 305], 20, { constrainTo: { kind: 'normal', a, b } })).toBeNull();
  });

  it('no tolerance → no snap', () => {
    expect(resolveSnap(candidates, [500, 305], 0, { constrainTo: normal })).toBeNull();
  });
});

describe('snapPointWithAlignment — align to things off to the side', () => {
  it('locks the X coordinate to a far-off vertex (vertical guide), Y stays free', () => {
    // A vertical edge off to the side at x=1000 (vertices well away from the cursor).
    const candidates: SnapEdge[] = [{ start: [1000, 500], end: [1000, 900] }];
    const snap = snapPointWithAlignment(candidates, [1003, 50], 10);
    expect(snap).not.toBeNull();
    expect(approx(snap!.point[0], 1000)).toBe(true); // X aligned with the off-side vertex column
    expect(approx(snap!.point[1], 50)).toBe(true); // Y unchanged (free)
    expect(snap!.guides.length).toBeGreaterThan(0); // a guide back to the reference
  });

  it('snaps onto an edge extension (collinear past the edge end)', () => {
    const candidates: SnapEdge[] = [{ start: [0, 0], end: [500, 0] }]; // horizontal edge
    const snap = snapPointWithAlignment(candidates, [900, 4], 10); // past the end, near its line
    expect(snap).not.toBeNull();
    expect(approx(snap!.point[1], 0)).toBe(true); // pulled onto the edge's infinite line
    expect(approx(snap!.point[0], 900)).toBe(true);
  });

  it('locks both axes at the intersection of two guides (a 2-D lock)', () => {
    const candidates: SnapEdge[] = [
      { start: [500, 800], end: [500, 1200] }, // gives vertical x=500
      { start: [200, 300], end: [900, 300] }, // gives horizontal y=300
    ];
    const snap = snapPointWithAlignment(candidates, [497, 303], 10);
    expect(snap).not.toBeNull();
    expect(approx(snap!.point[0], 500)).toBe(true);
    expect(approx(snap!.point[1], 300)).toBe(true);
    expect(snap!.guides.length).toBe(2); // one guide per aligned reference
  });

  it('a real vertex under the cursor beats alignment (strongest snap, no guide)', () => {
    const candidates: SnapEdge[] = [{ start: [100, 100], end: [100, 400] }];
    const snap = snapPointWithAlignment(candidates, [102, 98], 10);
    expect(snap).not.toBeNull();
    expect(approx(snap!.point[0], 100) && approx(snap!.point[1], 100)).toBe(true);
    expect(snap!.guides.length).toBe(0);
  });
});

describe('move slice — snaps to any element type, not just same-context edges', () => {
  it('a vertex move locks onto a wall vertex (a different geometry type)', () => {
    const m = emptyModel();
    createOpenPathProfile(m, [[0, 0], [500, 0]], 'L'); // a loose top-level edge
    m.walls['w1'] = { id: 'w1', name: 'W', baseline: [[1000, 1000], [3000, 1000]], justification: 'center' };
    const h = harness(m);
    h.install(createMoveSlice);

    h.get().startMoveVertex([500, 0]);
    h.get().setMoveBase([500, 0]);
    // Drag near the wall baseline vertex (1000,1000); snapWorld=50 px-equivalent.
    h.get().moveCursor([1004, 1004], false, 50);

    expect(approx(h.state().move.dx, 500)).toBe(true);
    expect(approx(h.state().move.dy, 1000)).toBe(true);
  });

  it('does NOT pull toward an off-to-the-side vertex (alignment inference removed)', () => {
    const m = emptyModel();
    createOpenPathProfile(m, [[0, 0], [0, -500]], 'L'); // the vertex being moved is (0,0)
    createOpenPathProfile(m, [[500, 800], [500, 1200]], 'R'); // a column at x=500, off to the side
    const h = harness(m);
    h.install(createMoveSlice);

    h.get().startMoveVertex([0, 0]);
    h.get().setMoveBase([0, 0]);
    // Drag to (498,100): lines up with the x=500 column but is far from any vertex.
    h.get().moveCursor([498, 100], false, 10);

    // Moves now use plain mouse-proximity snapping only — the far column is ignored.
    expect(approx(h.state().move.dx, 498)).toBe(true);
    expect(approx(h.state().move.dy, 100)).toBe(true);
    expect(h.state().move.snap ?? null).toBeNull();
  });

  it('an arrow-key axis lock constrains motion (switch axes, tap again to free)', () => {
    const m = emptyModel();
    createOpenPathProfile(m, [[0, 0], [0, -500]], 'L'); // vertex (0,0) being moved
    const h = harness(m);
    h.install(createMoveSlice);

    h.get().startMoveVertex([0, 0]);
    h.get().setMoveBase([0, 0]);

    // Lock to X (←/→): only the X component of a free drag survives.
    h.get().toggleMoveAxisLock('x');
    h.get().moveCursor([300, 250], false, 0);
    expect(approx(h.state().move.dx, 300)).toBe(true);
    expect(approx(h.state().move.dy, 0)).toBe(true);

    // A different axis (↑/↓) switches the lock to Y.
    h.get().toggleMoveAxisLock('y');
    h.get().moveCursor([300, 250], false, 0);
    expect(approx(h.state().move.dx, 0)).toBe(true);
    expect(approx(h.state().move.dy, 250)).toBe(true);

    // Tapping the locked axis again frees it (both components move).
    h.get().toggleMoveAxisLock('y');
    h.get().moveCursor([300, 250], false, 0);
    expect(approx(h.state().move.dx, 300)).toBe(true);
    expect(approx(h.state().move.dy, 250)).toBe(true);
  });

  it('while locked, mouse-proximity snapping aligns the locked coordinate at the pointer', () => {
    const m = emptyModel();
    createOpenPathProfile(m, [[0, 0], [0, -500]], 'L'); // moving vertex (0,0)
    createOpenPathProfile(m, [[500, 2000], [500, 2400]], 'R'); // a vertex at (500,2000), off to the side
    const h = harness(m);
    h.install(createMoveSlice);

    h.get().startMoveVertex([0, 0]);
    h.get().setMoveBase([0, 0]);
    h.get().toggleMoveAxisLock('x'); // lock X (slide horizontally)

    // Point the mouse NEAR the off-side vertex (not on the locked axis line): the
    // cursor snaps to it and only the locked-X component is taken → dx = 500, dy = 0.
    h.get().moveCursor([504, 1998], false, 50);
    expect(approx(h.state().move.dx, 500)).toBe(true);
    expect(approx(h.state().move.dy, 0)).toBe(true);
    expect(h.state().move.snap ?? null).not.toBeNull(); // a lock + guide was recorded
  });
});

describe('push-pull slice — depth-snaps the offset distance', () => {
  it('snaps the edge offset onto a nearby vertex depth', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'E'); // push-pull target
    const edgeId = m.profiles[pid].edgeIds[0];
    createOpenPathProfile(m, [[200, 300], [800, 300]], 'T'); // vertices at depth 300
    const h = harness(m);
    h.install(createPushPullSlice);

    h.get().startPushPull(edgeId);
    // Cursor 295 along the +y normal; with a tolerance it locks to depth 300.
    h.get().pushPullCursor([500, 295], 20);
    expect(approx(h.state().pushpull.distance, 300)).toBe(true);
  });

  it('without a snap radius the distance is the raw cursor offset', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'E');
    const edgeId = m.profiles[pid].edgeIds[0];
    createOpenPathProfile(m, [[200, 300], [800, 300]], 'T');
    const h = harness(m);
    h.install(createPushPullSlice);

    h.get().startPushPull(edgeId);
    h.get().pushPullCursor([500, 295], 0);
    expect(approx(h.state().pushpull.distance, 295)).toBe(true);
  });
});

describe('split (add-vertex) slice — measure-style cursor snap, projected onto the edge', () => {
  it('snaps the new vertex onto where another edge crosses the target', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'E'); // target edge
    const edgeId = m.profiles[pid].edgeIds[0];
    createOpenPathProfile(m, [[600, -500], [600, 500]], 'X'); // crosses target at (600,0)
    const h = harness(m);
    h.install(createSplitSlice);

    h.get().startSplit(edgeId);
    h.get().splitCursor([605, 30], 50); // hover near the crossing
    expect(approx(h.state().split.distance, 600)).toBe(true); // from 'start'
    expect(h.state().split.snap).not.toBeNull();
  });

  it('hovering an off-axis vertex projects the split onto the edge (with a guide)', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'E'); // target edge (on x-axis)
    const edgeId = m.profiles[pid].edgeIds[0];
    // A vertex 400 off the edge axis at x=300; its projection onto the edge is 300.
    createOpenPathProfile(m, [[300, 400], [300, 900]], 'V');
    const h = harness(m);
    h.install(createSplitSlice);

    h.get().startSplit(edgeId);
    h.get().splitCursor([305, 405], 50); // hover near the off-axis geometry
    expect(approx(h.state().split.distance, 300)).toBe(true); // projected onto the edge
    expect(h.state().split.snap?.guides.length).toBeGreaterThan(0); // guide to the on-edge point
  });

  it('snaps onto a passed-in reference candidate (DXF / trace point)', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'E');
    const edgeId = m.profiles[pid].edgeIds[0];
    const h = harness(m);
    h.install(createSplitSlice);

    h.get().startSplit(edgeId);
    // A reference point off-axis at x=700; hover near it (measure-style).
    const refCandidates: SnapEdge[] = [{ start: [700, 250], end: [700, 250] }];
    h.get().splitCursor([702, 248], 50, refCandidates);
    expect(approx(h.state().split.distance, 700)).toBe(true);
    expect(h.state().split.snap).not.toBeNull();
  });

  it('falls back to the raw projection when nothing is near (and no snap radius)', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'E');
    const edgeId = m.profiles[pid].edgeIds[0];
    createOpenPathProfile(m, [[600, -500], [600, 500]], 'X');
    const h = harness(m);
    h.install(createSplitSlice);

    h.get().startSplit(edgeId);
    h.get().splitCursor([420, 30], 0); // snapping off → raw projection at x=420
    expect(approx(h.state().split.distance, 420)).toBe(true);
    expect(h.state().split.snap).toBeNull();
  });
});

describe('terrain snap candidates', () => {
  const withTerrain = (): SceneModel => {
    const m = emptyModel();
    m.terrains['terr_1'] = {
      id: 'terr_1',
      name: 'Site',
      boundary: [[0, 0, 0], [10000, 0, 0], [10000, 8000, 0], [0, 8000, 0]],
      points: { sp1: { id: 'sp1', position: [5000, 4000, 1500] } },
      contours: { c1: { id: 'c1', points: [[1000, 1000, 500], [3000, 1000, 500]], closed: false } },
      regions: { r1: { id: 'r1', name: 'R', outline: [[2000, 2000], [4000, 2000], [4000, 3000]], materialId: 'mat' } },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    return m;
  };

  it('exposes boundary corners, contour vertices and spot heights (region outlines are real edges now)', () => {
    const cands = terrainSnapCandidates(withTerrain());
    expect(hasVertex(cands, [0, 0])).toBe(true); // boundary corner
    expect(hasVertex(cands, [10000, 8000])).toBe(true); // far boundary corner
    expect(hasVertex(cands, [5000, 4000])).toBe(true); // spot height (XY)
    expect(hasVertex(cands, [1000, 1000])).toBe(true); // contour vertex
    // v30: region outlines are closed profiles of real edges in `m.edges`, so
    // the generic edge snapping (worldEdges + gates) owns them — not duplicated here.
    expect(hasVertex(cands, [2000, 2000])).toBe(false);
    // The cursor near a boundary corner locks onto it.
    expect(snapAmong(cands, [40, 30], 600)).toEqual({ point: [0, 0], kind: 'vertex' });
  });

  it('skips a terrain whose layer is hidden', () => {
    const m = withTerrain();
    m.terrains['terr_1'].layerId = 'lay_x';
    expect(terrainSnapCandidates(m, { lay_x: true })).toEqual([]);
    expect(terrainSnapCandidates(m, { lay_x: false }).length).toBeGreaterThan(0);
  });
});
