/**
 * The body store (incremental scale stage 7, src/render/scene3d/bodyStore.ts):
 * content-keyed 64-bit bodies shared across layers and tiles, refcounted
 * through leases, an idle LRU, retire-then-dispose, and the forced-collision
 * guard. Replaces tests/solidBodyCache.test.ts (SolidBodyCache is gone).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BodyLease, BodyStore, buildStoreBody, meshHash64, setBodyHashForTests } from '../src/render/scene3d/bodyStore';
import { buildEdgePoints, buildSolidBody } from '../src/render/scene3d/solidBody';

/** A unit cube as MeshData (8 corners, 12 triangles), shifted by `dx`. */
const cube = (dx = 0) => ({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((v, i) => (i % 3 === 0 ? v + dx : v))),
  indices: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]),
});
/** A triangular prism: different lengths from the cube. */
const prism = () => ({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1]),
  indices: new Uint32Array([0, 2, 1, 3, 4, 5, 0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4, 2, 0, 3, 2, 3, 5]),
});

afterEach(() => setBodyHashForTests(null));

const pass = (lease: BodyLease, items: ReturnType<typeof cube>[], angle = 30) => {
  lease.begin();
  const out = items.map((d) => lease.get(d, angle));
  lease.end();
  return out;
};

describe('body store', () => {
  it('a store body is the SolidBody of buildSolidBody: same faces, same outline, flat edges', () => {
    const d = cube();
    const a = buildStoreBody(d, 30);
    const b = buildSolidBody(d, 30);
    expect(Array.from(a.geom.getAttribute('position').array)).toEqual(Array.from(b.geom.getAttribute('position').array));
    expect(Array.from(a.geom.getAttribute('normal').array)).toEqual(Array.from(b.geom.getAttribute('normal').array));
    expect(a.edgePoints).toEqual(buildEdgePoints(d, 30));
    expect(a.edges.length).toBe(24 * 3);
    expect(() => {
      (a as { edgePoints: unknown }).edgePoints = [];
    }).toThrow(/shared/);
  });

  it('new mesh data with the same content finds the same body; a different shape or angle builds', () => {
    const store = new BodyStore();
    const lease = new BodyLease(store);
    const [a] = pass(lease, [cube()]);
    const [b] = pass(lease, [cube()]);
    expect(b).toBe(a);
    const [c] = pass(lease, [cube(5)]);
    expect(c).not.toBe(a);
    const [e] = pass(lease, [cube(5)], 60);
    expect(e).not.toBe(c);
    expect(store.builds).toBe(3);
  });

  it('two elements of the same shape share one body; the mesh object is hashed once', () => {
    const store = new BodyStore();
    const hash = vi.fn(meshHash64);
    setBodyHashForTests(hash);
    const lease = new BodyLease(store);
    const d = cube();
    const [a, b] = pass(lease, [d, cube()]);
    expect(b).toBe(a);
    pass(lease, [d, d, d]);
    expect(hash).toHaveBeenCalledTimes(2); // d once, the second cube once
    expect(store.builds).toBe(1);
  });

  it('the 64-bit key: both lanes change with one flipped position bit, an index swap or the angle', () => {
    const d = cube();
    const [a, b] = meshHash64(d.positions, d.indices, 30);
    const e = cube();
    e.positions[7] = Math.fround(e.positions[7] + 1e-6);
    const f = cube();
    [f.indices[0], f.indices[1]] = [f.indices[1], f.indices[0]];
    for (const [x, y] of [meshHash64(e.positions, e.indices, 30), meshHash64(f.positions, f.indices, 30), meshHash64(d.positions, d.indices, 31)]) {
      expect(x).not.toBe(a);
      expect(y).not.toBe(b);
    }
  });

  it('forced collision: every mesh hashes the same, yet each shape gets its own body', () => {
    const store = new BodyStore();
    setBodyHashForTests(() => [1, 2]);
    const lease = new BodyLease(store);
    const [a, b, c] = pass(lease, [cube(), prism() as never, cube(3)]);
    // Different lengths (prism), and same lengths with different words (shifted cube).
    expect(new Set([a, b, c]).size).toBe(3);
    expect(store.collisions).toBeGreaterThanOrEqual(3);
    expect(a.geom.boundingBox ?? (a.geom.computeBoundingBox(), a.geom.boundingBox)).toBeTruthy();
    c.geom.computeBoundingBox();
    expect(c.geom.boundingBox!.min.x).toBeCloseTo(3, 6);
    // And each is still found again under the colliding key.
    const [a2, b2, c2] = pass(lease, [cube(), prism() as never, cube(3)]);
    expect([a2, b2, c2]).toEqual([a, b, c]);
  });

  it('forced collision: an off-sample difference with equal lengths, and one mesh at two angles, each get their own body', () => {
    // Review fix: the hit check once compared lengths and 8 sampled words and
    // not the angle; positions[1] is outside that sample.
    const store = new BodyStore();
    setBodyHashForTests(() => [1, 2]);
    const lease = new BodyLease(store);
    const a = cube();
    const b = cube();
    b.positions[1] += 500;
    const [ba, bb] = pass(lease, [a, b]);
    expect(bb).not.toBe(ba);
    bb.geom.computeBoundingBox();
    expect(bb.geom.boundingBox!.max.y).toBeCloseTo(500, 3);
    const [at30] = pass(lease, [a], 30);
    const [at89] = pass(lease, [a], 89);
    expect(at89).not.toBe(at30);
    // A fresh mesh object of the same content and angle still finds its body.
    const [again] = pass(lease, [cube()], 89);
    expect(again).toBe(at89);
    expect(store.collisions).toBeGreaterThanOrEqual(2);
  });

  it('the last lease to close empties the idle list and disposes it; a remount in the same commit keeps the bodies', async () => {
    const store = new BodyStore();
    const closed = vi.fn();
    store.onAllLeasesClosed(closed);
    const l1 = new BodyLease(store);
    const l2 = new BodyLease(store);
    const [a] = pass(l1, [cube()]);
    const [b] = pass(l2, [cube(2)]);
    const disposeA = vi.fn();
    const disposeB = vi.fn();
    a.geom.addEventListener('dispose', disposeA);
    b.geom.addEventListener('dispose', disposeB);
    expect(store.stats().openLeases).toBe(2);
    l1.dispose();
    await Promise.resolve();
    expect(store.stats()).toMatchObject({ openLeases: 1, idle: 1 }); // another view is open: a stays idle
    expect(closed).not.toHaveBeenCalled();
    // StrictMode's simulated unmount: dispose, then the mount effect again (attach), no render between.
    l2.dispose();
    l2.attach();
    await Promise.resolve();
    expect(disposeB).not.toHaveBeenCalled();
    expect(store.stats()).toMatchObject({ openLeases: 1, live: 1 });
    expect(closed).not.toHaveBeenCalled();
    // The real unmount: nothing is open, so every idle body is retired and disposed.
    l2.dispose();
    expect(disposeB).not.toHaveBeenCalled(); // deferred to a microtask
    await Promise.resolve();
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).toHaveBeenCalledTimes(1);
    expect(store.stats()).toMatchObject({ openLeases: 0, live: 0, idle: 0, idleBytes: 0, retired: 0 });
    expect(closed).toHaveBeenCalledTimes(1);
    // Reopening builds again.
    const l3 = new BodyLease(store);
    const [a2] = pass(l3, [cube()]);
    expect(a2).not.toBe(a);
  });

  it('the shared store: closing the last 3D layer also drops the shared per-element meshes', async () => {
    const { sharedBodyStore } = await import('../src/render/scene3d/bodyStore');
    const { sharedElementMeshes } = await import('../src/render/scene3d/sharedMeshes');
    const { emptyModel } = await import('@core/index');
    const m = emptyModel();
    const before = sharedElementMeshes.wallMeshes(m);
    expect(sharedElementMeshes.wallMeshes(m)).toBe(before); // cached per model object
    const lease = new BodyLease(sharedBodyStore);
    pass(lease, [cube()]);
    lease.dispose();
    await Promise.resolve();
    expect(sharedBodyStore.stats()).toMatchObject({ openLeases: 0, live: 0, idle: 0 });
    expect(sharedElementMeshes.wallMeshes(m)).not.toBe(before); // forgotten
  });

  it('a body no lease holds goes idle, is found again (undo), and is disposed only after eviction and release', () => {
    const store = new BodyStore();
    const lease = new BodyLease(store);
    const [a] = pass(lease, [cube()]);
    const dispose = vi.fn();
    a.geom.addEventListener('dispose', dispose);
    pass(lease, [cube(1)]); // a dropped: idle
    expect(store.stats().idle).toBe(1);
    const [a2] = pass(lease, [cube()]); // back: same body, no build
    expect(a2).toBe(a);
    expect(store.stats().idle).toBe(1); // cube(1) is idle now
    pass(lease, [cube(1)]);
    store.trim(); // evicts every idle body
    expect(dispose).not.toHaveBeenCalled(); // retired, maybe still on screen
    store.releaseRetired();
    expect(dispose).toHaveBeenCalledTimes(1);
    store.releaseRetired();
    expect(dispose).toHaveBeenCalledTimes(1);
    // Evicted: building it again makes a new body.
    const [a3] = pass(lease, [cube()]);
    expect(a3).not.toBe(a);
  });

  it('the idle list is bounded by bytes, oldest first', () => {
    const one = buildStoreBody(cube(), 30);
    const bytes = one.edges.byteLength + one.geom.getAttribute('position').array.byteLength + one.geom.getAttribute('normal').array.byteLength;
    const store = new BodyStore(bytes * 2.5);
    const lease = new BodyLease(store);
    const bodies = pass(lease, [cube(0), cube(1), cube(2), cube(3)]);
    pass(lease, []);
    expect(store.stats().idle).toBe(2);
    expect(store.stats().retired).toBe(2);
    const again = pass(lease, [cube(0), cube(3)]);
    expect(again[0]).not.toBe(bodies[0]); // oldest went first
    expect(again[1]).toBe(bodies[3]);
  });

  it('references are counted per lease: a body two layers hold stays live until both let go', () => {
    const store = new BodyStore();
    const l1 = new BodyLease(store);
    const l2 = new BodyLease(store);
    const [a] = pass(l1, [cube()]);
    pass(l2, [cube(), cube()]);
    pass(l1, []);
    expect(store.stats().live).toBe(1);
    l2.dispose();
    expect(store.stats()).toMatchObject({ live: 0, idle: 1 });
    // A pass begun again without end gives its references back first.
    l1.begin();
    l1.get(cube(), 30);
    l1.begin();
    l1.end();
    expect(store.stats()).toMatchObject({ live: 0, idle: 1 });
    expect(a).toBeTruthy();
  });
});
