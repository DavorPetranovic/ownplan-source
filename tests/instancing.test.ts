/**
 * Incremental scale stage 16: instanced classes (design section 5 cache 2,
 * "Classes with 64 or more identical bodies become an InstancedMesh ... split
 * by determinant sign").
 *
 * - **Shapes** (`bodyShape.ts`): boxes of other sizes, turned or mirrored, are
 *   one shape; a shear, a body whose normals do not follow the map, and a
 *   forged key are refused, so no geometry is ever drawn for another.
 * - **Oracle fuzz**: along seeded steps that add, move, nudge, resize, turn,
 *   mirror, recolour, restyle, park, revive, ghost and remove solids (with
 *   small promote and demote counts, so classes go instanced and back many
 *   times), what the outputs draw, decoded through a model of the GPU's
 *   uploads, equals a from-scratch merge of every live solid, solid for
 *   solid, within float32 tolerance; each live solid draws exactly once.
 * - **Flipped door**: a mirrored placement draws in the mirroring class
 *   (reversed winding), with the triangles, normals and facing of the merged
 *   path, so it shades as before under the sun.
 * - **Pick**: the instanced raycast hits the front solid a per-solid raycast
 *   hits, and lets parked, ghosted and pass-through solids through.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  DEFAULT_INSTANCING,
  FLAG_GHOST,
  FLAG_SHOWN,
  SolidBatcher,
  decodeBucket,
  faceClassKey,
  faceClassOf,
  linearRgb,
  mergeFaces,
  placementMatrix,
  type BatchEntrySpec,
  type BufferRead,
  type FaceLook,
  type InstBucketOut,
} from '../src/render/scene3d/solidBatch';
import { ShapeRep, shapeKey } from '../src/render/scene3d/bodyShape';
import { raycastInstBucket } from '../src/render/scene3d/bucketPick';

const LOOK: FaceLook = { color: '#94a3b8', metalness: 0.05, roughness: 0.85, polygonOffset: true, castShadow: true, receiveShadow: true };

const box = (x: number, y: number, z: number): THREE.BufferGeometry => new THREE.BoxGeometry(x, y, z).toNonIndexed();

/** An asymmetric door leaf: a slab and a handle on one side, one non-indexed geometry. */
const leaf = (w = 900, h = 2100, t = 40): THREE.BufferGeometry => {
  const slab = new THREE.BoxGeometry(w, t, h).toNonIndexed().translate(w / 2, 0, h / 2);
  const handle = new THREE.BoxGeometry(120, 60, 30).toNonIndexed().translate(w - 80, -50, 1000);
  const n = slab.getAttribute('position').count + handle.getAttribute('position').count;
  const pos = new Float32Array(n * 3);
  const nor = new Float32Array(n * 3);
  pos.set(slab.getAttribute('position').array as Float32Array, 0);
  pos.set(handle.getAttribute('position').array as Float32Array, slab.getAttribute('position').count * 3);
  nor.set(slab.getAttribute('normal').array as Float32Array, 0);
  nor.set(handle.getAttribute('normal').array as Float32Array, slab.getAttribute('position').count * 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return g;
};

const insts = (b: SolidBatcher) => b.snapshot().filter((x): x is InstBucketOut => x.kind === 'inst');

describe('shapes (bodyShape.ts)', () => {
  it('boxes of any size, turned or mirrored, are one shape, proven vertex for vertex', () => {
    const a = box(900, 40, 2100);
    const k = shapeKey(a)!;
    expect(k).not.toBeNull();
    const rep = new ShapeRep(k.key, k, a);
    const turn = new THREE.Matrix4().makeRotationZ(0.7).multiply(new THREE.Matrix4().makeRotationX(0.3));
    const members = [box(1200, 70, 2400), box(30, 30, 30), box(900, 40, 2100).applyMatrix4(turn), box(500, 90, 800).applyMatrix4(new THREE.Matrix4().makeScale(-1, 1, 1))];
    for (const g of members) {
      expect(shapeKey(g)!.key).toBe(k.key);
      const local = rep.localOf(g)!;
      expect(local).not.toBeNull();
      const p = g.getAttribute('position');
      const q = a.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const v = new THREE.Vector3().fromBufferAttribute(q, i).applyMatrix4(local);
        expect(v.distanceTo(new THREE.Vector3().fromBufferAttribute(p, i))).toBeLessThan(1e-3);
      }
    }
  });

  it('refuses a shear, normals that do not follow the map, a forged key and a flat body', () => {
    const a = box(1000, 1000, 1000);
    const k = shapeKey(a)!;
    const rep = new ShapeRep(k.key, k, a);
    // A shear keeps the key (an affine image) but three's instancing shader cannot transform its normals.
    const shear = box(1000, 1000, 1000).applyMatrix4(new THREE.Matrix4().set(1, 0.4, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1));
    expect(shapeKey(shear)!.key).toBe(k.key);
    expect(rep.localOf(shear)).toBeNull();
    // Same positions as an axis-scaled twin, normals turned the wrong way.
    const scaled = box(2000, 1000, 1000);
    const wrong = scaled.clone();
    const nor = wrong.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i < nor.count; i++) nor.setXYZ(i, -nor.getX(i), -nor.getY(i), -nor.getZ(i));
    expect(rep.localOf(scaled)).not.toBeNull();
    expect(rep.localOf(wrong)).toBeNull();
    // A forged key: another body of the same vertex count under this key is refused by the proof.
    const twisted = box(1000, 1000, 1000);
    (twisted.getAttribute('position') as THREE.BufferAttribute).setX(7, 777);
    const forged = new ShapeRep(shapeKey(twisted)!.key, { ...k, key: shapeKey(twisted)!.key }, a);
    expect(forged.localOf(twisted)).toBeNull();
    // A flat body has no frame.
    expect(shapeKey(new THREE.PlaneGeometry(10, 10).toNonIndexed())).toBeNull();
  });

  it('the design counts: 64 to go instanced, below 32 to go back', () => {
    expect(DEFAULT_INSTANCING).toEqual({ promote: 64, demote: 32 });
    const b = new SolidBatcher({ instancing: DEFAULT_INSTANCING });
    const tokens: object[] = [];
    const add = (i: number) => {
      const t = {};
      tokens.push(t);
      b.set(t, { geom: box(100 + i, 200, 300), face: LOOK, edgePoints: null, edge: null, matrix: placementMatrix([i * 500, 0, 0]) });
    };
    for (let i = 0; i < 63; i++) add(i);
    b.flush();
    expect(b.stats().instances).toBe(0);
    add(63);
    b.flush();
    expect(b.stats().instances).toBe(64);
    while (tokens.length > 32) b.remove(tokens.pop()!);
    b.flush();
    expect(b.stats().instances).toBe(32);
    b.remove(tokens.pop()!);
    b.flush();
    expect(b.stats().instances).toBe(0);
    expect(b.stats().faceBuckets).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------ the oracle

/** Three's upload rules (as tests/solidBatch.test.ts): whole on first sight or with no ranges, else the ranges. */
class FakeGpu {
  private copies = new WeakMap<object, { version: number; data: Float32Array }>();
  read: BufferRead = (buf) => {
    const tex = (buf as THREE.DataTexture).isDataTexture;
    const src = (tex ? (buf as THREE.DataTexture).image.data : (buf as THREE.BufferAttribute).array) as Float32Array;
    const c = this.copies.get(buf);
    if (!c) {
      this.copies.set(buf, { version: buf.version, data: src.slice() });
      (buf as THREE.BufferAttribute).clearUpdateRanges?.();
      return this.copies.get(buf)!.data;
    }
    if (c.version !== buf.version) {
      c.version = buf.version;
      const ranges = tex ? [] : (buf as THREE.BufferAttribute).updateRanges;
      if (ranges.length === 0) c.data = src.slice();
      else for (const r of ranges) c.data.set(src.subarray(r.start, r.start + r.count), r.start);
      (buf as THREE.BufferAttribute).clearUpdateRanges?.();
    }
    return c.data;
  };
}

/** World triangles (position, normal per vertex) of one solid, merged from scratch. */
const reference = (s: BatchEntrySpec): Float32Array => {
  const g = mergeFaces([{ geom: s.geom!, matrix: s.matrix }]);
  const pos = g.getAttribute('position').array as Float32Array;
  const nor = g.getAttribute('normal').array as Float32Array;
  const out = new Float32Array(pos.length * 2);
  for (let v = 0; v < pos.length / 3; v++) {
    out.set(pos.subarray(v * 3, v * 3 + 3), v * 6);
    out.set(nor.subarray(v * 3, v * 3 + 3), v * 6 + 3);
  }
  return out;
};

/** Largest difference between two decoded solids: positions (mm) and normals. */
const diff = (a: ArrayLike<number>, b: ArrayLike<number>): { pos: number; nor: number } => {
  let pos = 0;
  let nor = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (i % 6 < 3) pos = Math.max(pos, d);
    else nor = Math.max(nor, d);
  }
  return { pos, nor };
};

describe('instanced classes == a from-scratch merge (oracle fuzz)', () => {
  it('500 seeded steps with promote 6 and demote 3: every live solid draws once, as merged alone', () => {
    let seed = 1611;
    const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
    const turn = new THREE.Matrix4().makeRotationY(0.4);
    const bodies = [
      box(900, 40, 2100),
      box(1200, 60, 1500),
      box(80, 80, 80),
      box(900, 40, 2100).applyMatrix4(turn),
      leaf(),
      leaf(800, 2000, 45),
      new THREE.IcosahedronGeometry(300, 0),
      new THREE.IcosahedronGeometry(300, 0).applyMatrix4(new THREE.Matrix4().makeScale(2, 1, 0.5)),
      // World-space bodies far from the origin, of very different sizes (walls draw so): twins of the boxes above.
      box(5, 5, 5).translate(60_000, 40_000, 1350),
      box(20_000, 20_000, 200).translate(-55_000, 45_000, 3000),
      // Refused twin (shear): drawn on its own whatever the counts.
      box(500, 500, 500).applyMatrix4(new THREE.Matrix4().set(1, 0.4, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)),
    ];
    const colours = ['#94a3b8', '#ff0000', '#00aa55'];
    const looks: FaceLook[] = [LOOK, LOOK, LOOK, { ...LOOK, roughness: 0.4 }, { ...LOOK, opacity: 0.5, renderOrder: 1, castShadow: false }];
    const place = () =>
      placementMatrix([rnd() * 90_000, rnd() * 60_000, rnd() * 9_000], [0, 0, rnd() * 6], rnd() < 0.3 ? [-1, 1, 1] : rnd() < 0.1 ? [-1, -1, 1] : undefined);
    const randSpec = (): BatchEntrySpec => ({ geom: pick(bodies), face: { ...pick(looks), color: pick(colours) }, edgePoints: null, edge: null, matrix: place(), ghost: rnd() < 0.08 });
    const b = new SolidBatcher({ instancing: { promote: 6, demote: 3 } });
    b.compactFloor = 0;
    const gpu = new FakeGpu();
    const reg = new Map<object, { spec: BatchEntrySpec; parked: boolean }>();
    const counts: Record<string, number> = {};
    let compared = 0;
    let sawInst = 0;
    let sawMirrored = 0;
    let worstPos = 0;
    let worstNor = 0;
    for (let step = 0; step < 500; step++) {
      const live = [...reg.keys()];
      let op: string;
      // Grow to about 70 solids, shrink to about 10, and again: classes go instanced and back.
      const shrinking = Math.floor(step / 125) % 2 === 1;
      if (shrinking && live.length > 10 && rnd() < 0.6) {
        op = 'remove';
        const t = pick(live);
        b.remove(t);
        reg.delete(t);
      } else if ((!shrinking && live.length < 70) || live.length < 10 || rnd() < 0.18) {
        op = 'add';
        const t = {};
        const s = randSpec();
        b.set(t, s);
        reg.set(t, { spec: s, parked: false });
      } else {
        const t = pick(live);
        const s0 = reg.get(t)!.spec;
        const q = rnd();
        let s: BatchEntrySpec | null = null;
        if (q < 0.15) (op = 'move'), (s = { ...s0, matrix: place() });
        else if (q < 0.25) (op = 'nudge'), (s = { ...s0, matrix: s0.matrix.clone().multiply(placementMatrix([3, 0, 0])) });
        else if (q < 0.37) (op = 'reshape'), (s = { ...s0, geom: pick(bodies) });
        else if (q < 0.43) (op = 'mirror'), (s = { ...s0, matrix: s0.matrix.clone().multiply(placementMatrix(undefined, undefined, [-1, 1, 1])) });
        else if (q < 0.52) (op = 'recolour'), (s = { ...s0, face: { ...s0.face!, color: pick(colours) } });
        else if (q < 0.6) (op = 'restyle'), (s = { ...s0, face: { ...pick(looks), color: s0.face!.color } });
        else if (q < 0.72) {
          op = 'park';
          b.park(t);
          reg.set(t, { spec: s0, parked: true });
        } else if (q < 0.82) (op = 'revive'), (s = s0);
        else if (q < 0.88) (op = 'ghost'), (s = { ...s0, ghost: !s0.ghost });
        else {
          op = 'remove';
          b.remove(t);
          reg.delete(t);
        }
        if (s) {
          b.set(t, s);
          reg.set(t, { spec: s, parked: false });
        }
      }
      counts[op] = (counts[op] ?? 0) + 1;
      if (rnd() < 0.5) {
        b.flush();
        // Each live, unparked solid draws once, with its own triangles, colour, flag and class.
        const drawn = new Map<object, number>();
        for (const o of b.snapshot()) {
          if (o.kind === 'edge') continue;
          if (o.kind === 'inst') {
            sawInst++;
            if (o.mirrored) sawMirrored++;
          }
          for (const d of decodeBucket(o, gpu.read)) {
            if (d.flag !== FLAG_SHOWN && d.flag !== FLAG_GHOST) continue;
            const ref = o.entryAt(d.index);
            expect(ref, 'a drawn slot without a solid').toBeDefined();
            drawn.set(ref!, (drawn.get(ref!) ?? 0) + 1);
            const s = ref!.spec;
            expect(d.flag).toBe(s.ghost ? FLAG_GHOST : FLAG_SHOWN);
            expect(faceClassKey(o.look)).toBe(faceClassKey(faceClassOf(s.face!)));
            expect(d.rgb.map((x) => Math.fround(x))).toEqual(linearRgb(s.face!.color).map((x) => Math.fround(x)));
            const want = reference(s);
            expect(d.data.length).toBe(want.length);
            const e = diff(d.data, want);
            worstPos = Math.max(worstPos, e.pos);
            worstNor = Math.max(worstNor, e.nor);
            // Float32 at up to 100 m: a few ulps of 0.008 mm; normals to 1e-5.
            expect(e.pos, `${op}: positions`).toBeLessThan(0.05);
            expect(e.nor, `${op}: normals`).toBeLessThan(1e-4);
          }
          if (o.kind === 'inst') {
            // The class box holds its shown instances.
            for (const d of decodeBucket(o)) {
              if (d.flag !== FLAG_SHOWN) continue;
              for (let i = 0; i < d.data.length; i += 6) expect(o.box.clone().expandByScalar(0.05).containsPoint(new THREE.Vector3(d.data[i], d.data[i + 1], d.data[i + 2]))).toBe(true);
            }
          }
        }
        const liveShown = [...reg.values()].filter((r) => !r.parked).length;
        expect(drawn.size).toBe(liveShown);
        for (const n of drawn.values()) expect(n).toBe(1);
        compared++;
      }
    }
    const st = b.stats();
    console.log(
      `[stage 16 fuzz] ${compared} compares, ${sawInst} instanced class outputs (${sawMirrored} mirroring), promotions ${st.promotions}, demotions ${st.demotions}, worst position ${worstPos.toFixed(5)} mm, normal ${worstNor.toExponential(2)}`,
    );
    expect(compared).toBeGreaterThan(150);
    expect(sawInst).toBeGreaterThan(100);
    expect(sawMirrored).toBeGreaterThan(30);
    expect(st.promotions).toBeGreaterThan(5);
    expect(st.demotions).toBeGreaterThan(2);
    expect(b.inPlace).toBeGreaterThan(30);
    for (const op of ['add', 'move', 'nudge', 'reshape', 'mirror', 'recolour', 'restyle', 'park', 'revive', 'ghost', 'remove']) expect(counts[op], op).toBeGreaterThan(5);
  });
});

describe('a flipped door draws as the merged path drew it (design: parity under the sun)', () => {
  it('the mirroring class has reversed winding: same triangles, normals and facing as merged alone', () => {
    const b = new SolidBatcher({ instancing: { promote: 1, demote: 1 } });
    const body = leaf();
    const plainM = placementMatrix([10_000, 5_000, 0], [0, 0, 0.5]);
    const flipM = placementMatrix([12_000, 5_000, 0], [0, 0, 0.5], [-1, 1, 1]);
    const swingM = placementMatrix([14_000, 5_000, 0], [0, 0, 0.5], [1, -1, 1]);
    const both = placementMatrix([16_000, 5_000, 0], [0, 0, 0.5], [-1, -1, 1]);
    const specs = [plainM, flipM, swingM, both].map((matrix) => ({ geom: body, face: LOOK, edgePoints: null, edge: null, matrix }) as BatchEntrySpec);
    specs.forEach((s) => b.set(s, s));
    b.flush();
    const classes = insts(b);
    expect(classes.map((o) => o.mirrored).sort()).toEqual([false, true]);
    // Shoelace facing: the winding normal against the vertex normal, per triangle (DoubleSide shading
    // flips the normal of a back face, so a wrong winding would shade the leaf inside out).
    const facing = (data: ArrayLike<number>) => {
      const out: number[] = [];
      for (let t = 0; t < data.length; t += 18) {
        const a = new THREE.Vector3(data[t], data[t + 1], data[t + 2]);
        const bb = new THREE.Vector3(data[t + 6], data[t + 7], data[t + 8]);
        const c = new THREE.Vector3(data[t + 12], data[t + 13], data[t + 14]);
        const w = bb.sub(a).cross(c.sub(a));
        out.push(Math.sign(w.dot(new THREE.Vector3(data[t + 3], data[t + 4], data[t + 5]))));
      }
      return out;
    };
    const sun = new THREE.Vector3(10, -8, 15).normalize();
    for (const o of classes)
      for (const d of decodeBucket(o)) {
        const s = o.entryAt(d.index)!.spec;
        const want = reference(s);
        expect(diff(d.data, want).pos).toBeLessThan(0.01);
        expect(diff(d.data, want).nor).toBeLessThan(1e-5);
        // Every triangle faces the way its normal points, as in the merged path (all +1 for a closed box).
        expect(facing(d.data)).toEqual(facing(want));
        expect(new Set(facing(d.data))).toEqual(new Set([1]));
        // Lambert under the sun per triangle: the same lit faces.
        const lit = (x: ArrayLike<number>) => {
          const r: number[] = [];
          for (let t = 0; t < x.length; t += 18) r.push(Math.round(Math.max(0, x[t + 3] * sun.x + x[t + 4] * sun.y + x[t + 5] * sun.z) * 1e4));
          return r;
        };
        expect(lit(d.data)).toEqual(lit(want));
      }
  });
});

describe('instanced pick', () => {
  it('hits the front solid a per-solid raycast hits; parked, ghosted and pass-through solids let the ray through', () => {
    const b = new SolidBatcher({ instancing: { promote: 2, demote: 1 } });
    const g = box(1000, 1000, 1000);
    const at = (x: number, y: number) => ({ geom: box(1000 + x / 100, 1000, 1000), face: LOOK, edgePoints: null, edge: null, matrix: placementMatrix([x, y, 0]) }) as BatchEntrySpec;
    void g;
    const solids = [at(0, 0), at(0, 3000), at(0, 6000), at(4000, 3000), at(0, -3000)];
    solids.forEach((s) => b.set(s, s));
    b.flush();
    const [cls] = insts(b);
    expect(cls.count).toBe(5);
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const refs = solids.map((s) => {
      const m = new THREE.Mesh(s.geom!, material);
      m.matrixAutoUpdate = false;
      m.matrix.copy(s.matrix);
      m.matrixWorld.copy(s.matrix);
      m.userData.spec = s;
      return m;
    });
    const rc = new THREE.Raycaster();
    let checked = 0;
    for (let i = 0; i < 60; i++) {
      const origin = new THREE.Vector3(-20_000 + i * 700, -40_000, 300 + (i % 7) * 50);
      const target = new THREE.Vector3((i % 3) * 2000, 3000, 0);
      const ray = new THREE.Ray(origin, target.clone().sub(origin).normalize());
      rc.set(ray.origin, ray.direction);
      const want = rc.intersectObjects(refs, false)[0];
      const got = raycastInstBucket(cls, ray);
      expect(!!got).toBe(!!want);
      if (!got || !want) continue;
      expect(Math.abs(got.distance - want.distance)).toBeLessThan(0.05);
      expect(got.entry.spec.matrix.equals(want.object.userData.spec.matrix)).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
    // Straight down the row from the south: the first solid, then through it when parked, ghosted or pass-through.
    const ray = new THREE.Ray(new THREE.Vector3(0, -20_000, 0), new THREE.Vector3(0, 1, 0));
    const first = () => raycastInstBucket(insts(b)[0], ray)?.entry.spec.matrix.elements[13];
    expect(first()).toBe(-3000);
    b.park(solids[4]);
    b.flush();
    expect(first()).toBe(0);
    b.set(solids[0], { ...solids[0], ghost: true });
    b.flush();
    expect(first()).toBe(3000);
    b.set(solids[1], { ...solids[1], pick: { candidate: null, passThrough: true } });
    b.flush();
    expect(first()).toBe(6000);
  });
});

// ------------------------------------------------------------- review fixes

/** Worst position error (mm) of every shown solid against a from-scratch merge; `f32` also runs the instance transform in float32, as the GPU does. */
const worstAgainstMerge = (b: SolidBatcher, f32 = false): { worst: number; solids: number } => {
  const f = Math.fround;
  let worst = 0;
  let solids = 0;
  for (const o of b.snapshot()) {
    if (o.kind === 'edge') continue;
    for (const d of decodeBucket(o)) {
      if (d.flag !== FLAG_SHOWN) continue;
      const want = reference(o.entryAt(d.index)!.spec);
      expect(d.data.length).toBe(want.length);
      worst = Math.max(worst, diff(d.data, want).pos);
      solids++;
    }
    if (f32 && o.kind === 'inst') {
      const pos = o.geometry.getAttribute('position').array as Float32Array;
      const sl = o.geometry.getAttribute('batchSlot').array as Float32Array;
      const m = o.instanceMatrix.array as Float32Array;
      for (let k = 0; k < o.count; k++) {
        const want = reference(o.entryAt(sl[k])!.spec);
        const e = m.subarray(k * 16, k * 16 + 16);
        for (let v = 0; v < pos.length / 3; v++) {
          const [x, y, z] = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
          for (let c = 0; c < 3; c++) {
            const w = f(f(f(f(e[c] * x) + f(e[4 + c] * y)) + f(e[8 + c] * z)) + e[12 + c]);
            worst = Math.max(worst, Math.abs(w - want[v * 6 + c]));
          }
        }
      }
    }
  }
  return { worst, solids };
};

describe('stage 16 review fixes', () => {
  it('a group that empties and refills with other proportions before one flush draws the new bodies (no stale class bucket)', () => {
    for (const flushBetween of [true, false]) {
      const b = new SolidBatcher({ instancing: DEFAULT_INSTANCING });
      const old: object[] = [];
      for (let i = 0; i < 70; i++) {
        const t = {};
        old.push(t);
        b.set(t, { geom: box(900, 40, 2100), face: LOOK, edgePoints: null, edge: null, matrix: placementMatrix([i * 3000, 0, 0]) });
      }
      b.flush();
      expect(b.stats().instances).toBe(70);
      // One React commit: every old solid unmounts and the new ones mount (a Space switch).
      for (const t of old) b.remove(t);
      if (flushBetween) b.flush();
      for (let i = 0; i < 70; i++) {
        const t = {};
        // Some mirrored, so both class signs refill.
        const mirror = i % 3 === 0 ? ([-1, 1, 1] as [number, number, number]) : undefined;
        b.set(t, { geom: box(500, 90, 800), face: LOOK, edgePoints: null, edge: null, matrix: placementMatrix([i * 3000, 10_000, 0], undefined, mirror) });
      }
      b.flush();
      expect(b.stats().instances).toBe(70);
      const { worst, solids } = worstAgainstMerge(b);
      expect(solids).toBe(70);
      expect(worst, `flush between: ${flushBetween}`).toBeLessThan(0.05);
    }
  });

  it('a small world-space representative far from the origin keeps members exact in float32 (class frame per representative)', () => {
    for (const [label, first] of [
      ['5 mm cube', box(5, 5, 5)],
      ['70 mm wall', box(5000, 70, 2700)],
    ] as const) {
      const b = new SolidBatcher({ instancing: { promote: 6, demote: 3 } });
      // World-space bodies (identity placement), as walls draw: the first one seen is the representative.
      b.set({}, { geom: first.clone().translate(60_000, 40_000, 1350), face: LOOK, edgePoints: null, edge: null, matrix: new THREE.Matrix4() });
      for (let i = 0; i < 8; i++)
        b.set({}, { geom: box(20_000, 20_000, 200).translate(55_000 + i * 21_000, 45_000, 3000 * i), face: LOOK, edgePoints: null, edge: null, matrix: new THREE.Matrix4() });
      b.flush();
      expect(b.stats().instances, label).toBe(9);
      const { worst, solids } = worstAgainstMerge(b, true);
      expect(solids).toBe(9);
      expect(worst, label).toBeLessThan(0.05);
    }
  });
});
