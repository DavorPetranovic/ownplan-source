/**
 * Builder 'basic', the connections of the concrete: bottom 'floor' | 'recess'
 * (set down below the home level), top 'edge' | 'slab' (carried on as a slab
 * piece behind its own top riser). The default types draw the rev 2 body bit
 * for bit; the other types change the concrete (and, for 'slab', the top tread
 * and one riser plate) and nothing else: the finished profile, the plan
 * symbol, the metrics, the break and the summary stay.
 *
 * Side view: x up the flight from the bottom riser face, z up from the home
 * level. S(x) is the soffit line, T(i) the concrete top of step i.
 */
import { describe, expect, it } from 'vitest';
import {
  BASIC_BOTTOM_TYPES,
  BASIC_CONNECTION_LABELS,
  BASIC_TOP_TYPES,
  basicStairBuilder,
  basicStairEndLimits,
  basicStairProfile,
  createStair,
  emptyModel,
  patchStairSeed,
  readStairSeed,
  resolveStair,
  resolveStairIn,
  setStairParams,
  type BasicBottomType,
  type BasicProfile,
  type BasicStairParams,
  type BasicTopType,
  type Stair,
  type StairLocalMesh,
  type StairSite,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { loopArea, meshSectionCut, type SectionPlane } from '../src/core/geometry/meshSection';
import { BASIC_KEYS, BASIC_PARAMS, freshBasic, fullBasic } from './helpers/basicParams';
import { closedFaults, minTriangleArea, volume } from './helpers/closedMesh';
import { legacyBasicBody, legacyBasicProfile } from './helpers/legacyBasicProfileV79';

/** A storey of 3040 above the stair: 17 risers of 178.8. */
const SITE: StairSite = { baseZ: 0, storeyRise: 3_040 };
const siteOf = (storeyRise: number | null): StairSite => ({ baseZ: 0, storeyRise });
const EPS = 1e-6;

type Over = Partial<BasicStairParams>;
const profileOf = (over: Over = {}, site: StairSite = SITE): BasicProfile => basicStairProfile(fullBasic(over), site)!;
const bodyOf = (over: Over = {}, site: StairSite = SITE): StairLocalMesh[] => basicStairBuilder.resolve(fullBasic(over), site).body();
const rulesOf = (over: Over = {}, site: StairSite = SITE): string[] =>
  (basicStairBuilder.resolve(fullBasic(over), site).diagnostics ?? []).map((d) => d.rule);

/** A profile without what the connections added to it: the rev 2 profile. */
const withoutEnds = (p: BasicProfile | null): Omit<BasicProfile, 'ends' | 'bottomClamped' | 'topClamped' | 'topSkipped'> | null => {
  if (!p) return null;
  const { ends, bottomClamped, topClamped, topSkipped, ...rest } = p;
  void [ends, bottomClamped, topClamped, topSkipped];
  return rest;
};

type Switches = Pick<BasicStairParams, 'treadOn' | 'riserOn' | 'concreteOn'>;
const COMBOS: Switches[] = [];
for (const concreteOn of [true, false])
  for (const treadOn of [true, false]) for (const riserOn of [true, false]) COMBOS.push({ treadOn, riserOn, concreteOn });
/** The plate combinations of a concrete flight. */
const PLATES = COMBOS.filter((c) => c.concreteOn);
const nameOf = (c: Switches): string =>
  [c.concreteOn && 'concrete', c.treadOn && 'tread', c.riserOn && 'riser'].filter(Boolean).join(' + ') || 'nothing';

const ringArea = (ring: Vec2[]): number => loopArea(ring);
const sum = (xs: number[]): number => xs.reduce((s, x) => s + x, 0);

/** A placed 'basic' stair record, turned and off the origin. */
const record = (params: BasicStairParams, rotation = 0.7, position: Vec2 = [10_000.5, -2_000.25]): Stair => ({
  id: 'stair_t',
  name: 'Stair',
  position,
  rotation,
  builder: 'basic',
  params: { ...params },
});

/** The soffit line of a profile at x. */
const soffit = (p: BasicProfile, going: number, x: number): number => (p.rh / going) * (x - p.a) - p.b - p.d;

/** Which shape the slab piece of a profile took. */
const pieceOf = (p: BasicProfile, going: number): { low: boolean; kink: boolean; p1: boolean } | null => {
  const top = p.ends.top;
  if (!top) return null;
  const xr = p.ends.xr;
  const steps = Math.round(p.run / going);
  const low = top.F < soffit(p, going, xr) - EPS;
  const kink = !low && xr + EPS < top.xs && top.xs < top.xE - EPS;
  return { low, kink, p1: top.zt > steps * p.rh - p.b + EPS };
};

/**
 * Every part of one stair is a closed, outward-wound solid whose caps cover its
 * side-view rings exactly, and the concrete ring is triangulated on its own
 * vertices with no triangle turned over. Returns the number of meshes checked.
 */
const expectClosed = (params: BasicStairParams, site: StairSite, label: string, placed = true): number => {
  const profile = basicStairProfile(params, site)!;
  const meshes = basicStairBuilder.resolve(params, site).body();
  for (const m of meshes) {
    const tag = `${label} | ${m.part}`;
    expect(m.positions.every(Number.isFinite), tag).toBe(true);
    expect(closedFaults(m, false), `${tag} by index`).toEqual([]);
    expect(closedFaults(m, true), `${tag} by position`).toEqual([]);
    expect(minTriangleArea(m), `${tag} triangle area`).toBeGreaterThan(0);
    const rings = m.part === 'concrete' ? [profile.concrete!.ring] : m.part === 'tread' ? profile.treads : profile.risers;
    const want = sum(rings.map(ringArea)) * params.width;
    expect(want, tag).toBeGreaterThan(0);
    expect(volume(m) / want, `${tag} volume`).toBeCloseTo(1, 9);
  }
  if (profile.concrete) {
    const { ring, tris } = profile.concrete;
    expect(tris.length, `${label} | triangle count`).toBe((ring.length - 2) * 3);
    let area = 0;
    for (let k = 0; k < tris.length; k += 3) {
      const one = ringArea([ring[tris[k]], ring[tris[k + 1]], ring[tris[k + 2]]]);
      expect(one, `${label} | triangle ${k / 3}`).toBeGreaterThan(0);
      area += one;
    }
    expect(area / ringArea(ring), `${label} | cap area`).toBeCloseTo(1, 9);
  }
  // Placed in world (Float32, turned): the same closed meshes.
  if (placed) {
    for (const p of resolveStairIn(site, record(params)).parts()) {
      expect(closedFaults(p.mesh, false), `${label} | ${p.part} placed`).toEqual([]);
    }
  }
  return meshes.length;
};

// The waist that puts the foot of the soffit exactly on the second column line.
const RH = 3_040 / 17;
const WAIST_ON_COLUMN = ((2 * RH - 40) * 250) / Math.hypot(250, RH);

/** The flights the rev 2 body tests ran over, and the stored values the edit gate refuses. */
const LEGACY_FLIGHTS: { name: string; over: Over; rise: number | null }[] = [
  { name: 'default flight', over: {}, rise: 3_040 },
  { name: 'nosing 25', over: { nosing: 25 }, rise: 3_040 },
  { name: 'two risers, no storey above', over: { risers: 2 }, rise: null },
  { name: 'two risers under a full storey', over: { risers: 2 }, rise: 3_040 },
  { name: 'three risers', over: { risers: 3 }, rise: null },
  { name: 'soffit leaving the floor inside the first column', over: { waist: 20, treadThickness: 5 }, rise: 3_040 },
  { name: 'soffit leaving the floor on a column line', over: { waist: WAIST_ON_COLUMN }, rise: 3_040 },
  { name: 'thick waist', over: { waist: 400 }, rise: 3_040 },
  { name: 'riser plate of half the going', over: { riserThickness: 125 }, rise: 3_040 },
  { name: 'wide and shallow', over: { width: 1_500, going: 350, risers: 5 }, rise: 800 },
  { name: 'steep', over: { going: 200, risers: 20 }, rise: 4_000 },
  { name: 'tread over its limit', over: { treadThickness: 200 }, rise: 3_040 },
  { name: 'stored riser plate deeper than the going', over: { riserThickness: 400 }, rise: 3_040 },
  { name: 'stored nosing 999', over: { nosing: 999 }, rise: 3_040 },
  { name: 'stored waist 0', over: { waist: 0 }, rise: 3_040 },
  { name: 'stored negative sizes', over: { treadThickness: 0, riserThickness: -3, waist: -1, nosing: -20 }, rise: 3_040 },
  { name: 'stored fractional count', over: { risers: 12.5 }, rise: 3_040 },
  { name: 'one riser (no body)', over: { risers: 1 }, rise: 3_040 },
  { name: 'no width (no body)', over: { width: 0 }, rise: 3_040 },
];

describe("builder 'basic' connections: the default types are the rev 2 stair", () => {
  it('rev stays 2 and the type lists are the documented ones', () => {
    expect(basicStairBuilder.rev).toBe(2);
    expect(BASIC_BOTTOM_TYPES).toEqual(['floor', 'recess']);
    expect(BASIC_TOP_TYPES).toEqual(['edge', 'slab', 'taper']);
    expect(BASIC_CONNECTION_LABELS).toEqual({
      floor: 'On floor',
      recess: 'Set down',
      edge: 'To edge',
      slab: 'Into slab',
      taper: 'Taper to slab',
    });
    expect(BASIC_PARAMS).toMatchObject({
      bottomType: 'floor',
      bottomDrop: 50,
      topType: 'edge',
      topLength: 400,
      topThickness: 200,
      topDrop: 0,
    });
    expect(BASIC_KEYS.slice(-6)).toEqual(['bottomType', 'bottomDrop', 'topType', 'topLength', 'topThickness', 'topDrop']);
  });

  it('profile and body equal the frozen rev 2 copy, bit for bit', () => {
    let bodies = 0;
    for (const v of LEGACY_FLIGHTS) {
      for (const c of COMBOS) {
        const label = `${v.name} | ${nameOf(c)}`;
        const params = fullBasic({ ...v.over, ...c });
        const site = siteOf(v.rise);
        // toEqual on doubles: bit for bit, +0 and -0 apart.
        expect(withoutEnds(basicStairProfile(params, site)), label).toEqual(legacyBasicProfile(params, site));
        const now = basicStairBuilder.resolve(params, site).body();
        expect(now, label).toEqual(legacyBasicBody(params, site));
        bodies += now.length;
      }
    }
    // 17 flights with a body: 12 part meshes per 8 combinations, 4 for the one whose stored sizes leave only concrete.
    expect(bodies).toBe(16 * 12 + 4);
    // What the connections report for a plain flight: nothing set down, the concrete cut at the arrival edge.
    const p = profileOf();
    expect(p.ends).toEqual({ zb: 0, drop: 0, xr: 4_000, top: null });
    expect(p).toMatchObject({ bottomClamped: false, topClamped: false, topSkipped: false });
    expect(Object.is(p.ends.zb, 0)).toBe(true); // +0, as the floor always was
  });

  it('connection numbers do nothing while their type is not picked', () => {
    const numbers: Over[] = [
      { bottomDrop: 77, topLength: 999, topThickness: 5, topDrop: 60 },
      { bottomDrop: 0, topLength: 1, topThickness: 2_000, topDrop: 0 },
      { bottomDrop: 5_000, topLength: 30_000, topThickness: 1, topDrop: 5_000 }, // far over every limit
      { bottomDrop: -20, topLength: -5, topThickness: -1, topDrop: -3 }, // stored values the gate refuses
    ];
    for (const v of LEGACY_FLIGHTS) {
      for (const c of COMBOS) {
        const site = siteOf(v.rise);
        const base = fullBasic({ ...v.over, ...c });
        for (const n of numbers) {
          const label = `${v.name} | ${nameOf(c)} | ${JSON.stringify(n)}`;
          const params = fullBasic({ ...v.over, ...c, ...n });
          expect(basicStairProfile(params, site), label).toEqual(basicStairProfile(base, site));
          expect(basicStairBuilder.resolve(params, site).body(), label).toEqual(basicStairBuilder.resolve(base, site).body());
          expect(rulesOf({ ...v.over, ...c, ...n }, site), label).toEqual(rulesOf({ ...v.over, ...c }, site));
        }
      }
    }
  });

  it('with the concrete off the types do nothing: the plates are where they were', () => {
    for (const c of COMBOS.filter((x) => !x.concreteOn)) {
      for (const bottomType of BASIC_BOTTOM_TYPES) {
        for (const topType of BASIC_TOP_TYPES) {
          const label = `${nameOf(c)} | ${bottomType} | ${topType}`;
          const over: Over = { ...c, bottomType, topType, bottomDrop: 900, topDrop: 900 };
          expect(withoutEnds(profileOf(over)), label).toEqual(withoutEnds(profileOf(c)));
          expect(profileOf(over).ends, label).toEqual({ zb: 0, drop: 0, xr: 4_000, top: null });
          expect(bodyOf(over), label).toEqual(bodyOf(c));
          expect(rulesOf(over), label).toEqual([]);
        }
      }
    }
  });
});

describe("builder 'basic' connections: every body is a closed mesh", () => {
  /** Flights of 17, 3 and 2 risers: with a soffit, without one, and one step under a full storey. */
  const FLIGHTS: { name: string; over: Over; rise: number | null }[] = [
    { name: '17 risers', over: {}, rise: 3_040 },
    { name: '3 risers', over: { risers: 3 }, rise: null },
    { name: '2 risers, solid block', over: { risers: 2 }, rise: null },
    { name: '2 risers under a full storey', over: { risers: 2 }, rise: 3_040 },
    { name: '5 risers, wide and shallow', over: { width: 1_500, going: 350, risers: 5 }, rise: 800 },
    { name: 'soffit foot on a column line', over: { waist: WAIST_ON_COLUMN }, rise: 3_040 },
  ];

  it('over both types at each end, plates on and off, and every size at, under and over its limit', () => {
    const seen = { kink: 0, low: 0, straight: 0, noP1: 0, topRiser: 0, skipped: 0, block: 0, footMerged: 0, bottomClamped: 0, topClamped: 0 };
    let bodies = 0;
    for (const f of FLIGHTS) {
      const site = siteOf(f.rise);
      for (const c of PLATES) {
        const plain = fullBasic({ ...f.over, ...c });
        const lim = basicStairEndLimits(plain, site)!;
        const going = plain.going;
        // Set-down: none picked, then 0, mid, at the limit, over it.
        const bottoms: Over[] = [
          { bottomType: 'floor' },
          ...[0, lim.bottomDrop / 2, lim.bottomDrop, lim.bottomDrop + 100].map((bottomDrop): Over => ({ bottomType: 'recess', bottomDrop })),
        ];
        // Slab piece. Its thickness limits follow the length and the drop, so they are read per case below.
        const slab = (over: Over): Over => ({ topType: 'slab', ...over });
        const at = (over: Over) => {
          const p = basicStairProfile(fullBasic({ ...f.over, ...c, ...slab(over) }), site)!;
          const zt = p.ends.top ? p.ends.top.zt : p.rise;
          return { tMin: basicStairEndLimits(fullBasic({ ...f.over, ...c, ...slab(over) }), site)!.topThicknessMin, toRiser: zt - soffit(p, going, p.run + p.a) };
        };
        const tops: Over[] = [
          { topType: 'edge' },
          slab({}), // the defaults: 400 long, 200 thick, no drop
          slab({ topThickness: 1 }), // under the smallest: drawn at it, the soffit runs straight to the end face
          slab({ topThickness: at({}).tMin }), // exactly the smallest
          slab({ topThickness: at({}).tMin + 0.001 }), // a kink 1 micron short of the end face
          slab({ topThickness: at({}).tMin + 60 }),
          slab({ topThickness: at({}).toRiser }), // the flat starts exactly on the riser line
          slab({ topThickness: at({}).toRiser + 0.001 }), // a step down of 1 micron
          slab({ topThickness: at({}).toRiser + 300 }), // thick: a step down at the riser line
          slab({ topDrop: lim.topDrop / 2 }),
          slab({ topDrop: lim.topDrop }), // dropped onto the top tread
          slab({ topDrop: lim.topDrop, topThickness: at({ topDrop: lim.topDrop }).toRiser + 80 }),
          slab({ topDrop: lim.topDrop + 250 }), // over: drawn at the limit
          slab({ topLength: 1 }), // under the smallest length
          slab({ topLength: 3_000, topThickness: 300 }),
        ];
        for (const bottom of bottoms) {
          for (const top of tops) {
            const params = fullBasic({ ...f.over, ...c, ...bottom, ...top });
            const label = `${f.name} | ${nameOf(c)} | ${JSON.stringify({ ...bottom, ...top })}`;
            // The first flight also goes through the placed (Float32, turned) check.
            bodies += expectClosed(params, site, label, f === FLIGHTS[0]) > 0 ? 1 : 0;

            const p = basicStairProfile(params, site)!;
            const edge = basicStairProfile({ ...params, topType: 'edge' }, site)!;
            const piece = pieceOf(p, going);
            if (piece) {
              // The slab piece adds its own vertices to the ring of the same flight without it, and nothing else.
              const added = (piece.low || piece.kink ? 1 : 0) + 2 + (piece.p1 ? 1 : 0);
              expect(p.concrete!.ring.length, label).toBe(edge.concrete!.ring.length + added);
              if (piece.kink) seen.kink++;
              else if (piece.low) seen.low++;
              else seen.straight++;
              if (!piece.p1) seen.noP1++;
              if (p.risers.length > edge.risers.length) seen.topRiser++;
            } else {
              expect(withoutEnds(p), label).toEqual(withoutEnds(edge));
            }
            if (p.topSkipped) seen.skipped++;
            if (p.xf === null) seen.block++;
            if (p.xf !== null && Math.abs(p.xf - p.a) < EPS) seen.footMerged++;
            if (p.bottomClamped) seen.bottomClamped++;
            if (p.topClamped) seen.topClamped++;
          }
        }
      }
    }
    expect(bodies).toBe(FLIGHTS.length * PLATES.length * 5 * 15);
    // Every branch of the shape was drawn.
    for (const [branch, count] of Object.entries(seen)) expect(count, branch).toBeGreaterThan(0);
  }, 120_000);

  it('stays closed over a sweep of sizes and types', () => {
    // A fixed pseudo-random walk through the valid ranges, both types at each end and every on/off combination.
    let seed = 20_261_117;
    const rnd = (lo: number, hi: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return lo + (seed / 2_147_483_648) * (hi - lo);
    };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd(0, list.length))];
    const seen = { recess: 0, kink: 0, low: 0, straight: 0, skipped: 0 };
    let meshes = 0;
    for (let k = 0; k < 1_200; k++) {
      const going = rnd(180, 360);
      const params = fullBasic({
        ...COMBOS[k % 8],
        width: rnd(600, 1_600),
        going,
        risers: 2 + Math.floor(rnd(0, 24)),
        treadThickness: rnd(5, 200),
        riserThickness: rnd(5, going * 0.9),
        waist: rnd(20, 500),
        nosing: rnd(0, 60),
        bottomType: pick(BASIC_BOTTOM_TYPES),
        bottomDrop: rnd(0, 900),
        topType: pick(BASIC_TOP_TYPES),
        topLength: rnd(1, 3_000),
        topThickness: rnd(1, 900),
        topDrop: rnd(0, 400),
      });
      expect(basicStairBuilder.valid(params)).toBe(true);
      const site = siteOf(k % 5 === 0 ? null : rnd(300, 4_500));
      meshes += expectClosed(params, site, JSON.stringify({ params, site }), false);
      const p = basicStairProfile(params, site)!;
      const piece = pieceOf(p, going);
      if (p.ends.drop > 0) seen.recess++;
      if (piece?.kink) seen.kink++;
      if (piece?.low) seen.low++;
      if (piece && !piece.kink && !piece.low) seen.straight++;
      if (p.topSkipped) seen.skipped++;
    }
    expect(meshes).toBe(1_200 * 1.5); // 12 part meshes per 8 combinations, whatever the types
    for (const [branch, count] of Object.entries(seen)) expect(count, branch).toBeGreaterThan(0);
  }, 120_000);

  it('a stored size the gate refuses still draws a closed body', () => {
    const stored: Over[] = [
      { bottomDrop: -40 },
      { topLength: 0 },
      { topLength: -300 },
      { topThickness: 0 },
      { topThickness: -50 },
      { topDrop: -25 },
      { bottomDrop: -1, topLength: -1, topThickness: -1, topDrop: -1, waist: -1 },
      { risers: 12.5 }, // a fractional count a file or script wrote: one step more than its outline
      { risers: 12.5, bottomDrop: 5_000, topDrop: 5_000, topThickness: 1 },
    ];
    for (const over of stored) {
      const params = fullBasic({ bottomType: 'recess', topType: 'slab', ...over });
      expect(basicStairBuilder.valid(params), JSON.stringify(over)).toBe(false);
      expect(expectClosed(params, SITE, JSON.stringify(over))).toBe(3);
      expect(resolveStairIn(SITE, record(params)).source).toBe('seed');
    }
    // Drawn at the nearest size that has a body.
    expect(profileOf({ bottomType: 'recess', bottomDrop: -40 }).ends).toMatchObject({ zb: 0, drop: 0 });
    expect(profileOf({ topType: 'slab', topLength: -300 }).ends.top).toMatchObject({ length: 70, xE: 4_070 });
    expect(profileOf({ topType: 'slab', topDrop: -25 }).ends.top).toMatchObject({ drop: 0, zt: 3_040 });
  });
});

describe("builder 'basic' connections: bottom 'recess' (set down)", () => {
  const [g, a, b, w] = [250, 20, 40, 150];
  const rh = 3_040 / 17;
  const d = (w * Math.hypot(g, rh)) / g;
  const S = (x: number): number => (rh / g) * (x - a) - b - d;

  it('the foot is set down by the drop; plates and the finished profile stay on the floor', () => {
    const plain = profileOf();
    const p = profileOf({ bottomType: 'recess', bottomDrop: 50 });
    const xf = a + ((b + d - 50) * g) / rh;
    expect(p.ends).toEqual({ zb: -50, drop: 50, xr: 4_000, top: null });
    expect(p.xf).toBeCloseTo(xf, 9);
    expect(xf).toBeLessThan(plain.xf!); // the soffit reaches the lower foot earlier
    const ring = p.concrete!.ring;
    // Front face at x = a, now from the set-down level up to the first concrete top.
    expect(ring[0]).toEqual([20, -50]);
    expect(ring[ring.length - 1]).toEqual([20, rh - 40]);
    expect(Math.min(...ring.map((q) => q[1]))).toBe(-50);
    // The foot vertex: where the soffit line meets the set-down level (between the column lines 20 and 270).
    expect(ring[1][0]).toBeCloseTo(xf, 9);
    expect(ring[1][1]).toBe(-50);
    expect(S(ring[1][0])).toBeCloseTo(-50, 9);
    // Then the soffit, one vertex per column line: the same line as without the set-down.
    for (let j = 1; j <= 16; j++) {
      const x = j < 16 ? j * g + a : 4_000;
      expect(ring[1 + j][0], `column ${j}`).toBe(x);
      expect(ring[1 + j][1], `column ${j}`).toBeCloseTo(S(x), 9);
    }
    expect(ring).toHaveLength(50);
    // From the top of the soffit on, the ring is the plain one (the steps).
    expect(ring.slice(18)).toEqual(plain.concrete!.ring.slice(18));
    // Riser 0 still stands on the finished floor, and no plate moved.
    expect(p.risers[0]).toEqual([[0, 0], [20, 0], [20, rh - 40], [0, rh - 40]]);
    expect(p.risers).toEqual(plain.risers);
    expect(p.treads).toEqual(plain.treads);
    expect(p).toMatchObject({ rise: 3_040, rh, run: 4_000, a, b, n: 0, d: plain.d, bottomClamped: false });
    // The body goes below the home level by the drop, and nowhere else.
    const zs = bodyOf({ bottomType: 'recess', bottomDrop: 50 }).map((m) => Math.min(...m.positions.filter((_, i) => i % 3 === 2)));
    expect(zs).toEqual([-50, rh - 40, 0]); // concrete, tread, riser
  });

  it('drop 0 is the plain foot; at b + d the foot vertex merges with the front face; over it is clamped', () => {
    const plain = profileOf();
    const zero = profileOf({ bottomType: 'recess', bottomDrop: 0 });
    expect(zero.ends).toEqual({ zb: 0, drop: 0, xr: 4_000, top: null });
    expect(withoutEnds(zero)).toEqual(withoutEnds(plain));

    const lim = basicStairEndLimits(fullBasic(), SITE)!;
    expect(lim.bottomDrop).toBe(b + plain.d);
    expect(lim.bottomDrop).toBeCloseTo(224.42, 1);
    const full = profileOf({ bottomType: 'recess', bottomDrop: lim.bottomDrop });
    expect(full.bottomClamped).toBe(false);
    expect(full.ends.drop).toBe(lim.bottomDrop);
    expect(full.xf).toBeCloseTo(a, 9); // the soffit starts at the front face
    const ring = full.concrete!.ring;
    expect(ring).toHaveLength(49); // no separate foot vertex
    expect(ring[0]).toEqual([20, -lim.bottomDrop]);
    expect(ring[1][0]).toBe(270);
    expect(ring[1][1]).toBeCloseTo(S(270), 9);
    // The underside is one straight line from the front face to the arrival edge.
    for (let j = 1; j <= 16; j++) {
      const slope = (ring[j][1] - ring[j - 1][1]) / (ring[j][0] - ring[j - 1][0]);
      expect(slope, `segment ${j}`).toBeCloseTo(rh / g, 9);
    }

    const over = profileOf({ bottomType: 'recess', bottomDrop: lim.bottomDrop + 300 });
    expect(over.bottomClamped).toBe(true);
    expect({ ...over, bottomClamped: false }).toEqual(full);
  });

  it('a flight too short for a soffit is a solid block on the set-down level', () => {
    // Two risers of 175: the soffit line stays under the block.
    const p = profileOf({ risers: 2, bottomType: 'recess', bottomDrop: 50 }, siteOf(null));
    expect(p.xf).toBeNull();
    expect(p.ends).toEqual({ zb: -50, drop: 50, xr: 250, top: null });
    expect(p.concrete!.ring).toEqual([[20, -50], [250, -50], [250, 175 - 40], [20, 175 - 40]]);
    // Set down far enough, the same steps get a soffit.
    const deep = profileOf({ risers: 2, bottomType: 'recess', bottomDrop: 150 }, siteOf(null));
    expect(deep.xf).not.toBeNull();
    expect(deep.xf!).toBeLessThan(250);
    expect(deep.concrete!.ring[0]).toEqual([20, -150]);
    expect(deep.concrete!.ring).toHaveLength(5);
  });
});

describe("builder 'basic' connections: top 'slab' (into slab)", () => {
  const [g, a, b, w] = [250, 20, 40, 150];
  const rh = 3_040 / 17;
  const d = (w * Math.hypot(g, rh)) / g;
  const S = (x: number): number => (rh / g) * (x - a) - b - d;
  const T15 = 16 * rh - b;

  it('the defaults on the default flight: the numbers of the design note', () => {
    const plain = profileOf();
    const p = profileOf({ topType: 'slab' });
    const xs = a + ((2_840 + b + d) * g) / rh;
    expect(S(4_020)).toBeCloseTo(2_636.8, 1);
    expect(xs).toBeCloseTo(4_304, 0);
    expect(p.ends.zb).toBe(0);
    expect(p.ends.xr).toBe(4_020);
    expect(p.ends.top).toEqual({ xE: 4_400, zt: 3_040, F: 2_840, xs: p.ends.top!.xs, length: 400, thickness: 200, drop: 0 });
    expect(p.ends.top!.xs).toBeCloseTo(xs, 9);
    expect(p).toMatchObject({ rise: 3_040, rh, run: 4_000, xf: plain.xf, topClamped: false, topSkipped: false });

    const ring = p.concrete!.ring;
    expect(ring).toHaveLength(54);
    // The underside as far as the last column line is the plain one; that line is now the top riser's concrete face.
    expect(ring.slice(0, 17)).toEqual(plain.concrete!.ring.slice(0, 17));
    expect(ring[17][0]).toBe(4_020);
    expect(ring[17][1]).toBeCloseTo(S(4_020), 9); // P0
    // K: where the soffit line reaches the slab soffit. On the soffit line, at the slab soffit level.
    expect(ring[18][0]).toBeCloseTo(xs, 9);
    expect(ring[18][1]).toBe(2_840);
    expect(S(ring[18][0])).toBeCloseTo(2_840, 9);
    expect((ring[18][1] - ring[17][1]) / (ring[18][0] - ring[17][0])).toBeCloseTo(rh / g, 9); // the waist keeps its pitch
    expect(ring[19]).toEqual([4_400, 2_840]); // E0
    expect(ring[20]).toEqual([4_400, 3_040]); // E1
    expect(ring[21]).toEqual([4_020, 3_040]); // P1
    expect(ring[22]).toEqual([4_020, T15]); // back of the top concrete step
    expect(ring[23]).toEqual([3_770, T15]);
    // The steps below are the plain ones.
    expect(ring.slice(23)).toEqual(plain.concrete!.ring.slice(19));
    expect(Math.max(...ring.map((q) => q[0]))).toBe(4_400);
    expect(Math.max(...ring.map((q) => q[1]))).toBe(3_040);

    // The top tread runs back to the concrete face; the others did not move.
    expect(p.treads).toHaveLength(16);
    expect(p.treads.slice(0, 15)).toEqual(plain.treads.slice(0, 15));
    expect(p.treads[15]).toEqual([[3_750, T15], [4_020, T15], [4_020, 16 * rh], [3_750, 16 * rh]]);
    // One more riser plate: on the top tread, in front of the concrete face, up to the top of the piece.
    expect(p.risers).toHaveLength(17);
    expect(p.risers.slice(0, 16)).toEqual(plain.risers);
    expect(p.risers[16]).toEqual([[4_000, 16 * rh], [4_020, 16 * rh], [4_020, 3_040], [4_000, 3_040]]);
    // The three parts fill the top riser between them: tread top = plate foot, plate back = concrete face.
    expect(p.risers[16][0][1]).toBe(p.treads[15][2][1]);
    expect(p.risers[16][1][0]).toBe(ring[21][0]);
    expect(p.risers[16][2]).toEqual(ring[21]);
  });

  it('thin: under the smallest thickness the soffit runs straight to the end face', () => {
    const lim = basicStairEndLimits(fullBasic(), SITE)!;
    expect(lim.topThicknessMin).toBeCloseTo(3_040 - S(4_400), 9);
    expect(Math.abs(lim.topThicknessMin - 131.5)).toBeLessThan(0.5);
    for (const topThickness of [1, 100, lim.topThicknessMin]) {
      const p = profileOf({ topType: 'slab', topThickness });
      expect(p.ends.top!.thickness).toBe(lim.topThicknessMin);
      expect(p.ends.top!.F).toBeCloseTo(S(4_400), 9);
      expect(p.ends.top!.xs).toBeCloseTo(4_400, 6);
      const ring = p.concrete!.ring;
      expect(ring).toHaveLength(53); // no kink
      expect(ring[18][0]).toBe(4_400); // E0, straight after P0
      expect((ring[18][1] - ring[17][1]) / (ring[18][0] - ring[17][0])).toBeCloseTo(rh / g, 9);
      expect(ring[19]).toEqual([4_400, 3_040]);
      expect(rulesOf({ topType: 'slab', topThickness })).toEqual([]); // the natural minimum, not a clamp to report
    }
  });

  it('thick: the piece steps down at the riser line and the waist is not thinned', () => {
    const p = profileOf({ topType: 'slab', topThickness: 500 });
    expect(p.ends.top).toMatchObject({ F: 2_540, thickness: 500 });
    expect(p.ends.top!.xs).toBeLessThan(4_020);
    const ring = p.concrete!.ring;
    expect(ring).toHaveLength(54);
    expect(ring[17][1]).toBeCloseTo(S(4_020), 9); // the soffit still reaches the riser line
    expect(ring[18]).toEqual([4_020, 2_540]); // low
    expect(ring[19]).toEqual([4_400, 2_540]);
    expect(ring[20]).toEqual([4_400, 3_040]);
    expect(ring[21]).toEqual([4_020, 3_040]);
  });

  it('length: stored under riser plate + 50 is drawn at it; the thickness limit follows the length', () => {
    const short = profileOf({ topType: 'slab', topLength: 10 });
    expect(short.ends.top).toMatchObject({ length: 70, xE: 4_070 });
    expect(profileOf({ topType: 'slab', topLength: 10, riserOn: false }).ends.top).toMatchObject({ length: 50, xE: 4_050 });
    expect(basicStairEndLimits(fullBasic(), SITE)!.topLengthMin).toBe(70);
    expect(basicStairEndLimits(fullBasic({ riserOn: false }), SITE)!.topLengthMin).toBe(50);
    // A short piece ends before the soffit has climbed far: it must be thicker.
    expect(basicStairEndLimits(fullBasic({ topLength: 100 }), SITE)!.topThicknessMin).toBeCloseTo(3_040 - S(4_100), 9);
    expect(short.ends.top!.thickness).toBeCloseTo(3_040 - S(4_070), 9);
    // A long piece: the soffit line passes the top of the slab, 1 mm is left as the limit.
    expect(S(5_500)).toBeGreaterThan(3_040);
    expect(basicStairEndLimits(fullBasic({ topLength: 1_500 }), SITE)!.topThicknessMin).toBe(1);
    const long = profileOf({ topType: 'slab', topLength: 1_500, topThickness: 120 });
    expect(long.ends.top).toMatchObject({ xE: 5_500, F: 2_920, thickness: 120 });
    expect(long.concrete!.ring[19]).toEqual([5_500, 2_920]);
  });

  it('drop: the top of the piece comes down by it, at most one riser, onto the top tread', () => {
    const lim = basicStairEndLimits(fullBasic(), SITE)!;
    expect(lim.topDrop).toBe(3_040 - 16 * rh);
    expect(lim.topDrop).toBeCloseTo(rh, 9);

    const mid = profileOf({ topType: 'slab', topDrop: 60 });
    expect(mid.ends.top).toMatchObject({ zt: 2_980, F: 2_780, drop: 60 });
    expect(mid.risers[16]).toEqual([[4_000, 16 * rh], [4_020, 16 * rh], [4_020, 2_980], [4_000, 2_980]]);
    expect(mid.concrete!.ring[20]).toEqual([4_400, 2_980]);
    expect(mid.concrete!.ring[21]).toEqual([4_020, 2_980]);

    // At the limit the piece is level with the top tread: no room for a riser plate.
    const full = profileOf({ topType: 'slab', topDrop: lim.topDrop });
    expect(full.topClamped).toBe(false);
    expect(full.ends.top!.zt).toBeCloseTo(16 * rh, 9);
    expect(full.risers).toHaveLength(16);
    expect(full.treads[15][1][0]).toBe(4_020);
    const ring = full.concrete!.ring;
    expect(ring).toHaveLength(54);
    expect(ring[21][0]).toBe(4_020); // P1: the concrete face still rises past the tread plate
    expect(ring[21][1]).toBeCloseTo(16 * rh, 9);
    expect(ring[22]).toEqual([4_020, T15]);

    const over = profileOf({ topType: 'slab', topDrop: lim.topDrop + 400 });
    expect(over.topClamped).toBe(true);
    expect({ ...over, topClamped: false }).toEqual(full);

    // Treads off, drop at the limit: the top of the piece IS the top concrete step, with no vertex between them.
    const bare = profileOf({ topType: 'slab', topDrop: lim.topDrop, treadOn: false });
    const bareEdge = profileOf({ treadOn: false });
    expect(bare.b).toBe(0);
    expect(pieceOf(bare, g)).toMatchObject({ p1: false });
    const br = bare.concrete!.ring;
    expect(br).toHaveLength(bareEdge.concrete!.ring.length + 3);
    const e1 = br.findIndex((q) => q[0] === 4_400 && Math.abs(q[1] - 16 * rh) < 1e-9);
    expect(e1).toBeGreaterThan(0);
    expect(br[e1 + 1]).toEqual([4_020, 16 * rh]); // back of the top step, straight after E1
    expect(br.filter((q) => q[0] === 4_020 && q[1] > 16 * rh - 1)).toHaveLength(1);
  });

  it('riser plates off: the concrete face is on the arrival edge', () => {
    const p = profileOf({ topType: 'slab', riserOn: false });
    expect(p.a).toBe(0);
    expect(p.ends.xr).toBe(4_000);
    expect(p.risers).toEqual([]);
    expect(p.treads[15][1][0]).toBe(4_000);
    expect(p.concrete!.ring.some((q) => q[0] === 4_000 && q[1] === 3_040)).toBe(true);
  });

  it('a flight with no soffit at the arrival edge is drawn as edge and reported', () => {
    const site = siteOf(null);
    const edge = profileOf({ risers: 2 }, site);
    const p = profileOf({ risers: 2, topType: 'slab' }, site);
    expect(edge.xf).toBeNull();
    expect(p.topSkipped).toBe(true);
    expect({ ...p, topSkipped: false }).toEqual(edge);
    expect(p.concrete!.ring).toEqual([[20, 0], [250, 0], [250, 175 - 40], [20, 175 - 40]]);
    expect(bodyOf({ risers: 2, topType: 'slab' }, site)).toEqual(bodyOf({ risers: 2 }, site));
    expect(rulesOf({ risers: 2, topType: 'slab' }, site)).toEqual(['basic.topSkipped']);
    // Set down far enough the same steps have a soffit, and the slab piece is built.
    const deep = profileOf({ risers: 2, topType: 'slab', bottomType: 'recess', bottomDrop: 150 }, site);
    expect(deep.topSkipped).toBe(false);
    expect(deep.ends.top).not.toBeNull();
    expect(rulesOf({ risers: 2, topType: 'slab', bottomType: 'recess', bottomDrop: 150 }, site)).toEqual([]);
  });

  it('both ends together: each changes its own end only', () => {
    const both = profileOf({ bottomType: 'recess', bottomDrop: 80, topType: 'slab' });
    const foot = profileOf({ bottomType: 'recess', bottomDrop: 80 });
    const top = profileOf({ topType: 'slab' });
    expect(both.ends).toEqual({ zb: -80, drop: 80, xr: 4_020, top: top.ends.top });
    expect(both.xf).toBe(foot.xf);
    expect(both.treads).toEqual(top.treads);
    expect(both.risers).toEqual(top.risers);
    const ring = both.concrete!.ring;
    expect(ring).toHaveLength(54);
    expect(ring.slice(0, 17)).toEqual(foot.concrete!.ring.slice(0, 17));
    expect(ring.slice(17)).toEqual(top.concrete!.ring.slice(17));
  });
});

describe("builder 'basic' connections: limits, gate and reports", () => {
  it('basicStairEndLimits: from the stored numbers, whatever the picked types (a taper takes any thickness)', () => {
    const plain = basicStairEndLimits(fullBasic(), SITE)!;
    expect(Object.keys(plain)).toEqual(['bottomDrop', 'topDrop', 'topLengthMin', 'topThicknessMin']);
    for (const bottomType of BASIC_BOTTOM_TYPES) {
      for (const topType of BASIC_TOP_TYPES) {
        // A taper's length follows its thickness, so every thickness from 1 mm is drawn as stored.
        const want = topType === 'taper' ? { ...plain, topThicknessMin: 1 } : plain;
        expect(basicStairEndLimits(fullBasic({ bottomType, topType }), SITE)).toEqual(want);
        expect(basicStairEndLimits(fullBasic({ bottomType, topType, concreteOn: false }), SITE)).toEqual(plain);
      }
    }
    // The set-down does not move the top; the slab drop lowers the piece and with it the smallest thickness.
    expect(basicStairEndLimits(fullBasic({ bottomDrop: 200 }), SITE)).toEqual(plain);
    expect(basicStairEndLimits(fullBasic({ topDrop: 60 }), SITE)!.topThicknessMin).toBeCloseTo(plain.topThicknessMin - 60, 9);
    // Plates off give their space to the concrete: the limits follow.
    const bare = basicStairEndLimits(fullBasic({ treadOn: false, riserOn: false }), SITE)!;
    expect(bare.bottomDrop).toBeCloseTo(plain.bottomDrop - 40, 9);
    expect(bare.topLengthMin).toBe(50);
    // No storey above: risers of 175.
    expect(basicStairEndLimits(fullBasic(), siteOf(null))!.topDrop).toBe(17 * 175 - 16 * 175);
    // A degenerate flight has no body and no limits.
    for (const over of [{ risers: 1 }, { width: 0 }, { going: 0 }]) expect(basicStairEndLimits(fullBasic(over), SITE)).toBeNull();
    expect(basicStairEndLimits(fullBasic(), siteOf(0))).toBeNull();
    // A size at its limit is drawn as stored, with nothing to report.
    const at = fullBasic({ bottomType: 'recess', topType: 'slab', bottomDrop: plain.bottomDrop, topDrop: plain.topDrop });
    expect(basicStairProfile(at, SITE)).toMatchObject({ bottomClamped: false, topClamped: false });
    expect(basicStairProfile(at, SITE)!.ends).toMatchObject({ drop: plain.bottomDrop, top: { drop: plain.topDrop } });
  });

  it('parse: absent = default, a type this build does not know = null', () => {
    const b = basicStairBuilder;
    // A stair stored before the connections: its ten values, the six new ones at their defaults.
    const old = { width: 1_000, going: 260, risers: 15, treadOn: true, riserOn: false, concreteOn: true, treadThickness: 30, riserThickness: 20, waist: 180, nosing: 10 };
    expect(b.parse(old)).toEqual(fullBasic(old));
    expect(Object.keys(b.parse(old)!)).toEqual(BASIC_KEYS);
    expect(b.parse({})).toEqual(BASIC_PARAMS);
    expect(b.parse({ bottomType: 'recess', bottomDrop: 80 })).toEqual(fullBasic({ bottomType: 'recess', bottomDrop: 80 }));
    expect(b.parse({ topType: 'slab', topLength: 600, topThickness: 250, topDrop: 20 })).toEqual(
      fullBasic({ topType: 'slab', topLength: 600, topThickness: 250, topDrop: 20 }),
    );
    for (const k of ['bottomType', 'topType']) {
      for (const bad of [5, true, null, 'toe', 'Recess', '', ['floor'], { type: 'floor' }]) {
        expect(b.parse({ [k]: bad }), `${k} = ${JSON.stringify(bad)}`).toBeNull();
      }
    }
    // The lists are per end: a top type is no bottom type.
    expect(b.parse({ bottomType: 'slab' })).toBeNull();
    expect(b.parse({ topType: 'recess' })).toBeNull();
    for (const k of ['bottomDrop', 'topLength', 'topThickness', 'topDrop']) {
      expect(b.parse({ [k]: '50' }), k).toBeNull();
      expect(b.parse({ [k]: NaN }), k).toBeNull();
      expect(b.parse({ [k]: -5 }), k).toEqual(fullBasic({ [k]: -5 })); // no range check on read
    }
  });

  it('a seed with an unknown type is never rewritten', () => {
    const seed = { builder: 'basic', params: { ...fullBasic(), topType: 'bearing-nib', topGap: 20 } };
    const before = structuredClone(seed);
    expect(readStairSeed(seed).status).toBe('unreadable-params');
    for (const patch of [{ width: 1_200 }, { bottomType: 'recess' }, { bottomDrop: 80 }, {}]) {
      expect(patchStairSeed(seed, patch), JSON.stringify(patch)).toBeNull();
    }
    expect(seed).toEqual(before);
    // On a placed stair: the edit is a no-op and the stair draws as a placeholder that keeps its seed.
    const m = emptyModel();
    const id = createStair(m, { position: [0, 0] });
    m.stairs![id] = { ...m.stairs![id], params: structuredClone(seed.params) };
    expect(setStairParams(m, id, { width: 1_200 })).toBe(false);
    expect(m.stairs![id].params).toEqual(before.params);
    expect(resolveStair(m, m.stairs![id]).source).toBe('placeholder');
    // A readable seed refuses an unknown type as an edit, and takes the known ones.
    const good = { builder: 'basic', params: { ...fullBasic() } };
    expect(patchStairSeed(good, { topType: 'bearing-nib' })).toBeNull();
    expect(patchStairSeed(good, { bottomType: 7 })).toBeNull();
    expect(patchStairSeed(good, { bottomType: 'recess', topType: 'slab' })!.params).toEqual(fullBasic({ bottomType: 'recess', topType: 'slab' }));
    // A stair stored before the connections gains the six keys, after its own, on its first edit.
    const old: Record<string, unknown> = { ...fullBasic() };
    for (const k of BASIC_KEYS.slice(-6)) delete old[k];
    expect(Object.keys(old)).toHaveLength(11);
    const edited = patchStairSeed({ builder: 'basic', params: old }, { topType: 'slab' })!;
    expect(edited.params).toEqual(fullBasic({ topType: 'slab' }));
    expect(Object.keys(edited.params)).toEqual(BASIC_KEYS);
  });

  it('valid: site-free ranges, checked also while the type is not picked', () => {
    const ok = (over: Record<string, unknown>): boolean => basicStairBuilder.valid(fullBasic(over) as BasicStairParams);
    expect(ok({})).toBe(true);
    for (const bottomType of BASIC_BOTTOM_TYPES) for (const topType of BASIC_TOP_TYPES) expect(ok({ bottomType, topType })).toBe(true);
    expect(ok({ bottomType: 'slab' })).toBe(false);
    expect(ok({ topType: 'floor' })).toBe(false);
    expect(ok({ bottomType: undefined })).toBe(false);
    expect(ok({ topType: 3 })).toBe(false);
    for (const types of [{}, { bottomType: 'recess', topType: 'slab' }]) {
      expect(ok({ ...types, bottomDrop: 0 })).toBe(true);
      expect(ok({ ...types, bottomDrop: -1 })).toBe(false);
      expect(ok({ ...types, topLength: 1 })).toBe(true);
      expect(ok({ ...types, topLength: 0 })).toBe(false);
      expect(ok({ ...types, topThickness: 1 })).toBe(true);
      expect(ok({ ...types, topThickness: 0 })).toBe(false);
      expect(ok({ ...types, topDrop: 0 })).toBe(true);
      expect(ok({ ...types, topDrop: -1 })).toBe(false);
      // The limits follow the flight and its site: the gate lets them through, the body clamps.
      expect(ok({ ...types, bottomDrop: 5_000, topDrop: 5_000, topLength: 1, topThickness: 1 })).toBe(true);
    }
  });

  it('each report only while its type acts', () => {
    const over = { bottomDrop: 5_000, topDrop: 5_000 };
    expect(rulesOf(over)).toEqual([]);
    expect(rulesOf({ ...over, bottomType: 'recess' })).toEqual(['basic.bottomClamped']);
    expect(rulesOf({ ...over, topType: 'slab' })).toEqual(['basic.topClamped']);
    expect(rulesOf({ ...over, bottomType: 'recess', topType: 'slab' })).toEqual(['basic.bottomClamped', 'basic.topClamped']);
    expect(rulesOf({ ...over, bottomType: 'recess', topType: 'slab', treadThickness: 200 })).toEqual([
      'basic.treadClamped',
      'basic.bottomClamped',
      'basic.topClamped',
    ]);
    // Concrete off: the connections do not act, so they report nothing.
    expect(rulesOf({ ...over, bottomType: 'recess', topType: 'slab', concreteOn: false })).toEqual([]);
    // A slab piece that is not built reports that, and not its drop.
    expect(rulesOf({ ...over, risers: 2, topType: 'slab' }, siteOf(null))).toEqual(['basic.topSkipped']);
    expect(rulesOf({ risers: 2, topType: 'slab', concreteOn: false }, siteOf(null))).toEqual([]);
    // Within the limits, and for a degenerate flight: nothing.
    expect(rulesOf({ bottomType: 'recess', topType: 'slab' })).toEqual([]);
    expect(rulesOf({ ...over, bottomType: 'recess', topType: 'slab', risers: 1 })).toEqual([]);
    // No report leaves the `diagnostics` key off, as before.
    expect('diagnostics' in basicStairBuilder.resolve(fullBasic({ bottomType: 'recess', topType: 'slab' }), SITE)).toBe(false);
    // The messages, through the resolver.
    const resolved = resolveStairIn(SITE, record(fullBasic({ ...over, bottomType: 'recess', topType: 'slab' })));
    expect(resolved.source).toBe('seed');
    expect(resolved.diagnostics).toEqual([
      { rule: 'basic.bottomClamped', message: 'The set-down is drawn at its limit.' },
      { rule: 'basic.topClamped', message: 'The slab drop is drawn at its limit.' },
    ]);
    expect(resolveStairIn(siteOf(null), record(fullBasic({ risers: 2, topType: 'slab' }))).diagnostics).toEqual([
      { rule: 'basic.topSkipped', message: 'The flight is too short for a slab piece at the top.' },
    ]);
  });
});

describe("builder 'basic' connections: nothing but the body changes", () => {
  const CASES: Over[] = [];
  for (const bottomType of BASIC_BOTTOM_TYPES as readonly BasicBottomType[]) {
    for (const topType of BASIC_TOP_TYPES as readonly BasicTopType[]) {
      CASES.push({ bottomType, topType });
      CASES.push({ bottomType, topType, bottomDrop: 120, topLength: 900, topThickness: 350, topDrop: 40 });
      CASES.push({ bottomType, topType, bottomDrop: 5_000, topLength: 1, topThickness: 1, topDrop: 5_000, nosing: 25 });
    }
  }

  it('plan, metrics, break and summary are the same for every type', () => {
    for (const over of CASES) {
      const label = JSON.stringify(over);
      const base = fullBasic({ nosing: over.nosing ?? 0 });
      const params = fullBasic(over);
      const [want, got] = [basicStairBuilder.resolve(base, SITE), basicStairBuilder.resolve(params, SITE)];
      expect(got.plan, label).toEqual(want.plan);
      expect(got.metrics, label).toEqual(want.metrics);
      for (const h of [-10, 0, 100, 1_200, 2_900, 3_040, 4_000]) expect(got.breakAt(h), `${label} | break ${h}`).toEqual(want.breakAt(h));
      expect(basicStairBuilder.summary(params), label).toBe(basicStairBuilder.summary(base));
      expect(basicStairBuilder.summary(params)).toBe('17 risers · run 4000 mm');
      // And placed in world.
      const [w, p] = [resolveStairIn(SITE, record(base)), resolveStairIn(SITE, record(params))];
      expect(p.plan, label).toEqual(w.plan);
      expect(p.metrics, label).toEqual(w.metrics);
      expect(p.planBreak(1_200), label).toEqual(w.planBreak(1_200));
    }
  });

  it('the finished profile stays put: tread tops and riser faces', () => {
    const rh = 3_040 / 17;
    for (const over of CASES) {
      const label = JSON.stringify(over);
      const p = profileOf(over);
      const plain = profileOf({ nosing: over.nosing ?? 0 });
      expect(p.treads).toHaveLength(16);
      p.treads.forEach((ring, i) => {
        expect(ring[0], `${label} | tread ${i}`).toEqual(plain.treads[i][0]);
        expect(ring[3], `${label} | tread ${i}`).toEqual(plain.treads[i][3]);
        expect(ring[2][1], `${label} | tread ${i}`).toBe((i + 1) * rh);
      });
      expect(p.risers.slice(0, 16), label).toEqual(plain.risers);
      // Nothing of the concrete stands proud of the finished profile.
      for (const [x, z] of p.concrete!.ring) {
        if (x > 4_000) expect(z, `${label} | (${x}, ${z})`).toBeLessThanOrEqual(3_040);
        else expect(z, `${label} | (${x}, ${z})`).toBeLessThanOrEqual((Math.min(15, Math.floor((x - p.a) / 250 + 1e-9)) + 1) * rh - p.b + 1e-9);
        expect(x, label).toBeGreaterThanOrEqual(p.a);
      }
    }
  });

  it('the axis section of a set-down flight carried into the slab is one closed concrete loop', () => {
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_040 };
    const rotation = 0.6;
    const position: Vec2 = [10_000, 5_000];
    const id = createStair(m, { position, rotation, params: { bottomType: 'recess', bottomDrop: 80, topType: 'slab' } });
    const stair = m.stairs![id];
    expect(stair.params).toEqual(freshBasic({ bottomType: 'recess', bottomDrop: 80, topType: 'slab' }));
    const along: Vec2 = [Math.cos(rotation), Math.sin(rotation)];
    const across: Vec2 = [-along[1], along[0]];
    const profile = profileOf({ bottomType: 'recess', bottomDrop: 80, topType: 'slab' });
    const rings = { concrete: [profile.concrete!.ring], tread: profile.treads, riser: profile.risers };
    const resolved = resolveStair(m, stair);
    expect(resolved.diagnostics).toEqual([]);
    const parts = resolved.parts();
    expect(parts.map((p) => p.part)).toEqual(['concrete', 'tread', 'riser']);

    // Along the flight, on its centreline and off it.
    for (const offset of [0, 200, -449]) {
      const axis: SectionPlane = { origin: [position[0] + across[0] * offset, position[1] + across[1] * offset], h: along, n: across };
      for (const p of parts) {
        const cut = meshSectionCut(p.mesh, axis);
        const label = `${p.part} at ${offset}`;
        expect(cut.chains, label).toEqual([]);
        expect(cut.loops, label).toHaveLength(rings[p.part as keyof typeof rings].length); // one loop per ring: 1, 16, 17
        const want = sum(rings[p.part as keyof typeof rings].map(ringArea));
        expect(sum(cut.loops.map((l) => Math.abs(loopArea(l)))) / want, label).toBeCloseTo(1, 4);
        if (p.part === 'concrete') {
          // (h, v) of the cut is the stair frame (x, z): below the home level at the foot, past the arrival edge at the top.
          const [hs, vs] = [cut.loops[0].map((q) => q[0]), cut.loops[0].map((q) => q[1])];
          expect(Math.min(...vs), label).toBeCloseTo(-80, 1);
          expect(Math.max(...vs), label).toBeCloseTo(3_040, 1);
          expect(Math.min(...hs), label).toBeCloseTo(20, 1);
          expect(Math.max(...hs), label).toBeCloseTo(4_400, 1);
        }
      }
    }
    expect(rings.riser).toHaveLength(17);
    // Across the slab piece (past the arrival edge) and across the set-down foot: closed too.
    for (const x of [4_200, 4_010, 150]) {
      const plane: SectionPlane = { origin: [position[0] + along[0] * x, position[1] + along[1] * x], h: [along[1], -along[0]], n: along };
      for (const p of parts) {
        const cut = meshSectionCut(p.mesh, plane);
        expect(cut.chains, `${p.part} at x ${x}`).toEqual([]);
        if (p.part === 'concrete') expect(cut.loops, `concrete at x ${x}`).toHaveLength(1);
      }
    }
  });
});
