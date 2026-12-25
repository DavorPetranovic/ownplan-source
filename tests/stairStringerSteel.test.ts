/**
 * Stringer stair, v121: three stringers, long cross risers (a flat bar, or a T
 * with a bearing plate), a level foot, a first riser and a top tread of their
 * own size, a top tread flush with the arrival floor. The steel is checked as
 * geometry: every part one closed solid per piece of the expected volume, the
 * pieces where the params say, and a seed stored before v121 drawn as before.
 * The materials of the parts of any stair are in stairMaterials.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  createRailing,
  createStair,
  emptyModel,
  patchStairSeed,
  resolveRailingPath,
  resolveStair,
  stairEditor,
  stringerStairBuilder,
  stringerStairFlight,
  stringerStairLimits,
  stringerStairProfile,
  STRINGER_STAIR_DEFAULTS,
  type SectionLine,
  type StairLocalMesh,
  type StairSite,
  type StringerStairParams,
  LEVEL_0_ID,
  sheetToSvg,
  sheetsToPdf,
  viewToDxf,
} from '@core/index';
import { buildSectionScene } from '../src/core/view/sectionScene';
import { closedFaults, minTriangleArea, volume } from './helpers/closedMesh';

type Ring = [number, number][];
const SITE: StairSite = { baseZ: 0, storeyRise: 720 };
/** A wide low flight of five risers on three stringers and T risers. */
const params = (extra: Partial<StringerStairParams> = {}): StringerStairParams => ({
  ...STRINGER_STAIR_DEFAULTS,
  width: 3600,
  going: 360,
  risers: 5,
  nosing: 20,
  stringers: 3,
  stringerInset: 160,
  stringerDepth: 110,
  stringerThickness: 25,
  support: 'bar',
  barThickness: 24,
  barInset: 140,
  plateThickness: 16,
  plateInset: 6,
  ...extra,
});
const bodyOf = (p: StringerStairParams, site = SITE): Record<string, StairLocalMesh> =>
  Object.fromEntries(stringerStairBuilder.resolve(p, site).body().map((m) => [m.part!, m]));
const area = (ring: Ring): number =>
  ring.reduce((a, [x, z], i) => a + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * z, 0) / 2;
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);

describe('stringer stair: three stringers and cross risers', () => {
  it('places the third stringer in the middle, the outer two inset, and keeps them apart', () => {
    expect(stringerStairProfile(params(), SITE)!.stringerYs).toEqual([-1640, 0, 1640]);
    for (const p of [params({ stringerInset: 9000 }), params({ stringerThickness: 5000 }), params({ width: 200, stringerThickness: 90 })]) {
      const f = stringerStairProfile(p, SITE)!;
      const t = f.stringerThickness / 2;
      expect(f.stringerYs[0] - t).toBeGreaterThanOrEqual(-p.width / 2 - 1e-9);
      expect(f.stringerYs[0] + t).toBeLessThanOrEqual(-t + 1e-9);
    }
    // Posts on three stringers stay off each other too.
    const posts = stringerStairProfile(params({ support: 'post', width: 240, postSize: 170, stringerInset: 40 }), SITE)!;
    expect(posts.postSize).toBeLessThanOrEqual(Math.abs(posts.stringerYs[0]) + 1e-9);
  });

  it('builds every part as closed solids of the expected volume', () => {
    const cases: Partial<StringerStairParams>[] = [
      {},
      { plateThickness: 0 },
      { support: 'post' },
      { stringers: 1 },
      { stringers: 2, stringerGap: 0 },
      { stringerFoot: 'level' },
      { stringerFoot: 'level', support: 'post' },
      { stringerFoot: 'level', stringerGap: 0, plateThickness: 0 },
      { topFlush: true },
      { topFlush: true, topTreadDepth: 780 },
      { topFlush: true, topTreadDepth: 1500, stringerGap: 5, stringerFoot: 'level' },
      { topFlush: true, topTreadDepth: 780, support: 'post' },
      { topTreadDepth: 350 },
      { topTreadDepth: 210, barThickness: 400, plateInset: 90 },
      { firstRiser: 170 },
      { firstRiser: 5 },
      { firstRiser: 5000 },
      { risers: 2, topFlush: true, topTreadDepth: 900 },
      { barInset: 0, plateInset: 0 },
      { barInset: 9000 },
      { plateThickness: 400 },
    ];
    for (const extra of cases) {
      const p = params(extra);
      const f = stringerStairProfile(p, SITE)!;
      const body = bodyOf(p);
      const name = JSON.stringify(extra);
      expect(Object.keys(body), name).toEqual(['tread', ...(f.stringer ? ['stringer'] : []), p.support === 'bar' ? 'riser' : 'post']);
      for (const mesh of Object.values(body)) {
        expect(closedFaults(mesh, false), name).toEqual([]);
        expect(minTriangleArea(mesh), name).toBeGreaterThan(0);
      }
      expect(volume(body.tread), name).toBeCloseTo(sum(f.treads.map(area)) * p.width, 0);
      if (f.stringer) {
        expect(area(f.stringer)).toBeGreaterThan(0);
        expect(volume(body.stringer), name).toBeCloseTo(area(f.stringer) * f.stringerThickness * p.stringers, 0);
      }
      if (p.support === 'bar') {
        const v = sum(f.bars.map((x) => (x.bar ? area(x.bar) * 2 * f.barHalf : 0) + (x.plate ? area(x.plate) * 2 * f.plateHalf : 0)));
        expect(volume(body.riser) / v, name).toBeCloseTo(1, 6);
      }
      // Nothing below the floor, nothing past the arrival edge or over the arrival floor.
      for (const mesh of Object.values(body))
        for (let i = 0; i < mesh.positions.length; i += 3) {
          expect(mesh.positions[i]).toBeLessThanOrEqual(f.flight.run + 1e-6);
          expect(mesh.positions[i + 2]).toBeGreaterThanOrEqual(-1e-6);
          expect(mesh.positions[i + 2]).toBeLessThanOrEqual(720 + 1e-6);
        }
    }
  });

  it('runs one riser under each tread over all the stringers, at the middle of the tread', () => {
    const p = params();
    const f = stringerStairProfile(p, SITE)!;
    const riser = bodyOf(p).riser;
    const ys = riser.positions.filter((_, i) => i % 3 === 1);
    expect(Math.max(...ys)).toBe(1794); // the plate, 6 inside the tread
    expect(new Set(ys.map(Math.abs))).toEqual(new Set([1794, 1660])); // the web, 140 in
    expect(f.bars).toHaveLength(4);
    f.bars.forEach(({ bar, plate }, i) => {
      const [x2, top] = bar![bar!.length - 2];
      const [x1] = bar![bar!.length - 1];
      expect(x2 - x1).toBeCloseTo(24, 9);
      expect((x1 + x2) / 2).toBeCloseTo((f.treads[i][0][0] + f.treads[i][1][0]) / 2, 9);
      expect(top).toBeCloseTo(f.treads[i][0][1] - 16, 9); // under the plate
      expect(plate![3][1]).toBeCloseTo(f.treads[i][0][1], 9); // the plate under the stone
      // Cut to the slope of the stringers it stands on.
      expect(bar![0][1]).toBeCloseTo(Math.max(0, f.topAt(x1)), 9);
    });
    // The gap is clear of the plate.
    expect(f.topAt(2 * 360)).toBeCloseTo(f.treads[1][0][1] - 16 - p.stringerGap, 9);
  });

  it('a flat bar reaches the tread itself', () => {
    const f = stringerStairProfile(params({ plateThickness: 0 }), SITE)!;
    f.bars.forEach(({ bar, plate }, i) => {
      expect(plate).toBeNull();
      expect(bar![bar!.length - 1][1]).toBeCloseTo(f.treads[i][0][1], 9);
    });
  });

  it('a level foot ends under the lowest tread, behind its riser', () => {
    const f = stringerStairProfile(params({ stringerFoot: 'level' }), SITE)!;
    const first = f.bars[0].bar!;
    const xBack = first[first.length - 2][0];
    const under = f.bars[0].plate![0][1];
    const at = f.stringer!.filter(([x]) => Math.abs(x - xBack) < 1e-9).map(([, z]) => z).sort((a, b) => a - b);
    expect(at[0]).toBe(0);
    expect(at[1]).toBeCloseTo(under, 9);
    expect(Math.min(...f.stringer!.map(([x]) => x))).toBeCloseTo(xBack, 9);
    expect(first[0][1]).toBe(0); // its riser stands on the floor
  });
});

describe('stringer stair: first riser and top tread', () => {
  it('a flush top tread is one tread more, level with the arrival floor, with its own depth', () => {
    const p = params({ topFlush: true, topTreadDepth: 780 });
    const f = stringerStairProfile(p, SITE)!;
    expect(f.treads).toHaveLength(5);
    expect(f.treads.map((t) => t[3][1])).toEqual([144, 288, 432, 576, 720].map((z) => expect.closeTo(z, 9)));
    const top = f.treads[4];
    expect(top[1][0] - top[0][0]).toBeCloseTo(780, 9);
    expect(f.flight.run).toBeCloseTo(4 * 360 + 760, 9);
    const r = stringerStairBuilder.resolve(p, SITE);
    expect(r.metrics).toMatchObject({ risers: 5, rise: 720, riserHeight: 144, runLength: 2200 });
    // Plan: the outline to the arrival edge, a line at every nosing, the arrow inside.
    expect(Math.max(...r.plan.outlines[0].map((q) => q[0]))).toBeCloseTo(2200, 9);
    expect(r.plan.treads.map(([a]) => a[0])).toEqual([340, 700, 1060, 1420]);
    expect(r.plan.arrow[0][1][0]).toBeCloseTo(2200 - 0.4 * 360, 9);
    expect(r.plan.footprint).toEqual(r.plan.outlines);
    expect(stringerStairBuilder.summary(p)).toBe('5 risers · run 2200 mm · 3 stringers');
  });

  it('the stringer runs level against a deep top tread and never into it', () => {
    const f = stringerStairProfile(params({ topFlush: true, topTreadDepth: 1500 }), SITE)!;
    const under = f.treads[4][0][1] - 16;
    expect(Math.max(...f.stringer!.map(([, z]) => z))).toBeCloseTo(under, 9);
    expect(f.stringer!.filter(([, z]) => Math.abs(z - under) < 1e-9)).toHaveLength(2);
    // Square depth at the arrival edge.
    const end = f.stringer!.filter(([x]) => Math.abs(x - f.flight.run) < 1e-9).map(([, z]) => z);
    expect(Math.max(...end) - Math.min(...end)).toBeCloseTo(110, 9);
  });

  it('a first riser of its own leaves the rest to the others', () => {
    const p = params({ firstRiser: 168 });
    const f = stringerStairFlight(p, SITE)!;
    expect([f.first, f.rh]).toEqual([168, 138]);
    const prof = stringerStairProfile(p, SITE)!;
    expect(prof.treads.map((t) => t[3][1])).toEqual([168, 306, 444, 582].map((z) => expect.closeTo(z, 9)));
    expect(stringerStairBuilder.resolve(p, SITE).metrics.riserHeight).toBe(138);
  });

  it('reproduces a set-out read from a drawing: tread tops, nosings and the stringer line', () => {
    // Lower terrace to upper: 5 risers of 140 after a first of 150, treads 380 deep at 355 going, a 760 top tread.
    const site: StairSite = { baseZ: 0, storeyRise: 710 };
    const f = stringerStairProfile(params({ going: 355, nosing: 25, firstRiser: 150, topFlush: true, topTreadDepth: 760, stringerGap: 75 }), site)!;
    const out = (x: number): number => f.flight.run - x;
    expect(f.treads.map((t) => [out(t[0][0]), t[3][1] - 710].map((v) => Math.round(v)))).toEqual([
      [2180, -560],
      [1825, -420],
      [1470, -280],
      [1115, -140],
      [760, 0],
    ]);
    for (const t of f.treads.slice(0, 4)) expect(t[1][0] - t[0][0]).toBeCloseTo(380, 9);
    expect(f.topAt(2 * 355)).toBeCloseTo(290 - 50 - 16 - 75, 9);
  });

  it('the plan cut breaks it anywhere between the floors, and only there', () => {
    const r = stringerStairBuilder.resolve(params({ firstRiser: 170, topFlush: true, topTreadDepth: 780 }), SITE);
    expect(r.breakAt(0)).toBeNull();
    expect(r.breakAt(720)).toBeNull();
    for (const h of [1, 100, 400, 719]) {
      const b = r.breakAt(h)!;
      for (const [x] of b.line) expect(Number.isFinite(x)).toBe(true);
      expect(b.lower).toHaveLength(4);
    }
    expect(r.breakAt(400)!.line[0][0]).toBeLessThan(r.breakAt(600)!.line[0][0]);
  });

  it('a railing follows the bend at the top tread', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Up', elevation: 720 };
    const stairId = createStair(m, { position: [0, 0], builder: 'stringer', params: params({ topFlush: true, topTreadDepth: 780 }) });
    const id = createRailing(m, { path: [[0, 0], [1, 0]], host: { kind: 'stair', stairId, side: 'left' }, inset: 0 });
    const path = resolveRailingPath(m, m.railings![id])!;
    expect(path.path.map((q) => q[0])).toEqual([0, 1440, 2200]);
    expect(path.floor).toEqual([144, 720, 720]);
    expect(path.footAt!(365)).toBeCloseTo(288, 6);
    // All alike: the two ends, as before.
    const plain = createStair(m, { position: [0, 5000], builder: 'stringer', params: params() });
    m.railings![id].host = { kind: 'stair', stairId: plain, side: 'left' };
    expect(resolveRailingPath(m, m.railings![id])!.floor).toEqual([144, 720]);
  });
});

describe('stringer stair: seed, editor and views', () => {
  it('the gate and the parser know the new values', () => {
    const ok = params();
    expect(stringerStairBuilder.valid(ok)).toBe(true);
    expect(stringerStairBuilder.parse(ok)).toEqual(ok);
    for (const bad of [{ stringers: 4 }, { support: 'wedge' }, { stringerFoot: 3 }, { topFlush: 'yes' }, { barThickness: '24' }])
      expect(stringerStairBuilder.parse({ ...ok, ...bad })).toBeNull();
    for (const bad of [{ barThickness: 0 }, { plateThickness: -1 }, { firstRiser: -1 }, { barInset: -5 }])
      expect(stringerStairBuilder.valid({ ...ok, ...bad })).toBe(false);
    expect(patchStairSeed({ builder: 'stringer', params: { width: 1200 } }, { stringers: 3 })?.params.stringers).toBe(3);
    expect(stringerStairLimits(ok).stringerInset).toBe(1775);
  });

  it('createStair refuses params its builder cannot read', () => {
    const m = emptyModel();
    expect(() => createStair(m, { position: [0, 0], builder: 'stringer', params: { stringers: 7 } })).toThrow(/cannot read these params/);
    expect(() => createStair(m, { position: [0, 0], params: { width: 'wide' } })).toThrow(/cannot read these params/);
    expect(Object.keys(m.stairs ?? {})).toEqual([]);
  });

  it('a seed stored before v121 draws as before', () => {
    const stored = {
      width: 1200, going: 300, risers: 17, risersAuto: false, treadThickness: 50, nosing: 0, stringers: 2,
      stringerInset: 250, stringerDepth: 200, stringerThickness: 75, stringerGap: 40, postSize: 50,
    };
    const site = { baseZ: 0, storeyRise: 2975 };
    const r = stringerStairBuilder.resolve(stringerStairBuilder.parse(stored)!, site);
    const body = r.body();
    expect(body.map((x) => [x.part, x.positions.length / 3, x.indices.length / 3])).toEqual([
      ['tread', 128, 192],
      ['stringer', 16, 24],
      ['post', 260, 392],
    ]);
    // Volumes of the v117 build (mm³), and its top corner at the arrival edge.
    expect(volume(body[0])).toBeCloseTo(288_000_000, 0);
    const x = body[1].positions.filter((_, i) => i % 3 === 0);
    const z = body[1].positions.filter((_, i) => i % 3 === 2);
    expect(Math.max(...x)).toBe(4800);
    expect(Math.max(...z)).toBeCloseTo(2800 - 50 - 40, 9);
    expect(r.metrics).toEqual({ risers: 17, rise: 2975, riserHeight: 175, runLength: 4800 });
  });

  it('the editor draws the risers and takes the new sizes', () => {
    const ed = stairEditor('stringer')!;
    const p = params({ topFlush: true, topTreadDepth: 780, firstRiser: 168 });
    const scene = ed.scene(p, SITE)!;
    expect(scene.section.shapes.map((s) => [s.part, s.rings.length])).toEqual([['tread', 5], ['stringer', 1], ['riser', 10]]);
    const dim = (id: string) => scene.dims.find((d) => d.id === id)!;
    expect(dim('topTreadDepth').value).toBeCloseTo(780, 9);
    expect(dim('firstRiser').value).toBeCloseTo(168, 9);
    expect(dim('stringerGap').value).toBeCloseTo(40, 9);
    expect(ed.typed('topTreadDepth', p, SITE, 800)).toEqual({ topTreadDepth: 800 });
    expect(ed.typed('firstRiser', p, SITE, 0)).toBeNull();
  });

  it('a section through it cuts a closed region per tread, riser and stringer', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Up', elevation: 720 };
    const id = createStair(m, { position: [0, 0], builder: 'stringer', params: params({ topFlush: true, topTreadDepth: 780, stringerFoot: 'level' }) });
    const cut = (y: number, x?: number) => {
      const line: SectionLine = x === undefined
        ? { id: 's', name: 'S', a: [-500, y], b: [3000, y], side: 1, viewId: 'v' }
        : { id: 's', name: 'S', a: [x, -2500], b: [x, 2500], side: 1, viewId: 'v' };
      const cuts = buildSectionScene(m, line).cuts.filter((c) => c.solidId.startsWith(id));
      for (const c of cuts) expect(c.chains).toEqual([]);
      return cuts.map((c) => c.regions.length);
    };
    expect(resolveStair(m, m.stairs![id]).parts().map((x) => x.part)).toEqual(['tread', 'stringer', 'riser']);
    expect(cut(3)).toEqual([5, 1, 5]); // along the middle stringer: each T is one region
    expect(cut(800)).toEqual([5, 5]); // between the stringers
    expect(cut(0, 900)).toEqual([1, 3, 1]); // across: three stringers; the plate alone
  });

  it('prints in plan and in section, to SVG, PDF and DXF', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Up', elevation: 720 };
    m.materials.stone = { ...Object.values(m.materials)[0], id: 'stone', name: 'Stone', color: '#12ab9c' };
    const id = createStair(m, {
      position: [0, 0],
      builder: 'stringer',
      params: params({ topFlush: true, topTreadDepth: 780 }),
      materials: { tread: 'stone' },
    });
    m.sectionLines.s = { id: 's', name: 'S', a: [-500, 800], b: [3000, 800], side: 1, viewId: 'sec' };
    m.views.plan = { id: 'plan', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 50 };
    m.views.sec = { id: 'sec', name: 'S', kind: 'section', sectionLineId: 's', scale: 50 };
    const sheet = (viewId: string): string => {
      m.sheets[viewId] = {
        id: viewId,
        name: viewId,
        size: 'A3',
        viewports: { vp: { id: 'vp', viewId, sheetRect: { x: 20, y: 40, w: 300, h: 200 }, scaleBar: false, northPoint: false } },
        titleBlock: { project: 'Test', drawingNo: '1' },
      };
      return viewId;
    };
    for (const view of ['plan', 'sec']) sheet(view);
    const bare = { ...m, stairs: {} };
    const entities = (model: typeof m, view: string): number => viewToDxf(model, model.views[view]).split('POLYLINE').length;
    for (const view of ['plan', 'sec']) {
      expect(sheetToSvg(m, view).length).toBeGreaterThan(sheetToSvg(bare, view).length);
      expect(sheetsToPdf(m, [view]).length).toBeGreaterThan(sheetsToPdf(bare, [view]).length);
      expect(entities(m, view)).toBeGreaterThan(entities(bare, view));
    }
    // The tread material fills the cut treads, and only them.
    expect(sheetToSvg(m, 'sec').toLowerCase()).toContain('#12ab9c');
    m.stairs![id].materials = undefined;
    expect(sheetToSvg(m, 'sec').toLowerCase()).not.toContain('#12ab9c');
  });
});
