// @vitest-environment jsdom
/**
 * 3D performance fixes:
 * 1. The 3D canvas ignores plan-only transient store keys (plan cursor and
 *    hover): a plan mouse move no longer redraws the 3D model, while any
 *    other change still does.
 * 2. A batched solid registers, updates and leaves the scene's batcher with
 *    its component's life.
 * 3. A sun that casts no shadow keeps the scene-following direction without
 *    walking the scene.
 * 4. The merged buckets commit inside the flush microtask, before any frame,
 *    and the geometries they replace are disposed only after that commit.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, render } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { useStore } from '@state/store';
import { SolidBatcher, placementMatrix, type BatchEntrySpec } from '../src/render/scene3d/solidBatch';

const three: { invalidate: () => void; gl: { domElement: HTMLCanvasElement } } = {
  invalidate: () => {},
  gl: { domElement: document.createElement('canvas') },
};
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  flushSync: <R,>(fn: () => R): R => fn(),
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));
const { InvalidateOnStore, PLAN_TRANSIENT_KEYS, changedOutside } = await import('@render/InvalidateOnStore');
const { useSolidBatchEntry, useBatchBuckets, scheduleBatchFlush } = await import('../src/render/scene3d/SolidBatchLayer');
const { placeSunWithoutShadow } = await import('../src/render/scene3d/ShadowSun');

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('changedOutside', () => {
  const ignore = new Set(['hover', 'pointerWorld']);
  it('is false for the same state and for changes only in ignored keys', () => {
    const a = { model: 1, hover: null, pointerWorld: null };
    expect(changedOutside(a, a, ignore)).toBe(false);
    expect(changedOutside(a, { ...a, hover: {}, pointerWorld: [1, 2] }, ignore)).toBe(false);
  });
  it('is true when any other key changes, is added or is removed', () => {
    const a = { model: 1, hover: null } as Record<string, unknown>;
    expect(changedOutside(a, { ...a, model: 2, hover: {} }, ignore)).toBe(true);
    expect(changedOutside(a, { ...a, extra: 1 }, ignore)).toBe(true);
    expect(changedOutside(a, { hover: null }, ignore)).toBe(true);
  });
  it('counts every new state as a change with nothing ignored', () => {
    const a = { model: 1 };
    expect(changedOutside(a, { ...a }, new Set())).toBe(true);
  });
});

describe('the 3D canvas ignores plan hover', () => {
  it('a plan cursor or hover change asks for no frame; a model change does', () => {
    let calls = 0;
    three.invalidate = () => void calls++;
    // The tile reconciler settles the reset state on its first change.
    act(() => useStore.setState({ pointerWorld: [0, 0] } as never));
    const tileId = Object.keys(useStore.getState().tiles.tiles)[0] ?? null;
    render(<InvalidateOnStore ignoreKeys={PLAN_TRANSIENT_KEYS} />);
    calls = 0;
    act(() => useStore.setState({ pointerWorld: [10, 20] } as never));
    act(() => useStore.setState({ hoveredTileId: tileId, hoveredViewport: '2d' } as never));
    expect(calls).toBe(0);
    act(() => useStore.setState({ selectedWallId: 'w1' } as never));
    // Once from the subscription, once after the re-render it caused.
    expect(calls).toBe(2);
    // A mixed change still counts.
    calls = 0;
    act(() => useStore.setState({ pointerWorld: [1, 1], selectedWallId: 'w2' } as never));
    expect(calls).toBe(2);
  });
  it('a canvas with no ignored keys (the plan) still repaints for every change', () => {
    let calls = 0;
    three.invalidate = () => void calls++;
    render(<InvalidateOnStore />);
    calls = 0;
    act(() => useStore.setState({ pointerWorld: [10, 20] } as never));
    expect(calls).toBe(2);
  });
});

describe('useSolidBatchEntry', () => {
  const spec = (x: number): BatchEntrySpec => ({
    geom: new THREE.BoxGeometry(1, 1, 1),
    face: { color: '#fff', metalness: 0, roughness: 0.9, polygonOffset: false, castShadow: false, receiveShadow: false },
    edgePoints: null,
    edge: null,
    matrix: placementMatrix([x, 0, 0]),
  });
  const Probe = ({ batcher, s, out }: { batcher: SolidBatcher | null; s: BatchEntrySpec | null; out: { batched?: boolean } }) => {
    out.batched = useSolidBatchEntry(batcher, s);
    return null;
  };

  it('registers on mount, follows the spec, parks on a null spec, comes back, and leaves on unmount', () => {
    const b = new SolidBatcher();
    const out: { batched?: boolean } = {};
    const s1 = spec(0);
    const r = render(<Probe batcher={b} s={s1} out={out} />);
    expect(out.batched).toBe(true);
    expect(b.size).toBe(1);
    b.flush();
    r.rerender(<Probe batcher={b} s={spec(5)} out={out} />);
    expect(b.flush()).toBe(true);
    r.rerender(<Probe batcher={b} s={null} out={out} />);
    expect(out.batched).toBe(false);
    // Stage 9: a null spec (a selected solid) parks the entry: hidden, slots kept.
    expect(b.size).toBe(1);
    b.flush();
    b.merges = 0;
    r.rerender(<Probe batcher={b} s={spec(5)} out={out} />);
    expect(b.size).toBe(1);
    b.flush();
    expect(b.merges).toBe(0);
    r.rerender(<Probe batcher={b} s={spec(1)} out={out} />);
    expect(b.size).toBe(1);
    r.unmount();
    expect(b.size).toBe(0);
  });

  it('without a batcher nothing is batched', () => {
    const out: { batched?: boolean } = {};
    render(<Probe batcher={null} s={spec(0)} out={out} />);
    expect(out.batched).toBe(false);
  });
});

describe('the batch buckets swap before the next frame', () => {
  const look = { color: '#fff', metalness: 0, roughness: 0.9, polygonOffset: false, castShadow: false, receiveShadow: false };
  const geom = new THREE.BoxGeometry(1, 1, 1);
  const spec = (x: number): BatchEntrySpec => ({ geom, face: look, edgePoints: null, edge: null, matrix: placementMatrix([x, 0, 0]) });
  const disposed = new Set<THREE.BufferGeometry>();
  const Entry = ({ batcher, x }: { batcher: SolidBatcher; x: number }) => {
    useSolidBatchEntry(batcher, spec(x));
    return null;
  };
  const Buckets = ({ batcher, shown, frames }: { batcher: SolidBatcher; shown: { geoms: THREE.BufferGeometry[] }; frames: boolean[] }) => {
    const buckets = useBatchBuckets(batcher, () => {
      // A frame asked for now draws the committed buckets: none may be disposed.
      frames.push(shown.geoms.every((g) => !disposed.has(g)));
    });
    shown.geoms = buckets.flatMap((b) => (b.kind === 'face' ? [b.geometry] : []));
    for (const g of shown.geoms) if (!g.hasEventListener('dispose', onDispose)) g.addEventListener('dispose', onDispose);
    return null;
  };
  const onDispose = (e: { target: THREE.BufferGeometry }) => void disposed.add(e.target);

  it('shows the first and every later merge right after the flush microtask, then disposes the replaced geometry', async () => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const b = new SolidBatcher();
    // The scene's scheduling, with the DOM renderer's flushSync for R3F's.
    b.onDirty = scheduleBatchFlush(b, (fn) => flushSync(fn));
    const shown = { geoms: [] as THREE.BufferGeometry[] };
    const frames: boolean[] = [];
    const r = render(
      <>
        <Entry batcher={b} x={0} />
        <Buckets batcher={b} shown={shown} frames={frames} />
      </>,
    );
    // Outside act: only the microtask may run, no scheduler task.
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      await Promise.resolve();
      // First load: the bucket that replaces the self-drawn solid is already committed.
      expect(shown.geoms).toHaveLength(1);
      const first = shown.geoms[0];
      expect(first.boundingBox!.max.x).toBeCloseTo(0.5, 6);
      env.IS_REACT_ACT_ENVIRONMENT = true;
      // Into the next 32 m cell: a new bucket replaces the old one.
      act(() =>
        r.rerender(
          <>
            <Entry batcher={b} x={40000} />
            <Buckets batcher={b} shown={shown} frames={frames} />
          </>,
        ),
      );
      env.IS_REACT_ACT_ENVIRONMENT = false;
      // The edit's flush runs in this microtask and commits there.
      expect(disposed.has(first)).toBe(false);
      await Promise.resolve();
      expect(shown.geoms).toHaveLength(1);
      expect(shown.geoms[0]).not.toBe(first);
      expect(shown.geoms[0].boundingBox!.max.x).toBeCloseTo(40000.5, 6);
      // The replaced geometry went only after the new one committed.
      expect(disposed.has(first)).toBe(true);
      expect(b.retiredCount).toBe(0);
      expect(frames.length).toBeGreaterThanOrEqual(2);
      expect(frames.every(Boolean)).toBe(true);
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });
});

describe('placeSunWithoutShadow', () => {
  it('aims the light along the same direction the scene-following placement uses', () => {
    const light = new THREE.DirectionalLight();
    const target = new THREE.Object3D();
    target.position.set(5000, 7000, 100);
    placeSunWithoutShadow(light, target);
    const dir = new THREE.Vector3().subVectors(light.position, target.position).normalize();
    const want = new THREE.Vector3(10, -8, 15).normalize();
    expect(dir.distanceTo(want)).toBeLessThan(1e-9);
  });
});
