/**
 * Lane T guard: the texture store of imported models (src/render/scene3d/textureStore.ts).
 * - imageSize reads PNG and JPEG headers without decoding.
 * - planTextureLevels: all full under budget; over it farthest first to half,
 *   then to quarter; the selected content stays full; quarter users (LOD
 *   classes) are fixed; one copy per tile is counted.
 * - TextureStore: a referenced texture is never disposed; an unreferenced one
 *   goes after the grace period; a user gets the closest level that exists
 *   while its planned level is made; no count cap.
 * - Oracle fuzz: thousands of random passes, loads, failures, clock steps,
 *   budget changes, camera moves and tile closes over 240 textures and three
 *   tiles, checked against an independent from-scratch plan and bookkeeping.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { EmbeddedTexture } from '@core/index';
import {
  imageSize,
  planTextureLevels,
  textureBytes,
  TextureStore,
  type TexContentDemand,
  type TexLevel,
  type TextureLease,
  type TextureMaker,
} from '../src/render/scene3d/textureStore';

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Independent byte formula: level size halves (rounded, at least 1), RGBA8, 4/3 for mipmaps. */
const refBytes = (w: number, h: number, level: number): number => {
  const d = level === 0 ? 1 : level === 1 ? 2 : 4;
  const a = Math.max(1, Math.round(w / d));
  const b = Math.max(1, Math.round(h / d));
  return Math.ceil((a * b * 16) / 3);
};

interface Pending {
  tex: EmbeddedTexture;
  level: TexLevel;
  w: number;
  h: number;
  resolve: (t: THREE.Texture) => void;
  reject: (e: unknown) => void;
}

/** A maker whose loads the test resolves by hand; textures record their level and disposal. */
const fakeMaker = (dims: Map<EmbeddedTexture, { w: number; h: number }>) => {
  const pending: Pending[] = [];
  const maker: TextureMaker = {
    size: (t) => dims.get(t) ?? null,
    make: (tex, level, w, h) => new Promise<THREE.Texture>((resolve, reject) => pending.push({ tex, level, w, h, resolve, reject })),
  };
  return { maker, pending };
};

const ticks = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

const tex = (name: string, wrap?: 'repeat' | 'clamp' | 'mirror'): EmbeddedTexture => ({ mime: 'image/png', data: name, ...(wrap ? { wrap } : {}) });

describe('texture store (lane T)', () => {
  it('reads PNG and JPEG sizes from the header', () => {
    const png = new Uint8Array(32);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    png.set([0, 0, 0x07, 0xd0, 0, 0, 0x02, 0x00], 16); // 2000 x 512
    expect(imageSize(png)).toEqual({ w: 2000, h: 512 });
    // SOI, an APP0 segment of 16 bytes, a DQT of 4, then SOF2 (progressive) 300 high, 1024 wide.
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...new Array(14).fill(0), 0xff, 0xdb, 0, 4, 0, 0, 0xff, 0xc2, 0, 17, 8, 0x01, 0x2c, 0x04, 0x00, 3, 0, 0, 0]);
    expect(imageSize(jpg)).toEqual({ w: 1024, h: 300 });
    expect(imageSize(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))).toBeNull();
    expect(textureBytes(2048, 2048, 0)).toBe(refBytes(2048, 2048, 0));
    expect(Math.abs(textureBytes(2048, 2048, 1) * 4 - textureBytes(2048, 2048, 0))).toBeLessThan(4);
  });

  it('plans all full under budget, farthest first to half, then to quarter', () => {
    const c = (key: string, dist: number, extra: Partial<{ force: boolean; quarter: boolean; tile: number }> = {}): TexContentDemand => ({
      key,
      w: 1024,
      h: 1024,
      demands: [{ tile: extra.tile ?? 1, dist, ...(extra.force ? { force: true } : {}), ...(extra.quarter ? { quarter: true } : {}) }],
    });
    const full = textureBytes(1024, 1024, 0);
    const half = textureBytes(1024, 1024, 1);
    const quarter = textureBytes(1024, 1024, 2);
    const set = [c('near', 10), c('mid', 100), c('far', 1000), c('sel', 5000, { force: true })];
    const under = planTextureLevels(set, 4 * full);
    expect(Object.fromEntries(under.levels)).toEqual({ near: 0, mid: 0, far: 0, sel: 0 });
    expect(under.bytes).toBe(4 * full);
    // Room for two full and two half: far steps first, then mid.
    const p1 = planTextureLevels(set, 2 * full + 2 * half);
    expect(Object.fromEntries(p1.levels)).toEqual({ near: 0, mid: 1, far: 1, sel: 0 });
    expect([p1.half, p1.quarter]).toEqual([2, 0]);
    // Every non-selected content at half before any goes to quarter.
    const p2 = planTextureLevels(set, full + 2 * half + quarter);
    expect(Object.fromEntries(p2.levels)).toEqual({ near: 1, mid: 1, far: 2, sel: 0 });
    expect(p2.bytes).toBeLessThanOrEqual(full + 2 * half + quarter);
    // Impossible: everything at quarter except the selected one, over budget.
    const p3 = planTextureLevels(set, 0);
    expect(Object.fromEntries(p3.levels)).toEqual({ near: 2, mid: 2, far: 2, sel: 0 });
    expect(p3.bytes).toBe(full + 3 * quarter);
    // Quarter users are fixed and have no planned level; a tile with both draws one copy at quarter.
    const q = planTextureLevels([{ key: 'x', w: 1024, h: 1024, demands: [{ tile: 1, dist: 5, quarter: true }, { tile: 1, dist: 9 }, { tile: 2, dist: 9 }] }], 0);
    expect(q.levels.get('x')).toBe(2);
    expect(q.bytes).toBe(2 * quarter);
    expect(planTextureLevels([{ key: 'y', w: 1024, h: 1024, demands: [{ tile: 1, dist: 5, quarter: true }] }], 0).levels.has('y')).toBe(false);
  });

  it('never disposes a referenced texture, disposes after the grace period, falls back while a level is made, has no cap', async () => {
    let now = 0;
    const dims = new Map<EmbeddedTexture, { w: number; h: number }>();
    const texes = Array.from({ length: 200 }, (_, i) => tex(`img${i}`));
    for (const t of texes) dims.set(t, { w: 512, h: 512 });
    const { maker, pending } = fakeMaker(dims);
    const store = new TextureStore(maker, { budget: 1e12, graceMs: 1000, loadsAtOnce: 1000, now: () => now, defer: () => {}, timer: () => {} });
    const disposed = new Set<THREE.Texture>();
    const resolveAll = async () => {
      for (const p of pending.splice(0)) {
        const t = new THREE.Texture();
        t.userData = { level: p.level };
        t.addEventListener('dispose', () => disposed.add(t));
        p.resolve(t);
      }
      await ticks();
      store.flush();
    };
    const a = store.lease();
    const pass = (l: TextureLease, list: EmbeddedTexture[], opts: { quarter?: boolean } = {}) => {
      l.begin();
      const out = list.map((t, i) => l.get(t, { pos: [i * 1000, 0, 0], ...opts }));
      l.end();
      return out;
    };
    // First pass: nothing made yet, so nothing drawn; the flush queues 200 full levels.
    expect(pass(a, texes).every((t) => t === null)).toBe(true);
    store.flush();
    expect(pending.length).toBe(200);
    await resolveAll();
    const drawn = pass(a, texes);
    expect(drawn.every((t) => t && t.userData.level === 0)).toBe(true);
    expect(store.stats().alive.full).toBe(200);
    // 200 textures held: none disposed however long it is.
    now += 1e6;
    store.sweep();
    expect(disposed.size).toBe(0);
    // A tile that switches to quarter keeps drawing the full level until the quarter level is made.
    store.flush();
    const q = pass(a, texes.slice(0, 10), { quarter: true });
    expect(q.every((t) => t && t.userData.level === 0)).toBe(true);
    store.flush();
    expect(pending.length).toBe(10);
    await resolveAll();
    const q2 = pass(a, texes.slice(0, 10), { quarter: true });
    expect(q2.every((t) => t && t.userData.level === 2)).toBe(true);
    // The 200 full levels are no longer held: gone only after the grace period.
    store.flush();
    now += 999;
    store.sweep();
    expect(disposed.size).toBe(0);
    now += 1;
    store.sweep();
    expect(disposed.size).toBe(200);
    expect(drawn.every((t) => disposed.has(t!))).toBe(true);
    expect(q2.some((t) => disposed.has(t!))).toBe(false);
    expect(store.stats()).toMatchObject({ alive: { full: 0, half: 0, quarter: 10 }, references: 10, disposals: 200, contents: 10 });
    // Closing the tile releases the rest after the grace period.
    a.dispose();
    store.flush();
    now += 1000;
    store.sweep();
    expect(store.stats()).toMatchObject({ alive: { full: 0, half: 0, quarter: 0 }, references: 0, disposals: 210, contents: 0, tiles: 0 });
  });

  it('shares one texture per content across tiles and wraps', async () => {
    const dims = new Map<EmbeddedTexture, { w: number; h: number }>();
    const t1 = tex('same');
    const t2 = tex('same'); // equal content, another object
    const t3 = tex('same', 'clamp'); // another sampler wrap: another texture
    for (const t of [t1, t2, t3]) dims.set(t, { w: 64, h: 64 });
    const { maker, pending } = fakeMaker(dims);
    const store = new TextureStore(maker, { budget: 1e12, defer: () => {}, timer: () => {} });
    const a = store.lease();
    const b = store.lease();
    for (const [l, t] of [[a, t1], [b, t2], [b, t3]] as const) {
      l.begin();
      l.get(t, { pos: [0, 0, 0] });
      l.end();
    }
    store.flush();
    expect(pending.length).toBe(2);
    for (const p of pending.splice(0)) p.resolve(new THREE.Texture());
    await ticks();
    store.flush();
    a.begin();
    const x = a.get(t1, { pos: [0, 0, 0] });
    a.end();
    b.begin();
    const y = b.get(t2, { pos: [0, 0, 0] });
    const z = b.get(t3, { pos: [0, 0, 0] });
    b.end();
    expect(x).toBe(y);
    expect(z).not.toBe(x);
    expect(store.stats()).toMatchObject({ contents: 2, references: 3, bytes: 2 * refBytes(64, 64, 0), drawnBytes: 3 * refBytes(64, 64, 0) });
  });

  it('counts one GPU copy for the layers of one tile', async () => {
    const dims = new Map<EmbeddedTexture, { w: number; h: number }>();
    const t1 = tex('shared');
    dims.set(t1, { w: 64, h: 64 });
    const { maker, pending } = fakeMaker(dims);
    const store = new TextureStore(maker, { budget: 1e12, defer: () => {}, timer: () => {} });
    const glA = {};
    const glB = {};
    expect(store.tileOf(glA)).toBe(store.tileOf(glA));
    expect(store.tileOf(glA)).not.toBe(store.tileOf(glB));
    // Two layers of tile A (imported models, material textures), one of tile B, one lease of its own.
    const a1 = store.lease(store.tileOf(glA));
    const a2 = store.lease(store.tileOf(glA));
    const b = store.lease(store.tileOf(glB));
    const lone = store.lease();
    expect(a1.tile).toBe(a2.tile);
    expect(new Set([a1.tile, b.tile, lone.tile]).size).toBe(3);
    const pass = () => {
      for (const l of [a1, a2, b]) {
        l.begin();
        l.get(t1, { pos: [0, 0, 0] });
        l.end();
      }
    };
    pass();
    store.flush();
    for (const p of pending.splice(0)) p.resolve(new THREE.Texture());
    await ticks();
    store.flush();
    pass();
    const one = refBytes(64, 64, 0);
    // Tiles A and B each hold a copy; the two layers of A share theirs.
    expect(store.lastPlan().bytes).toBe(2 * one);
    expect(store.stats()).toMatchObject({ tiles: 2, references: 3, bytes: one, drawnBytes: 2 * one });
    // Closing one layer of tile A keeps the tile's copy: the other layer still draws it.
    a1.dispose();
    store.flush();
    expect(store.lastPlan().bytes).toBe(2 * one);
    expect(store.stats()).toMatchObject({ tiles: 2, references: 2, drawnBytes: 2 * one });
    a2.dispose();
    store.flush();
    expect(store.lastPlan().bytes).toBe(one);
    expect(store.stats()).toMatchObject({ tiles: 1, references: 1, drawnBytes: one });
  });

  it('oracle fuzz: references, grace, bytes, budget and levels against a from-scratch plan', async () => {
    for (const seed of [1, 2, 3]) {
      const rnd = rng(seed);
      const GRACE = 1000;
      let now = 0;
      const N = 240;
      const dims = new Map<EmbeddedTexture, { w: number; h: number }>();
      const sizes = [16, 64, 256, 500, 1024, 2048];
      const texes: EmbeddedTexture[] = [];
      for (let i = 0; i < N; i++) {
        // Every 12th texture repeats an earlier image with a different wrap, every 13th as another object.
        const t = i % 12 === 11 ? tex(texes[i - 5].data, 'mirror') : i % 13 === 12 ? tex(texes[i - 3].data, texes[i - 3].wrap) : tex(`img${i}`);
        texes.push(t);
        dims.set(t, { w: sizes[Math.floor(rnd() * sizes.length)], h: sizes[Math.floor(rnd() * sizes.length)] });
      }
      // Equal content shares one entry and one size: the size of its first object wins.
      const contentId = (t: EmbeddedTexture) => `${t.wrap ?? 'repeat'}|${t.data}`;
      const firstDims = new Map<string, { w: number; h: number }>();
      for (const t of texes) if (!firstDims.has(contentId(t))) firstDims.set(contentId(t), dims.get(t)!);
      for (const t of texes) dims.set(t, firstDims.get(contentId(t))!);
      const { maker, pending } = fakeMaker(dims);
      let budget = 1e12;
      const store = new TextureStore(maker, { budget, graceMs: GRACE, loadsAtOnce: 6, now: () => now, defer: () => {}, timer: () => {} });

      interface Tile {
        lease: TextureLease;
        open: boolean;
        closed: boolean;
        eye: [number, number, number];
        uses: { t: EmbeddedTexture; pos: [number, number, number]; force: boolean; quarter: boolean }[];
      }
      const tiles: Tile[] = [0, 1, 2].map(() => ({ lease: store.lease(), open: false, closed: false, eye: [0, 0, 0], uses: [] }));
      // Bookkeeping kept by the test: alive textures, when each went idle.
      const alive = new Map<THREE.Texture, { cid: string; level: TexLevel; idleSince: number | null; bytes: number }>();
      let disposals = 0;
      const failures: string[] = [];
      const seenPlan = { half: 0, quarter: 0, impossible: 0, fallback: 0 };

      const held = (): Set<THREE.Texture> => {
        const s = new Set<THREE.Texture>();
        for (const tl of tiles) if (tl.open) for (const t of tl.lease.heldTextures()) s.add(t);
        return s;
      };

      /** The plan from scratch over the open tiles' last passes. */
      const refPlan = () => {
        interface C {
          cid: string;
          key: string;
          w: number;
          h: number;
          uses: { tile: number; dist: number; force: boolean; quarter: boolean }[];
        }
        const byCid = new Map<string, C>();
        tiles.forEach((tl, ti) => {
          if (!tl.open) return;
          for (const u of tl.uses) {
            const cid = contentId(u.t);
            let c = byCid.get(cid);
            if (!c) {
              const d = dims.get(u.t)!;
              byCid.set(cid, (c = { cid, key: store.keyOf(u.t)!, w: d.w, h: d.h, uses: [] }));
            }
            const dx = u.pos[0] - tl.eye[0];
            const dy = u.pos[1] - tl.eye[1];
            const dz = u.pos[2] - tl.eye[2];
            c.uses.push({ tile: ti, dist: Math.sqrt(dx * dx + dy * dy + dz * dz), force: u.force, quarter: u.quarter });
          }
        });
        const level = new Map<string, number>();
        for (const c of byCid.values()) if (c.uses.some((u) => !u.quarter)) level.set(c.cid, 0);
        const costOf = (c: C, l: number | undefined): number => {
          const pairs = new Set<string>();
          for (const u of c.uses) pairs.add(`${u.tile}:${u.quarter ? 2 : l}`);
          let n = 0;
          for (const p of pairs) n += refBytes(c.w, c.h, Number(p.split(':')[1]));
          return n;
        };
        let total = 0;
        for (const c of byCid.values()) total += costOf(c, level.get(c.cid));
        const wanted = total;
        let floor = 0;
        for (const c of byCid.values()) floor += costOf(c, level.has(c.cid) ? (c.uses.some((u) => u.force && !u.quarter) ? 0 : 2) : undefined);
        if (total > budget) {
          const cands = [...byCid.values()]
            .filter((c) => level.has(c.cid) && !c.uses.some((u) => u.force && !u.quarter))
            .map((c) => ({ c, dist: Math.min(...c.uses.filter((u) => !u.quarter).map((u) => u.dist)) }))
            .sort((a, b) => b.dist - a.dist || (a.c.key < b.c.key ? -1 : a.c.key > b.c.key ? 1 : 0));
          for (const target of [1, 2]) {
            for (const { c } of cands) {
              if (total <= budget) break;
              total += costOf(c, target) - costOf(c, level.get(c.cid));
              level.set(c.cid, target);
            }
          }
        }
        const want = new Map<string, Set<number>>();
        for (const c of byCid.values()) {
          const s = new Set<number>();
          if (level.has(c.cid)) s.add(level.get(c.cid)!);
          if (c.uses.some((u) => u.quarter)) s.add(2);
          want.set(c.cid, s);
        }
        return { level, total, wanted, floor, want };
      };

      const check = (step: number, what: string) => {
        store.flush();
        store.sweep();
        const h = held();
        // 1. No held texture is disposed (dispose listeners record any).
        for (const t of h) if (!alive.has(t)) failures.push(`${seed}/${step} ${what}: held texture not alive`);
        // 2. Bytes and alive set match the store.
        const st = store.stats();
        const storeAlive = store.aliveTextures();
        let bytes = 0;
        for (const a of alive.values()) bytes += a.bytes;
        if (st.bytes !== bytes || storeAlive.length !== alive.size) failures.push(`${seed}/${step} ${what}: bytes ${st.bytes} vs ${bytes}, alive ${storeAlive.length} vs ${alive.size}`);
        if (st.disposals !== disposals) failures.push(`${seed}/${step} ${what}: disposals ${st.disposals} vs ${disposals}`);
        // 3. Levels and bytes match the from-scratch plan; the budget holds whenever it can.
        const ref = refPlan();
        const plan = store.lastPlan();
        if (plan.bytes !== ref.total || plan.wanted !== ref.wanted) failures.push(`${seed}/${step} ${what}: plan bytes ${plan.bytes}/${plan.wanted} vs ${ref.total}/${ref.wanted}`);
        if (plan.half > 0) seenPlan.half++;
        if (plan.quarter > 0) seenPlan.quarter++;
        if (ref.floor > budget) seenPlan.impossible++;
        if (ref.floor <= budget && plan.bytes > budget) failures.push(`${seed}/${step} ${what}: over budget though it fits`);
        const seen = new Set<string>();
        for (const t of texes) {
          const cid = contentId(t);
          if (seen.has(cid)) continue;
          seen.add(cid);
          const got = store.plannedLevel(t);
          const exp = ref.level.get(cid) ?? null;
          if (got !== exp) failures.push(`${seed}/${step} ${what}: level of ${cid} ${got} vs ${exp}`);
        }
        // 4. Idle bookkeeping; every texture idle past the grace period and unwanted is gone.
        for (const [t, a] of alive) {
          if (h.has(t)) a.idleSince = null;
          else if (a.idleSince === null) a.idleSince = now;
          const wanted = ref.want.get(a.cid)?.has(a.level) ?? false;
          if (!h.has(t) && !wanted && now - a.idleSince! >= GRACE) failures.push(`${seed}/${step} ${what}: idle texture kept`);
        }
      };

      const resolveSome = async (share: number) => {
        const take = pending.filter(() => rnd() < share);
        for (const p of take) {
          pending.splice(pending.indexOf(p), 1);
          if (rnd() < 0.02) {
            p.reject(new Error('decode failed'));
            continue;
          }
          const t = new THREE.Texture();
          const cid = contentId(p.tex);
          const d = dims.get(p.tex)!;
          if (p.w !== Math.max(1, Math.round(d.w / 2 ** p.level))) failures.push(`made at the wrong size`);
          alive.set(t, { cid, level: p.level, idleSince: now, bytes: refBytes(d.w, d.h, p.level) });
          t.addEventListener('dispose', () => {
            const a = alive.get(t);
            if (!a) failures.push('disposed twice');
            else if (a.idleSince === null || now - a.idleSince < GRACE) failures.push(`${seed}: disposed inside the grace period or while held`);
            for (const tl of tiles) if (tl.open && tl.lease.heldTextures().includes(t)) failures.push(`${seed}: disposed while held`);
            alive.delete(t);
            disposals++;
          });
          p.resolve(t);
        }
        await ticks();
      };

      const pass = (ti: number) => {
        const tl = tiles[ti];
        // Keep most users, drop some, add some: a scene that drifts.
        const keep = tl.uses.filter(() => rnd() < 0.85);
        const add = Math.floor(rnd() * 40);
        for (let k = 0; k < add; k++) {
          const t = texes[Math.floor(rnd() * N)];
          keep.push({ t, pos: [Math.floor(rnd() * 100000), Math.floor(rnd() * 100000), 0], force: rnd() < 0.02, quarter: rnd() < 0.3 });
        }
        tl.uses = keep;
        tl.open = true;
        tl.closed = false;
        tl.lease.setEye(...tl.eye);
        const before = new Map<EmbeddedTexture, TexLevel | null>();
        for (const u of keep) before.set(u.t, store.plannedLevel(u.t));
        tl.lease.begin();
        const got = keep.map((u) => tl.lease.get(u.t, { pos: u.pos, force: u.force, quarter: u.quarter }));
        tl.lease.end();
        // What a user draws: its planned level when made, else the closest made level, else nothing.
        keep.forEach((u, i) => {
          const want: TexLevel = u.quarter ? 2 : before.get(u.t) ?? 0;
          const order = want === 0 ? [0, 1, 2] : want === 1 ? [1, 0, 2] : [2, 1, 0];
          const made = new Map<number, THREE.Texture>();
          for (const [t, a] of alive) if (a.cid === contentId(u.t)) made.set(a.level, t);
          const expect = order.map((l) => made.get(l)).find((t) => t) ?? null;
          if (expect && alive.get(expect)!.level !== want) seenPlan.fallback++;
          if (got[i] !== expect) failures.push(`${seed}: user drew ${got[i] ? alive.get(got[i]!)?.level : null} not ${expect ? alive.get(expect)?.level : null}`);
        });
      };

      for (let step = 0; step < 1500; step++) {
        const r = rnd();
        const ti = Math.floor(rnd() * tiles.length);
        if (r < 0.35) {
          pass(ti);
          check(step, 'pass');
        } else if (r < 0.55) {
          await resolveSome(rnd());
          check(step, 'resolve');
        } else if (r < 0.7) {
          now += Math.floor(rnd() * 1500);
          check(step, 'clock');
        } else if (r < 0.78) {
          const total = tiles.reduce((a, t) => a + t.uses.length, 0);
          budget = [1e12, 0, 50e6, 200e6, total * 1e6, Math.floor(rnd() * 400e6)][Math.floor(rnd() * 6)];
          store.setBudget(budget);
          check(step, 'budget');
        } else if (r < 0.9) {
          tiles[ti].eye = [Math.floor(rnd() * 100000), Math.floor(rnd() * 100000), Math.floor(rnd() * 5000)];
          tiles[ti].lease.setEye(...tiles[ti].eye);
          check(step, 'camera');
        } else if (r < 0.95) {
          tiles[ti].lease.dispose();
          tiles[ti].open = false;
          tiles[ti].closed = true;
          check(step, 'close');
        } else {
          // A remount without a render (StrictMode) takes back what the tile drew.
          if (!tiles[ti].open && tiles[ti].closed && rnd() < 0.5) {
            tiles[ti].lease.attach();
            tiles[ti].open = true;
            tiles[ti].closed = false;
          } else pass(ti);
          check(step, 'attach');
        }
        if (failures.length > 0) break;
      }
      expect(failures.slice(0, 5)).toEqual([]);
      // The run exercised what it claims to.
      const st = store.stats();
      expect(st.loads).toBeGreaterThan(200);
      expect(st.disposals).toBeGreaterThan(50);
      console.log(`texture fuzz seed ${seed}: ${st.loads} loads, ${st.disposals} disposals, plans with half ${seenPlan.half}, with quarter ${seenPlan.quarter}, budget impossible ${seenPlan.impossible}, fallback draws ${seenPlan.fallback}`);
      expect(Math.min(seenPlan.half, seenPlan.quarter, seenPlan.impossible, seenPlan.fallback)).toBeGreaterThan(10);
    }
  }, 60_000);
});
