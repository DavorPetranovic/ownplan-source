/**
 * Add area / Subtract area on crops, through the shared region boolean draw
 * flow: an underlay's crop (`referenceCrop`, local frame, the drawn shape taken
 * from world through the placement) and a plan drawing's crop on a sheet
 * (`drawingCrop`, model coordinates, the sheet's paper points mapped through
 * the drawing's placement). Both keep holes and refuse a result in pieces.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  LEVEL_0_ID,
  drawingModelToPaper,
  drawingPaperToModel,
  type Reference,
  type SceneModel,
} from '../src/core/index';
import { applyRegionBoolean } from '../src/core/region/dispatch';
import { drawHost } from '../src/render/scene2d/DrawOverlay';
import { driveSheetRegionDraw, sheetRegionDrawOf } from '../src/ui/sheetRegionDraw';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const xs = (r: [number, number][]) => r.map((p) => p[0]);
const ys = (r: [number, number][]) => r.map((p) => p[1]);

describe('underlay crop: Add area / Subtract area (referenceCrop)', () => {
  // A 100 x 50 px image at 10 mm per px, placed at (1000, 0): its frame is
  // world [1000, 2000] x [0, 500], local [0, 100] x [0, 50].
  const image = (extra: Partial<Reference> = {}): Reference => ({
    id: 'img',
    name: 'Photo',
    kind: 'image',
    image: { mime: 'image/png', data: '', width: 100, height: 50 },
    placement: { x: 1000, y: 0, scale: 10, rotation: 0 },
    ...extra,
  });
  const ref = () => s().model.references.img;
  beforeEach(() => {
    const m = emptyModel();
    m.references.img = image();
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, notice: null });
  });

  it('Subtract area on an uncropped underlay carves its frame into a crop (local frame), one undo step', () => {
    s().startRegionSubtract({ kind: 'referenceCrop', id: 'img' });
    expect(s().draw?.mode).toBe('regionSubtract');
    s().closeDraw([[1800, -100], [2100, -100], [2100, 600], [1800, 600]]);
    const clip = ref().clip!;
    expect(Math.max(...xs(clip.outer))).toBeCloseTo(80, 6);
    expect(Math.min(...xs(clip.outer))).toBeCloseTo(0, 6);
    expect(Math.max(...ys(clip.outer))).toBeCloseTo(50, 6);
    expect(clip.holes).toEqual([]);
    s().undo();
    expect(ref().clip).toBeUndefined();
  });

  it('Add area merges into the crop, and a cut inside becomes a hole', () => {
    useStore.setState({ model: { ...s().model, references: { img: image({ clip: { outer: [[0, 0], [50, 0], [50, 50], [0, 50]], holes: [] } }) } } });
    s().startRegionAdd({ kind: 'referenceCrop', id: 'img' });
    s().closeDraw([[1400, 0], [1700, 0], [1700, 500], [1400, 500]]);
    expect(Math.max(...xs(ref().clip!.outer))).toBeCloseTo(70, 6);
    s().startRegionSubtract({ kind: 'referenceCrop', id: 'img' });
    s().closeDraw([[1100, 100], [1200, 100], [1200, 200], [1100, 200]]);
    const holes = ref().clip!.holes;
    expect(holes).toHaveLength(1);
    expect(Math.min(...xs(holes[0]))).toBeCloseTo(10, 6);
    expect(Math.max(...ys(holes[0]))).toBeCloseTo(20, 6);
  });

  it('maps the drawn shape through a rotated placement', () => {
    // Rotated 90 degrees about its origin: local +x runs along world +y.
    useStore.setState({ model: { ...s().model, references: { img: image({ placement: { x: 0, y: 0, scale: 10, rotation: 90 } }) } } });
    s().startRegionSubtract({ kind: 'referenceCrop', id: 'img' });
    // World y in [800, 1100] is local x in [80, 110]: the far end of the frame goes.
    s().closeDraw([[-600, 800], [100, 800], [100, 1100], [-600, 1100]]);
    expect(Math.max(...xs(ref().clip!.outer))).toBeCloseTo(80, 6);
    expect(Math.max(...ys(ref().clip!.outer))).toBeCloseTo(50, 6);
  });

  it('refuses a result in pieces and a total cut, with the underlay named, leaving the model as it was', () => {
    const before = s().model;
    s().startRegionSubtract({ kind: 'referenceCrop', id: 'img' });
    s().closeDraw([[1400, -100], [1500, -100], [1500, 600], [1400, 600]]);
    expect(s().model).toBe(before);
    expect(s().notice).toBe('That would split the outline into pieces, or cut a hole it cannot keep.');
    s().startRegionSubtract({ kind: 'referenceCrop', id: 'img' });
    s().closeDraw([[900, -100], [2100, -100], [2100, 600], [900, 600]]);
    expect(s().model).toBe(before);
    expect(s().notice).toBe('That would remove the whole underlay.');
  });

  it('a vector underlay with no crop starts from the drawn bounds the target carries', () => {
    const m: SceneModel = emptyModel();
    m.references.dxf = { id: 'dxf', name: 'Survey', kind: 'dxf', placement: { x: 0, y: 0, scale: 1, rotation: 0 } };
    const cut: [number, number][] = [[800, -10], [1200, -10], [1200, 600], [800, 600]];
    // The DXF not read yet: no frame, refused.
    expect(applyRegionBoolean(m, { kind: 'referenceCrop', id: 'dxf' }, 'subtract', cut).ok).toBe(false);
    const bounds = { min: [0, 0] as [number, number], max: [1000, 500] as [number, number] };
    expect(applyRegionBoolean(m, { kind: 'referenceCrop', id: 'dxf', bounds }, 'subtract', cut).ok).toBe(true);
    expect(Math.max(...xs(m.references.dxf.clip!.outer))).toBeCloseTo(800, 6);
  });
});

describe('drawing crop: Add area / Subtract area (drawingCrop)', () => {
  let sheetId = '';
  let vpId = '';
  beforeEach(() => {
    const m = emptyModel();
    // Level content from (0, 0) to (5000, 3000): the placement origin is (0, 0).
    m.edges.e1 = { id: 'e1', start: [0, 0], end: [5000, 0] };
    m.edges.e2 = { id: 'e2', start: [0, 0], end: [0, 3000] };
    m.edges.e3 = { id: 'e3', start: [5000, 0], end: [5000, 3000] };
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, notice: null });
    const viewId = s().addView('plan', 'Plan', { levelId: LEVEL_0_ID, scale: 100 });
    sheetId = s().addSheet('A1');
    // 50 x 30 paper mm at 1:100 frames the 5000 x 3000 model.
    vpId = s().addViewport(sheetId, viewId, { x: 20, y: 60, w: 50, h: 30 })!;
  });
  const vp = () => s().model.sheets[sheetId].viewports[vpId];
  const target = () => ({ kind: 'drawingCrop' as const, sheetId, viewportId: vpId });

  it('paper and model map through the placement (origin and scale), both ways', () => {
    const m = s().model;
    const view = m.views[vp().viewId];
    expect(drawingPaperToModel(m, view, vp(), [20, 60])).toEqual([0, 0]);
    expect(drawingPaperToModel(m, view, vp(), [60, 75])).toEqual([4000, 1500]);
    // A point off the frame maps too (a cutter may start outside the drawing).
    expect(drawingPaperToModel(m, view, vp(), [80, 50])).toEqual([6000, -1000]);
    expect(drawingModelToPaper(m, view, vp(), [4000, 1500])).toEqual([60, 75]);
  });

  it('runs on the sheet: the plan neither draws it nor shows its HUD', () => {
    s().startRegionAdd(target());
    expect(drawHost(s().draw)).toBe('sheet');
    expect(sheetRegionDrawOf(s(), sheetId)).toBe(s().draw);
    expect(sheetRegionDrawOf(s(), 'other')).toBeNull();
    s().startRegionAdd({ kind: 'filledRegion', id: 'f' });
    expect(drawHost(s().draw)).toBe('plan');
  });

  it('Subtract area carves the frame into a crop in model coordinates; Add area merges it back', () => {
    s().startRegionSubtract(target());
    expect(s().palette).toBeNull();
    s().closeDraw([[4000, -100], [6000, -100], [6000, 3100], [4000, 3100]]);
    expect(Math.max(...xs(vp().clip!.outer))).toBeCloseTo(4000, 6);
    s().startRegionAdd(target());
    s().closeDraw([[3500, 0], [5000, 0], [5000, 3000], [3500, 3000]]);
    expect(Math.max(...xs(vp().clip!.outer))).toBeCloseTo(5000, 6);
  });

  it('a cut inside the drawing becomes a hole; a cut through it is refused with the drawing named', () => {
    s().startRegionSubtract(target());
    s().closeDraw([[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]]);
    expect(vp().clip!.holes).toHaveLength(1);
    const before = s().model;
    s().startRegionSubtract(target());
    s().closeDraw([[2500, -100], [3000, -100], [3000, 3100], [2500, 3100]]);
    expect(s().model).toBe(before);
    expect(s().notice).toBe('That would split the outline into pieces, or cut a hole it cannot keep.');
    s().startRegionAdd(target());
    s().closeDraw([[9000, 0], [9500, 0], [9500, 500], [9000, 500]]);
    expect(s().notice).toBe('Added area must overlap the drawing.');
  });

  it('a rectangle drawn on the paper lands in model coordinates (the sheet drives the cursor through the placement)', () => {
    s().startRegionSubtract(target());
    s().setDrawShape('rectangle');
    // 4 screen px per paper mm: 0.04 px per model mm at 1:100.
    const a = driveSheetRegionDraw(s(), [60, 50], 4, false)!;
    expect(a.cursor).toEqual([4000, -1000]);
    expect(a.zoom).toBeCloseTo(0.04, 9);
    s().addDrawPoint(a.cursor);
    driveSheetRegionDraw(s(), [80, 100], 4, false);
    s().commitDrawShape();
    expect(s().draw).toBeNull();
    expect(Math.max(...xs(vp().clip!.outer))).toBeCloseTo(4000, 6);
    expect(Math.min(...ys(vp().clip!.outer))).toBeCloseTo(0, 6);
  });

  it('the cursor snaps to a boundary corner within the sheet pick tolerance', () => {
    s().startRegionAdd(target());
    // 1 paper mm off the frame's lower-right corner (70, 60) is 4 px: snapped.
    expect(driveSheetRegionDraw(s(), [71, 60.5], 4, false)!.cursor).toEqual([5000, 0]);
    // 5 paper mm off is 20 px: free.
    expect(driveSheetRegionDraw(s(), [75, 60], 4, false)!.cursor).toEqual([5500, 0]);
  });

  it('the arrow-key axis lock holds the cursor on the sheet too', () => {
    s().startRegionAdd(target());
    s().addDrawPoint([5500, 0]);
    s().toggleAxisLock('x');
    const c = driveSheetRegionDraw(s(), [85, 65], 4, false)!.cursor;
    expect(c[0]).toBeCloseTo(6500, 6);
    expect(c[1]).toBe(0);
    expect(s().draw!.dy).toBe(0);
  });
});
