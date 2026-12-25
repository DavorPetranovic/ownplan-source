/**
 * Stage 17 guard: the shared GPU residency plan (src/render/scene3d/gpuResidency.ts).
 * - Under budget every bucket of every tile is resident (today's drawing).
 * - Over budget, always-resident buckets first, then buckets in view nearest
 *   first, then the rest; the granted bytes never pass the budget (beyond the
 *   always-resident ones).
 * - Two tiles share one budget: neither starves, and removing a tile hands its
 *   share to the other.
 * - Oracle: the plan equals a brute-force choice (rank each tile's buckets by
 *   band and distance, interleave the tiles, take the longest prefix that fits
 *   item by item) on random scenes.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GpuResidency, geometryBytes, type ResidencyItem, type ResidencyTile } from '../src/render/scene3d/gpuResidency';

const box = (x: number, y = 0, s = 1000): THREE.Box3 => new THREE.Box3(new THREE.Vector3(x, y, 0), new THREE.Vector3(x + s, y + s, s));

/** A camera at `eye` looking along +x with a 90 degree frustum. */
const tileAt = (eye: THREE.Vector3, items: ResidencyItem[], log: ReadonlySet<string>[] = []): ResidencyTile => {
  const cam = new THREE.PerspectiveCamera(90, 1, 10, 1e6);
  cam.up.set(0, 0, 1);
  cam.position.copy(eye);
  cam.lookAt(eye.x + 1, eye.y, eye.z);
  cam.updateMatrixWorld();
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  return { items, eye, frustum, onChange: (s) => log.push(new Set(s)) };
};

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('GPU residency (stage 17)', () => {
  it('keeps everything resident while it fits', () => {
    const r = new GpuResidency(10_000);
    const a = {};
    const log: ReadonlySet<string>[] = [];
    r.set(a, tileAt(new THREE.Vector3(0, 0, 500), [0, 1, 2, 3].map((i) => ({ id: `b${i}`, bytes: 2500, box: box(i * 5000 - 10_000) })), log));
    expect([...log[log.length - 1]].sort()).toEqual(['b0', 'b1', 'b2', 'b3']);
    expect(r.stats()).toMatchObject({ wanted: 10_000, used: 10_000, evicted: 0 });
  });

  it('over budget: always first, then in view nearest first, then out of view', () => {
    const r = new GpuResidency(3000);
    const a = {};
    const items: ResidencyItem[] = [
      { id: 'inst', bytes: 1500, box: box(0), always: true },
      { id: 'behind', bytes: 500, box: box(-3000) }, // out of view, near
      { id: 'near', bytes: 500, box: box(3000) },
      { id: 'mid', bytes: 500, box: box(20_000) },
      { id: 'far', bytes: 500, box: box(90_000) },
    ];
    r.set(a, tileAt(new THREE.Vector3(0, 500, 500), items));
    const res = ['inst', 'behind', 'near', 'mid', 'far'].filter((id) => r.isResident(a, id));
    expect(res).toEqual(['inst', 'near', 'mid', 'far']);
    expect(r.stats().used).toBeLessThanOrEqual(3000);
    // A smaller budget drops the farthest in view first; always stays even past the budget.
    r.budget = 1000;
    r.plan();
    expect(['inst', 'behind', 'near', 'mid', 'far'].filter((id) => r.isResident(a, id))).toEqual(['inst']);
    r.budget = 2500;
    r.plan();
    expect(['inst', 'behind', 'near', 'mid', 'far'].filter((id) => r.isResident(a, id))).toEqual(['inst', 'near', 'mid']);
  });

  it('two tiles share one budget; removing one hands its share back', () => {
    const r = new GpuResidency(4000);
    const a = {};
    const b = {};
    const row = (y: number) => [0, 1, 2, 3].map((i) => ({ id: `c${i}`, bytes: 1000, box: box(2000 + i * 10_000, y) }));
    r.set(a, tileAt(new THREE.Vector3(0, 500, 500), row(0)));
    r.set(b, tileAt(new THREE.Vector3(0, 50_500, 500), row(50_000)));
    const count = (t: object) => ['c0', 'c1', 'c2', 'c3'].filter((id) => r.isResident(t, id)).length;
    expect([count(a), count(b)]).toEqual([2, 2]);
    expect(r.isResident(a, 'c0') && r.isResident(b, 'c0')).toBe(true);
    r.remove(b);
    expect(count(a)).toBe(4);
    expect(r.stats().tiles).toBe(1);
  });

  it('equals a brute-force plan on random scenes', () => {
    const rnd = rng(17);
    for (let run = 0; run < 200; run++) {
      const r = new GpuResidency(Math.floor(rnd() * 40_000));
      const tiles: { token: object; tile: ResidencyTile }[] = [];
      const nt = 1 + Math.floor(rnd() * 3);
      for (let t = 0; t < nt; t++) {
        const items: ResidencyItem[] = [];
        const n = Math.floor(rnd() * 25);
        for (let i = 0; i < n; i++) items.push({ id: `t${t}b${i}`, bytes: 100 + Math.floor(rnd() * 3000), box: box((rnd() - 0.3) * 100_000, (rnd() - 0.5) * 100_000), always: rnd() < 0.05 });
        const tile = tileAt(new THREE.Vector3((rnd() - 0.5) * 20_000, (rnd() - 0.5) * 20_000, 1500), items);
        tiles.push({ token: {}, tile });
      }
      for (const { token, tile } of tiles) r.set(token, tile);
      // Brute force.
      const ranked = tiles.flatMap(({ token, tile }) => {
        const own = tile.items.map((it) => {
          const band = it.always ? 0 : tile.frustum!.intersectsBox(it.box!) ? 1 : 2;
          return { token, it, band, dist: band === 0 ? 0 : it.box!.distanceToPoint(tile.eye), order: 0 };
        });
        own.sort((x, y) => x.band - y.band || x.dist - y.dist || (x.it.id < y.it.id ? -1 : 1));
        own.forEach((o, i) => (o.order = i));
        return own;
      });
      ranked.sort((x, y) => x.band - y.band || x.order - y.order || x.dist - y.dist);
      const total = ranked.reduce((s, x) => s + x.it.bytes, 0);
      let used = 0;
      const want = new Set<string>();
      for (const x of ranked) {
        if (total <= r.budget || x.band === 0 || used + x.it.bytes <= r.budget) {
          used += x.it.bytes;
          want.add(`${tiles.findIndex((t) => t.token === x.token)}/${x.it.id}`);
        }
      }
      const got = new Set<string>();
      tiles.forEach(({ token, tile }, i) => tile.items.forEach((it) => r.isResident(token, it.id) && got.add(`${i}/${it.id}`)));
      expect([...got].sort()).toEqual([...want].sort());
      const always = ranked.filter((x) => x.band === 0).reduce((s, x) => s + x.it.bytes, 0);
      expect(r.stats().used).toBeLessThanOrEqual(Math.max(r.budget, total <= r.budget ? total : 0) + always);
    }
  });

  it('counts geometry bytes once per buffer', () => {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(30);
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(30), 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(6), 1));
    expect(geometryBytes(g)).toBe(120 + 120 + 24);
    const inter = new THREE.InterleavedBuffer(new Float32Array(60), 6);
    const h = new THREE.InstancedBufferGeometry();
    h.setAttribute('instanceStart', new THREE.InterleavedBufferAttribute(inter, 3, 0));
    h.setAttribute('instanceEnd', new THREE.InterleavedBufferAttribute(inter, 3, 3));
    expect(geometryBytes(h)).toBe(240);
  });
});
