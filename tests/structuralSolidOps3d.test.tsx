// @vitest-environment jsdom
/**
 * Member solid ops, 3D (step 3): a beam or column that is a solid-op target or
 * operator is drawn by BooleanSolids3D (its cut body, or the cutter ghost), so
 * Structural3D skips it and each member draws exactly once. Structural3D's
 * visible list must follow `model.solidOps` on its own: creating or removing an
 * op changes nothing else on the member, and a stale list would draw it twice
 * or leave it hidden. SolidMesh is replaced by a prop recorder.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPolygonProfile,
  createSolidOp,
  createStructuralMember,
  emptyModel,
  makeId,
  type Id,
  type PickCandidate,
  type SceneModel,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import type { PickSource } from '../src/render/scene3d/solidBatch';

const three = { invalidate: () => {}, scene: null, camera: null };
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  flushSync: <R,>(fn: () => R): R => fn(),
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));

const seen: (PickCandidate | null | undefined)[] = [];
/** The members mounted right now (mount adds, unmount removes): a memo'd member that does not re-render still counts. */
const live = new Map<string, number>();
vi.mock('../src/render/scene3d/SolidMesh', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/render/scene3d/SolidMesh')>();
  const { useEffect } = await import('react');
  return {
    ...real,
    SolidMesh: (p: { pick?: PickSource }) => {
      const pick = typeof p.pick === 'function' ? p.pick() : p.pick;
      seen.push(pick);
      const id = pick && 'id' in pick ? pick.id : '?';
      useEffect(() => {
        live.set(id, (live.get(id) ?? 0) + 1);
        return () => void live.set(id, (live.get(id) ?? 1) - 1);
      }, [id]);
      return null;
    },
  };
});

const mounted = (): string[] => [...live].flatMap(([id, n]) => Array<string>(n).fill(id)).sort();

const { Structural3D, visibleStructural3d } = await import('../src/render/scene3d/Structural3D');

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  seen.length = 0;
  live.clear();
  useStore.setState(INITIAL_STATE, true);
});

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

const block = (m: SceneModel, pts: Vec2[], height: number): Id => {
  const profileId = createPolygonProfile(m, pts, 'P');
  const id = makeId('extrusion');
  m.extrusions[id] = { id, name: 'S', type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [], height };
  return id;
};

/** A plain column, a target column (cut by a block), a beam that cuts a slab. */
const site = () => {
  const m: SceneModel = emptyModel();
  const plain = createStructuralMember(m, { kind: 'column', position: [8000, 8000] });
  const target = createStructuralMember(m, { kind: 'column', position: [2000, 1000] });
  const cutter = block(m, rect(1800, 800, 2200, 1200), 1000);
  const operator = createStructuralMember(m, { kind: 'beam', start: [0, 5000], end: [4000, 5000] });
  const slab = block(m, rect(0, 4000, 4000, 6000), 6000);
  const targetOp = createSolidOp(m, 'subtract', target, [cutter])!;
  const operatorOp = createSolidOp(m, 'subtract', slab, [operator])!;
  expect(targetOp).toBeTruthy();
  expect(operatorOp).toBeTruthy();
  return { m, plain, target, operator, targetOp, operatorOp };
};

const drawnIds = (): string[] => {
  seen.length = 0;
  act(() => void render(createElement(Structural3D)));
  const ids = seen.map((p) => (p && 'id' in p ? p.id : '?'));
  cleanup();
  return ids.sort();
};

describe('Structural3D skips solid-op operands', () => {
  it('visibleStructural3d leaves out a target and an operator member', () => {
    const { m, plain } = site();
    expect(visibleStructural3d(m, null, {}).map((x) => x.id)).toEqual([plain]);
    // A model with no ops (or no member table) draws every member, and nothing throws.
    expect(visibleStructural3d({ ...m, solidOps: {} }, null, {})).toHaveLength(3);
    expect(visibleStructural3d({ solidOps: {} }, null, {})).toEqual([]);
  });

  it('draws only the plain member, picking as itself', () => {
    const { m, plain } = site();
    useStore.setState({ model: m, multiSelection: [], hiddenLayerIds: {}, activeGroupId: null, activeTerrainId: null });
    expect(drawnIds()).toEqual([plain]);
  });

  it('follows an op created or removed while the members stay the same', () => {
    const { m, plain, target, operator, targetOp } = site();
    const allOps = m.solidOps;
    useStore.setState({ model: { ...m, solidOps: {} }, multiSelection: [], hiddenLayerIds: {}, activeGroupId: null, activeTerrainId: null });
    act(() => void render(createElement(Structural3D)));
    expect(mounted()).toEqual([plain, target, operator].sort());

    // Only `solidOps` changes: the member table keeps its identity.
    const members = useStore.getState().model.structuralMembers;
    const setOps = (solidOps: SceneModel['solidOps']) =>
      act(() => useStore.setState({ model: { ...useStore.getState().model, solidOps } }));
    setOps({ [targetOp]: allOps[targetOp] });
    expect(useStore.getState().model.structuralMembers).toBe(members);
    expect(mounted()).toEqual([plain, operator].sort());

    setOps(allOps);
    expect(mounted()).toEqual([plain]);

    // Removing the ops brings both members back, each drawn once.
    setOps({});
    expect(mounted()).toEqual([plain, target, operator].sort());
  });
});
