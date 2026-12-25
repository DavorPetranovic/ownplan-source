/** What an elevation hides below its ground line, the side edge of a terrain in a section, and the pens of touching cuts. */
import { describe, expect, it } from 'vitest';
import {
  addFourElevations,
  assembleSectionDrawing,
  buildSectionScene,
  createPolygonProfile,
  emptyModel,
  sectionBeyondHlrMeshes,
  sectionGroundLine,
  sheetToSvg,
  type SceneModel,
  type SectionLine,
} from '@core/index';
import { aboveGround, sectionEarth } from '../src/core/view/underGround';
import { cutPenLines } from '../src/core/view/cutPen';
import { planCutPrint } from '../src/core/export/planPrint';
import type { Vec2 } from '../src/core/geometry/vec2';

type Seg = [Vec2, Vec2];
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const low = (segs: Seg[]): number => Math.min(...segs.flat().map((p) => p[1]));

/** Land that falls from 1000 at the back (y 10000) to -1000 at the street (y -10000), level from left to right. */
const site = (): SceneModel => {
  const m = emptyModel();
  m.terrains.t1 = { id: 't1', name: 'Ground', boundary: [[-5000, -10000, -1000], [15000, -10000, -1000], [15000, 10000, 1000], [-5000, 10000, 1000]], points: {}, contours: {}, regions: {} };
  return m;
};
/** A box from `z0` up to 3000. */
const box = (m: SceneModel, id: string, [x0, y0, x1, y1]: number[], z0: number): void => {
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: createPolygonProfile(m, rect(x0, y0, x1, y1), id), holeProfileIds: [], height: 3000 - z0, baseOffset: z0 } as never;
};
/** Every mesh edge of the bodies as beyond lines: what the hidden-line pass gives is a part of them. */
const edges = (scene: ReturnType<typeof buildSectionScene>, id: string): Float32Array => {
  const out: number[] = [];
  const bodies = scene.bodies.filter((b) => b.solidId === id);
  for (const { positions: p, indices: ix } of sectionBeyondHlrMeshes(bodies))
    for (let t = 0; t < ix.length; t++) {
      const [i, j] = [ix[t] * 3, ix[t % 3 === 2 ? t - 2 : t + 1] * 3];
      if (Math.abs(p[i] - p[j]) < 1e-6 || Math.abs(p[i + 1] - p[j + 1]) < 1e-6) out.push(p[i], p[i + 1], p[j], p[j + 1]);
    }
  return new Float32Array(out);
};
const south = (more: Partial<SectionLine> = {}): SectionLine =>
  ({ id: 'el', name: 'South', a: [-2000, -9000], b: [12000, -9000], side: 1, viewId: 'v', marker: 'elevation', groundAt: 9000, ...more }) as SectionLine;
const drawn = (m: SceneModel, line: SectionLine, id: string): Seg[] => {
  const scene = buildSectionScene(m, line);
  return assembleSectionDrawing(scene, m, edges(scene, id))!.beyond;
};

describe('an elevation that hides what lies below its ground line', () => {
  const house = (): SceneModel => {
    const m = site();
    box(m, 'house', [0, 0, 10000, 6000], -2500);
    box(m, 'steps', [3000, -5000, 5000, -4000], -1500);
    return m;
  };

  it('ends a cellar at the ground line of the face', () => {
    const m = house();
    expect(sectionGroundLine(m, south())!.natural).toBe(true);
    expect(low(drawn(m, south({ belowGround: 'hidden' }), 'house'))).toBeCloseTo(0, 3);
  });

  it('a saved elevation without the setting shows it as before, in the same frame', () => {
    const m = house();
    expect(low(drawn(m, south(), 'house'))).toBe(-2500);
    expect(buildSectionScene(m, south()).bounds).toEqual(buildSectionScene(m, south({ belowGround: 'hidden' })).bounds);
  });

  it('what stands nearer goes down to the ground at its own place', () => {
    // Its front stands at y -5000, where the land is at -500.
    const z = low(drawn(house(), south({ belowGround: 'hidden' }), 'steps'));
    expect(z).toBeGreaterThan(-505);
    expect(z).toBeLessThan(-495);
  });

  it('hides nothing where no terrain gives it a ground line', () => {
    const m = house();
    m.terrains = {};
    expect(low(drawn(m, south({ belowGround: 'hidden' }), 'house'))).toBe(-2500);
  });

  it('reads the finished ground where the site has one: a garage dug into the slope shows', () => {
    const m = house();
    m.terrains.t2 = { id: 't2', name: 'Drive', ground: 'finished', boundary: [[-5000, -10000, -2000], [15000, -10000, -2000], [15000, 1000, -2000], [-5000, 1000, -2000]], points: {}, contours: {}, regions: {} };
    expect(low(drawn(m, south({ belowGround: 'hidden' }), 'house'))).toBeCloseTo(-2000, 3);
  });

  it('new elevations hide, and a terrain surface in front leaves no line under the ground line', () => {
    const m = house();
    let n = 0;
    addFourElevations(m, { makeId: (p) => `${p}-${++n}` });
    const lines = Object.values(m.sectionLines);
    expect(lines.length).toBe(4);
    expect(lines.every((l) => l.belowGround === 'hidden')).toBe(true);
    expect(low(drawn(m, south({ belowGround: 'hidden' }), 't1'))).toBeGreaterThanOrEqual(-1e-6);
  });

  it('a tree behind the house stops at the ground line, one before it stands on its own ground', () => {
    const m = site();
    box(m, 'house', [0, 0, 1000, 1000], 0);
    // Behind the house the land falls again, and the view leaves the terrain's layer out: nothing but its ground line hides the foot of the tree there.
    m.terrains.t1.boundary = [[-5000, -10000, -1000], [15000, -10000, -1000], [15000, 0, 0], [15000, 10000, -1000], [-5000, 10000, -1000], [-5000, 0, 0]];
    m.terrains.t1.layerId = 'land';
    const tree = (id: string, x: number, y: number): void =>
      void ((m.plants ??= {})[id] = { id, speciesId: 'acer-nigrum', form: 'tree', position: [x, y], height: 8000, spread: 3000, trunkDiameter: 300, seed: 1, levelId: Object.keys(m.levels)[0] } as never);
    tree('back', 9000, 8000);
    tree('front', 5000, -6000);
    const foot = (line: SectionLine, id: string): number => low(buildSectionScene(m, line, { land: true }).plants!.filter((p) => p.id === id).flatMap((p) => p.segments));
    expect(foot(south(), 'back')).toBeLessThan(-700);
    expect(foot(south({ belowGround: 'hidden' }), 'back')).toBeGreaterThan(-1);
    expect(foot(south({ belowGround: 'hidden' }), 'front')).toBeCloseTo(foot(south(), 'front'), 6);
  });
});

describe('the side edge of a terrain', () => {
  const earth = sectionEarth([{ chains: [[[0, 0], [10000, 1000]]], earth: true }]);
  it('leaves no line hanging where the section runs past it', () => {
    for (const off of [0, 1e-4, -1e-4]) {
      expect(aboveGround([[[10000 + off, 1000], [10000 + off, 800]]], earth)).toEqual([]);
      expect(aboveGround([[[off, 0], [off, -300]]], earth)).toEqual([]);
    }
  });
  it('keeps what rises over the edge, at its own place', () => {
    const [s, ...rest] = aboveGround([[[10000, -500], [10000, 3000]]], earth);
    expect(rest).toEqual([]);
    expect(s[0][0]).toBe(10000);
    expect(s[0][1]).toBeCloseTo(1000, 0);
    expect(s[1]).toEqual([10000, 3000]);
  });
});

describe('cut bodies that touch', () => {
  const region = (x0: number, y0: number, x1: number, y1: number) => ({ outer: rect(x0, y0, x1, y1), holes: [] });
  const length = (segs: Seg[]): number => segs.reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);

  it('share a thin line, and the heavy pen goes round them', () => {
    const [stone, slab] = cutPenLines([region(0, 100, 1000, 130), region(0, 0, 1000, 100)], 50);
    expect(stone.joints).toEqual([[[0, 100], [1000, 100]]]);
    expect(length(slab.joints)).toBeCloseTo(1000, 6);
    expect(stone.outer).toHaveLength(1);
    expect(stone.outer[0].closed).toBe(false);
    expect(stone.outer[0].points).toEqual([[1000, 100], [1000, 130], [0, 130], [0, 100]]);
  });

  it('only over the length in which they touch', () => {
    const [slab] = cutPenLines([region(0, 0, 1000, 100), region(400, 100, 600, 900)], 20);
    expect(slab.joints).toHaveLength(1);
    expect(slab.joints[0].map((p) => Math.round(p[0])).sort((a, b) => a - b)).toEqual([400, 600]);
  });

  it('one that stands alone, and every one on a smaller drawing, keeps its whole outline', () => {
    const apart = [region(0, 0, 100, 100), region(150, 0, 250, 100)];
    const touching = [region(0, 0, 100, 100), region(100, 0, 200, 100)];
    for (const lines of [cutPenLines(apart, 50), cutPenLines(touching, 100)])
      for (const l of lines) expect([l.joints, l.outer.map((o) => o.closed)]).toEqual([[], [true]]);
  });

  it('print that way in plans and sections', () => {
    const m = emptyModel();
    for (const [id, x0, x1] of [['a', 0, 1000], ['b', 1000, 1200]] as const)
      m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: createPolygonProfile(m, rect(x0, 0, x1, 1000), id), holeProfileIds: [], height: 3000 };
    const levelId = Object.keys(m.levels)[0];
    m.views.p = { id: 'p', name: 'Plan', kind: 'plan', levelId, scale: 50 };
    const total = (w: number, scale = 50): number => planCutPrint(m, m.views.p, levelId, scale).strokes.filter((s) => s.weight === w).reduce((s, x) => s + length(x.segments), 0);
    expect(total(0.18)).toBeCloseTo(2000, 3);
    expect(total(0.5)).toBeCloseTo(2 * (1200 + 1000), 3);
    expect(total(0.18, 100)).toBe(0);
    m.sectionLines.sl = { id: 'sl', name: 'S', a: [-500, 500], b: [1700, 500], side: 1, viewId: 'v' } as SectionLine;
    m.views.v = { id: 'v', name: 'S', kind: 'section', scale: 50, sectionLineId: 'sl' };
    m.sheets.s = { id: 's', name: 'A', size: 'A3', viewports: { vp: { id: 'vp', viewId: 'v', sheetRect: { x: 20, y: 60, w: 300, h: 200 } } } };
    expect(sheetToSvg(m, 's').match(/<path stroke-width="0.18"/g)).toHaveLength(2);
  });
});
