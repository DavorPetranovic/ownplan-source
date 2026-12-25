// @vitest-environment jsdom
/**
 * SolidBatchProvider in a real R3F root (stub renderer, no WebGL): after every
 * flush, the scene React committed holds one main-pass mesh per face bucket
 * with shown slots, one ghost-pass mesh per face bucket with ghost slots and
 * one fat line per edge bucket with shown segments.
 *
 * Stage 9 review fix: a pass that turned on or off by texel writes alone
 * (member focus, a parked bucket revived) did not re-render the bucket list,
 * so solids vanished or ghosts never showed.
 */
import { act, createElement, useState } from 'react';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRoot, extend, useThree } from '@react-three/fiber';
import { SolidBatchProvider, useSolidBatchEntry, useSolidBatcher } from '../src/render/scene3d/SolidBatchLayer';
import { GpuResidency } from '../src/render/scene3d/gpuResidency';
import { CELL_MM, placementMatrix, type BatchEntrySpec, type InstancingPolicy, type SolidBatcher } from '../src/render/scene3d/solidBatch';

extend(THREE as unknown as Record<string, unknown>);

const LOOK = { color: '#888888', metalness: 0.05, roughness: 0.85, polygonOffset: false, castShadow: false, receiveShadow: false };
const GEOM = new THREE.BoxGeometry(1000, 1000, 1000);
const OUTLINE: [number, number, number][] = [
  [0, 0, 0],
  [1000, 0, 0],
];

interface Look {
  ghost: boolean;
  parked: boolean;
  edges: boolean;
}

const specOf = (x: number, l: Look): BatchEntrySpec | null =>
  l.parked
    ? null
    : {
        geom: GEOM,
        face: LOOK,
        edgePoints: l.edges ? OUTLINE : null,
        edge: l.edges ? { color: '#1e293b', width: 1 } : null,
        matrix: placementMatrix([x, 0, 0]),
        ghost: l.ghost,
      };

let scene: THREE.Scene | null = null;
let batcher: SolidBatcher | null = null;
const Capture = () => {
  scene = useThree((st) => st.scene);
  batcher = useSolidBatcher();
  return null;
};
const Solid = ({ x, look }: { x: number; look: Look }) => {
  useSolidBatchEntry(useSolidBatcher(), specOf(x, look));
  return null;
};

let setLook: (l: Look) => void = () => undefined;
/** The scene's instancing policy (null: off; the stage 16 runs instance from 2 solids). */
let instancing: InstancingPolicy | null = null;
let setFar: (n: number) => void = () => undefined;
/** The GPU residency the scene draws under (stage 17; a private one per test). */
let residency = new GpuResidency(Infinity);
const Scene = ({ initial }: { initial: Look }) => {
  const [look, sl] = useState(initial);
  const [far, sf] = useState(0);
  setLook = sl;
  setFar = sf;
  const far3 = { ghost: false, parked: false, edges: look.edges };
  return createElement(
    SolidBatchProvider,
    // Stage 16: the instanced runs draw every solid of the one shape as an instanced class.
    { instancing, residency, children: null },
    createElement(Capture),
    createElement(Solid, { x: 0, look }),
    createElement(Solid, { x: 2000, look }),
    // Solids in cells far away: each new one is a structural flush elsewhere.
    ...Array.from({ length: far }, (_, i) => createElement(Solid, { key: `far${i}`, x: (10 + i * 3) * CELL_MM, look: far3 })),
  );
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

/** What the scene mounts against what the buckets hold. */
const census = () => {
  const got = { main: 0, ghost: 0, edge: 0 };
  scene!.traverse((o) => {
    const t = o.userData.batch;
    if (t === 'face' || t === 'glass' || t === 'inst') got.main++;
    else if (t === 'ghost') got.ghost++;
    else if (t === 'edge') got.edge++;
  });
  const want = { main: 0, ghost: 0, edge: 0 };
  for (const o of batcher!.snapshot()) {
    if (o.kind === 'face' || o.kind === 'inst') {
      if (o.counts.shown > 0) want.main++;
      if (o.counts.ghost > 0) want.ghost++;
    } else if (o.counts.shown > 0) want.edge++;
  }
  return { got, want };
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

describe('SolidBatchProvider mounts the passes the buckets hold (stage 9 review fix)', () => {
  for (const inst of [false, true])
  for (const edges of [false, true])
    it(`member focus, selection, a structural flush elsewhere, deselect (edges ${edges ? 'on' : 'off'}${inst ? ', instanced' : ''})`, async () => {
      instancing = inst ? { promote: 2, demote: 1 } : null;
      const canvas = document.createElement('canvas');
      const root = createRoot(canvas);
      root.configure({ gl: stubGl, frameloop: 'never', size: { width: 800, height: 600, top: 0, left: 0 } });
      const base: Look = { ghost: false, parked: false, edges };
      await act(async () => void root.render(createElement(Scene, { initial: base })));
      await settle();
      const steps: [string, () => void, { main: number; ghost: number }][] = [
        ['load', () => undefined, { main: 1, ghost: 0 }],
        ['member focus on', () => setLook({ ...base, ghost: true }), { main: 0, ghost: 1 }],
        ['member focus off', () => setLook(base), { main: 1, ghost: 0 }],
        ['both selected', () => setLook({ ...base, parked: true }), { main: 0, ghost: 0 }],
        // Instanced, every solid of the one shape is in one class whatever its cell.
        ['a solid in another cell', () => setFar(1), { main: 1, ghost: 0 }],
        ['selection cleared', () => setLook(base), { main: inst ? 1 : 2, ghost: 0 }],
        ['member focus on again', () => setLook({ ...base, ghost: true }), { main: 1, ghost: 1 }],
        ['another solid far away', () => setFar(2), { main: inst ? 1 : 2, ghost: 1 }],
        ['member focus off again', () => setLook(base), { main: inst ? 1 : 3, ghost: 0 }],
      ];
      for (const [name, step, faces] of steps) {
        await act(async () => step());
        await settle();
        const { got, want } = census();
        if (inst && name === 'load') expect(batcher!.stats().instBuckets, name).toBe(1);
        expect(got, name).toEqual(want);
        expect({ main: got.main, ghost: got.ghost }, name).toEqual(faces);
      }
      await act(async () => void root.unmount());
    });
});

describe('GPU residency in the scene (stage 17)', () => {
  it('mounts only resident buckets, frees the evicted ones, and brings them back', async () => {
    instancing = null;
    residency = new GpuResidency(Infinity);
    const canvas = document.createElement('canvas');
    const root = createRoot(canvas);
    root.configure({ gl: stubGl, frameloop: 'never', size: { width: 800, height: 600, top: 0, left: 0 } });
    const base: Look = { ghost: false, parked: false, edges: true };
    await act(async () => void root.render(createElement(Scene, { initial: base })));
    await act(async () => setFar(3));
    await settle();
    // Everything fits: the scene is what it was before residency.
    const all = census();
    expect(all.got).toEqual(all.want);
    expect(all.got.main).toBe(4);
    const { wanted } = residency.stats();
    expect(residency.stats().evicted).toBe(0);
    // A budget for about half: the far cells go, the solids at the camera stay.
    const freed: string[] = [];
    for (const b of batcher!.snapshot()) b.geometry.addEventListener('dispose', () => freed.push(b.id));
    residency.budget = Math.floor(wanted / 2);
    await act(async () => residency.plan());
    await settle();
    const stats = residency.stats();
    expect(stats.evicted).toBeGreaterThan(0);
    expect(stats.used).toBeLessThanOrEqual(stats.budget);
    const mounted = new Set<string>();
    scene!.traverse((o) => {
      if (o.userData.batch) mounted.add((o as THREE.Mesh).geometry.uuid);
    });
    const shownBuckets = batcher!.snapshot().filter((b) => b.counts.shown > 0);
    let evicted = 0;
    for (const b of shownBuckets) {
      const drawn = mounted.has(b.geometry.uuid);
      const kept = [...freed].indexOf(b.id) < 0;
      if (!drawn) evicted++;
      // A bucket is drawn exactly when it was not freed.
      expect(drawn, b.id).toBe(kept);
    }
    expect(evicted).toBe(stats.evicted);
    expect(new Set(freed).size).toBe(stats.evicted);
    // The nearest cell (x = 0) is resident.
    const near = batcher!.snapshot().find((b) => b.kind === 'face' && (b.geometry.getAttribute('position') as THREE.BufferAttribute).getX(0) < CELL_MM);
    expect(near && mounted.has(near.geometry.uuid)).toBe(true);
    // Budget back: every bucket is drawn again, as before.
    residency.budget = Infinity;
    await act(async () => residency.plan());
    await settle();
    const back = census();
    expect(back.got).toEqual(all.got);
    await act(async () => void root.unmount());
    expect(residency.stats().tiles).toBe(0);
  });
});
