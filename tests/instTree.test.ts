/**
 * Scale stage 17: the 3D pick of an instanced class walks a box tree over its
 * instances. Oracles: the linear walk over every instance (same per-instance
 * test), and the stage 16 loop itself (copied below) for rays that start
 * outside every box, where the two box tests agree. Covers flags (parked,
 * pass-through), in-place moves (refit), appends (rebuild), near and far.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { instBoxTree, raycastInstBucket, raycastInstBucketLinear, type InstHit } from '../src/render/scene3d/bucketPick';
import { boxTreeStats, buildBoxTree, walkBoxTree } from '../src/render/scene3d/instTree';
import { FLAG_SHOWN, type BatchEntryRef, type InstBucketOut } from '../src/render/scene3d/solidBatch';

const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

/** A fake instanced class: unit-ish boxes (12 triangles) placed with random rotations and scales. */
const makeClass = (n: number, cap: number, rand: () => number) => {
  const rep = new THREE.BoxGeometry(800, 400, 2100).toNonIndexed();
  rep.translate(0, 0, 1050);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', rep.getAttribute('position'));
  const slotArr = new Float32Array(cap);
  geometry.setAttribute('batchSlot', new THREE.InstancedBufferAttribute(slotArr, 1));
  const mats = new Float32Array(cap * 16);
  const boxes = new Float32Array(cap * 6);
  const pal = new Float32Array(cap * 4);
  const entries: BatchEntryRef[] = [];
  const out = {
    kind: 'inst',
    id: 'c',
    count: 0,
    geometry,
    instanceMatrix: new THREE.InstancedBufferAttribute(mats, 16),
    boxes,
    palette: { image: { data: pal } },
    entryAt: (s: number) => entries[s],
    revision: 0,
  } as unknown as InstBucketOut & { count: number; revision: number };
  const local = new THREE.Box3();
  rep.computeBoundingBox();
  const place = (k: number, x: number, y: number, z: number) => {
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, rand() * Math.PI * 2)),
      new THREE.Vector3(0.5 + rand(), 0.5 + rand(), 1),
    );
    m.toArray(mats, k * 16);
    local.copy(rep.boundingBox!).applyMatrix4(m);
    boxes.set([local.min.x, local.min.y, local.min.z, local.max.x, local.max.y, local.max.z], k * 6);
  };
  const add = () => {
    const k = out.count;
    slotArr[k] = k;
    pal[k * 4 + 3] = FLAG_SHOWN;
    entries[k] = { spec: { pick: undefined } } as unknown as BatchEntryRef;
    place(k, (rand() - 0.5) * 200_000, (rand() - 0.5) * 200_000, Math.floor(rand() * 6) * 3000);
    out.count++;
    out.revision++;
  };
  for (let i = 0; i < n; i++) add();
  return { out, add, place, pal, entries };
};

/** The stage 16 loop (before the tree), for the cross-check. */
const stage16 = (out: InstBucketOut, ray: THREE.Ray, near = 0, far = Infinity): InstHit | null => {
  const pal = out.palette.image.data as unknown as Float32Array;
  const slots = (out.geometry.getAttribute('batchSlot') as THREE.BufferAttribute).array as Float32Array;
  const mats = out.instanceMatrix.array as Float32Array;
  const pos = out.geometry.getAttribute('position') as THREE.BufferAttribute;
  const tris = pos.count - (pos.count % 3);
  const box = new THREE.Box3();
  const hit = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const inv = new THREE.Matrix4();
  const lr = new THREE.Ray();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), lp = new THREE.Vector3();
  let best: InstHit | null = null;
  for (let k = 0; k < out.count; k++) {
    const slot = slots[k];
    if (pal[slot * 4 + 3] !== FLAG_SHOWN) continue;
    const entry = out.entryAt(slot);
    if (!entry || entry.spec.pick?.passThrough) continue;
    const bx = out.boxes;
    box.min.set(bx[k * 6], bx[k * 6 + 1], bx[k * 6 + 2]);
    box.max.set(bx[k * 6 + 3], bx[k * 6 + 4], bx[k * 6 + 5]);
    if (!ray.intersectBox(box, hit)) continue;
    const boxDist = ray.origin.distanceTo(hit);
    if (boxDist > far || (best && boxDist > best.distance)) continue;
    m.fromArray(mats, k * 16);
    inv.copy(m).invert();
    lr.copy(ray).applyMatrix4(inv);
    for (let t = 0; t < tris; t += 3) {
      a.fromBufferAttribute(pos, t);
      b.fromBufferAttribute(pos, t + 1);
      c.fromBufferAttribute(pos, t + 2);
      if (!lr.intersectTriangle(a, b, c, false, lp)) continue;
      const p = lp.clone().applyMatrix4(m);
      const d = ray.origin.distanceTo(p);
      if (d < near || d > far || (best && d >= best.distance)) continue;
      best = { distance: d, point: p, instance: k, triangle: t / 3, entry };
    }
  }
  return best;
};

const summary = (h: InstHit | null) => (h ? { instance: h.instance, distance: h.distance, point: h.point.toArray() } : null);

/** A ray from above the site down at a random target (origins outside every box), or a grazing ray. */
const randomRay = (rand: () => number, out: InstBucketOut): THREE.Ray => {
  if (rand() < 0.6 && out.count > 0) {
    // Aim at an instance so most rays hit something.
    const k = Math.floor(rand() * out.count);
    const b = out.boxes;
    const target = new THREE.Vector3(
      b[k * 6] + rand() * (b[k * 6 + 3] - b[k * 6]),
      b[k * 6 + 1] + rand() * (b[k * 6 + 4] - b[k * 6 + 1]),
      b[k * 6 + 2] + rand() * (b[k * 6 + 5] - b[k * 6 + 2]),
    );
    const origin = new THREE.Vector3((rand() - 0.5) * 400_000, (rand() - 0.5) * 400_000, 60_000 + rand() * 40_000);
    return new THREE.Ray(origin, target.sub(origin).normalize());
  }
  const origin = new THREE.Vector3(-150_000, (rand() - 0.5) * 200_000, 500 + rand() * 15_000);
  return new THREE.Ray(origin, new THREE.Vector3(1, (rand() - 0.5) * 0.2, (rand() - 0.5) * 0.02).normalize());
};

describe('instanced class pick through a box tree (stage 17)', () => {
  it('equals the linear walk and the stage 16 loop on 600 rays with flags, moves and appends', () => {
    const rand = rng(17);
    const { out, add, place, pal, entries } = makeClass(3000, 4000, rand);
    let hits = 0;
    let refitsSeen = 0;
    let rebuildsSeen = 0;
    for (let i = 0; i < 600; i++) {
      // Every 50 rays change the class: park some, pass-through some, move some, append some.
      if (i % 50 === 25) {
        const r0 = boxTreeStats.refits;
        for (let j = 0; j < 20; j++) {
          const k = Math.floor(rand() * out.count);
          const what = rand();
          if (what < 0.3) pal[k * 4 + 3] = pal[k * 4 + 3] === FLAG_SHOWN ? 0 : FLAG_SHOWN;
          else if (what < 0.5) entries[k] = { spec: { pick: { passThrough: rand() < 0.5 } } } as unknown as BatchEntryRef;
          else {
            place(k, (rand() - 0.5) * 200_000, (rand() - 0.5) * 200_000, 0);
            out.revision++;
          }
        }
        instBoxTree(out);
        if (boxTreeStats.refits > r0) refitsSeen++;
      }
      if (i % 100 === 99 && out.count < 3990) {
        const b0 = boxTreeStats.built;
        add();
        add();
        instBoxTree(out);
        if (boxTreeStats.built > b0) rebuildsSeen++;
      }
      const ray = randomRay(rand, out);
      const near = i % 7 === 0 ? 20_000 : 0;
      const far = i % 11 === 0 ? 70_000 : Infinity;
      const got = raycastInstBucket(out, ray, near, far);
      const lin = raycastInstBucketLinear(out, ray, near, far);
      expect(summary(got), `ray ${i}`).toEqual(summary(lin));
      // Origins are outside every box, so the stage 16 loop gives the same.
      expect(summary(got), `ray ${i} vs stage 16`).toEqual(summary(stage16(out, ray, near, far)));
      if (got) hits++;
    }
    expect(hits).toBeGreaterThan(250);
    expect(refitsSeen).toBeGreaterThan(5);
    expect(rebuildsSeen).toBeGreaterThan(3);
  });

  it('a ray starting inside an instance box hits that instance (the stage 16 loop could skip it)', () => {
    const rand = rng(5);
    const { out } = makeClass(1, 4, rand);
    const b = out.boxes;
    const c = new THREE.Vector3((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2);
    const ray = new THREE.Ray(c, new THREE.Vector3(1, 0.3, 0.1).normalize());
    const got = raycastInstBucket(out, ray);
    expect(got?.instance).toBe(0);
    expect(summary(got)).toEqual(summary(raycastInstBucketLinear(out, ray)));
  });

  it('visits a small share of the instances and holds every instance once', () => {
    const rand = rng(3);
    const { out } = makeClass(20_000, 20_000, rand);
    const tree = buildBoxTree(out.boxes, out.count);
    expect([...tree.order].sort((x, y) => x - y)).toEqual([...Array(out.count).keys()]);
    // Every node box holds its children (inner) or its instances (leaf).
    for (let n = 0; n < tree.nodes; n++) {
      const a = tree.kids[n * 2];
      const inside = (src: ArrayLike<number>, at: number) => {
        for (let ax = 0; ax < 3; ax++) {
          expect(src[at + ax]).toBeGreaterThanOrEqual(tree.bounds[n * 6 + ax]);
          expect(src[at + 3 + ax]).toBeLessThanOrEqual(tree.bounds[n * 6 + 3 + ax]);
        }
      };
      if (a < 0) for (let i = -a - 1; i < -a - 1 + tree.kids[n * 2 + 1]; i++) inside(out.boxes, tree.order[i] * 6);
      else for (const ch of [a, tree.kids[n * 2 + 1]]) inside(tree.bounds, ch * 6);
    }
    let visited = 0;
    for (let i = 0; i < 50; i++) {
      const ray = randomRay(rand, out);
      let best = Infinity;
      walkBoxTree(tree, ray.origin, ray.direction, () => best, () => void visited++);
      void (best = 0);
    }
    // A top-down ray over a 200 m site: a few hundred of 20,000 at most.
    expect(visited / 50).toBeLessThan(2000);
  });
});
