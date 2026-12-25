/**
 * Plant lines of a section: what is left of a plant standing before the plane,
 * dashes that read as dashes in the files, and the work a wooded site costs.
 */
import { describe, expect, it } from 'vitest';
import {
  buildSectionScene,
  createPolygonProfile,
  emptyModel,
  sheetToSvg,
  sheetsToPdf,
  type Plant,
  type SceneModel,
  type SectionLine,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { sealModel } from '../src/core/deps/depsIndex';
import { lineCoverStats, ringCover, ringRuns, type Run } from '../src/core/view/lineCovers';
import { PLANT_LINE, sectionPlantStats } from '../src/core/view/sectionPlants';
import { viewDrawingPrims } from '../src/core/export/dxfPrims';

const tree = (extra: Partial<Plant> = {}): Plant => ({ id: 'p', speciesId: 'generic-tree', form: 'tree', position: [5000, 4000], height: 9000, spread: 9000, seed: 7, ...extra });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const box = (m: SceneModel, id: string, r: Vec2[], z0: number, z1: number): void => {
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: createPolygonProfile(m, r, id), holeProfileIds: [], height: z1 - z0, baseOffset: z0 };
};
/** Looking along +y from the x axis. */
const scene = (plants: Plant[], line: Partial<SectionLine> = {}): SceneModel => {
  const m = emptyModel();
  m.plants = Object.fromEntries(plants.map((p) => [p.id, p]));
  m.sectionLines.l = { id: 'l', name: 'S', a: [-20000, 0], b: [30000, 0], side: 1, viewId: 'v', ...line };
  m.views.v = { id: 'v', name: 'S', kind: 'section', scale: 100, sectionLineId: 'l' };
  m.sheets.s = { id: 's', name: 'A-1', size: 'A1', viewports: { vp: { id: 'vp', viewId: 'v', sheetRect: { x: 20, y: 60, w: 700, h: 400 } } } } as SceneModel['sheets'][string];
  return m;
};
/** A house 10 m wide from x = 0, its front wall 1.5 m before the plane: h from 20000 to 30000. */
const house = (m: SceneModel): void => {
  box(m, 'floor', rect(0, -1500, 10000, 5000), -200, 0);
  box(m, 'front', rect(0, -1500, 10000, -1300), 0, 2934);
  box(m, 'back', rect(0, 4800, 10000, 5000), 0, 2934);
  box(m, 'roof', rect(0, -1500, 10000, 5000), 2934, 3200);
};
type Seg = [Vec2, Vec2];
const build = (m: SceneModel) => buildSectionScene({ ...m }, m.sectionLines.l);
const linesOf = (m: SceneModel, id = 'p'): Seg[] => (build(m).plants ?? []).filter((p) => p.id === id).flatMap((p) => p.segments);
const inRooms = (segs: Seg[]): Seg[] => segs.filter(([a, b]) => {
  const [h, v] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return h > 20000 && h < 30000 && v > 0 && v < 2934;
});
const spanOf = (segs: Seg[], axis: 0 | 1): Vec2 => [Math.min(...segs.flat().map((p) => p[axis])), Math.max(...segs.flat().map((p) => p[axis]))];
const length = (segs: readonly Seg[]): number => segs.reduce((n, [a, b]) => n + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);

describe('a tree standing before the plane', () => {
  const outside = tree({ position: [5000, -3500] });

  it('draws nothing in the rooms of the house behind it, and its crown over the roof', () => {
    const m = scene([outside]);
    house(m);
    const segs = linesOf(m);
    expect(inRooms(segs)).toEqual([]);
    expect(spanOf(segs, 1)[0]).toBeGreaterThanOrEqual(3200 - 1);
  });

  it('shows in the open only the crown, as wide as it is at the plane', () => {
    const [lo, hi] = spanOf(linesOf(scene([outside])), 0);
    expect((hi - lo) / 2).toBeCloseTo(Math.sqrt(4500 ** 2 - 3500 ** 2), 0);
    // No trunk: nothing near the ground.
    expect(spanOf(linesOf(scene([outside])), 1)[0]).toBeGreaterThan(2000);
    // Hardly reached by the plane, it is left out.
    expect(linesOf(scene([tree({ position: [5000, -4450] })]))).toEqual([]);
  });

  it('stays out of the rooms beside it when the plane cuts its trunk', () => {
    const m = scene([tree({ position: [-2000, 0], height: 5000 })]);
    house(m);
    const segs = linesOf(m);
    expect(inRooms(segs)).toEqual([]);
    // On its own side it is whole, trunk and all.
    expect(spanOf(segs, 1)[0]).toBeCloseTo(0, 3);
    expect(spanOf(segs, 0)[0]).toBeCloseTo(13500, 3);
  });

  it('is whole when it stands indoors', () => {
    const small = { height: 2500, spread: 2000 };
    const m = scene([tree({ ...small, position: [5000, 0] })]);
    const whole = length(linesOf(m));
    house(m);
    expect(length(linesOf(m))).toBeCloseTo(whole, 0);
  });

  it('shows indoors as wide as it is at the plane, a little before it too', () => {
    for (const kind of [{ form: 'shrub', speciesId: 'generic-shrub', height: 1800, spread: 1200 }, { height: 2500, spread: 2000 }] as Partial<Plant>[])
      for (const y of [-10, -100, -300]) {
        const m = scene([tree({ ...kind, position: [5000, y] })]);
        const open = linesOf(m);
        expect(open.length).toBeGreaterThan(0);
        house(m);
        expect(length(linesOf(m)), `${kind.form} ${y}`).toBeCloseTo(length(open), 0);
        const [lo, hi] = spanOf(linesOf(m), 0);
        expect((hi - lo) / 2).toBeCloseTo(Math.sqrt((kind.spread! / 2) ** 2 - (y < -40 || kind.form ? y : 0) ** 2), -1.5);
      }
  });

  it('shows a shrub under an eave, on either side of the plane', () => {
    const m = scene(Array.from({ length: 7 }, (_, i) => tree({ id: `s${i}`, form: 'shrub', speciesId: 'generic-shrub', height: 900, spread: 900, position: [-450, [-400, -150, -20, 0, 20, 150, 400][i]] })));
    const open = Object.keys(m.plants!).map((id) => length(linesOf(m, id)));
    box(m, 'wall', rect(0, -5000, 200, 5000), 0, 2700);
    box(m, 'roof', rect(-900, -5000, 6000, 5000), 2700, 2900);
    Object.keys(m.plants!).forEach((id, i) => expect(Math.abs(length(linesOf(m, id)) - open[i]), id).toBeLessThan(5));
  });

  it('goes by what stands between it and the plane, also when only that changes', () => {
    const m = scene([tree({ height: 2500, spread: 2000, position: [5000, -600] })]);
    house(m);
    sealModel(m);
    expect(buildSectionScene(m, m.sectionLines.l).plants).toHaveLength(1);
    const next = { ...m, extrusions: { ...m.extrusions } };
    box(next, 'partition', rect(0, -300, 10000, -200), 0, 2934);
    sealModel(next);
    expect(inRooms((buildSectionScene(next, next.sectionLines.l).plants ?? []).flatMap((p) => p.segments))).toEqual([]);
  });

  it('is whole in an elevation, and beyond the plane under a roof', () => {
    const at = (y: number, line: Partial<SectionLine> = {}) => length(linesOf(scene([tree({ position: [5000, y] })], line)));
    expect(at(-3500, { marker: 'elevation', depth: 60000 })).toBeCloseTo(at(4000), 0);
    const m = scene([tree({ position: [5000, 3000], height: 2500, spread: 2000 })]);
    const whole = length(linesOf(m));
    house(m);
    expect(length(linesOf(m))).toBeCloseTo(whole, 0);
  });

  it('kept out by the roof, hides no plant behind', () => {
    const far = tree({ id: 'far', position: [5000, 2500], height: 2500, spread: 2000 });
    const m = scene([far]);
    house(m);
    const alone = length(linesOf(m, 'far'));
    m.plants!.p = outside;
    expect(length(linesOf(m, 'far'))).toBeCloseTo(alone, 3);
  });
});

describe('a plant to remove', () => {
  /** The inked share of a path drawn with a 1.5 / 1 mm dash that starts again at every move. */
  const inked = (runs: Vec2[][]): number => {
    let ink = 0;
    let all = 0;
    for (const r of runs) {
      const len = r.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - r[i][0], p[1] - r[i][1]), 0);
      all += len;
      ink += Math.floor(len / 2.5) * 1.5 + Math.min(1.5, len % 2.5);
    }
    return ink / all;
  };
  const svgRuns = (m: SceneModel): Vec2[][] => {
    const group = sheetToSvg(m, 's').match(new RegExp(`<g stroke="${PLANT_LINE}"[^>]*stroke-dasharray="1.5 1"[^>]*><path d="([^"]*)"`));
    return group![1].split('M').slice(1).map((r) => {
      const pts = r.replace('Z', '').split('L').map((q) => q.trim().split(/[ ,]+/).map(Number) as Vec2);
      return r.endsWith('Z') ? [...pts, pts[0]] : pts;
    });
  };
  const pdfRuns = (m: SceneModel): Vec2[][] => {
    const mm = 72 / 25.4;
    const text = new TextDecoder('latin1').decode(sheetsToPdf(m, ['s']));
    const dash = `[${(1.5 * mm).toFixed(3)} ${mm.toFixed(3)}] 0 d`;
    const body = text.slice(text.indexOf(dash) + dash.length).split(/\bS\b/)[0];
    const out: Vec2[][] = [];
    for (const [, x, y, op] of body.matchAll(/(?:(-?[\d.]+) (-?[\d.]+) )?\b([mlh])\b/g)) {
      if (op === 'm') out.push([[Number(x) / mm, Number(y) / mm]]);
      else if (op === 'l') out[out.length - 1].push([Number(x) / mm, Number(y) / mm]);
      else out[out.length - 1].push(out[out.length - 1][0]);
    }
    return out;
  };

  it.each([[100, 6000, 4000], [200, 6000, 4000], [100, 1500, 1500]])('is dashed at 1:%i, %i mm tall and %i mm wide', (scale, height, spread) => {
    const m = scene([tree({ height, spread, renovation: 'demolition', ...(height < 3000 ? { form: 'shrub', speciesId: 'generic-shrub' } : {}) })]);
    m.views.v.scale = scale;
    const [svg, pdf] = [svgRuns(m), pdfRuns(m)];
    for (const runs of [svg, pdf]) {
      expect(inked(runs)).toBeGreaterThan(0.5);
      expect(inked(runs)).toBeLessThan(0.72);
    }
    // The same lines in every file: one for the crown, one for each side of a trunk.
    const dxf = viewDrawingPrims(m, m.views.v)!.strokes.filter((s) => s.color === PLANT_LINE);
    expect(svg).toHaveLength(height < 3000 ? 1 : 3);
    expect(pdf).toHaveLength(svg.length);
    expect(dxf).toHaveLength(svg.length);
  });
});

describe('the plants of a wooded site', () => {
  const COUNT = 1000;
  const wood = (): SceneModel => {
    const plants = Array.from({ length: COUNT }, (_, i) =>
      tree({ id: `t${i}`, seed: i + 1, position: [((i * 7919) % 100000) - 30000, 6000 + ((i * 104729) % 90000)], height: 5000 + (i % 7) * 900, spread: 3000 + (i % 5) * 900 }));
    const m = scene(plants, { a: [-40000, 0], b: [80000, 0] });
    house(m);
    sealModel(m);
    return m;
  };
  const edited = (m: SceneModel, height: number): SceneModel => {
    const next = { ...m, extrusions: { ...m.extrusions, back: { ...m.extrusions.back, height } } };
    sealModel(next);
    return next;
  };

  it('cost a bounded amount of work, and none while they and what hides them stay', { retry: 3 }, () => {
    const m = wood();
    buildSectionScene(wood(), m.sectionLines.l); // warm the code
    lineCoverStats.tests = 0;
    const start = { ...sectionPlantStats };
    const t0 = performance.now();
    const first = buildSectionScene(m, m.sectionLines.l);
    const took = performance.now() - t0;
    expect(first.plants!.length).toBeGreaterThan(100);
    expect(sectionPlantStats.runs).toBe(start.runs + 1);
    // About 110 pieces a plant, each tested against the few crowns over it that stand nearer.
    expect(lineCoverStats.tests).toBeLessThan(COUNT * 110 * 5);
    // Crown against every crown took over a second.
    expect(took).toBeLessThan(500);

    // An edit that leaves every body as it was: the same lines, not worked out again.
    lineCoverStats.tests = 0;
    const same = edited(m, 2934);
    expect(buildSectionScene(same, m.sectionLines.l).plants).toBe(first.plants);
    expect(lineCoverStats.tests).toBe(0);
    expect(sectionPlantStats.runs).toBe(start.runs + 1);

    // A taller wall hides more.
    const taller = buildSectionScene(edited(m, 6000), m.sectionLines.l).plants!;
    expect(sectionPlantStats.runs).toBe(start.runs + 2);
    expect(length(taller.flatMap((p) => p.segments))).toBeLessThan(length(first.plants!.flatMap((p) => p.segments)));
  });

  it('are worked out again for another line, crop or storey', () => {
    const m = wood();
    const base = buildSectionScene(m, m.sectionLines.l).plants!;
    const moved = buildSectionScene(m, { ...m.sectionLines.l, a: [-40000, 20000], b: [80000, 20000] }).plants!;
    expect(moved).not.toBe(base);
    expect(buildSectionScene(m, m.sectionLines.l, { none: true }).plants).not.toBe(base);
    expect(buildSectionScene(m, m.sectionLines.l).plants).toBe(base);
    const raised = { ...m, levels: { ...m.levels, 'level-0': { ...m.levels['level-0'], elevation: 1000 } } };
    sealModel(raised);
    expect(spanOf(buildSectionScene(raised, m.sectionLines.l).plants!.flatMap((p) => p.segments), 1)[1]).toBeCloseTo(spanOf(base.flatMap((p) => p.segments), 1)[1] + 1000, 0);
  });
});

describe('the runs of a line inside filled rings', () => {
  it('match a sampled even-odd test for random lines and a ring with a hole', () => {
    let seed = 5;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const star = Array.from({ length: 60 }, (_, i): Vec2 => {
      const [a, r] = [(i / 60) * Math.PI * 2, 500 + 400 * rnd()];
      return [Math.cos(a) * r, Math.sin(a) * r];
    });
    const rings = [star, rect(-200, -200, 200, 200)];
    const inside = (x: number, y: number): boolean => rings.reduce((odd, r) => r.reduce((o, p, i) => {
      const q = r[(i + r.length - 1) % r.length];
      return p[1] > y !== q[1] > y && x < ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]) + p[0] ? !o : o;
    }, odd), false);
    const cover = ringCover(rings);
    for (let n = 0; n < 400; n++) {
      const a: Vec2 = [2400 * rnd() - 1200, 2400 * rnd() - 1200];
      const b: Vec2 = n % 4 === 0 ? [a[0], 2400 * rnd() - 1200] : [a[0] + 900 * (rnd() - 0.5), a[1] + 900 * (rnd() - 0.5)];
      const runs: Run[] = [];
      const all = ringRuns(cover, a, b, runs);
      for (let i = 0; i < 20; i++) {
        const t = (i + rnd()) / 20;
        if (runs.some(([s, e]) => Math.abs(t - s) < 1e-6 || Math.abs(t - e) < 1e-6)) continue;
        expect(runs.some(([s, e]) => t > s && t < e)).toBe(inside(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])));
      }
      if (all) expect(runs).toContainEqual([0, 1]);
    }
  });
});
