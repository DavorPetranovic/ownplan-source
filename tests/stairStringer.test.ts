/**
 * Stringer stair (v117, Requests 72245f93): builder 'stringer', open slab
 * treads on posts over one or two steel stringers.
 * The flight is the 'basic' one with its risers and concrete off, so
 * its plan, metrics and break match a straight flight; the steel is checked
 * here: closed parts, the stringer clear of every tread by the gap, the posts
 * from the stringer to the treads, the floor clip, the stringer placement, the
 * seed gate, carrying a seed over from 'basic', and the editor.
 */
import { describe, expect, it } from 'vitest';
import {
  basicStairBuilder,
  carryStairSeed,
  createStair,
  emptyModel,
  newStairSeed,
  patchStairSeed,
  resolveStair,
  stairBuilder,
  stairEditor,
  stringerStairBuilder,
  stringerStairProfile,
  STRINGER_STAIR_DEFAULTS,
  type StairLocalMesh,
  type StairSite,
  type StringerStairParams,
} from '@core/index';

const SITE: StairSite = { baseZ: 0, storeyRise: 2975 }; // 17 risers of 175
const params = (extra: Partial<StringerStairParams> = {}): StringerStairParams => ({ ...STRINGER_STAIR_DEFAULTS, risersAuto: false, ...extra });
const asBasic = (p: StringerStairParams) => ({
  ...basicStairBuilder.defaults(),
  width: p.width,
  going: p.going,
  risers: p.risers,
  risersAuto: p.risersAuto,
  treadThickness: p.treadThickness,
  nosing: p.nosing,
  riserOn: false,
  concreteOn: false,
});

/** Every directed edge has its twin: the mesh is closed and consistently wound. */
const closed = (m: Pick<StairLocalMesh, 'indices'>): boolean => {
  const edges = new Map<string, number>();
  const add = (a: number, b: number) => edges.set(`${a}>${b}`, (edges.get(`${a}>${b}`) ?? 0) + 1);
  for (let t = 0; t + 2 < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
    add(a, b);
    add(b, c);
    add(c, a);
  }
  for (const [k, n] of edges) {
    const [a, b] = k.split('>');
    if (n !== 1 || edges.get(`${b}>${a}`) !== 1) return false;
  }
  return true;
};

/** Signed volume (mm³): positive = faces wound outward. */
const volume = (m: Pick<StairLocalMesh, 'positions' | 'indices'>): number => {
  let v = 0;
  const P = m.positions;
  for (let t = 0; t + 2 < m.indices.length; t += 3) {
    const [i, j, k] = [m.indices[t] * 3, m.indices[t + 1] * 3, m.indices[t + 2] * 3];
    v += (P[i] * (P[j + 1] * P[k + 2] - P[j + 2] * P[k + 1]) - P[i + 1] * (P[j] * P[k + 2] - P[j + 2] * P[k]) + P[i + 2] * (P[j] * P[k + 1] - P[j + 1] * P[k])) / 6;
  }
  return v;
};

/** Signed area of a ring in (x, z): positive = counter-clockwise. */
const area = (ring: [number, number][]): number => {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    a += x0 * z1 - x1 * z0;
  }
  return a / 2;
};

describe('stringer stair builder', () => {
  it('is registered, and its defaults round-trip through parse and pass the gate', () => {
    expect(stairBuilder('stringer')).toBe(stringerStairBuilder);
    const d = stringerStairBuilder.defaults();
    expect(d).not.toBe(stringerStairBuilder.defaults());
    expect(d.risersAuto).toBe(true);
    expect(stringerStairBuilder.parse(d)).toEqual(d);
    expect(stringerStairBuilder.valid(d)).toBe(true);
  });

  it('parse: absent key = default, wrong type = null, unknown stringer count = null', () => {
    expect(stringerStairBuilder.parse({})).toEqual(STRINGER_STAIR_DEFAULTS);
    expect(stringerStairBuilder.parse({ width: 1500 })?.width).toBe(1500);
    expect(stringerStairBuilder.parse({ width: '1500' })).toBeNull();
    expect(stringerStairBuilder.parse({ risersAuto: 1 })).toBeNull();
    expect(stringerStairBuilder.parse({ stringers: 4 })).toBeNull();
    expect(stringerStairBuilder.parse({ stringers: 3 })?.stringers).toBe(3);
    expect(stringerStairBuilder.parse({ stringers: 1 })?.stringers).toBe(1);
    expect(stringerStairBuilder.parse([])).toBeNull();
    expect(stringerStairBuilder.parse(null)).toBeNull();
  });

  it('the gate refuses what the body cannot be', () => {
    const ok = params();
    expect(stringerStairBuilder.valid(ok)).toBe(true);
    expect(stringerStairBuilder.valid({ ...ok, risers: 2.5 })).toBe(false);
    expect(stringerStairBuilder.valid({ ...ok, stringerDepth: 0 })).toBe(false);
    expect(stringerStairBuilder.valid({ ...ok, postSize: 0 })).toBe(false);
    expect(stringerStairBuilder.valid({ ...ok, stringerGap: -1 })).toBe(false);
    expect(stringerStairBuilder.valid({ ...ok, stringerGap: 0 })).toBe(true);
    expect(stringerStairBuilder.valid({ ...ok, nosing: ok.going })).toBe(false);
    const seed = { builder: 'stringer', params: ok };
    expect(patchStairSeed(seed, { stringers: 4 })).toBeNull();
    expect(patchStairSeed(seed, { stringers: 1 })?.params.stringers).toBe(1);
  });

  it('plans, measures and breaks exactly as the straight flight with its treads only', () => {
    for (const p of [params(), params({ nosing: 30, width: 1500, going: 280 }), params({ risers: 5 })]) {
      for (const site of [SITE, { baseZ: 0, storeyRise: null }]) {
        const a = stringerStairBuilder.resolve(p, site);
        const b = basicStairBuilder.resolve(asBasic(p), site);
        expect(a.plan).toEqual(b.plan);
        expect(a.metrics).toEqual(b.metrics);
        expect(a.breakAt(1000)).toEqual(b.breakAt(1000));
      }
    }
  });

  it('every part body is closed, wound outward, in the order tread, stringer, post', () => {
    for (const p of [
      params(),
      params({ stringers: 1 }),
      params({ stringerGap: 0 }),
      params({ nosing: 40, treadThickness: 80, stringerDepth: 300 }),
      params({ going: 250, postSize: 120 }),
      params({ risers: 3, width: 3600 }),
    ]) {
      const parts = stringerStairBuilder.resolve(p, SITE).body();
      expect(parts.map((m) => m.part)).toEqual(['tread', 'stringer', 'post']);
      for (const m of parts) {
        expect(closed(m)).toBe(true);
        expect(volume(m)).toBeGreaterThan(0);
      }
    }
  });

  it('the stringer passes the gap under every tread back edge and stays clear of the treads', () => {
    for (const gap of [0, 40, 120]) {
      const p = params({ stringerGap: gap });
      const prof = stringerStairProfile(p, SITE)!;
      const rh = 2975 / 17;
      for (let i = 0; i < prof.treads.length; i++) {
        const under = (i + 1) * rh - p.treadThickness;
        expect(prof.topAt((i + 1) * p.going)).toBeCloseTo(under - gap, 9);
        // Highest under the tread is its back edge: the front lies lower on the pitch.
        expect(prof.topAt(i * p.going)).toBeLessThan(under - gap);
      }
      for (const ring of [prof.stringer!, ...prof.treads, ...prof.posts]) expect(area(ring)).toBeGreaterThan(0);
    }
  });

  it('each post stands on the stringer at the middle of its going and carries its tread', () => {
    const p = params();
    const prof = stringerStairProfile(p, SITE)!;
    expect(prof.posts).toHaveLength(prof.treads.length);
    prof.posts.forEach((ring, i) => {
      const [x1, z1] = ring[0];
      const [x2, z2] = ring[ring.length - 3];
      expect((x1 + x2) / 2).toBeCloseTo(i * p.going + p.going / 2, 9);
      expect(x2 - x1).toBeCloseTo(p.postSize, 9);
      expect(z1).toBeCloseTo(Math.max(prof.topAt(x1), 0), 9);
      expect(z2).toBeCloseTo(Math.max(prof.topAt(x2), 0), 9);
      expect(ring[ring.length - 2][1]).toBeCloseTo(prof.treads[i][0][1], 9);
    });
  });

  it('a post across the stringer foot follows the floor and the stringer, with no gap under it', () => {
    const p = params();
    const prof = stringerStairProfile(p, SITE)!;
    const x0 = Math.min(...prof.stringer!.map((q) => q[0])); // where the top edge leaves the floor
    const post = prof.posts.find((r) => r[0][0] < x0 && r[r.length - 3][0] > x0)!;
    expect(post).toHaveLength(5);
    expect(post[1][0]).toBeCloseTo(x0, 9);
    expect(post[1][1]).toBe(0);
    expect(area(post)).toBeGreaterThan(0);
  });

  it('a pair never overlaps: thick stringers and wide posts are drawn within the room they have', () => {
    for (const p of [
      params({ width: 900, stringerThickness: 500 }),
      params({ width: 600, stringerThickness: 700 }),
      params({ width: 300, postSize: 100 }),
      params({ width: 100, postSize: 140, stringers: 1 }),
    ]) {
      const prof = stringerStairProfile(p, SITE)!;
      const half = p.width / 2;
      const spans = (t: number) => prof.stringerYs.map((y) => [y - t / 2, y + t / 2]);
      for (const t of [prof.stringerThickness, prof.postSize]) {
        const sp = spans(t);
        for (const [a, b] of sp) {
          expect(a).toBeGreaterThanOrEqual(-half - 1e-9);
          expect(b).toBeLessThanOrEqual(half + 1e-9);
        }
        if (sp.length === 2) expect(sp[0][1]).toBeLessThanOrEqual(sp[1][0] + 1e-9);
      }
    }
  });

  it('the stringer stands on the floor and stops at the arrival edge', () => {
    const p = params();
    const prof = stringerStairProfile(p, SITE)!;
    const xs = prof.stringer!.map((q) => q[0]);
    const zs = prof.stringer!.map((q) => q[1]);
    expect(Math.min(...zs)).toBe(0);
    expect(Math.max(...xs)).toBeCloseTo(16 * p.going, 9);
    expect(Math.max(...zs)).toBeLessThan(2975);
    expect(prof.stringer!.filter((q) => q[1] === 0)).toHaveLength(2); // a flat foot
  });

  it('places one stringer in the middle or a pair set in from the edges, kept inside the flight', () => {
    expect(stringerStairProfile(params({ stringers: 1 }), SITE)!.stringerYs).toEqual([0]);
    expect(stringerStairProfile(params({ stringerInset: 250 }), SITE)!.stringerYs).toEqual([-350, 350]);
    // An inset past the middle is drawn at its limit: the pair meets at the centreline.
    const ys = stringerStairProfile(params({ stringerInset: 5000 }), SITE)!.stringerYs;
    expect(ys[0]).toBeCloseTo(-37.5, 9);
    expect(ys[1]).toBeCloseTo(37.5, 9);
  });

  it('a flight too low for a stringer stands its posts on the floor and says so', () => {
    const p = params({ risers: 2, stringerGap: 100 });
    const r = stringerStairBuilder.resolve(p, { baseZ: 0, storeyRise: 300 });
    expect(r.diagnostics?.map((d) => d.rule)).toContain('stringer.noStringer');
    const parts = r.body();
    expect(parts.map((m) => m.part)).toEqual(['tread', 'post']);
    const post = parts[1];
    for (let i = 2; i < post.positions.length; i += 3) expect(post.positions[i]).toBeGreaterThanOrEqual(0);
  });

  it('counts its risers from the height while Auto is on', () => {
    const p = params({ risersAuto: true, risers: 4 });
    expect(stringerStairBuilder.fitToSite!(p, SITE)?.risers).toBe(20);
    expect(stringerStairBuilder.fitToSite!(params(), SITE)).toBeNull();
  });

  it('a straight flight switched to stringers keeps its width, going, risers and tread', () => {
    const from = { builder: 'basic', params: { ...basicStairBuilder.defaults(), width: 1500, going: 280, risers: 12, risersAuto: false, treadThickness: 60, nosing: 20 } };
    const seed = carryStairSeed(from, 'stringer')!;
    expect(seed.builder).toBe('stringer');
    expect(seed.params).toMatchObject({ width: 1500, going: 280, risers: 12, risersAuto: false, treadThickness: 60, nosing: 20, stringers: 2 });
  });

  it('a placed stringer stair resolves from its seed with its three parts', () => {
    const m = emptyModel();
    const seed = newStairSeed('stringer')!;
    const id = createStair(m, { position: [0, 0], builder: 'stringer', params: seed.params });
    const r = resolveStair(m, m.stairs![id]);
    expect(r.source).toBe('seed');
    expect(r.parts().map((x) => x.part)).toEqual(['tread', 'stringer', 'post']);
  });

  it('has an editor that draws the side view and takes typed sizes', () => {
    const ed = stairEditor('stringer')!;
    const scene = ed.scene(params(), SITE)!;
    expect(scene.section.shapes.map((s) => s.part)).toEqual(['tread', 'stringer', 'post']);
    const ids = scene.dims.map((d) => d.id);
    expect(ids).toEqual(expect.arrayContaining(['width', 'going', 'rise', 'treadThickness', 'stringerGap', 'stringerDepth']));
    const gap = scene.dims.find((d) => d.id === 'stringerGap')!;
    expect(gap.value).toBeCloseTo(STRINGER_STAIR_DEFAULTS.stringerGap, 9);
    expect(ed.typed('stringerGap', params(), SITE, 80)).toEqual({ stringerGap: 80 });
    expect(ed.typed('stringerDepth', params(), SITE, 0)).toBeNull();
    // A tread past 0.8 of the riser height (140 of 175) is refused, as in the panel.
    expect(ed.typed('treadThickness', params(), SITE, 140)).toEqual({ treadThickness: 140 });
    expect(ed.typed('treadThickness', params(), SITE, 150)).toBeNull();
    expect(ed.typed('nope', params(), SITE, 10)).toBeNull();
    expect(ed.drag('any', params(), SITE, 10)).toEqual({});
  });
});
