/**
 * Turned stairs (gap G06): builders 'quarter' (L with a landing or balanced
 * winders) and 'half' (U with a landing). Riser count and going per flight,
 * landing size, winder goings at the walking line and their NCC warning, the
 * plan symbol (outline, tread lines, walking line, break), closed part bodies,
 * a right turn as the mirror of a left one, the seed gate and the editor scene.
 */
import { describe, expect, it } from 'vitest';
import {
  createStair,
  defaultStairStyle,
  emptyModel,
  halfStairBuilder,
  patchStairSeed,
  quarterStairBuilder,
  resolveStair,
  stairBuilder,
  stairBuilders,
  stairEditor,
  stairPlanSymbol,
  turnStairInfo,
  type StairLocalMesh,
  type StairSite,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';

const SITE: StairSite = { baseZ: 0, storeyRise: 2975 }; // 17 risers of 175
const quarter = (extra: object = {}) => ({ ...quarterStairBuilder.defaults(), ...extra });
const half = (extra: object = {}) => ({ ...halfStairBuilder.defaults(), ...extra });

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

const inRing = (x: number, y: number, ring: Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

describe('turned stair builders', () => {
  it('are registered after the straight flight, each with an editor', () => {
    expect(stairBuilders().map((b) => b.id)).toEqual(['basic', 'quarter', 'half', 'stringer']);
    expect(stairBuilder('quarter')).toBe(quarterStairBuilder);
    expect(stairBuilder('half')).toBe(halfStairBuilder);
    expect(stairEditor('quarter')).toBeDefined();
    expect(stairEditor('half')).toBeDefined();
  });

  it('L with a landing: half the risers up to a square landing, the rest in the second flight', () => {
    const info = turnStairInfo('quarter', quarter(), SITE)!;
    expect(info.riserHeight).toBeCloseTo(175, 9);
    expect(info.flights).toEqual([
      { risers: 9, run: 2000 },
      { risers: 8, run: 1750 },
    ]);
    expect(info.landing).toEqual({ along: 900, across: 900 });
    const r = quarterStairBuilder.resolve(quarter(), SITE);
    expect(r.metrics).toMatchObject({ risers: 17, runLength: 2000 + 900 + 1750 });
    // One tread line per riser that is not the foot or the arrival edge.
    expect(r.plan.treads).toHaveLength(15);
    // Goings: the first flight's lines 250 apart along x, the second's along y.
    const xs = r.plan.treads.slice(0, 8).map(([a]) => a[0]);
    expect(xs).toEqual([250, 500, 750, 1000, 1250, 1500, 1750, 2000]);
    const ys = r.plan.treads.slice(8).map(([a]) => a[1]);
    expect(ys).toEqual([450, 700, 950, 1200, 1450, 1700, 1950]);
    expect(r.plan.outlines[0]).toEqual([[0, -450], [2900, -450], [2900, 2200], [2000, 2200], [2000, 450], [0, 450]]);
  });

  it('a split picked by the user is kept, within one tread each side', () => {
    expect(turnStairInfo('quarter', quarter({ split: 5, splitAuto: false }), SITE)!.flights).toEqual([
      { risers: 5, run: 1000 },
      { risers: 12, run: 2750 },
    ]);
    expect(turnStairInfo('quarter', quarter({ split: 16, splitAuto: false }), SITE)!.flights[0].risers).toBe(15);
    // Picking a split switches the automatic one off.
    const seed = patchStairSeed({ builder: 'quarter', params: quarter() }, { split: 6 })!;
    expect(seed.params).toMatchObject({ split: 6, splitAuto: false });
  });

  it('U with a landing across both flights and the gap', () => {
    const info = turnStairInfo('half', half({ landingDepth: 1000, gap: 150 }), SITE)!;
    expect(info.flights).toEqual([
      { risers: 9, run: 2000 },
      { risers: 8, run: 1750 },
    ]);
    expect(info.landing).toEqual({ along: 1000, across: 2 * 900 + 150 });
    const r = halfStairBuilder.resolve(half({ landingDepth: 1000, gap: 150 }), SITE);
    // The second flight runs back: its tread lines at x = 2000 - j going.
    expect(r.plan.treads.slice(8).map(([a]) => a[0])).toEqual([2000, 1750, 1500, 1250, 1000, 750, 500]);
    expect(r.plan.treads.slice(8).every(([a, b]) => a[1] === 600 && b[1] === 1500)).toBe(true);
    expect(r.metrics.runLength).toBe(2000 + 1000 + 900 + 150 + 1750);
  });

  it('balanced winders: every going on the centre line equals the flight going', () => {
    const p = quarter({ turnType: 'winders', winders: 5 });
    const info = turnStairInfo('quarter', p, SITE)!;
    expect(info.flights).toEqual([]);
    expect(info.landing).toBeNull();
    expect(info.winders!.offsets).toEqual([450]);
    expect(info.winders!.last - info.winders!.first + 1).toBe(5);
    for (const gw of info.winders!.goings[0]) expect(gw).toBeCloseTo(250, 1);
    // No landing: the whole run is one walking line of (risers - 1) goings.
    expect(quarterStairBuilder.resolve(p, SITE).metrics.runLength).toBe(16 * 250);
    expect(quarterStairBuilder.resolve(p, SITE).diagnostics ?? []).toEqual([]);
  });

  it('winders on a stair 1 m wide or more are measured 270 mm in from each side, with a warning outside the NCC range', () => {
    const p = quarter({ turnType: 'winders', winders: 3, width: 1200 });
    const info = turnStairInfo('quarter', p, SITE)!;
    expect(info.winders!.offsets).toEqual([270, 930]);
    const [inner, outer] = info.winders!.goings;
    // The inner line is shorter than the centre, the outer longer.
    for (let i = 0; i < inner.length; i++) {
      expect(inner[i]).toBeLessThan(250);
      expect(outer[i]).toBeGreaterThan(250);
    }
    expect(Math.min(...inner)).toBeLessThan(240);
    const d = quarterStairBuilder.resolve(p, SITE).diagnostics!;
    expect(d.map((x) => x.rule)).toEqual(['turn.windersRaised', 'turn.winderGoing', 'turn.winder2RG']);
    expect(d.every((x) => x.level === 'warning')).toBe(true);
    const lo = Math.round(Math.min(...inner));
    const hi = Math.round(Math.max(...outer));
    expect(d[1].message).toContain(`${lo} to ${hi} mm`);
  });

  it('the outer walking line runs 270 mm in from the square outer side round the turn', () => {
    const info = turnStairInfo('quarter', quarter({ turnType: 'winders', winders: 7, width: 1200 }), SITE)!;
    expect(info.winders!.last - info.winders!.first + 1).toBe(7);
    const outer = info.winders!.goings[1];
    // The widest tread on the line y = -330, x = a1 + 930, not on a circle of 930 about the inner corner.
    expect(Math.max(...outer)).toBeCloseTo(505, 0);
    expect(outer[0]).toBeCloseTo(324, 0);
    // The inner line stays on the circle 270 mm about the inner corner.
    expect(Math.min(...info.winders!.goings[0])).toBeLessThan(170);
  });

  it('a Winders count below what the turn needs is raised and the stair says so', () => {
    const p = quarter({ turnType: 'winders', winders: 3, width: 1400 });
    const info = turnStairInfo('quarter', p, SITE)!;
    expect(info.winders!.last - info.winders!.first + 1).toBe(5);
    const d = quarterStairBuilder.resolve(p, SITE).diagnostics!;
    const raised = d.find((x) => x.rule === 'turn.windersRaised')!;
    expect(raised.level).toBe('warning');
    expect(raised.message).toContain('5 are built in place of 3');
    // A count the turn can take is kept and gives no such note.
    const kept = quarterStairBuilder.resolve(quarter({ turnType: 'winders', winders: 7, width: 1400 }), SITE).diagnostics ?? [];
    expect(kept.some((x) => x.rule === 'turn.windersRaised')).toBe(false);
  });

  it('winders that do not fit the stair fall back to a plain outline and say so', () => {
    const r = quarterStairBuilder.resolve(quarter({ turnType: 'winders', risers: 4, width: 1500 }), { baseZ: 0, storeyRise: 700 });
    expect(r.diagnostics?.[0].rule).toBe('turn.noFit');
    expect(r.body()).toEqual([]);
  });

  it('every part body is closed and wound outward', () => {
    for (const [b, p] of [
      [quarterStairBuilder, quarter()],
      [quarterStairBuilder, quarter({ direction: 'right' })],
      [quarterStairBuilder, quarter({ turnType: 'winders' })],
      [quarterStairBuilder, quarter({ turnType: 'winders', direction: 'right', width: 1200 })],
      [halfStairBuilder, half()],
      [halfStairBuilder, half({ gap: 0, direction: 'right' })],
      [quarterStairBuilder, quarter({ split: 2, splitAuto: false })],
    ] as const) {
      const parts = (b.resolve as (q: object, s: StairSite) => ReturnType<typeof b.resolve>)(p, SITE).body();
      expect(parts.map((m) => m.part)).toEqual(['concrete', 'tread', 'riser']);
      for (const m of parts) {
        expect(closed(m)).toBe(true);
        expect(volume(m)).toBeGreaterThan(0);
      }
    }
  });

  it('the tread plates cover the landing at the landing level', () => {
    const parts = quarterStairBuilder.resolve(quarter(), SITE).body();
    const tread = parts.find((m) => m.part === 'tread')!;
    // Some tread vertex lies at the landing's far corner, at the landing level (9 risers up).
    let found = false;
    for (let i = 0; i < tread.positions.length; i += 3) {
      if (tread.positions[i] === 2900 && tread.positions[i + 1] === -450 && Math.abs(tread.positions[i + 2] - 9 * 175) < 1e-9) found = true;
    }
    expect(found).toBe(true);
  });

  it('a right turn is the left one mirrored', () => {
    const l = quarterStairBuilder.resolve(quarter(), SITE);
    const r = quarterStairBuilder.resolve(quarter({ direction: 'right' }), SITE);
    expect(r.plan.outlines[0]).toEqual(l.plan.outlines[0].map(([x, y]) => [x, -y]));
    expect(r.plan.walk).toEqual(l.plan.walk!.map(([x, y]) => [x, -y]));
  });

  it('plan symbol: break in the first flight, lower and upper sides, walking line round the turn with its head', () => {
    const m = emptyModel();
    m.levels['l1'] = { id: 'l1', name: 'First', elevation: 2975 } as never;
    const id = createStair(m, { position: [0, 0], builder: 'quarter' });
    const res = resolveStair(m, m.stairs![id]);
    expect(res.metrics.risers).toBe(17);
    const sym = stairPlanSymbol(res, defaultStairStyle(), { storey: 'home', cutZ: 1100, planScale: 100 });
    const roles = sym.strokes.map((s) => s.role);
    expect(roles).toEqual(['lower', 'upper', 'break', 'walk', 'head']);
    const brk = res.planBreak(1100)!;
    // The cut at 1100 meets the first flight: the break line lies across it.
    for (const [x] of brk.line) expect(x).toBeLessThan(2000);
    // The lower ring holds the foot and not the landing.
    expect(inRing(100, 0, brk.lower)).toBe(true);
    expect(inRing(2450, 0, brk.lower)).toBe(false);
    // The walking line turns: its last segment runs along +y.
    const walk = res.plan.walk!;
    const [a, b] = [walk[walk.length - 2], walk[walk.length - 1]];
    expect(b[0] - a[0]).toBeCloseTo(0, 9);
    expect(b[1]).toBeGreaterThan(a[1]);
  });

  it('the arrow head on an L or U stair is held to 0.4 of the flight width, not of the whole stair', () => {
    for (const builder of ['quarter', 'half'] as const) {
      const m = emptyModel();
      m.levels['l1'] = { id: 'l1', name: 'First', elevation: 2975 } as never;
      const id = createStair(m, { position: [0, 0], builder });
      const res = resolveStair(m, m.stairs![id]);
      expect(res.plan.flightWidth).toBe(900);
      // 1:500 with a 3 mm head asks for 1500 model mm.
      const sym = stairPlanSymbol(res, defaultStairStyle(), { storey: 'above', cutZ: 1100, planScale: 500 });
      const head = sym.strokes.find((s) => s.role === 'head')!;
      const [tip, wing] = head.segments[0];
      const along = Math.hypot(tip[0] - wing[0], tip[1] - wing[1]) / Math.hypot(1, 0.6);
      expect(along).toBeCloseTo(0.4 * 900, 6);
    }
  });

  it('a cut above the landing breaks the second flight', () => {
    const r = quarterStairBuilder.resolve(quarter(), SITE);
    // Landing at 9 x 175 = 1575; a cut at 1650 lies between it and the next nosing.
    const brk = r.breakAt(1650)!;
    for (const [, y] of brk.line) expect(y).toBeGreaterThanOrEqual(450 - 1e-9);
    expect(inRing(2450, 0, brk.lower)).toBe(true);
  });

  it('editor scene: plan from the builder, typed sizes through the gate', () => {
    const ed = stairEditor('half')!;
    const s = ed.scene(half(), SITE)!;
    expect(s.plan.outline).toEqual(halfStairBuilder.resolve(half(), SITE).plan.outlines[0]);
    expect(s.dims.map((d) => d.id)).toEqual(['width', 'going', 'landingDepth', 'gap', 'rise']);
    expect(s.section.shapes.map((x) => x.part)).toEqual(['concrete', 'tread', 'riser']);
    expect(ed.typed('landingDepth', half(), SITE, 1100)).toEqual({ landingDepth: 1100 });
    expect(ed.typed('gap', half(), SITE, -5)).toBeNull();
    expect(ed.typed('width', half(), SITE, 1000)).toEqual({ width: 1000 });
    const q = stairEditor('quarter')!.scene(quarter({ turnType: 'winders' }), SITE)!;
    expect(q.dims.find((d) => d.id === 'landingDepth')).toBeUndefined();
  });

  it('the automatic riser count follows the height, four at the least', () => {
    expect(quarterStairBuilder.fitToSite!(quarter({ risers: 10 }), SITE)).toMatchObject({ risers: 17 });
    expect(halfStairBuilder.fitToSite!(half({ risers: 10 }), { baseZ: 0, storeyRise: 300 })).toMatchObject({ risers: 4 });
    expect(halfStairBuilder.valid(half({ risers: 3 }))).toBe(false);
    expect(quarterStairBuilder.valid(quarter({ winders: 2 }))).toBe(false);
  });

  it('parse refuses a turn it does not know and keeps absent keys at their defaults', () => {
    expect(quarterStairBuilder.parse({ turnType: 'spiral' })).toBeNull();
    expect(halfStairBuilder.parse({ direction: 'up' })).toBeNull();
    expect(halfStairBuilder.parse({ width: 1000 })).toMatchObject({ width: 1000, gap: 100, landingDepth: 900 });
  });
});
