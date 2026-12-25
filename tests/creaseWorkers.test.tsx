// @vitest-environment jsdom
/**
 * Incremental scale stage 16: cold-load creasing in workers.
 *
 * - The arrays a worker makes (`creaseArrays`, the same code in a worker) are
 *   the arrays the main thread made before this stage, value for value, and a
 *   body built from primed arrays equals the body creased on the main thread.
 * - The pool posts mesh data in batches, primes every result, and resolves;
 *   with no workers, or a worker that fails, nothing is primed and the
 *   builders crease on the main thread as before.
 * - The gate (`BodyWarmup`) holds the layers back on a cold model until the
 *   workers have primed it, then the layers build every wall and slab body
 *   without creasing; an edit never waits.
 *
 * Node has no module workers here, so the pool runs a stand-in that clones
 * each message (as postMessage does) and creases with the worker's function.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { projectOpeningLines, serializeModel, type MeshData, type OpeningPart, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { useStore } from '@state/store';
import { creaseArrays, creaseStats, isPrimed, primeCrease, unprime, type CreaseInput } from '../src/render/scene3d/crease';
import { CreasePool, setCreasePoolForTests, type CreaseWorkerLike } from '../src/render/scene3d/creasePool';
import { BodyLease, buildStoreBody, sharedBodyStore } from '../src/render/scene3d/bodyStore';
import { buildEdgePoints, buildSolidBody } from '../src/render/scene3d/solidBody';
import { sharedElementMeshes } from '../src/render/scene3d/sharedMeshes';
import { BodyWarmup, coldMeshes } from '../src/render/scene3d/BodyWarmup';
import { openingPartBody } from '../src/render/scene3d/OpeningObjects3D';
import { openingItems3d } from '../src/render/scene3d/openingParts3d';
import { useStyle3d } from '../src/render/useStyle3d';

const INITIAL = useStore.getState();
afterEach(() => {
  cleanup();
  setCreasePoolForTests(null);
  useStore.setState(INITIAL, true);
});

let mediumModel: SceneModel | null = null;
const medium = () => (mediumModel ??= generateStressProject('medium', 1));

/** The main-thread creasing this stage replaced, verbatim (bodyStore.ts and solidBody.ts before stage 16). */
const oldCrease = (data: MeshData, angle: number) => {
  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  indexed.setIndex(new THREE.BufferAttribute(data.indices, 1));
  const geom = toCreasedNormals(indexed, THREE.MathUtils.degToRad(angle));
  const eg = new THREE.EdgesGeometry(indexed, angle);
  const attr = eg.getAttribute('position');
  const edges = Float32Array.from(attr.array as ArrayLike<number>).subarray(0, attr.count * 3);
  return { position: geom.getAttribute('position').array as Float32Array, normal: geom.getAttribute('normal').array as Float32Array, edges };
};

const sameBits = (a: Float32Array, b: Float32Array) =>
  a.length === b.length && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;

/** A stand-in worker: clones the message as postMessage does and creases with the worker's function. */
const fakeSpawn =
  (log: number[], fail = false) =>
  (): CreaseWorkerLike => {
    const w: CreaseWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(msg) {
        const jobs = structuredClone(msg) as { id: number; data: CreaseInput; angle: number }[];
        log.push(jobs.length);
        setTimeout(() => {
          if (fail) return w.onerror?.(new Error('no module workers'));
          const out = jobs.map((j) => ({ id: j.id, ...creaseArrays(j.data, j.angle) }));
          w.onmessage?.({ data: structuredClone(out) });
        }, 0);
      },
      terminate() {},
    };
    return w;
  };

const meshesOf = (m: SceneModel): MeshData[] => [...Object.values(sharedElementMeshes.wallMeshes(m)), ...Object.values(sharedElementMeshes.extrusionMeshes(m))];

describe('worker creasing gives the main thread’s bodies', () => {
  it('creaseArrays equals the creasing it replaced, bit for bit, on every wall and slab of medium at two angles', () => {
    const datas = meshesOf(medium());
    expect(datas.length).toBeGreaterThan(200);
    for (const angle of [30, 60])
      for (const d of datas) {
        const a = creaseArrays(d, angle);
        const o = oldCrease(d, angle);
        expect(sameBits(a.position, o.position)).toBe(true);
        expect(sameBits(a.normal, o.normal)).toBe(true);
        expect(sameBits(a.edges, o.edges)).toBe(true);
      }
  });

  it('a body built from primed (cloned) arrays equals the main-thread body, and creases nothing', () => {
    const datas = meshesOf(medium()).slice(0, 60);
    for (const d of datas) {
      const plain = buildStoreBody(d, 30);
      primeCrease(d, 30, structuredClone(creaseArrays(d, 30)));
      const before = creaseStats.mainCreases;
      const used = creaseStats.primedUsed;
      const primed = buildStoreBody(d, 30);
      expect(creaseStats.mainCreases).toBe(before);
      expect(creaseStats.primedUsed).toBe(used + 1);
      for (const k of ['position', 'normal'] as const)
        expect(sameBits(primed.geom.getAttribute(k).array as Float32Array, plain.geom.getAttribute(k).array as Float32Array)).toBe(true);
      expect(sameBits(primed.edges, plain.edges)).toBe(true);
      // The other builders read the same primes (wall seams, opening and stair parts).
      expect(buildEdgePoints(d, 30)).toEqual(plain.edgePoints);
      expect(buildSolidBody(d, 30).edgePoints).toEqual(plain.edgePoints);
      unprime(d);
      expect(isPrimed(d, 30)).toBe(false);
    }
  });
});

describe('crease pool', () => {
  it('primes every cold mesh in batches; skips primed ones; resolves with nothing primed without workers or on a failure', async () => {
    const datas = meshesOf(medium());
    const log: number[] = [];
    const pool = new CreasePool(fakeSpawn(log), 3, 2000);
    const r = await pool.prime(datas, 45);
    expect(r.primed).toBe(datas.length);
    expect(log.length).toBeGreaterThan(1);
    expect(log.reduce((a, b) => a + b, 0)).toBe(datas.length);
    for (const d of datas) expect(isPrimed(d, 45)).toBe(true);
    const again = await pool.prime(datas, 45);
    expect(again.primed).toBe(0);
    expect(again.skipped).toBe(datas.length);
    for (const d of datas) unprime(d);

    const none = await new CreasePool(null, 0).prime(datas, 45);
    expect(none.primed).toBe(0);
    const broken = new CreasePool(fakeSpawn([], true), 2);
    const fail = await broken.prime(datas, 45);
    expect(fail.primed).toBe(0);
    expect(broken.available).toBe(false);
    for (const d of datas) expect(isPrimed(d, 45)).toBe(false);
  });
});

describe('BodyWarmup holds the layers back on a cold model only', () => {
  it('a cold load waits for the workers, then builds every wall and slab body without creasing; an edit passes at once', async () => {
    useStore.getState().loadJson(serializeModel(medium()));
    const log: number[] = [];
    setCreasePoolForTests(new CreasePool(fakeSpawn(log), 2));
    let renders = 0;
    let built = 0;
    const Layer = () => {
      const model = useStore((s) => s.model);
      const { smoothAngle } = useStyle3d();
      const [lease] = useState(() => new BodyLease(sharedBodyStore));
      useMemo(() => {
        lease.begin();
        for (const d of meshesOf(model)) {
          lease.get(d, smoothAngle);
          built++;
        }
        lease.end();
      }, [model, smoothAngle, lease]);
      renders++;
      return null;
    };
    const main0 = creaseStats.mainCreases;
    render(
      <BodyWarmup minVertices={1000}>
        <Layer />
      </BodyWarmup>,
    );
    // Held: the layer has not rendered, the workers have the meshes.
    expect(renders).toBe(0);
    expect(log.length).toBeGreaterThan(0);
    await act(async () => {
      for (let i = 0; i < 20 && renders === 0; i++) await new Promise((r) => setTimeout(r, 10));
    });
    expect(renders).toBeGreaterThan(0);
    const walls = meshesOf(useStore.getState().model).length;
    expect(built).toBe(walls);
    // Every body came from the workers' arrays.
    expect(creaseStats.mainCreases).toBe(main0);
    // An edit: most bodies are warm, so the layer renders in the same commit.
    const before = renders;
    const posted = log.length;
    const wall = Object.keys(useStore.getState().model.walls)[0];
    await act(async () => {
      // A one-wall edit: that wall gets new mesh data, the rest stay warm.
      const m = useStore.getState().model;
      const w = m.walls[wall];
      useStore.setState({ model: { ...m, walls: { ...m.walls, [wall]: { ...w, height: (w.height ?? 3000) + 100 } } } });
    });
    expect(renders).toBeGreaterThan(before);
    expect(log.length).toBe(posted);
  });

  // Stage 16 review fix: the gate keyed on the model object held the layers back
  // (unmounting every solid layer) on any edit that replaced most meshes.
  it('an edit of every wall and slab, its undo and its redo keep the layers mounted and post nothing; a reload holds them again', async () => {
    // Fresh seeds per load: the body store keeps the bodies an earlier test built.
    useStore.getState().loadJson(serializeModel(generateStressProject('medium', 2)));
    const log: number[] = [];
    setCreasePoolForTests(new CreasePool(fakeSpawn(log), 2));
    let renders = 0;
    let mounts = 0;
    let unmounts = 0;
    const Layer = () => {
      const model = useStore((s) => s.model);
      const { smoothAngle } = useStyle3d();
      const [lease] = useState(() => new BodyLease(sharedBodyStore));
      useMemo(() => {
        lease.begin();
        for (const d of meshesOf(model)) lease.get(d, smoothAngle);
        lease.end();
      }, [model, smoothAngle, lease]);
      useEffect(() => {
        mounts++;
        return () => {
          unmounts++;
        };
      }, []);
      renders++;
      return null;
    };
    render(
      <BodyWarmup minVertices={1000}>
        <Layer />
      </BodyWarmup>,
    );
    await act(async () => {
      for (let i = 0; i < 50 && renders === 0; i++) await new Promise((r) => setTimeout(r, 10));
    });
    expect(mounts).toBe(1);
    const posted = log.length;
    expect(posted).toBeGreaterThan(0);

    // Every wall 100 mm taller and every slab 10 mm thicker, filed as one undo step.
    const m0 = useStore.getState().model;
    const walls = Object.fromEntries(Object.entries(m0.walls).map(([id, w]) => [id, { ...w, height: (w.height ?? 3000) + 100 }]));
    const extrusions = Object.fromEntries(Object.entries(m0.extrusions).map(([id, x]) => [id, { ...x, height: x.height + 10 }]));
    const edited = { ...m0, walls, extrusions } as SceneModel;
    const epoch = useStore.getState().modelEpoch;
    let before = renders;
    await act(async () => {
      const h = useStore.getState().history;
      useStore.setState({ model: edited, history: { past: [...h.past, m0], future: [] } });
    });
    // The edit made most meshes cold: the gate would have held. It passes, in the same commit.
    expect(useStore.getState().modelEpoch).toBe(epoch);
    expect(renders).toBeGreaterThan(before);
    for (const step of ['undo', 'redo'] as const) {
      before = renders;
      await act(async () => {
        useStore.getState()[step]();
      });
      expect(renders).toBeGreaterThan(before);
    }
    await act(async () => {
      for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 10));
    });
    expect(unmounts).toBe(0);
    expect(mounts).toBe(1);
    expect(log.length).toBe(posted);

    // A load is a new epoch: the cold model holds the layers back again.
    await act(async () => {
      useStore.getState().loadJson(serializeModel(generateStressProject('medium', 3)));
    });
    expect(useStore.getState().modelEpoch).not.toBe(epoch);
    expect(unmounts).toBe(1);
    expect(log.length).toBeGreaterThan(posted);
    await act(async () => {
      for (let i = 0; i < 50 && mounts < 2; i++) await new Promise((r) => setTimeout(r, 10));
    });
    expect(mounts).toBe(2);
  });

  it('a cold load posts only the opening parts that have no body yet', async () => {
    useStore.getState().loadJson(serializeModel(generateStressProject('medium', 4)));
    const model = useStore.getState().model;
    const angle = renderHook(() => useStyle3d().smoothAngle).result.current;
    const parts = new Set<CreaseInput>();
    for (const it of openingItems3d(model, null, {}, projectOpeningLines(model))) for (const p of it.parts) parts.add(p.mesh);
    expect(parts.size).toBeGreaterThan(0);
    // Every part already has its body (as after an earlier view of the same parts).
    for (const p of parts) openingPartBody({ mesh: p as OpeningPart['mesh'] }, angle);
    const walls = coldMeshes(model, angle).cold.length;
    const log: number[] = [];
    setCreasePoolForTests(new CreasePool(fakeSpawn(log), 2));
    render(
      <BodyWarmup minVertices={1000}>
        <i />
      </BodyWarmup>,
    );
    expect(log.length).toBeGreaterThan(0);
    await act(async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10));
    });
    expect(log.reduce((a, b) => a + b, 0)).toBe(walls);
  });
});
