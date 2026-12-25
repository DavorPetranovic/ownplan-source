/**
 * Stringer stair at the edges of its sizes: what a typed size may be is what
 * the body draws, a stored size with no thickness keeps its plan, and a first
 * riser of its own height reads as such in a tag and a schedule.
 */
import { describe, expect, it } from 'vitest';
import {
  createStair,
  emptyModel,
  resolveStair,
  stairEditor,
  stairRiserHeights,
  stringerRiserLimits,
  stringerStairBuilder,
  stringerStairLimits,
  stringerStairProfile,
  STRINGER_STAIR_DEFAULTS,
  type StairSite,
  type StringerStairParams,
} from '@core/index';
import { tagTokenValues } from '../src/core/annotation/annoKit';
import { formatScheduleValue, scheduleField, scheduleRows } from '../src/core/schedule/builder';
import type { ScheduleDefinition } from '../src/core/types';
import { closedFaults, minTriangleArea } from './helpers/closedMesh';

const SITE: StairSite = { baseZ: 0, storeyRise: 720 };
const params = (extra: Partial<StringerStairParams> = {}): StringerStairParams => ({
  ...STRINGER_STAIR_DEFAULTS,
  width: 1800,
  going: 360,
  risers: 5,
  support: 'bar',
  plateThickness: 16,
  ...extra,
});
const ed = stairEditor('stringer')!;
const dimOf = (p: StringerStairParams, id: string) => ed.scene(p, SITE)!.dims.find((d) => d.id === id);

describe('stringer stair: a stored tread with no thickness', () => {
  it.each([0, -5])('thickness %d keeps the plan and the metrics, with no body', (treadThickness) => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Up', elevation: 720 };
    for (const extra of [{}, { topFlush: true, topTreadDepth: 780 }, { firstRiser: 168 }]) {
      const p = params({ treadThickness, ...extra });
      const id = createStair(m, { position: [0, 0], builder: 'stringer', params: p });
      const r = resolveStair(m, m.stairs![id]);
      expect(r.source).toBe('seed');
      expect(r.plan.outlines[0]).toHaveLength(4);
      expect(r.metrics.risers).toBe(5);
      expect(r.parts()).toEqual([]);
      const scene = ed.scene(p, SITE)!;
      expect(scene.section.shapes).toEqual([]);
      expect(scene.dims.map((d) => d.id)).toEqual(['width', 'going', 'rise']);
    }
  });
});

describe('stringer stair: typed sizes are the drawn ones', () => {
  it('the top tread depth is refused under its smallest', () => {
    const p = params({ nosing: 60, topTreadDepth: 780 });
    expect(stringerStairLimits(p).topTreadDepthMin).toBe(240);
    expect(ed.typed('topTreadDepth', p, SITE, 200)).toBeNull();
    expect(ed.typed('topTreadDepth', p, SITE, 240)).toEqual({ topTreadDepth: 240 });
    const top = stringerStairProfile({ ...p, topTreadDepth: 240 }, SITE)!.treads[3];
    expect(top[1][0] - top[0][0]).toBeCloseTo(240, 9);
  });

  it('the first riser is refused outside its range', () => {
    const p = params({ firstRiser: 150 });
    const lim = stringerRiserLimits(p, SITE);
    expect([lim.firstRiserMin, lim.firstRiser]).toEqual([50, 432]);
    expect(ed.typed('firstRiser', p, SITE, 2000)).toBeNull();
    expect(ed.typed('firstRiser', p, SITE, 20)).toBeNull();
    for (const v of [50, 432]) {
      expect(ed.typed('firstRiser', p, SITE, v)).toEqual({ firstRiser: v });
      expect(stringerStairProfile({ ...p, firstRiser: v }, SITE)!.flight.first).toBe(v);
    }
  });

  it('the plate thickness limit is what the body draws', () => {
    for (const extra of [{}, { firstRiser: 100 }, { treadThickness: 500 }]) {
      const p = params({ plateThickness: 4000, ...extra });
      const [a, , c] = stringerStairProfile(p, SITE)!.bars[1].plate!;
      expect(c[1] - a[1]).toBeCloseTo(stringerRiserLimits(p, SITE).plateThickness, 9);
    }
  });

  it('the gap is measured where the stringer follows the pitch, and left out where it never does', () => {
    const flat = { support: 'bar', plateThickness: 0, stringerFoot: 'level' } as const;
    expect(dimOf(params({ ...flat, stringerGap: 200 }), 'stringerGap')?.value).toBe(200);
    expect(dimOf(params({ ...flat, risers: 3, stringerGap: 40 }), 'stringerGap')?.value ?? 40).toBe(40);
    expect(dimOf(params({ ...flat, risers: 2, topFlush: true, topTreadDepth: 780 }), 'stringerGap')).toBeUndefined();
    const d = dimOf(params(), 'stringerGap')!;
    expect(d.b[1] - d.a[1]).toBeCloseTo(40, 9);
  });
});

describe('stringer stair: short and narrow flights', () => {
  it('the arrow over one short tread still points up the flight', () => {
    for (const topTreadDepth of [200, 250, 300, 370]) {
      const p = params({ risers: 2, nosing: 20, topTreadDepth });
      const { plan, metrics } = stringerStairBuilder.resolve(p, SITE);
      const [[x0], [x1]] = plan.arrow[0];
      expect(x1).toBeGreaterThan(x0);
      expect(x1).toBeLessThan(metrics.runLength);
      expect(plan.walk).toEqual(plan.arrow[0]);
      for (const [tip] of plan.arrow.slice(1)) expect(tip).toEqual(plan.arrow[0][1]);
    }
  });

  it('a T riser over one stringer as wide as the flight has no flat triangles', () => {
    for (const width of [600, 1.5]) {
      const p = params({ width, going: 250, risers: 3, stringers: 1, stringerThickness: 900, plateThickness: 40 });
      const lim = stringerStairLimits(p);
      expect(lim.barInset).toBeGreaterThanOrEqual(lim.barInsetMin);
      const prof = stringerStairProfile(p, SITE)!;
      expect(prof.barHalf).toBeGreaterThan(0);
      expect(prof.barHalf).toBeLessThan(prof.plateHalf);
      const riser = stringerStairBuilder.resolve(p, SITE).body().find((x) => x.part === 'riser')!;
      expect(closedFaults(riser, false)).toEqual([]);
      expect(minTriangleArea(riser)).toBeGreaterThan(0);
    }
  });
});

describe('a first riser of its own height in print', () => {
  it('a tag and a schedule give both heights; alike risers give one', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Up', elevation: 720 };
    const own = createStair(m, { position: [0, 0], name: 'A', builder: 'stringer', params: params({ firstRiser: 168 }) });
    const flush = createStair(m, { position: [0, 5000], name: 'B', builder: 'stringer', params: params({ topFlush: true }) });
    expect(stairRiserHeights(resolveStair(m, m.stairs![own]).metrics, 1)).toEqual(['168', '138']);
    expect(tagTokenValues(m, { kind: 'stair', id: own })).toMatchObject({ risers: '5', riser: '168 / 138' });
    expect(tagTokenValues(m, { kind: 'stair', id: flush })).toMatchObject({ risers: '5', riser: '144' });
    const d = { id: 'd', name: 'D', sources: ['stair'], match: 'all', conditions: [], columns: [{ field: 'riser' }] } as unknown as ScheduleDefinition;
    const printed = scheduleRows(m, d).map((r) => formatScheduleValue(scheduleField('riser'), r.values.riser));
    expect(printed.sort()).toEqual(['144', '168 / 138']);
  });
});
