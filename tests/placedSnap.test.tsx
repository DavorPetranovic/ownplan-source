// @vitest-environment jsdom
/**
 * Request ca5849c3: Move, Rotate and Mirror snap to the outline and corners of
 * a column, as Measure and the drawing tools did already; so do the other
 * placed elements (beam, railing, roof, free form). Rotate also snaps to a
 * traced drawing, as Move does.
 * Request 8ff25d0d: the pointer over a label is where it is on the canvas.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LEVEL_0_ID,
  activeSnapCandidates,
  allSnapCandidates,
  createRailing,
  createRoof,
  createStructuralMember,
  emptyModel,
  emptySelectionRefs,
  snapAmong,
  structuralPlan,
  type SceneModel,
  type SnapEdge,
} from '@core/index';
import { unitOutlines } from '../src/core/transformUnits';
import { freeformPlanLines } from '../src/core/mesh/freeform';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { snapVisibilityOf } from '@state/snapVisibility';
import { canvasOffset } from '../src/render/canvasEvents';
import { RotateOverlay } from '../src/render/scene2d/RotateOverlay';
import { MirrorOverlay } from '../src/render/scene2d/MirrorOverlay';

type P = [number, number];
const plane = vi.hoisted(() => ({ move: null as null | ((e: unknown) => void), click: null as null | ((e: unknown) => void) }));
vi.mock('../src/render/scene2d/capturePlane', () => ({
  CapturePlane: ({ onPointerMove, onClick }: { onPointerMove: (e: unknown) => void; onClick: (e: unknown) => void }) => {
    plane.move = onPointerMove;
    plane.click = onClick;
    return null;
  },
}));
vi.mock('@react-three/drei', () => ({ Line: () => null, Html: () => null }));
vi.mock('@react-three/fiber', () => ({ useThree: (f: (s: unknown) => unknown) => f({ camera: { zoom: 1 } }), useFrame: () => undefined, events: () => ({}) }));

const INITIAL = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL, true);
});
const has = (c: SnapEdge[], p: readonly number[]) =>
  c.some((e) => [e.start, e.end].some((q) => Math.abs(q[0] - p[0]) < 1e-6 && Math.abs(q[1] - p[1]) < 1e-6));

const columnAt = (m: SceneModel, position: P, extra: object = {}) => {
  const id = createStructuralMember(m, { kind: 'column', position });
  Object.assign(m.structuralMembers![id], extra);
  return { id, corners: structuralPlan(m, m.structuralMembers![id])!.rings[0] };
};
const open = (m: SceneModel) => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {}, snapTolerance: 10 });

describe('a column in the snap targets of Move, Rotate and Mirror', () => {
  it('gives its corners, its sides and its reference point', () => {
    const m = emptyModel();
    const { corners } = columnAt(m, [5000, 5000]);
    const c = allSnapCandidates(m, undefined, { levelId: LEVEL_0_ID });
    for (const p of corners) expect(has(c, p)).toBe(true);
    expect(has(c, [5000, 5000])).toBe(true);
    const side: P = [corners[0][0] * 0.7 + corners[1][0] * 0.3, corners[0][1] * 0.7 + corners[1][1] * 0.3];
    expect(snapAmong(c, side, 5)?.kind).toBe('edge');
  });

  it('follows what the plan draws: storey, layer, the element in hand', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Up', elevation: 3000 };
    m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Off' };
    const { id, corners } = columnAt(m, [5000, 5000], { levelId: 'up', layerId: 'L' });
    expect(has(allSnapCandidates(m, undefined, { levelId: LEVEL_0_ID }), corners[0])).toBe(false);
    expect(has(allSnapCandidates(m, undefined, { levelId: 'up' }), corners[0])).toBe(true);
    expect(has(allSnapCandidates(m, undefined, { levelId: 'up', hiddenLayerIds: { L: true } }), corners[0])).toBe(false);
    expect(has(allSnapCandidates(m, undefined, { levelId: LEVEL_0_ID, inHand: new Set([id]) }), corners[0])).toBe(true);
    expect(has(allSnapCandidates(m, { ...emptySelectionRefs(), structuralIds: [id] }), corners[0])).toBe(false);
  });

  it('Move puts a corner of one column on a corner of another', () => {
    const m = emptyModel();
    const a = columnAt(m, [0, 2000]);
    const b = columnAt(m, [4000, 2000]);
    open(m);
    s().startMoveStructural(a.id);
    const grip = snapAmong(activeSnapCandidates(m, null, undefined, snapVisibilityOf(s())), [a.corners[0][0] + 3, a.corners[0][1] - 2], 10)!;
    expect(grip).toMatchObject({ kind: 'vertex', point: a.corners[0] });
    s().setMoveBase(grip.point as P);
    s().moveCursor([b.corners[0][0] - 4, b.corners[0][1] + 3], false, 10);
    expect(s().move!.snap?.point).toEqual(b.corners[0]);
    s().commitMove();
    const moved = structuralPlan(s().model, s().model.structuralMembers![a.id])!.rings[0][0];
    expect(moved[0]).toBeCloseTo(b.corners[0][0], 6);
    expect(moved[1]).toBeCloseTo(b.corners[0][1], 6);
  });
});

const event = (p: P) => ({ point: { x: p[0], y: p[1] }, nativeEvent: { shiftKey: false }, stopPropagation: () => undefined });

describe('the Rotate and Mirror points', () => {
  it('land on a corner of the column', () => {
    const m = emptyModel();
    const { id, corners } = columnAt(m, [5000, 5000]);
    open(m);
    s().startSelectionRotate({ ...emptySelectionRefs(), structuralIds: [id] });
    render(<RotateOverlay />);
    plane.click!(event([corners[2][0] + 4, corners[2][1] - 3]));
    expect(s().rotate!.base).toEqual(corners[2]);
    cleanup();
    s().cancelRotate();
    s().startSelectionMirror({ ...emptySelectionRefs(), structuralIds: [id] });
    render(<MirrorOverlay />);
    plane.click!(event([corners[1][0] + 4, corners[1][1] - 3]));
    expect(s().mirror!.start).toEqual(corners[1]);
  });

  it('land on a line of the traced drawing', () => {
    const m = emptyModel();
    const { id } = columnAt(m, [5000, 5000]);
    const traced = emptyModel();
    traced.edges.e = { id: 'e', start: [8000, 0], end: [8000, 3000] } as SceneModel['edges'][string];
    open(m);
    const space = { id: 'drw', name: 'Drawing' } as never;
    useStore.setState({
      spaces: { ...s().spaces, drw: space },
      inactiveSpaceData: { ...s().inactiveSpaceData, drw: { model: traced } as never },
      workingTrace: { enabled: true, spaceId: 'drw', color: '#f00' } as never,
    });
    s().startSelectionRotate({ ...emptySelectionRefs(), structuralIds: [id] });
    render(<RotateOverlay />);
    plane.click!(event([8004, 2997]));
    expect(s().rotate!.base).toEqual([8000, 3000]);
  });
});

it('beams, railings, roofs and free forms are targets too', () => {
  const m = emptyModel();
  const beam = createStructuralMember(m, { kind: 'beam', start: [0, 1000], end: [3000, 1000] });
  createRailing(m, { path: [[100, 4000], [2500, 4000]], levelId: LEVEL_0_ID });
  const roof = createRoof(m, { footprint: [[6000, 0], [9000, 0], [9000, 4000], [6000, 4000]], levelId: LEVEL_0_ID });
  const c = allSnapCandidates(m, undefined, { levelId: LEVEL_0_ID });
  expect(has(c, structuralPlan(m, m.structuralMembers![beam])!.axis[1])).toBe(true);
  expect(has(c, [2500, 4000])).toBe(true);
  expect(allSnapCandidates(m, { ...emptySelectionRefs(), roofIds: [roof] }).length).toBeLessThan(c.length);
  expect(allSnapCandidates(m, undefined, { levelId: 'elsewhere' }).length).toBe(1); // the origin
});

describe('only what the plan draws is a target', () => {
  const corner = (m: SceneModel, p: readonly number[]) => has(allSnapCandidates(m, undefined, snapVisibilityOf(s())), p);

  it('a roof plan: its roofs and the ones below, no column', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Up', elevation: 3000 };
    const { corners } = columnAt(m, [5000, 5000], { levelId: 'up' });
    const roof = createRoof(m, { footprint: [[6000, 0], [9000, 0], [9000, 4000], [6000, 4000]], levelId: LEVEL_0_ID });
    const roofPoint = unitOutlines(m, { roofIds: [roof] })[0].pts[0];
    const placed = { levelId: 'up', reno: null, roofLevelId: 'up', roofReno: null };
    const on = (roofPlan: boolean) => allSnapCandidates(m, undefined, { levelId: 'up', placed: { ...placed, roofPlan } });
    expect([has(on(false), corners[0]), has(on(false), roofPoint)]).toEqual([true, false]);
    expect([has(on(true), corners[0]), has(on(true), roofPoint)]).toEqual([false, true]);
    // A sloped beam draws on a roof plan as a projection; a level one does not.
    const beam = (endZ: number, y: number) => {
      const id = createStructuralMember(m, { kind: 'beam', start: [0, y], end: [3000, y] });
      Object.assign(m.structuralMembers![id], { levelId: 'up', startZ: 0, endZ });
      return [3000, y];
    };
    const ends = [beam(1000, 7000), beam(0, 8000)];
    const c = allSnapCandidates({ ...m }, undefined, { levelId: 'up', placed: { ...placed, roofPlan: true } });
    expect(ends.map((p) => has(c, p))).toEqual([true, false]);
  });

  it('reveal keeps a column to its storey, an open group draws it', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Up', elevation: 3000 };
    const { corners } = columnAt(m, [5000, 5000], { levelId: 'up' });
    open(m);
    useStore.setState({ revealHiddenInView: true });
    expect(corner(m, corners[0])).toBe(false);
    useStore.setState({ activeGroupId: 'g' });
    expect(corner(m, corners[0])).toBe(true);
  });

  it('a free form with an L plan: its inner corner, and nothing across the open side', () => {
    const m = emptyModel();
    const L: P[] = [[0, 0], [4000, 0], [4000, 1000], [1000, 1000], [1000, 4000], [0, 4000]];
    const n = L.length;
    m.freeforms = {
      f: {
        id: 'f', name: 'L', levelId: LEVEL_0_ID,
        vertices: [...L.map(([x, y]) => [x, y, 0]), ...L.map(([x, y]) => [x, y, 500])],
        faces: [
          { loop: L.map((_, i) => n - 1 - i) },
          { loop: L.map((_, i) => n + i) },
          ...L.map((_, i) => ({ loop: [i, (i + 1) % n, n + ((i + 1) % n), n + i] })),
        ],
      },
    } as never;
    const c = allSnapCandidates(m, undefined, { levelId: LEVEL_0_ID });
    expect(snapAmong(c, [1003, 1002], 10)?.point).toEqual([1000, 1000]);
    expect(snapAmong(c, [2503, 2500], 10)).toBeNull();
    expect(c).toHaveLength(n + 1); // each side once, and the origin
  });
});

describe('the lines of a free form a plan shows', () => {
  type V3 = [number, number, number];
  const box = (x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, at = 0) => ({
    vertices: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] as V3[],
    faces: [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]].map((l) => ({ loop: l.map((i) => i + at) })),
  });
  const lines = (g: { vertices: V3[]; faces: unknown[] }) =>
    freeformPlanLines({ id: 'f', name: 'f', ...g } as never).map(([a, b]) => [a, b].map((p) => p.map(Math.round).join(',')).sort().join(' ')).sort();

  it('a body wider at the top hides its base', () => {
    const g = box(0, 0, 4000, 4000, 0, 900);
    for (let i = 0; i < 4; i++) g.vertices[i] = [g.vertices[i][0] ? 3000 : 1000, g.vertices[i][1] ? 3000 : 1000, 0];
    expect(lines(g)).toEqual(['0,0 0,4000', '0,0 4000,0', '0,4000 4000,4000', '4000,0 4000,4000']);
  });

  it('a body wider at the base shows its slopes, ends exact', () => {
    const g = box(0, 0, 4000, 4000, 0, 900);
    for (let i = 4; i < 8; i++) g.vertices[i] = [g.vertices[i][0] ? 3000 : 1000, g.vertices[i][1] ? 3000 : 1000, 900];
    expect(lines(g)).toHaveLength(12);
    const pts = freeformPlanLines({ id: 'f', name: 'f', ...g } as never).flat();
    expect(pts.every((p) => p.every((v) => [0, 1000, 3000, 4000].includes(v)))).toBe(true);
  });

  it('a nearly upright side keeps its top line (numbers a mesh would round)', () => {
    const g = box(1337.3, 495.6, 3499.2, 2305.3, 0, 380.8);
    for (let i = 0; i < 4; i++) g.vertices[i] = [g.vertices[i][0] + (i === 1 || i === 2 ? -2.7 : 2.7), g.vertices[i][1] + (i > 1 ? -2.7 : 2.7), 0];
    expect(lines(g)).toEqual(['1337,2305 1337,496', '1337,2305 3499,2305', '1337,496 3499,496', '3499,2305 3499,496']);
  });

  it('an edge that runs under a higher part stops where the part covers it', () => {
    const low = box(0, 0, 4000, 1000, 0, 100);
    const high = box(1000, -500, 2000, 1500, 500, 600, 8);
    const l = lines({ vertices: [...low.vertices, ...high.vertices], faces: [...low.faces, ...high.faces] });
    expect(l).toContain('0,0 1000,0');
    expect(l).toContain('2000,0 4000,0');
    expect(l).not.toContain('0,0 4000,0');
    expect(l).toHaveLength(2 + 4 + 4); // two ends, four pieces, the high part
  });
});

it('what the plan cut draws stays a target in reveal; a roof hidden with the eye is none in an open group', () => {
  const m = emptyModel();
  m.levels.up = { id: 'up', name: 'Up', elevation: 3000 };
  const beam = createStructuralMember(m, { kind: 'beam', start: [0, 1000], end: [3000, 1000] });
  Object.assign(m.structuralMembers![beam], { levelId: 'up', startZ: -2000, endZ: -2000 });
  const roof = createRoof(m, { footprint: [[6000, 0], [9000, 0], [9000, 4000], [6000, 4000]], levelId: LEVEL_0_ID });
  const roofPoint = unitOutlines(m, { roofIds: [roof] })[0].pts[0];
  open(m);
  const sees = (p: readonly number[]) => has(allSnapCandidates(m, undefined, snapVisibilityOf(s())), p);
  const cut = useDisplayPrefs.getState().planCut;
  useDisplayPrefs.setState({ planCut: true });
  try {
    expect(sees([3000, 1000])).toBe(true);
    useStore.setState({ revealHiddenInView: true });
    expect(sees([3000, 1000])).toBe(true);
  } finally {
    useDisplayPrefs.setState({ planCut: cut });
  }
  useStore.setState({ revealHiddenInView: false, activeGroupId: 'g' });
  expect(sees(roofPoint)).toBe(true);
  useStore.setState({ hiddenElementIds: { [roof]: true } });
  expect(sees(roofPoint)).toBe(false);
});

describe('the pointer on the canvas', () => {
  const host = document.createElement('div');
  host.getBoundingClientRect = () => ({ left: 100, top: 50 }) as DOMRect;
  const at = (target: Element) => ({ offsetX: 7, offsetY: 4, clientX: 420, clientY: 260, target, currentTarget: host });
  it('over the canvas: the event offset', () => {
    expect(canvasOffset(at(document.createElement('canvas')) as never)).toEqual([7, 4]);
  });
  it('over a label: counted from the container, whatever the label measures', () => {
    expect(canvasOffset(at(document.createElement('div')) as never)).toEqual([320, 210]);
  });
});
