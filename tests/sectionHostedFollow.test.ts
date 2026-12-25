// @vitest-environment jsdom
/**
 * Annotations hosted on a section or elevation keep their world point when
 * the marker flips its viewing side or slides (every hosted kind, every view
 * of the line, one undo step).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  dimensionGeometry,
  sectionAnnotationPrintSet,
  sectionPlaneOf,
  type Annotation,
  type DimensionAnno,
  type Id,
  type SectionLine,
  type TextAnno,
} from '../src/core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
type Vec2 = [number, number];

const HOST = 'view-sec';
const HOST2 = 'view-sec-2';
const LINE = 'line-sec';

const HOSTED: Annotation[] = [
  { id: 'dimLevel', kind: 'dimension', dimType: 'aligned', a: { point: [1000, 0] }, b: { point: [6000, 200] }, direction: 0, offset: 700, hostViewId: HOST },
  { id: 'dimPlumb', kind: 'dimension', dimType: 'aligned', a: { point: [1000, 0] }, b: { point: [1200, 2700] }, direction: Math.PI / 2, hostViewId: HOST },
  { id: 'dimSlope', kind: 'dimension', dimType: 'aligned', a: { point: [1000, 2700] }, b: { point: [4000, 4000] }, direction: 0.4, offset: 500, hostViewId: HOST },
  { id: 'dimFree', kind: 'dimension', dimType: 'aligned', a: { point: [1000, 2700] }, b: { point: [4000, 4000] }, hostViewId: HOST2 },
  { id: 'note', kind: 'text', position: [3000, 3200], text: 'BRICK', rotation: 0.3, leaders: [{ points: [[2500, 3000], [2000, 1500]] }], hostViewId: HOST },
  { id: 'noteUp', kind: 'text', position: [3000, 3200], text: 'UP', rotation: Math.PI / 2, hostViewId: HOST },
  { id: 'key', kind: 'keynote', keynoteId: 'k', position: [3500, 3600], leaders: [{ points: [[2400, 2000]] }], hostViewId: HOST },
  { id: 'legend', kind: 'legend', position: [9000, 3000], hostViewId: HOST },
  { id: 'cloud', kind: 'revisionCloud', points: [[7000, 200], [9000, 200], [9000, 2600]], revision: 'B', position: [9500, 3000], hostViewId: HOST },
  { id: 'tag', kind: 'elementTag', target: { kind: 'wall', id: 'w' }, position: [500, 1500], leaders: [{ points: [[700, 900]] }], hostViewId: HOST2 },
  { id: 'lvl', kind: 'levelMarker', hostViewId: HOST, position: [-500, 2700] },
  { id: 'ang', kind: 'angleDim', hostViewId: HOST, vertex: [1000, 0], a: [2000, 0], b: [2000, 800] },
  { id: 'lvlDim', kind: 'levelDim', hostViewId: HOST, h: 6000, points: [{ v: 0 }, { v: 2700 }] },
];

/** Every (h, v) point an annotation stores, in a fixed order. */
const pointsOf = (a: Annotation): Vec2[] => {
  switch (a.kind) {
    case 'dimension':
      // An aligned dimension may run the other way round: end order is not part of it.
      return a.direction === undefined ? [a.a.point!, a.b.point!].sort((p, q) => p[1] - q[1]) : [a.a.point!, a.b.point!];
    case 'angleDim':
      return [a.vertex, a.a, a.b];
    case 'levelDim':
      return a.points.map((p): Vec2 => [a.h, p.v]);
    case 'revisionCloud':
      return [a.position, ...a.points];
    case 'text':
    case 'keynote':
    case 'elementTag':
      return [a.position, ...(a.leaders ?? []).flatMap((l) => l.points)];
    case 'legend':
    case 'levelMarker':
      return [a.position];
    default:
      throw new Error(a.kind);
  }
};

/** A section-frame point as (x, y, z). */
const world = (line: SectionLine, [h, v]: Vec2): [number, number, number] => {
  const p = sectionPlaneOf(line)!;
  return [p.origin[0] + p.h[0] * h, p.origin[1] + p.h[1] * h, v];
};
/** Distance along the line's own (unsided) direction from the plan origin, and the height. */
const along = (line: SectionLine, q: Vec2): Vec2 => {
  const w = world(line, q);
  const dx = line.b[0] - line.a[0];
  const dy = line.b[1] - line.a[1];
  const len = Math.hypot(dx, dy);
  return [(w[0] * dx + w[1] * dy) / len, w[2]];
};

const setup = (a: Vec2 = [0, 4000], b: Vec2 = [10000, 4000], marker?: SectionLine['marker']) => {
  const annotations: Record<Id, Annotation> = {};
  for (const x of HOSTED) annotations[x.id] = structuredClone(x);
  annotations.plan = { id: 'plan', kind: 'text', position: [3000, 3200], text: 'PLAN', levelId: 'level-0' };
  annotations.other = { id: 'other', kind: 'text', position: [3000, 3200], text: 'OTHER', hostViewId: 'view-other' };
  const m = s().model;
  useStore.setState({
    model: {
      ...m,
      annotations,
      walls: { w: { id: 'w', name: 'W', baseline: [[0, 0], [5000, 0]], justification: 'center', thickness: 200, height: 2700 } },
      views: {
        ...m.views,
        [HOST]: { id: HOST, name: 'S', kind: 'section', scale: 100, sectionLineId: LINE },
        [HOST2]: { id: HOST2, name: 'S2', kind: 'section', scale: 50, sectionLineId: LINE },
        'view-other': { id: 'view-other', name: 'O', kind: 'section', scale: 100, sectionLineId: 'line-other' },
      },
      sectionLines: {
        [LINE]: { id: LINE, name: 'S', a, b, side: 1, viewId: HOST, ...(marker ? { marker } : {}) },
        'line-other': { id: 'line-other', name: 'O', a: [0, 0], b: [1, 0], side: 1, viewId: 'view-other' },
      },
      sheets: { sh: { id: 'sh', name: 'A', size: 'A3', viewports: { vp: { id: 'vp', viewId: HOST, sheetRect: { x: 1, y: 2, w: 3, h: 4 } } } } },
    },
  });
};

const snapshot = (): Record<Id, Vec2[]> => {
  const { model } = s();
  return Object.fromEntries(
    HOSTED.map((x) => [x.id, pointsOf(model.annotations[x.id]).map((p) => along(model.sectionLines[LINE], p))]),
  );
};

const expectSame = (before: Record<Id, Vec2[]>): void => {
  const after = snapshot();
  for (const id of Object.keys(before))
    before[id].forEach((p, i) => {
      expect(after[id][i][0], `${id} point ${i} along`).toBeCloseTo(p[0], 6);
      expect(after[id][i][1], `${id} point ${i} height`).toBeCloseTo(p[1], 6);
    });
};

/** Order points along the line, then by height, to the nearest mm. */
const byPlace = (p: Vec2, q: Vec2): number => Math.round(p[0]) - Math.round(q[0]) || p[1] - q[1];

const slide = (dx: number, dy: number): void => {
  s().startMoveSectionLine(LINE);
  s().setMoveBase([0, 0]);
  s().setMoveDelta('x', dx);
  s().setMoveDelta('y', dy);
  s().commitMove();
};

describe('hosted annotations follow their section line', () => {
  it('flip keeps every kind on its world point, in one undo step', () => {
    setup();
    const start = structuredClone(s().model.annotations);
    const sheets = s().model.sheets;
    const before = snapshot();
    s().flipSectionLineSide(LINE);
    expect(s().model.sectionLines[LINE].side).toBe(-1);
    expectSame(before);
    // Plan notes, other lines' notes and the sheets are left alone (the section's drawing stores where it sits, v129).
    expect(s().model.annotations.plan).toEqual(start.plan);
    expect(s().model.annotations.other).toEqual(start.other);
    expect(Object.keys(s().model.sheets)).toEqual(Object.keys(sheets));
    expect(s().model.sheets.sh.viewports.vp).toMatchObject(sheets.sh.viewports.vp);
    s().undo();
    expect(s().model.annotations).toEqual(start);
    expect(s().model.sectionLines[LINE].side).toBe(1);
  });

  it('a slide along, across and on the diagonal keeps every kind on its world point', () => {
    for (const [a, b, d] of [
      [[0, 4000], [10000, 4000], [1500, 2000]],
      [[0, 4000], [10000, 4000], [-3300, 0]],
      [[1000, 1000], [7000, 9000], [700, -250]],
    ] as [Vec2, Vec2, Vec2][]) {
      for (const marker of [undefined, 'interior', 'elevation'] as const) {
        setup(a, b, marker);
        const start = structuredClone(s().model.annotations);
        const before = snapshot();
        slide(d[0], d[1]);
        expect(s().model.sectionLines[LINE].a[0]).toBeCloseTo(a[0] + d[0], 9);
        expectSame(before);
        s().undo();
        expect(s().model.annotations).toEqual(start);
      }
    }
  });

  it('a slide on a flipped line compensates in the flipped frame', () => {
    setup();
    s().flipSectionLineSide(LINE);
    const before = snapshot();
    slide(1500, 2000);
    expectSame(before);
  });

  it('a slide square to the line leaves the stored points as they are', () => {
    setup();
    const start = structuredClone(s().model.annotations);
    slide(0, 2500);
    expect(s().model.annotations).toEqual(start);
  });

  it('a flipped dimension keeps its line, its figure side and its reading direction', () => {
    setup();
    const geoOf = (id: Id) => {
      const { model } = s();
      const g = dimensionGeometry(model, model.annotations[id] as DimensionAnno)!;
      return [g.a2, g.b2].map((p) => along(model.sectionLines[LINE], p));
    };
    const ids = ['dimLevel', 'dimPlumb', 'dimSlope', 'dimFree'];
    const before = ids.map(geoOf);
    s().flipSectionLineSide(LINE);
    ids.forEach((id, i) => {
      // Either end order: the same segment in the world.
      const got = geoOf(id).sort(byPlace);
      const want = [...before[i]].sort(byPlace);
      got.forEach((p, k) => {
        expect(p[0], `${id} line`).toBeCloseTo(want[k][0], 6);
        expect(p[1], `${id} line`).toBeCloseTo(want[k][1], 6);
      });
    });
    // Level and plumb dimensions keep their direction; a slope leans the other way.
    const dir = (id: Id) => (s().model.annotations[id] as DimensionAnno).direction!;
    expect(dir('dimLevel')).toBe(0);
    expect(dir('dimPlumb')).toBeCloseTo(Math.PI / 2, 12);
    expect(dir('dimSlope')).toBeCloseTo(-0.4, 12);
    // Text reads the right way up: never mirrored, a vertical note stays vertical.
    expect((s().model.annotations.note as TextAnno).rotation).toBeCloseTo(-0.3, 12);
    expect((s().model.annotations.noteUp as TextAnno).rotation).toBeCloseTo(Math.PI / 2, 12);
    const texts = sectionAnnotationPrintSet(s().model, s().model.views[HOST]).texts;
    expect(texts.map((t) => t.text)).toContain('BRICK');
    for (const t of texts) expect(Math.abs(t.rotation ?? 0)).toBeLessThanOrEqual(Math.PI / 2 + 1e-9);
  });

  it('two flips draw what was there', () => {
    setup();
    const print = () => JSON.stringify(sectionAnnotationPrintSet(s().model, s().model.views[HOST]));
    const before = print();
    s().flipSectionLineSide(LINE);
    s().flipSectionLineSide(LINE);
    expect(print()).toBe(before);
  });
});
