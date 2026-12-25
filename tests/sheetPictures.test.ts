/**
 * 3D views printed as pictures (v129): the choice on the drawing, the stored
 * picture, when it counts as out of date, and the PDF, SVG and DXF.
 */
import './ui/indexedDBStub'; // must load before @state/store
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createPolygonProfile,
  deserializeModel,
  drawingFrameRect,
  drawingPicture,
  drawingTakesCrop,
  emptyModel,
  pictureFit,
  pictureSize,
  pictureState,
  pictureStamp,
  serializeModel,
  sheetToDxf,
  sheetToSvg,
  sheetsToPdf,
  type SceneModel,
  type SheetPicture,
} from '../src/core/index';
import { drawingTakesScaleBar } from '../src/core/layout/drawingMarks';
import { useStore } from '@state/store';

const INITIAL = useStore.getState();
afterEach(() => useStore.setState(INITIAL, true));
const s = () => useStore.getState();

// A grey 200 x 100 baseline JPEG header is enough: the writers read it and pass its bytes on.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 100, 0, 200, 1, 1, 0x11, 0, 0xff, 0xd9]).toString('base64');

const base = (): SceneModel => {
  const m = emptyModel();
  const profile = createPolygonProfile(m, [[0, 0], [8000, 0], [8000, 5000], [0, 5000]], 'Plinth');
  m.extrusions.box = { id: 'box', name: 'Plinth', type: 'extrudeRegion', outerProfileId: profile, holeProfileIds: [], height: 3000 };
  m.views.v3 = { id: 'v3', name: 'Garden side', kind: '3d', scale: 100, camera3d: { position: [-9000, -12000, 5000], target: [4000, 2500, 1500] } };
  m.sheets.s1 = {
    id: 's1',
    name: 'Views',
    size: 'A3',
    viewports: {
      a: { id: 'a', viewId: 'v3', sheetRect: { x: 20, y: 60, w: 180, h: 120 }, number: '1' },
      b: { id: 'b', viewId: 'v3', sheetRect: { x: 220, y: 60, w: 120, h: 80 }, number: '2' },
    },
  };
  m.sheetOrder = ['s1'];
  return m;
};

const pic = (id: string, m: SceneModel = s().model, w = 1417, h = 945): SheetPicture => ({
  id,
  image: { mime: 'image/jpeg', data: JPEG, width: w, height: h },
  of: pictureStamp(m, m.views.v3, m.sheets.s1.viewports.a.sheetRect),
});
const vp = (id = 'a') => s().model.sheets.s1.viewports[id];
/** The drawing takes a picture of its view. */
const take = (viewportId: string, picture: SheetPicture) => s().setDrawingPictures([{ sheetId: 's1', viewportId, viewId: 'v3', picture }]);

beforeEach(() => void s().loadJson(serializeModel(base())));

describe('the size a picture is taken at', () => {
  it('is 200 dpi of its frame, the long side at most 3000 pixels', () => {
    expect(pictureSize({ w: 180, h: 120 })).toEqual({ width: 1417, height: 945 });
    expect(pictureSize({ w: 760, h: 380 })).toEqual({ width: 3000, height: 1500 });
  });
  it('fills a frame of other proportions without stretching, the frame cutting the rest', () => {
    const at = pictureFit({ width: 300, height: 100 }, { x: 10, y: 20, w: 100, h: 100 });
    expect(at).toEqual({ x: -90, y: 20, w: 300, h: 100 });
  });
});

describe('the choice on the drawing', () => {
  it('prints lines until a picture is set, and lines again when it is cleared', () => {
    expect(vp().picture).toBeUndefined();
    expect(take('a', pic('p1'))).toBe(1);
    expect(vp().picture).toEqual({ id: 'p1' });
    expect(drawingPicture(s().model, vp())!.image.width).toBe(1417);
    expect(s().clearDrawingPicture('s1', 'a')).toBe(true);
    expect(vp().picture).toBeUndefined();
    expect(s().model.pictures ?? {}).toEqual({});
  });

  it('keeps one picture per update and brings the old one back with undo', () => {
    take('a', pic('p1'));
    take('a', pic('p2'));
    expect(Object.keys(s().model.pictures!)).toEqual(['p2']);
    s().undo();
    expect(Object.keys(s().model.pictures!)).toEqual(['p1']);
    expect(vp().picture).toEqual({ id: 'p1' });
    s().undo();
    expect(vp().picture).toBeUndefined();
    s().redo();
    expect(drawingPicture(s().model, vp())).toBeTruthy();
  });

  it('takes several pictures in one undo step, leaving out a drawing that shows another view by now', () => {
    const taken = (viewportId: string, viewId: string, id: string) => ({ sheetId: 's1', viewportId, viewId, picture: pic(id) });
    const n = s().history.past.length;
    expect(s().setDrawingPictures([taken('a', 'v3', 'p1'), taken('b', 'v3', 'p2')])).toBe(2);
    expect(s().history.past.length).toBe(n + 1);
    s().undo();
    expect(vp('a').picture).toBeUndefined();
    expect(vp('b').picture).toBeUndefined();
    expect(s().setDrawingPictures([taken('a', 'v3', 'p1'), taken('b', 'other', 'p2')])).toBe(1);
    expect(Object.keys(s().model.pictures!)).toEqual(['p1']);
  });

  it('stores no object of the page a picture was taken in', () => {
    const image = vm.runInNewContext(`({ mime: 'image/jpeg', data: '${JPEG}', width: 1417, height: 945 })`) as SheetPicture['image'];
    expect(Object.getPrototypeOf(image)).not.toBe(Object.prototype);
    take('a', { ...pic('p1'), image });
    const stored = s().model.pictures!.p1.image;
    expect(Object.getPrototypeOf(stored)).toBe(Object.prototype);
    expect(stored).toEqual({ mime: 'image/jpeg', data: JPEG, width: 1417, height: 945 });
  });

  it('refuses a drawing that is not there', () => {
    expect(take('none', pic('p1'))).toBe(0);
  });

  it('goes with the drawing and with the view', () => {
    take('a', pic('p1'));
    take('b', pic('p2'));
    s().removeViewport('s1', 'a');
    expect(Object.keys(s().model.pictures!)).toEqual(['p2']);
    s().deleteView('v3');
    expect(Object.keys(s().model.pictures ?? {})).toEqual([]);
    s().undo();
    expect(drawingPicture(s().model, vp('b'))).toBeTruthy();
  });

  it('takes no crop and no scale bar, and its title names no scale', () => {
    expect(drawingTakesCrop(s().model, vp())).toBe(true);
    take('a', pic('p1'));
    expect(drawingTakesCrop(s().model, vp())).toBe(false);
    expect(drawingTakesScaleBar(s().model, vp())).toBe(false);
    expect(sheetToSvg(s().model, 's1')).toContain('>1 · Garden side<');
  });

  it('is resized by its edges and corners, opposite side still, never under 10 mm', () => {
    take('a', pic('p1'));
    s().moveFrameHandle('s1', 'a', 'edge', 1, [30, 99]);
    expect(drawingFrameRect(s().model, vp())).toEqual({ x: 20, y: 60, w: 210, h: 120 });
    s().moveFrameHandle('s1', 'a', 'vertex', 0, [10, 20]);
    expect(vp().sheetRect).toEqual({ x: 30, y: 80, w: 200, h: 100 });
    s().moveFrameHandle('s1', 'a', 'edge', 2, [0, -500]);
    expect(vp().sheetRect).toEqual({ x: 30, y: 80, w: 200, h: 10 });
    expect(vp().clip).toBeUndefined();
  });
});

describe('whether the picture is still what the view shows', () => {
  beforeEach(() => void take('a', pic('p1')));
  const state = () => pictureState(s().model, vp());

  it('stays current through a save and a move on the paper', () => {
    expect(state()).toBe('current');
    s().moveViewport('s1', 'a', { x: 40 });
    expect(state()).toBe('current');
    const again = deserializeModel(serializeModel(s().model));
    expect(pictureState(again, again.sheets.s1.viewports.a)).toBe('current');
  });
  it('changes with the model, the camera and the proportions of the frame', () => {
    const m = s().model;
    const a = vp();
    const box = { ...m, extrusions: { box: { ...m.extrusions.box, height: 3500 } } };
    expect(pictureState(box, a)).toBe('changed');
    const view = { ...m.views.v3, camera3d: { ...m.views.v3.camera3d!, position: [0, -9000, 5000] as [number, number, number] } };
    expect(pictureState({ ...m, views: { ...m.views, v3: view } }, a)).toBe('changed');
    expect(pictureState(m, { ...a, sheetRect: { ...a.sheetRect, h: 60 } })).toBe('changed');
  });
  it('changes when a perspective view turns parallel, and then with its scale and the height of the frame', () => {
    const m = s().model;
    const as = (patch: object) => ({ ...m, views: { ...m.views, v3: { ...m.views.v3, ...patch } } });
    const parallel = as({ projection3d: 'parallel' });
    expect(pictureState(parallel, vp())).toBe('changed');
    const p = { ...pic('p1'), of: pictureStamp(parallel, parallel.views.v3, vp().sheetRect) };
    const at = (x: SceneModel, rect = vp().sheetRect) => pictureState({ ...x, pictures: { p1: p } }, { ...vp(), sheetRect: rect });
    expect(at(parallel)).toBe('current');
    expect(at(as({ projection3d: 'parallel', scale: 50 }))).toBe('changed');
    expect(at(parallel, { x: 20, y: 60, w: 270, h: 180 })).toBe('changed');
    // A perspective picture is only drawn larger.
    expect(pictureState(m, { ...vp(), sheetRect: { x: 20, y: 60, w: 270, h: 180 } })).toBe('current');
  });
  it('says none for lines', () => {
    expect(pictureState(s().model, vp('b'))).toBe('none');
  });
});

describe('load', () => {
  it('drops an unused or unreadable picture and keeps the choice of a drawing whose picture is gone', () => {
    const m = base();
    m.pictures = { p1: pic('p1', m), loose: pic('loose', m), bad: { id: 'bad', image: { mime: 'image/jpeg', data: '', width: 1, height: 1 }, of: '' } };
    m.sheets.s1.viewports.a.picture = { id: 'p1' };
    m.sheets.s1.viewports.b.picture = { id: 'bad' };
    const out = deserializeModel(serializeModel(m));
    expect(Object.keys(out.pictures!)).toEqual(['p1']);
    expect(out.sheets.s1.viewports.b.picture).toEqual({});
  });
  it('drops the picture of a drawing whose view is gone, at the first load', () => {
    const m = base();
    m.pictures = { p1: pic('p1', m) };
    m.sheets.s1.viewports.a.picture = { id: 'p1' };
    const file = JSON.parse(serializeModel(m));
    delete (file.model ?? file).views.v3;
    const out = deserializeModel(JSON.stringify(file));
    expect(out.sheets.s1.viewports.a?.picture).toBeUndefined();
    expect(out.pictures).toBeUndefined();
  });
  it('reads a drawing a script asked a picture for, and one it gave without a stamp as changed', () => {
    const m = base();
    m.sheets.s1.viewports.a.picture = {};
    m.sheets.s1.viewports.b.picture = { id: 'p1' };
    m.pictures = { p1: { ...pic('p1', m), of: '' } };
    const out = deserializeModel(serializeModel(m));
    expect(pictureState(out, out.sheets.s1.viewports.a)).toBe('none');
    expect(pictureState(out, out.sheets.s1.viewports.b)).toBe('changed');
  });
});

describe('print', () => {
  const latin = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

  it('puts the JPEG in the PDF as it is, once for a sheet and its copy', () => {
    take('a', pic('p1'));
    const m = structuredClone(s().model) as SceneModel;
    m.sheets.s2 = { ...structuredClone(m.sheets.s1), id: 's2', name: 'Copy' };
    m.sheetOrder = ['s1', 's2'];
    const pdf = latin(sheetsToPdf(m, ['s1', 's2']));
    expect(pdf.match(/DCTDecode/g)).toHaveLength(1);
    // Drawn at the frame's own 180 x 120 mm.
    expect(pdf).toMatch(/510\.\d+ 0 0 340\.\d+ 56\.\d+ 1(69|70)\.\d+ cm/);
  });

  it('puts it in the SVG inside the frame clip', () => {
    take('a', pic('p1'));
    const svg = sheetToSvg(s().model, 's1');
    expect(svg.match(/<image /g)).toHaveLength(1);
    expect(svg).toContain(`xlink:href="data:image/jpeg;base64,${JPEG}"`);
    expect(svg).toContain('clip-path="url(#clip-a)"');
  });

  it('leaves the frame and the title in a DXF', () => {
    take('a', pic('p1'));
    const dxf = sheetToDxf(s().model, 's1');
    expect(dxf).toContain('Garden side');
    expect(dxf).not.toContain('IMAGE');
  });
});
