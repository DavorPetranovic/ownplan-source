/**
 * Stage 1 of the incremental-scale design: click picking on the merged face
 * buckets (solidBatch.ts + bucketPick.ts).
 *
 * - the face-to-entry map names the solid that owns every merged triangle;
 * - the tree raycast finds the same nearest solid, at the same distance, as
 *   three's per-solid raycast (the oracle), mirrored placements included;
 * - a pass-through entry is skipped and the next hit taken;
 * - the tree is built once per merged geometry, and a re-merge gets a new one;
 *   an in-place rewrite refits it and an append into headroom rebuilds it
 *   (palette buckets, stage 9), checked against the per-solid oracle after a
 *   random run of edits;
 * - a parked, ghosted or removed solid is never hit;
 * - a change of pick alone re-merges nothing and is read at click time.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CELL_MM, SolidBatcher, batchEntryAtVertex, placementMatrix, type BatchEntrySpec, type FaceBucketOut, type FaceLook } from '../src/render/scene3d/solidBatch';
import { bucketBvh, bucketBvhStats, bucketRaycast, prewarmBucketBvhs, raycastFaceBucket, type BucketIntersection } from '../src/render/scene3d/bucketPick';

const LOOK: FaceLook = { color: '#94a3b8', metalness: 0.05, roughness: 0.85, polygonOffset: false, castShadow: false, receiveShadow: false };

/** A unit box (non-indexed, as SolidMesh bodies are), 0..1 on each axis. */
const box = (): THREE.BufferGeometry => new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0.5).toNonIndexed();

const spec = (geom: THREE.BufferGeometry, matrix: THREE.Matrix4, name: string, passThrough = false): BatchEntrySpec => ({
  geom,
  face: LOOK,
  edgePoints: null,
  edge: null,
  matrix,
  pick: { candidate: { kind: 'wall', id: name }, passThrough },
});

const faceBuckets = (b: SolidBatcher): FaceBucketOut[] => b.snapshot().filter((x): x is FaceBucketOut => x.kind === 'face');

const nameOf = (s: BatchEntrySpec | undefined): string | undefined => {
  const c = s?.pick?.candidate;
  return c && 'id' in c ? c.id : undefined;
};

describe('face-to-entry map', () => {
  it('names the owner of every merged vertex', () => {
    const b = new SolidBatcher();
    const geoms = [box(), new THREE.PlaneGeometry(1, 1).toNonIndexed(), box()];
    geoms.forEach((g, i) => b.set({ i }, spec(g, placementMatrix([i * 10, 0, 0]), `s${i}`)));
    b.flush();
    const [out] = faceBuckets(b);
    expect(out.counts.shown).toBe(3);
    let v = 0;
    geoms.forEach((g, i) => {
      const n = g.getAttribute('position').count;
      for (let k = 0; k < n; k++) expect(nameOf(batchEntryAtVertex(out, v + k)?.spec)).toBe(`s${i}`);
      v += n;
    });
    expect(batchEntryAtVertex(out, v)).toBeUndefined();
    expect(batchEntryAtVertex(out, -1)).toBeUndefined();
  });
});

describe('tree raycast against the per-solid oracle', () => {
  it('finds the same nearest solid and distance on random rays, mirrored placements included', () => {
    let seed = 3;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const b = new SolidBatcher();
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const oracle: THREE.Mesh[] = [];
    for (let i = 0; i < 120; i++) {
      const g = rnd() < 0.5 ? box() : new THREE.CylinderGeometry(0.5, 0.5, 2, 12).rotateX(Math.PI / 2).toNonIndexed();
      const mirror = rnd() < 0.3 ? -1 : 1;
      const m = placementMatrix([rnd() * 40, rnd() * 40, rnd() * 10], [0, 0, rnd() * 6], [mirror, 1 + rnd(), 1]);
      const s = spec(g, m, `s${i}`);
      b.set({ i }, s);
      const mesh = new THREE.Mesh(g, material);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(m);
      mesh.matrixWorld.copy(m);
      mesh.userData.name = `s${i}`;
      oracle.push(mesh);
    }
    b.flush();
    const buckets = faceBuckets(b);
    let hits = 0;
    for (let r = 0; r < 400; r++) {
      const target = new THREE.Vector3(rnd() * 40, rnd() * 40, rnd() * 10);
      const origin = new THREE.Vector3(20 + (rnd() - 0.5) * 200, 20 + (rnd() - 0.5) * 200, 60 + rnd() * 40);
      const ray = new THREE.Ray(origin, target.sub(origin).normalize());
      const want = new THREE.Raycaster(ray.origin, ray.direction).intersectObjects(oracle, false)[0];
      let got: { name?: string; distance: number } | null = null;
      for (const out of buckets) {
        const h = raycastFaceBucket(out, ray);
        if (h && (!got || h.distance < got.distance)) got = { name: nameOf(h.entry.spec), distance: h.distance };
      }
      if (!want) {
        expect(got).toBeNull();
        continue;
      }
      hits++;
      expect(got).not.toBeNull();
      expect(got!.distance).toBeCloseTo(want.distance, 3);
      expect(got!.name).toBe(want.object.userData.name);
    }
    expect(hits).toBeGreaterThan(50);
  });

  it('skips a pass-through entry and takes the next hit behind it', () => {
    const b = new SolidBatcher();
    b.set({ a: 1 }, spec(box(), placementMatrix([0, 0, 5]), 'near', true));
    b.set({ b: 1 }, spec(box(), placementMatrix([0, 0, 0]), 'far')); // the same spatial cell
    b.flush();
    const [out] = faceBuckets(b);
    const ray = new THREE.Ray(new THREE.Vector3(0.5, 0.5, 20), new THREE.Vector3(0, 0, -1));
    const h = raycastFaceBucket(out, ray)!;
    expect(nameOf(h.entry.spec)).toBe('far');
    expect(h.distance).toBeCloseTo(20 - 1, 5);
  });

  it('reports a world-space intersection through the mesh raycast override', () => {
    const b = new SolidBatcher();
    b.set({}, spec(box(), placementMatrix([10, 0, 0]), 'x'));
    b.flush();
    const [out] = faceBuckets(b);
    const mesh = new THREE.Mesh(out.geometry, new THREE.MeshBasicMaterial());
    mesh.raycast = bucketRaycast(out);
    mesh.position.set(0, 0, 100); // a moved bucket mesh still answers in world space
    mesh.updateMatrixWorld();
    const rc = new THREE.Raycaster(new THREE.Vector3(10.5, 0.5, 200), new THREE.Vector3(0, 0, -1));
    const [hit] = rc.intersectObject(mesh) as BucketIntersection[];
    expect(hit.object).toBe(mesh);
    expect(hit.distance).toBeCloseTo(99, 5);
    expect(nameOf(hit.batchEntry.spec)).toBe('x');
    expect(nameOf(batchEntryAtVertex(out, hit.faceIndex! * 3)?.spec)).toBe('x');
    rc.far = 50; // beyond far: no hit
    expect(rc.intersectObject(mesh)).toHaveLength(0);
  });
});

describe('tree lifetime', () => {
  it('builds once per merged geometry, again after a re-merge', () => {
    const b = new SolidBatcher();
    const token = {};
    b.set(token, spec(box(), placementMatrix([0, 0, 0]), 'a'));
    b.flush();
    const [first] = faceBuckets(b);
    const built = bucketBvhStats.built;
    const t1 = bucketBvh(first);
    expect(bucketBvh(first)).toBe(t1);
    expect(bucketBvhStats.built).toBe(built + 1);
    // A body with another vertex count cannot be rewritten in place: the bucket re-merges.
    b.set(token, spec(new THREE.BoxGeometry(1, 1, 1, 2).translate(0.5, 0.5, 0.5).toNonIndexed(), placementMatrix([3, 0, 0]), 'a'));
    b.flush();
    const [second] = faceBuckets(b);
    expect(second.geometry).not.toBe(first.geometry);
    const t2 = bucketBvh(second)!;
    expect(t2).not.toBe(t1);
    // The tree's index lives on its own geometry: the drawn one stays non-indexed.
    expect(second.geometry.index).toBeNull();
    const ray = new THREE.Ray(new THREE.Vector3(3.5, 0.5, 9), new THREE.Vector3(0, 0, -1));
    expect(raycastFaceBucket(second, ray)?.distance).toBeCloseTo(8, 5);
  });

  it('prewarms one bucket per slice and can be cancelled', () => {
    const b = new SolidBatcher();
    // One bucket per spatial cell.
    for (let i = 0; i < 6; i++) b.set({ i }, spec(box(), placementMatrix([i * 2 * CELL_MM, 0, 0]), `s${i}`));
    b.flush();
    const buckets = faceBuckets(b);
    expect(buckets.length).toBe(6);
    const queue: (() => void)[] = [];
    const schedule = (fn: () => void) => {
      queue.push(fn);
      return () => void queue.splice(queue.indexOf(fn), 1);
    };
    const before = bucketBvhStats.built;
    const cancel = prewarmBucketBvhs(buckets, schedule);
    expect(queue).toHaveLength(1);
    queue.shift()!();
    expect(bucketBvhStats.built).toBe(before + 1);
    cancel();
    expect(queue).toHaveLength(0);
    // A later prewarm builds only the rest.
    prewarmBucketBvhs(buckets, schedule);
    while (queue.length) queue.shift()!();
    expect(bucketBvhStats.built).toBe(before + buckets.length);
  });
});

describe('pick changes', () => {
  it('a change of pick alone re-merges nothing and is read at click time', () => {
    const b = new SolidBatcher();
    const token = {};
    const g = box();
    const m = placementMatrix([0, 0, 0]);
    b.set(token, spec(g, m, 'old'));
    b.flush();
    const merges = b.merges;
    const [out] = faceBuckets(b);
    b.set(token, spec(g, m, 'new'));
    expect(b.flush()).toBe(false);
    expect(b.merges).toBe(merges);
    const ray = new THREE.Ray(new THREE.Vector3(0.5, 0.5, 9), new THREE.Vector3(0, 0, -1));
    expect(nameOf(raycastFaceBucket(out, ray)!.entry.spec)).toBe('new');
  });
});

describe('palette buckets: in-place writes and hidden slots', () => {
  it('refits the tree after an in-place move and rebuilds it after an append', () => {
    const b = new SolidBatcher();
    const a = {};
    const g = box();
    b.set(a, spec(g, placementMatrix([0, 0, 0]), 'a'));
    b.flush();
    const [out] = faceBuckets(b);
    bucketBvh(out);
    const { built, refits } = bucketBvhStats;
    // Same body, new place, same cell: written in place, same geometry.
    b.set(a, spec(g, placementMatrix([5, 0, 0]), 'a'));
    b.flush();
    expect(faceBuckets(b)[0]).toBe(out);
    const down = (x: number) => new THREE.Ray(new THREE.Vector3(x, 0.5, 9), new THREE.Vector3(0, 0, -1));
    expect(raycastFaceBucket(out, down(0.5))).toBeNull();
    expect(raycastFaceBucket(out, down(5.5))?.distance).toBeCloseTo(8, 5);
    expect(bucketBvhStats.refits).toBe(refits + 1);
    expect(bucketBvhStats.built).toBe(built);
    // A new solid appended into the bucket's headroom: more triangles, a new tree.
    b.set({}, spec(g, placementMatrix([9, 0, 0]), 'n'));
    b.flush();
    expect(faceBuckets(b)[0]).toBe(out);
    expect(nameOf(raycastFaceBucket(out, down(9.5))?.entry.spec)).toBe('n');
    expect(bucketBvhStats.built).toBe(built + 1);
  });

  it('never hits a parked, ghosted or removed solid', () => {
    const b = new SolidBatcher();
    const near = {};
    const far = {};
    const g = box();
    b.set(near, spec(g, placementMatrix([0, 0, 5]), 'near'));
    b.set(far, spec(g, placementMatrix([0, 0, 0]), 'far'));
    b.flush();
    const [out] = faceBuckets(b);
    const ray = new THREE.Ray(new THREE.Vector3(0.5, 0.5, 20), new THREE.Vector3(0, 0, -1));
    expect(nameOf(raycastFaceBucket(out, ray)?.entry.spec)).toBe('near');
    b.park(near);
    b.flush();
    expect(nameOf(raycastFaceBucket(out, ray)?.entry.spec)).toBe('far');
    b.set(near, { ...spec(g, placementMatrix([0, 0, 5]), 'near'), ghost: true });
    b.flush();
    expect(nameOf(raycastFaceBucket(out, ray)?.entry.spec)).toBe('far');
    b.remove(far);
    b.remove(near);
    b.set({}, spec(g, placementMatrix([20, 0, 0]), 'other'));
    b.flush();
    for (const o of faceBuckets(b)) expect(raycastFaceBucket(o, ray)).toBeNull();
  });

  it('agrees with the per-solid oracle after a random run of edits', () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const b = new SolidBatcher();
    b.compactFloor = 64; // let compaction happen in a small scene too
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const geoms = [box(), new THREE.CylinderGeometry(0.5, 0.5, 2, 12).rotateX(Math.PI / 2).toNonIndexed(), box()];
    type Live = { token: object; name: string; g: THREE.BufferGeometry; m: THREE.Matrix4; parked: boolean; ghost: boolean };
    const live: Live[] = [];
    const place = () => placementMatrix([rnd() * 60_000, rnd() * 40, rnd() * 10], [0, 0, rnd() * 6], [rnd() < 0.3 ? -1 : 1, 1 + rnd(), 1]);
    let made = 0;
    const put = (l: Live) => b.set(l.token, { ...spec(l.g, l.m, l.name), ghost: l.ghost || undefined });
    const refits0 = bucketBvhStats.refits;
    for (let round = 0; round < 30; round++) {
      for (let k = 0; k < 12; k++) {
        const r = rnd();
        if (r < 0.3 || live.length < 5) {
          const l: Live = { token: {}, name: `s${made++}`, g: geoms[Math.floor(rnd() * geoms.length)], m: place(), parked: false, ghost: false };
          live.push(l);
          put(l);
        } else {
          const l = live[Math.floor(rnd() * live.length)];
          if (r < 0.5) {
            // A small move (in place) or a far one (likely another cell).
            l.m = rnd() < 0.7 ? l.m.clone().premultiply(new THREE.Matrix4().makeTranslation(rnd(), rnd(), 0)) : place();
            l.parked = false;
            l.ghost = false;
            put(l);
          } else if (r < 0.6) {
            l.g = geoms[Math.floor(rnd() * geoms.length)];
            l.parked = false;
            l.ghost = false;
            put(l);
          } else if (r < 0.75) {
            l.parked = true;
            b.park(l.token);
          } else if (r < 0.85) {
            l.ghost = !l.ghost;
            l.parked = false;
            put(l);
          } else {
            b.remove(l.token);
            live.splice(live.indexOf(l), 1);
          }
        }
      }
      b.flush();
      const buckets = faceBuckets(b);
      // The oracle: one mesh per shown solid, from scratch.
      const oracle = live
        .filter((l) => !l.parked && !l.ghost)
        .map((l) => {
          const mesh = new THREE.Mesh(l.g, material);
          mesh.matrixAutoUpdate = false;
          mesh.matrix.copy(l.m);
          mesh.matrixWorld.copy(l.m);
          mesh.userData.name = l.name;
          return mesh;
        });
      for (let q = 0; q < 40; q++) {
        const aim = oracle.length && rnd() < 0.8 ? oracle[Math.floor(rnd() * oracle.length)] : null;
        const target = aim
          ? new THREE.Vector3(0.5, 0.5, 0.5).applyMatrix4(aim.matrixWorld)
          : new THREE.Vector3(rnd() * 60_000, rnd() * 40, rnd() * 10);
        const origin = target.clone().add(new THREE.Vector3((rnd() - 0.5) * 50, (rnd() - 0.5) * 50, 40 + rnd() * 20));
        const ray = new THREE.Ray(origin, target.clone().sub(origin).normalize());
        const want = new THREE.Raycaster(ray.origin, ray.direction).intersectObjects(oracle, false)[0];
        let got: { name?: string; distance: number } | null = null;
        for (const out of buckets) {
          const h = raycastFaceBucket(out, ray);
          if (h && (!got || h.distance < got.distance)) got = { name: nameOf(h.entry.spec), distance: h.distance };
        }
        if (!want) {
          expect(got, `round ${round}`).toBeNull();
          continue;
        }
        expect(got, `round ${round}`).not.toBeNull();
        expect(got!.distance).toBeCloseTo(want.distance, 1); // float32 world positions up to 60 m out
        expect(got!.name, `round ${round}`).toBe(want.object.userData.name);
      }
    }
    // The run exercised the in-place path, not only fresh merges.
    expect(bucketBvhStats.refits).toBeGreaterThan(refits0);
  });

  it('setPick replaces what a click selects without touching a bucket', () => {
    const b = new SolidBatcher();
    const token = {};
    b.set(token, spec(box(), placementMatrix([0, 0, 0]), 'old'));
    b.flush();
    const [out] = faceBuckets(b);
    b.setPick(token, { candidate: { kind: 'wall', id: 'new' } });
    expect(b.flush()).toBe(false);
    const ray = new THREE.Ray(new THREE.Vector3(0.5, 0.5, 9), new THREE.Vector3(0, 0, -1));
    expect(nameOf(raycastFaceBucket(out, ray)!.entry.spec)).toBe('new');
  });
});
