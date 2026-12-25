/**
 * Click picking on the merged face buckets of the 3D view (`solidBatch.ts`),
 * without React (tested headless).
 *
 * A face bucket is one world-space mesh holding up to a few hundred solids
 * spread over the whole site, so three's own mesh raycast (a bounding-sphere
 * test, then every triangle) degenerates to a linear scan of most of the
 * scene's triangles on every click. Here each bucket gets a bounding volume
 * hierarchy (three-mesh-bvh), built the first time a ray reaches the bucket's
 * bounding sphere (or ahead of time, in idle slices, through
 * {@link prewarmBucketBvhs}), and kept for as long as the merged geometry
 * lives: a re-merge makes a new geometry and so a new tree.
 *
 * A palette bucket (stage 9) is also written in place: a moved or reshaped
 * solid rewrites its own vertices, a new one appends into headroom. Each such
 * write bumps the bucket's `revision`; the next ray (or the idle prewarm)
 * refits the tree when the drawn vertex count is unchanged, and rebuilds it
 * when an append grew it.
 *
 * The tree indexes its own geometry, which shares the bucket's position
 * attribute and adds an index over the drawn vertices only (the tree
 * reorders it), so the drawn geometry is never touched and the headroom past
 * the draw range is never hit. A hit's vertex leads to its entry through the
 * bucket's `batchSlot` attribute (`batchEntryAtVertex`). A hit on a slot that
 * is not shown (parked, ghosted, dead), or on an entry marked `passThrough`,
 * is skipped and the next hit along the ray taken.
 */
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { REBUILD_AFTER, buildBoxTree, rayBoxEnter, refitBoxTree, walkBoxTree, type BoxTree } from './instTree';
import { FLAG_GHOST, FLAG_SHOWN, batchEntryAtVertex, vertexShown, type BatchEntryRef, type FaceBucketOut, type InstBucketOut } from './solidBatch';

interface Tree {
  bvh: MeshBVH | null;
  /** The bucket revision and drawn vertex count the tree was built or refitted for. */
  revision: number;
  count: number;
}

/** Trees per merged geometry (dropped with the geometry). */
const trees = new WeakMap<THREE.BufferGeometry, Tree>();

/** Count of trees built and refitted, for tests and the measuring driver. */
export const bucketBvhStats = { built: 0, buildMs: 0, refits: 0, refitMs: 0 };

const drawnCount = (out: FaceBucketOut): number => {
  const pos = out.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return 0;
  const n = Math.min(pos.count, out.geometry.drawRange.count);
  return n - (n % 3);
};

const build = (out: FaceBucketOut, count: number): MeshBVH | null => {
  if (count < 3) return null;
  const t0 = performance.now();
  const own = new THREE.BufferGeometry();
  own.setAttribute('position', out.geometry.getAttribute('position'));
  const index = new Uint32Array(count);
  for (let i = 0; i < count; i++) index[i] = i;
  own.setIndex(new THREE.BufferAttribute(index, 1));
  const bvh = new MeshBVH(own);
  bucketBvhStats.built++;
  bucketBvhStats.buildMs += performance.now() - t0;
  return bvh;
};

/** The bucket's tree, built on first use and brought up to date with the bucket's in-place writes. */
export const bucketBvh = (out: FaceBucketOut): MeshBVH | null => {
  const g = out.geometry;
  const count = drawnCount(out);
  const tree = trees.get(g);
  if (tree && tree.revision === out.revision && tree.count === count) return tree.bvh;
  if (tree && tree.bvh && tree.count === count) {
    // Same triangles, some of them moved: refit the boxes.
    const t0 = performance.now();
    tree.bvh.refit();
    tree.revision = out.revision;
    bucketBvhStats.refits++;
    bucketBvhStats.refitMs += performance.now() - t0;
    return tree.bvh;
  }
  const bvh = build(out, count);
  trees.set(g, { bvh, revision: out.revision, count });
  return bvh;
};

/** Whether the bucket's tree exists and matches the bucket's current vertices. */
export const hasBucketBvh = (out: FaceBucketOut): boolean => {
  const tree = trees.get(out.geometry);
  return !!tree && tree.revision === out.revision && tree.count === drawnCount(out);
};

/** One click hit on a bucket, in the frame of the ray it was cast with. */
export interface BucketHit {
  distance: number;
  point: THREE.Vector3;
  /** The merged triangle hit (index into the bucket's non-indexed geometry). */
  triangle: number;
  face: THREE.Face;
  entry: BatchEntryRef;
}

type RawHit = THREE.Intersection & { face: THREE.Face };

/** A hit the click takes: a shown slot whose entry does not let the ray through. */
const toHit = (out: FaceBucketOut, h: RawHit): BucketHit | null => {
  const entry = batchEntryAtVertex(out, h.face.a);
  if (!entry || entry.spec.pick?.passThrough || !vertexShown(out, h.face.a)) return null;
  return { distance: h.distance, point: h.point, triangle: Math.floor(h.face.a / 3), face: h.face, entry };
};

/**
 * The nearest hit of `ray` (in the bucket geometry's own frame) on an entry
 * that does not let the ray pass through, between `near` and `far`.
 */
export const raycastFaceBucket = (out: FaceBucketOut, ray: THREE.Ray, near = 0, far = Infinity): BucketHit | null => {
  const tree = bucketBvh(out);
  if (!tree) return null;
  const first = tree.raycastFirst(ray, THREE.DoubleSide, near, far) as RawHit | null;
  if (!first) return null;
  const hit = toHit(out, first);
  if (hit) return hit;
  // The nearest slot lets the ray through: take the nearest of the others.
  let best: BucketHit | null = null;
  for (const h of tree.raycast(ray, THREE.DoubleSide, near, far) as RawHit[]) {
    if (best && h.distance >= best.distance) continue;
    const x = toHit(out, h);
    if (x) best = x;
  }
  return best;
};

/** Which palette flags count as drawn: shown solids, and ghosted ones (the ghosts of an edit mode are drawn too). */
export interface DrawnFlags {
  shown: boolean;
  ghost: boolean;
}

const flagDrawn = (flag: number, drawn: DrawnFlags): boolean => (flag === FLAG_SHOWN && drawn.shown) || (flag === FLAG_GHOST && drawn.ghost);

/** Whether merged vertex `vertex` of a face bucket belongs to a slot drawn under `drawn`. */
export const vertexDrawn = (out: FaceBucketOut, vertex: number, drawn: DrawnFlags): boolean => {
  const slots = out.geometry.getAttribute('batchSlot').array as Float32Array;
  const pal = out.palette.image.data as unknown as Float32Array;
  return flagDrawn(pal[slots[vertex] * 4 + 3], drawn);
};

/**
 * The nearest hit of `ray` (in the bucket geometry's own frame) on anything
 * the bucket draws under `drawn`, selectable or not: the Free form plane pick
 * reads faces, it selects nothing.
 */
export const raycastFaceBucketDrawn = (
  out: FaceBucketOut,
  ray: THREE.Ray,
  drawn: DrawnFlags,
  near = 0,
  far = Infinity,
): { distance: number; point: THREE.Vector3; triangle: number } | null => {
  const tree = bucketBvh(out);
  if (!tree) return null;
  const first = tree.raycastFirst(ray, THREE.DoubleSide, near, far) as RawHit | null;
  if (!first) return null;
  let best: RawHit | null = vertexDrawn(out, first.face.a, drawn) ? first : null;
  if (!best) {
    for (const h of tree.raycast(ray, THREE.DoubleSide, near, far) as RawHit[]) {
      if ((!best || h.distance < best.distance) && vertexDrawn(out, h.face.a, drawn)) best = h;
    }
  }
  return best ? { distance: best.distance, point: best.point, triangle: Math.floor(best.face.a / 3) } : null;
};

const inverse = new THREE.Matrix4();
const localRay = new THREE.Ray();
const sphere = new THREE.Sphere();

/** The intersection a bucket mesh reports: three's fields plus the entry hit. */
export type BucketIntersection = THREE.Intersection & { batchEntry: BatchEntryRef };

/**
 * A raycast for the mesh drawing face bucket `out`: the nearest hit through
 * the bucket's tree, in world space, as three's `Mesh.raycast` reports one
 * (its `faceIndex` is the merged triangle). Replaces the linear triangle scan.
 */
export const bucketRaycast =
  (out: FaceBucketOut) =>
  function (this: THREE.Mesh, raycaster: THREE.Raycaster, intersects: THREE.Intersection[]): void {
    const g = out.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    sphere.copy(g.boundingSphere!).applyMatrix4(this.matrixWorld);
    if (!raycaster.ray.intersectsSphere(sphere)) return;
    inverse.copy(this.matrixWorld).invert();
    localRay.copy(raycaster.ray).applyMatrix4(inverse);
    const hit = raycastFaceBucket(out, localRay);
    if (!hit) return;
    const point = hit.point.clone().applyMatrix4(this.matrixWorld);
    const distance = raycaster.ray.origin.distanceTo(point);
    if (distance < raycaster.near || distance > raycaster.far) return;
    const x: BucketIntersection = {
      distance,
      point,
      object: this,
      face: hit.face,
      faceIndex: hit.triangle,
      batchEntry: hit.entry,
    };
    intersects.push(x);
  };

/**
 * Builds the trees of `buckets` that do not have one yet, one bucket per idle
 * slice, so the first click after a load or an edit does not pay for them.
 * Returns a cancel function. `schedule` defaults to requestIdleCallback where
 * the browser has it, else a zero timeout.
 */
export const prewarmBucketBvhs = (
  buckets: readonly { kind: string }[],
  schedule: (fn: () => void) => () => void = idleSchedule,
): (() => void) => {
  const todo = buckets.filter((b): b is FaceBucketOut => b.kind === 'face' && !hasBucketBvh(b as FaceBucketOut));
  let cancel: (() => void) | null = null;
  let stopped = false;
  const step = () => {
    cancel = null;
    if (stopped) return;
    const b = todo.shift();
    if (!b) return;
    bucketBvh(b);
    if (todo.length) cancel = schedule(step);
  };
  if (todo.length) cancel = schedule(step);
  return () => {
    stopped = true;
    cancel?.();
  };
};

const idleSchedule = (fn: () => void): (() => void) => {
  const w = globalThis as { requestIdleCallback?: (f: () => void) => number; cancelIdleCallback?: (h: number) => void };
  if (w.requestIdleCallback && w.cancelIdleCallback) {
    const h = w.requestIdleCallback(fn);
    return () => w.cancelIdleCallback!(h);
  }
  const t = setTimeout(fn, 0);
  return () => clearTimeout(t);
};

// ------------------------------------------------------- instanced classes

const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _lr = new THREE.Ray();
const _ta = new THREE.Vector3();
const _tb = new THREE.Vector3();
const _tc = new THREE.Vector3();
const _lp = new THREE.Vector3();

/** One click hit on an instanced class (stage 16), in world space. */
export interface InstHit {
  distance: number;
  point: THREE.Vector3;
  /** Instance index (the draw order, not the palette slot). */
  instance: number;
  /** The class triangle hit (index into the class geometry, three vertices each). */
  triangle: number;
  entry: BatchEntryRef;
}

/**
 * One instance's test, shared by the tree walk and the linear reference: the
 * instance must be shown and not pass the ray through; its world box must be
 * entered no farther than `far` and the best hit so far; then the class
 * triangles in the instance's own frame (both faces, as the drawn material is
 * double-sided). A hit replaces `best` when nearer, or as near and on a lower
 * instance index, so the answer does not depend on the visiting order: the
 * nearest hit, the lowest instance among equals, its first triangle.
 *
 * Stage 17: the box test takes the box's ENTRY distance, 0 when the ray
 * starts inside the box. Before, three's `intersectBox` gave the exit point
 * for a ray starting inside, and an instance around the camera could be
 * skipped behind a farther hit.
 */
const testInstance = (
  out: InstBucketOut,
  k: number,
  ray: THREE.Ray,
  len: number,
  near: number,
  far: number,
  best: InstHit | null,
  drawn?: DrawnFlags,
): InstHit | null => {
  const pal = out.palette.image.data as unknown as Float32Array;
  const slots = (out.geometry.getAttribute('batchSlot') as THREE.BufferAttribute).array as Float32Array;
  const slot = slots[k];
  if (drawn ? !flagDrawn(pal[slot * 4 + 3], drawn) : pal[slot * 4 + 3] !== FLAG_SHOWN) return best;
  const entry = out.entryAt(slot);
  // With `drawn` (the Free form plane pick) everything drawn counts, also a solid a click passes through.
  if (!entry || (!drawn && entry.spec.pick?.passThrough)) return best;
  const o = ray.origin;
  const d = ray.direction;
  const t = rayBoxEnter(o.x, o.y, o.z, d.x, d.y, d.z, out.boxes, k * 6);
  if (t < 0) return best;
  const boxDist = t * len;
  if (boxDist > far || (best && boxDist > best.distance)) return best;
  const mats = out.instanceMatrix.array as Float32Array;
  const pos = out.geometry.getAttribute('position') as THREE.BufferAttribute;
  const tris = pos.count - (pos.count % 3);
  _m.fromArray(mats, k * 16);
  _inv.copy(_m).invert();
  _lr.copy(ray).applyMatrix4(_inv);
  for (let i = 0; i < tris; i += 3) {
    _ta.fromBufferAttribute(pos, i);
    _tb.fromBufferAttribute(pos, i + 1);
    _tc.fromBufferAttribute(pos, i + 2);
    if (!_lr.intersectTriangle(_ta, _tb, _tc, false, _lp)) continue;
    const p = _lp.clone().applyMatrix4(_m);
    const dist = ray.origin.distanceTo(p);
    if (dist < near || dist > far) continue;
    if (best && (dist > best.distance || (dist === best.distance && k >= best.instance))) continue;
    best = { distance: dist, point: p, instance: k, triangle: i / 3, entry };
  }
  return best;
};

/** Box trees per instanced class output (dropped with it; a re-merge makes a new output). */
interface InstTreeState {
  tree: BoxTree;
  revision: number;
  boxes: Float32Array;
}
const instTrees = new WeakMap<InstBucketOut, InstTreeState>();

/** The class's box tree, built, refitted or rebuilt for its current boxes. */
export const instBoxTree = (out: InstBucketOut): BoxTree => {
  const st = instTrees.get(out);
  if (st && st.boxes === out.boxes && st.tree.count === out.count) {
    if (st.revision !== out.revision) {
      if (st.tree.refits >= REBUILD_AFTER) st.tree = buildBoxTree(out.boxes, out.count);
      else refitBoxTree(st.tree, out.boxes);
      st.revision = out.revision;
    }
    return st.tree;
  }
  const tree = buildBoxTree(out.boxes, out.count);
  instTrees.set(out, { tree, revision: out.revision, boxes: out.boxes });
  return tree;
};

/**
 * The nearest hit of a world `ray` on a shown instance of `out` whose entry
 * does not let the ray through (see `testInstance`). A parked, ghosted or dead
 * instance is never hit. Stage 17: the instances are visited through a box
 * tree, nearest first, so a ray visits the instances near it only.
 */
export const raycastInstBucket = (out: InstBucketOut, ray: THREE.Ray, near = 0, far = Infinity, drawn?: DrawnFlags): InstHit | null => {
  if (out.count === 0) return null;
  const tree = instBoxTree(out);
  const len = ray.direction.length() || 1;
  let best: InstHit | null = null;
  walkBoxTree(
    tree,
    ray.origin,
    ray.direction,
    () => (best ? best.distance : far),
    (k) => void (best = testInstance(out, k, ray, len, near, far, best, drawn)),
  );
  return best;
};

/** The same answer by testing every instance in order (the oracle of the tree walk). */
export const raycastInstBucketLinear = (out: InstBucketOut, ray: THREE.Ray, near = 0, far = Infinity): InstHit | null => {
  const len = ray.direction.length() || 1;
  let best: InstHit | null = null;
  for (let k = 0; k < out.count; k++) best = testInstance(out, k, ray, len, near, far, best);
  return best;
};

/** The intersection an instanced class mesh reports: three's fields plus the entry hit. */
export type InstIntersection = THREE.Intersection & { batchEntry: BatchEntryRef };

/** A raycast for the mesh drawing instanced class `out` (its matrix is the identity: instances are in world space). */
export const instRaycast =
  (out: InstBucketOut) =>
  function (this: THREE.Mesh, raycaster: THREE.Raycaster, intersects: THREE.Intersection[]): void {
    if (out.count === 0 || out.sphere.isEmpty()) return;
    if (!raycaster.ray.intersectsSphere(out.sphere)) return;
    const hit = raycastInstBucket(out, raycaster.ray, raycaster.near, raycaster.far);
    if (!hit) return;
    const x: InstIntersection = { distance: hit.distance, point: hit.point, object: this, instanceId: hit.instance, batchEntry: hit.entry };
    intersects.push(x);
  };
