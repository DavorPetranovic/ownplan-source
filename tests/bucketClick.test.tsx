// @vitest-environment jsdom
/**
 * Stage 1 on the palette buckets (merge of lane B into stage 9's renderer): a
 * left click on a face bucket mesh commits the pick candidate of the solid the
 * click ray meets first, through the provider's `commitPick`. A parked or
 * ghosted solid in front lets the click through to the one behind it; a solid
 * whose candidate is null takes the click and selects nothing; an orbit drag
 * or a right click selects nothing.
 */
import { act, createElement, useState } from 'react';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRoot, extend, useThree } from '@react-three/fiber';
import type { PickCandidate } from '../src/core/index';
import { SolidBatchProvider, useSolidBatchEntry, useSolidBatcher, type PickCommit } from '../src/render/scene3d/SolidBatchLayer';
import { placementMatrix, type BatchEntrySpec } from '../src/render/scene3d/solidBatch';

extend(THREE as unknown as Record<string, unknown>);

const LOOK = { color: '#888888', metalness: 0.05, roughness: 0.85, polygonOffset: false, castShadow: false, receiveShadow: false };
const GEOM = new THREE.BoxGeometry(1000, 1000, 1000).toNonIndexed();

type State = 'shown' | 'parked' | 'ghost';
const specOf = (z: number, state: State, pick: PickCandidate | null): BatchEntrySpec | null =>
  state === 'parked'
    ? null
    : { geom: GEOM, face: LOOK, edgePoints: null, edge: null, matrix: placementMatrix([0, 0, z]), ghost: state === 'ghost', pick: { candidate: pick } };

let scene: THREE.Scene | null = null;
const Capture = () => {
  scene = useThree((st) => st.scene);
  return null;
};
const Solid = ({ z, state, pick }: { z: number; state: State; pick: PickCandidate | null }) => {
  useSolidBatchEntry(useSolidBatcher(), specOf(z, state, pick));
  return null;
};

let setNear: (s: { state: State; pick: PickCandidate | null }) => void = () => undefined;
const Scene = ({ commit }: { commit: PickCommit }) => {
  const [near, sn] = useState<{ state: State; pick: PickCandidate | null }>({ state: 'shown', pick: { kind: 'wall', id: 'near' } });
  setNear = sn;
  return createElement(SolidBatchProvider, {
    commitPick: commit,
    children: [
      createElement(Capture, { key: 'c' }),
      createElement(Solid, { key: 'n', z: 3000, state: near.state, pick: near.pick }),
      createElement(Solid, { key: 'f', z: 0, state: 'shown', pick: { kind: 'face', id: 'far' } }),
    ],
  });
};

const stubGl = (canvas: unknown) =>
  ({
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    getPixelRatio: () => 1,
    shadowMap: { enabled: false, type: 0 },
    xr: { enabled: false, isPresenting: false, addEventListener() {}, removeEventListener() {}, setAnimationLoop() {} },
    info: { render: {} },
    outputColorSpace: 'srgb',
    toneMapping: 0,
    dispose() {},
    forceContextLoss() {},
  }) as unknown as THREE.WebGLRenderer;

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};

/** A click straight down the z axis at (x, y), dispatched to the nearest bucket mesh hit, as R3F would. */
const click = (x: number, y: number, patch: { button?: number; delta?: number } = {}) => {
  const ray = new THREE.Ray(new THREE.Vector3(x, y, 20_000), new THREE.Vector3(0, 0, -1));
  const meshes: THREE.Object3D[] = [];
  scene!.updateMatrixWorld(true);
  scene!.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && o.userData.faceBucket) meshes.push(o);
  });
  const hit = new THREE.Raycaster(ray.origin, ray.direction).intersectObjects(meshes, false)[0];
  if (!hit) return false;
  const onClick = (hit.object as unknown as { __r3f: { handlers: { onClick?: (e: unknown) => void } } }).__r3f.handlers.onClick;
  onClick?.({
    ...hit,
    button: patch.button ?? 0,
    delta: patch.delta ?? 0,
    ray,
    eventObject: hit.object,
    stopPropagation() {},
    nativeEvent: { shiftKey: false, clientX: 1, clientY: 2 },
  });
  return true;
};

const rafWas = globalThis.requestAnimationFrame;
const actWas = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = ((fn: FrameRequestCallback) => setTimeout(() => fn(performance.now()), 0)) as unknown as typeof requestAnimationFrame;
});
afterAll(() => {
  globalThis.requestAnimationFrame = rafWas;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = actWas;
});

describe('a click on a face bucket', () => {
  it('commits the front solid, skips parked and ghosted ones, and honours null picks and drags', async () => {
    const commit = vi.fn<PickCommit>();
    const canvas = document.createElement('canvas');
    const root = createRoot(canvas);
    root.configure({ gl: stubGl, size: { width: 400, height: 300, top: 0, left: 0 }, frameloop: 'never', events: undefined });
    await act(async () => void root.render(createElement(Scene, { commit })));
    await settle();
    const last = () => commit.mock.calls.at(-1)?.[0];

    expect(click(100, 100)).toBe(true);
    expect(last()).toEqual({ kind: 'wall', id: 'near' });
    expect(commit.mock.calls.at(-1)?.slice(1)).toEqual([false, 1, 2]);

    // An orbit drag and a right click select nothing.
    const n = commit.mock.calls.length;
    click(100, 100, { delta: 10 });
    click(100, 100, { button: 2 });
    expect(commit.mock.calls.length).toBe(n);

    // Parked (selected, a hidden layer): its vertices stay in the bucket, the click goes through.
    await act(async () => setNear({ state: 'parked', pick: { kind: 'wall', id: 'near' } }));
    await settle();
    expect(click(100, 100)).toBe(true);
    expect(last()).toEqual({ kind: 'face', id: 'far' });

    // Ghosted (member focus): the same.
    await act(async () => setNear({ state: 'ghost', pick: { kind: 'wall', id: 'near' } }));
    await settle();
    commit.mockClear();
    expect(click(100, 100)).toBe(true);
    expect(last()).toEqual({ kind: 'face', id: 'far' });

    // Shown again but unselectable (outside the open group): it takes the click and selects nothing.
    await act(async () => setNear({ state: 'shown', pick: null }));
    await settle();
    commit.mockClear();
    expect(click(100, 100)).toBe(true);
    expect(commit).not.toHaveBeenCalled();

    await act(async () => root.unmount());
  });
});
