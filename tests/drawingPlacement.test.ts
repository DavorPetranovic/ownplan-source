/**
 * Drawings sit centred in their frames at their scale and stay there (v129):
 * a kilometre of site round a house, a model that grows after a drawing is
 * placed, a section line that moves, and crops of cuts and 3D views.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createPolygonProfile,
  deserializeModel,
  drawingFrameRect,
  drawingOrigin,
  emptyModel,
  fitDrawing,
  PAPER_SIZES_MM,
  placeModelPointOnPaper,
  planContentBounds,
  planPlacementOrigin,
  serializeModel,
  sheetToDxf,
  sheetToSvg,
  sheetsToPdf,
  type Id,
  type SceneModel,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { ELEVATION_MARKER_MM, elevationMarkerGlyph } from '../src/core/view/elevations';
import { textHalfExtents } from '../src/core/annotation/textBackground';
import { runCommitPasses } from '../src/core/commitPipeline';
import { useStore } from '@state/store';

const INITIAL = useStore.getState();
afterEach(() => useStore.setState(INITIAL, true));
const s = () => useStore.getState();
const A1 = PAPER_SIZES_MM.A1;

const slab = (m: SceneModel, id: Id, x0: number, y0: number, x1: number, y1: number, height: number, base = 0): void => {
  const outerProfileId = createPolygonProfile(m, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], id);
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId, holeProfileIds: [], height, ...(base ? { baseOffset: base } : {}) };
};

/** A 10 x 6 m house, with or without a river 1.2 km long beside it. */
const house = (river = false): SceneModel => {
  const m = emptyModel();
  slab(m, 'house', 0, 0, 10_000, 6000, 3000);
  if (river) slab(m, 'river', -600_000, -40_000, 600_000, -30_000, 200);
  m.views.plan = { id: 'plan', name: 'Ground floor', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.sectionLines.cut = { id: 'cut', a: [-2000, 3000], b: [12_000, 3000], side: 1, name: 'A', viewId: 'cut' };
  m.views.cut = { id: 'cut', name: 'Section A', kind: 'section', sectionLineId: 'cut', scale: 100 };
  m.sheets.s1 = { id: 's1', name: 'Drawings', size: 'A1', viewports: {} };
  m.sheetOrder = ['s1'];
  return m;
};
const load = (m: SceneModel): void => void s().loadJson(serializeModel(m));

/** Paper position of a drawing point in a placed drawing. */
const paper = (p: Vec2, id: Id, m = s().model): Vec2 => {
  const vp = m.sheets.s1.viewports[id];
  const view = m.views[vp.viewId];
  return placeModelPointOnPaper(p, drawingOrigin(m, view, vp)!, view.scale, vp.sheetRect);
};
const middle = (r: { x: number; y: number; w: number; h: number }): Vec2 => [r.x + r.w / 2, r.y + r.h / 2];
const near = (a: Vec2, b: Vec2): void => {
  expect(a[0]).toBeCloseTo(b[0], 3);
  expect(a[1]).toBeCloseTo(b[1], 3);
};

describe.each([20, 50, 100, 200])('a drawing placed at 1:%i', (scale) => {
  it('is centred in its frame, a known length measuring true on paper', () => {
    const m = house();
    for (const v of Object.values(m.views)) v.scale = scale;
    load(m);
    const id = s().addDrawing('s1', 'plan')!;
    const r = s().model.sheets.s1.viewports[id].sheetRect;
    near(paper([5000, 3000], id), middle(r));
    const a = paper([0, 0], id);
    const b = paper([10_000, 0], id);
    expect(b[0] - a[0]).toBeCloseTo(10_000 / scale, 6);
    // Inside the frame, and the frame inside the page.
    expect(a[0]).toBeGreaterThan(r.x);
    expect(b[0]).toBeLessThan(r.x + r.w);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.x + r.w).toBeLessThanOrEqual(A1.width);
  });
});

describe('a wide site', () => {
  it('frames the house on a plan and in a section, not the far end of the river', () => {
    const m = house(true);
    for (const id of ['plan', 'cut']) {
      const { size, center } = fitDrawing(m, m.views[id], A1);
      expect(size.w).toBeLessThan(200);
      expect(Math.abs(center![0])).toBeLessThan(10_001);
    }
    expect(fitDrawing(m, m.views.plan, A1).center).toEqual([5000, 3000]);
  });
  it('takes the whole of it where it fits the page', () => {
    const m = house(true);
    m.views.plan.scale = 2000;
    expect(fitDrawing(m, m.views.plan, A1).size.w).toBeGreaterThan(600);
  });
});

describe('what stands at the edge of a drawing', () => {
  it('frames a marker head near a plan whole, and leaves a far one out', () => {
    const m = house();
    const bare = fitDrawing({ ...m, sectionLines: {} }, m.views.plan, A1).size;
    // The line reaches 2 m past the house: its heads stand at 20 mm on paper.
    expect(fitDrawing(m, m.views.plan, A1).size.w).toBeGreaterThan(bare.w + 40);
    m.sectionLines.cut = { ...m.sectionLines.cut, a: [-12_000, 3000], b: [22_000, 3000] };
    expect(fitDrawing(m, m.views.plan, A1).size.w).toBeCloseTo(bare.w, 6);
  });
  it('leaves the storey names room at the left of a section, and the scale bar above', () => {
    const m = house();
    const { size, center } = fitDrawing(m, m.views.cut, A1);
    const left = center![0] - (size.w / 2) * 100;
    const top = center![1] + (size.h / 2) * 100;
    // The house starts 2 m along the line and is 3 m high.
    expect(2000 - left).toBeGreaterThan(1500);
    expect(top - 3000).toBeGreaterThanOrEqual(1000);
  });
});

describe('a placed drawing stays still', () => {
  const grow = (): void => {
    s().addText([-30_000, -20_000], 'Gate');
  };

  it('when the model grows on its far side', () => {
    load(house());
    const id = s().addDrawing('s1', 'plan')!;
    const was = paper([0, 0], id);
    const m = structuredClone(s().model) as SceneModel;
    slab(m, 'shed', -30_000, -20_000, -25_000, -15_000, 2400);
    near(paper([0, 0], id, m), was);
  });

  it('when it was placed before v129: the first edit stores where it is', () => {
    const m = house();
    m.sheets.s1.viewports.old = { id: 'old', viewId: 'plan', sheetRect: { x: 100, y: 100, w: 300, h: 200 }, number: '1' };
    load(m);
    expect(s().model.sheets.s1.viewports.old.center).toBeUndefined();
    const was = paper([0, 0], 'old');
    near(was, [100, 100]);
    grow();
    expect(s().model.sheets.s1.viewports.old.center).toEqual([15_000, 10_000]);
    near(paper([0, 0], 'old'), was);
    s().undo();
    expect(s().model.sheets.s1.viewports.old.center).toBeUndefined();
  });

  it('when only sheets and views change, nothing is stored', () => {
    const m = house();
    m.sheets.s1.viewports.old = { id: 'old', viewId: 'plan', sheetRect: { x: 100, y: 100, w: 300, h: 200 }, number: '1' };
    load(m);
    s().renameSheet('s1', 'Plans');
    expect(s().model.sheets.s1.viewports.old.center).toBeUndefined();
  });

  it('on the same part of the building when its section line is made longer', () => {
    load(house());
    const id = s().addDrawing('s1', 'cut')!;
    // The house's left edge, 2 m from the line's start.
    const was = paper([2000, 0], id);
    const before = s().model;
    const longer = { ...before, sectionLines: { cut: { ...before.sectionLines.cut, a: [-7000, 3000] as Vec2 } } };
    const { next } = runCommitPasses(before, longer, {});
    near(paper([7000, 0], id, next), was);
  });
});

describe('a crop', () => {
  beforeEach(() => load(house()));
  it('cuts a section at its ring and leaves what is inside where it was', () => {
    const id = s().addDrawing('s1', 'cut')!;
    const was = paper([4000, 0], id);
    s().setViewportClip('s1', id, { outer: [[3000, -500], [6000, -500], [6000, 2500], [3000, 2500]], holes: [] });
    near(paper([4000, 0], id), was);
    const f = drawingFrameRect(s().model, s().model.sheets.s1.viewports[id]);
    expect(f.w).toBeCloseTo(30, 6);
    expect(f.h).toBeCloseTo(30, 6);
    expect(sheetToSvg(s().model, 's1')).toContain('clip-path=');
    const again = deserializeModel(serializeModel(s().model));
    expect(again.sheets.s1.viewports[id].clip!.outer).toHaveLength(4);
  });

  it('cuts a 3D view on one side and leaves what is inside where it was, in the SVG, the PDF and the DXF', () => {
    const m = house();
    m.views.v3 = { id: 'v3', name: 'Garden side', kind: '3d', scale: 100, camera3d: { position: [5000, -20_000, 1500], target: [5000, 3000, 1500] } };
    m.sheets.s1.viewports.d = { id: 'd', viewId: 'v3', sheetRect: { x: 100, y: 100, w: 200, h: 120 }, number: '1' };
    // One line 10 mm right of the middle of the picture, 20 mm high.
    const view3d = { v3: new Float32Array([1000, 0, 1000, 2000]) };
    const cropped = structuredClone(m) as SceneModel;
    cropped.sheets.s1.viewports.d.clip = { outer: [[-10_000, -6000], [4000, -6000], [4000, 6000], [-10_000, 6000]], holes: [] };
    const svg = (x: SceneModel) => /<path d="(M[^"]+)"[/]><[/]g>/.exec(sheetToSvg(x, 's1', undefined, undefined, { view3d }))![1];
    expect(svg(m)).toMatch(/^M210[.]000 /);
    expect(svg(cropped)).toBe(svg(m));
    const at = (210 * 72) / 25.4;
    const pdf = (x: SceneModel) => new TextDecoder('latin1').decode(sheetsToPdf(x, ['s1'], undefined, undefined, { view3d }));
    for (const x of [m, cropped]) expect(pdf(x)).toContain(`${at.toFixed(2)} `);
    const line = (x: SceneModel) => sheetToDxf(x, 's1', { view3d }).split(/[^-0-9.]+/).filter((n) => Math.abs(Number(n) - 210) < 1e-6).length;
    expect(line(m)).toBeGreaterThan(0);
    expect(line(cropped)).toBe(line(m));
  });

  it('goes with the drawing to another sheet', () => {
    const id = s().addDrawing('s1', 'plan')!;
    s().setViewportClip('s1', id, { outer: [[0, 0], [5000, 0], [5000, 3000], [0, 3000]], holes: [] });
    const sheet2 = s().addSheet('A1', 'More');
    s().moveDrawingToSheet('s1', id, sheet2);
    const vp = Object.values(s().model.sheets[sheet2].viewports)[0];
    const f = drawingFrameRect(s().model, vp);
    expect(f.w).toBeCloseTo(50, 6);
    expect(f.x).toBeGreaterThanOrEqual(0);
  });
});

describe('Fit frame', () => {
  it('brings an old drawing placed by a far corner back to the house, crop and all', () => {
    const m = house(true);
    m.sheets.s1.viewports.old = { id: 'old', viewId: 'plan', sheetRect: { x: 100, y: 100, w: 300, h: 200 }, number: '1' };
    load(m);
    expect(Math.abs(paper([0, 0], 'old')[0])).toBeGreaterThan(5000);
    expect(s().fitDrawingFrame('s1', 'old')).toBe(true);
    const vp = s().model.sheets.s1.viewports.old;
    near(paper([5000, 3000], 'old'), middle(vp.sheetRect));
    near(middle(vp.sheetRect), [250, 200]);
  });
});

describe('plans placed before v129', () => {
  it('stay where they were beside a marker that looks east or west', () => {
    const m = house();
    // A marker at the left edge looking at the west face: before v129 its name stood behind the circle, 5 + 1.6 x 3 paper mm or so away.
    m.sectionLines.west = { id: 'west', a: [-3000, 5000], b: [-3000, 1000], side: 1, name: 'West elevation', marker: 'elevation', viewId: 'west' };
    const g = elevationMarkerGlyph(m.sectionLines.west, 100)!;
    expect(g.label.at[0]).not.toBeCloseTo(g.labelWas[0], 0);
    expect(g.labelWas[1]).toBeCloseTo(g.center[1], 6);
    expect(Math.abs(g.labelWas[0] - g.center[0])).toBeCloseTo((ELEVATION_MARKER_MM.radius + ELEVATION_MARKER_MM.text * 1.6) * 100, 6);
    const half = textHalfExtents('West elevation', ELEVATION_MARKER_MM.text)[0] * 100;
    const left = Math.min(g.labelWas[0] - half, ...g.circle.map((p) => p[0]), ...g.pointer.map((p) => p[0]));
    expect(planPlacementOrigin(m, m.views.plan)![0]).toBeCloseTo(left, 0);
    // What a new drawing is fitted to holds the name where it prints now.
    expect(planContentBounds(m, 'level-0', m.views.plan)!.min[0]).toBeLessThanOrEqual(g.label.at[0] - half + 1);
  });
});
