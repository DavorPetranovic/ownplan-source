// @vitest-environment jsdom
/**
 * Sheets end to end (doc workspace S8; UI-60..71, UI-77, DM-30..32, A4):
 * placing without a drop point never stacks frames, moves and nudges are one
 * undo step and carry a drawing's stack, 3D views are refused with their
 * reason, new sheets take the default template and the next number in their
 * group, drawing numbers are stored, a drawing's title follows its view or its
 * own text below the frame, and a whole 2D drawing (the survey) prints as its
 * own drawing lined up with the plan by shared coordinates, in SVG and PDF.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  freeDrawingRect,
  itemDrawingPlacement,
  drawingOrigin,
  placeModelPointOnPaper,
  sheetToSvg,
  sheetsToPdf,
  type ItemDrawings,
  type SceneModel,
} from '../src/core/index';
import { useStore, type AppState } from '@state/store';
import { UNDERLAY_LOADING_NOTICE, itemsForRenderReady, underlayPrintOf } from '@state/itemDrawings';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import type { PreparedDxf } from '@state/dxf/prepareDxf';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const REF = 'space_reference';

/** A plan of one 10 x 6 m box on level 0, a 3D view, two sheets, a sheet group. */
const fixture = (): SceneModel => {
  const m = emptyModel();
  const edge = (id: string, a: [number, number], b: [number, number]) => (m.edges[id] = { id, start: a, end: b });
  edge('e1', [0, 0], [10000, 0]);
  edge('e2', [10000, 0], [10000, 6000]);
  edge('e3', [10000, 6000], [0, 6000]);
  edge('e4', [0, 6000], [0, 0]);
  m.views.v1 = { id: 'v1', name: 'Ground floor', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.v2 = { id: 'v2', name: 'Site', kind: 'plan', levelId: 'level-0', scale: 200 };
  m.views.v3 = { id: 'v3', name: 'Street view', kind: '3d', scale: 100 };
  m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'DA-', numbering: { mode: 'own', start: 100, step: 10 } };
  m.sheets.s1 = { id: 's1', name: 'Plans', number: '1', size: 'A1', viewports: {} };
  m.sheets.s2 = { id: 's2', name: 'More', number: '2', size: 'A3', viewports: {} };
  m.sheetOrder = ['s1', 's2'];
  return m;
};

/** The 2D drawing (the demo's Reference): one boundary line crossing the site. */
const reference = (): SceneModel => {
  const r = emptyModel();
  r.edges.b1 = { id: 'b1', start: [-2000, -1000], end: [12000, -1000] };
  return r;
};

const load = (m: SceneModel = fixture()) =>
  useStore.setState({
    model: m,
    history: { past: [], future: [] },
    inactiveSpaceData: { ...s().inactiveSpaceData, [REF]: { model: reference(), history: { past: [], future: [] } } },
  });

const expectOneUndoStep = (run: (st: AppState) => unknown) => {
  const before = structuredClone(s().model);
  const past = s().history.past.length;
  run(s());
  expect(s().history.past.length).toBe(past + 1);
  s().undo();
  expect(s().model).toEqual(before);
  s().redo();
};

const rectsOverlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('placing drawings', () => {
  it('two places without a drop point never stack (no more x20, y60)', () => {
    load();
    const a = s().addDrawing('s1', 'v1')!;
    const b = s().addDrawing('s1', 'v2')!;
    const vps = s().model.sheets.s1.viewports;
    expect(rectsOverlap(vps[a].sheetRect, vps[b].sheetRect)).toBe(false);
    expect(vps[a].sheetRect).not.toMatchObject({ x: 20, y: 60 });
    // First free spot from the top-left, inside the 10 mm margin.
    expect(vps[a].sheetRect.x).toBe(10);
    expect(vps[a].sheetRect.y + vps[a].sheetRect.h).toBeLessThanOrEqual(594 - 10);
  });

  it('freeDrawingRect fills rows and cascades once the page is full', () => {
    const page = { width: 420, height: 297 };
    const taken = [{ x: 10, y: 187, w: 100, h: 100 }];
    const next = freeDrawingRect(taken, { w: 100, h: 100 }, page);
    expect(rectsOverlap(next, taken[0])).toBe(false);
    const full = freeDrawingRect([{ x: 0, y: 0, w: 420, h: 297 }], { w: 100, h: 100 }, page);
    expect(full.w).toBe(100);
  });

  it('a 3D view goes on a sheet and on a new sheet in a group (G22)', () => {
    load();
    const id = s().addDrawing('s1', 'v3');
    expect(id).not.toBeNull();
    expect(s().model.sheets.s1.viewports[id!].viewId).toBe('v3');
    const sheetId = s().placeViewOnNewSheet('v3', 'da');
    expect(sheetId).not.toBeNull();
    expect(Object.values(s().model.sheets[sheetId!].viewports)[0].viewId).toBe('v3');
  });

  it('deleting the selected drawing clears its selection, rail and palette (round 34)', () => {
    load();
    const a = s().addDrawing('s1', 'v1')!;
    const b = s().addDrawing('s1', 'v2')!;
    useStore.setState({
      selectedDrawing: { sheetId: 's1', viewportId: a },
      railItem: { kind: 'drawing', sheetId: 's1', viewportId: a },
      palette: { target: { kind: 'drawing', id: a } } as never,
    });
    s().removeViewport('s1', a);
    expect(s().selectedDrawing).toBeNull();
    expect(s().railItem).toBeNull();
    expect(s().palette).toBeNull();
    // Deleting another drawing leaves the selection alone (on the sheet shown).
    s().openSheet('s1');
    const c = s().addDrawing('s1', 'v1')!;
    useStore.setState({ selectedDrawing: { sheetId: 's1', viewportId: b } });
    s().removeViewport('s1', c);
    expect(s().selectedDrawing).toEqual({ sheetId: 's1', viewportId: b });
  });

  it('deleting a drawing never renumbers the others', () => {
    load();
    const a = s().addDrawing('s1', 'v1')!;
    const b = s().addDrawing('s1', 'v2')!;
    s().removeViewport('s1', a);
    expect(s().model.sheets.s1.viewports[b].number).toBe('2');
    const c = s().addDrawing('s1', 'v1')!;
    expect(s().model.sheets.s1.viewports[c].number).toBe('3');
    // A custom number is allowed; one the sheet already prints is refused with a notice.
    expect(s().setDrawingNumber('s1', c, '2')).toBe(false);
    expect(s().notice).toMatch(/already on this sheet/);
    expect(s().setDrawingNumber('s1', c, 'A1')).toBe(true);
    expect(s().model.sheets.s1.viewports[c].number).toBe('A1');
  });
});

describe('moving drawings', () => {
  it('a nudge is one undo step; arrows move 1 mm, Shift 10 mm', () => {
    load();
    const a = s().addDrawing('s1', 'v1', { x: 50, y: 50, w: 100, h: 60 })!;
    expectOneUndoStep((st) => st.nudgeDrawing('s1', a, 1, 0));
    s().nudgeDrawing('s1', a, 0, -10);
    expect(s().model.sheets.s1.viewports[a].sheetRect).toMatchObject({ x: 51, y: 40 });
    // A zero move records nothing.
    const past = s().history.past.length;
    expect(s().nudgeDrawing('s1', a, 0, 0)).toBe(false);
    expect(s().history.past.length).toBe(past);
  });

  it('moving a drawing to another sheet keeps its proportional position and renumbers only on a clash', () => {
    load();
    const a = s().addDrawing('s1', 'v1', { x: 370.5, y: 247, w: 100, h: 100 })!; // centred on A1
    s().addDrawing('s2', 'v2', { x: 10, y: 10, w: 50, h: 50 });
    expectOneUndoStep((st) => st.moveDrawingToSheet('s1', a, 's2'));
    const moved = s().model.sheets.s2.viewports[a];
    expect(s().model.sheets.s1.viewports[a]).toBeUndefined();
    expect(moved.sheetRect.x + moved.sheetRect.w / 2).toBeCloseTo(210); // centre of A3
    expect(moved.sheetRect.y + moved.sheetRect.h / 2).toBeCloseTo(148.5);
    expect(moved.number).toBe('2'); // '1' is taken on the target sheet
  });
});

describe('new sheets', () => {
  const withTemplate = () => {
    load();
    const tpl = emptyModel();
    useStore.setState({
      spaces: { ...s().spaces, tplA: { id: 'tplA', name: 'A1 DA', kind: '2d', master: { size: 'A1' } }, tplB: { id: 'tplB', name: 'A3 sketch', kind: '2d', master: { size: 'A3' } } },
      spaceOrder: [...s().spaceOrder, 'tplA', 'tplB'],
      inactiveSpaceData: {
        ...s().inactiveSpaceData,
        tplA: { model: tpl, history: { past: [], future: [] } },
        tplB: { model: structuredClone(tpl), history: { past: [], future: [] } },
      },
    });
  };

  it('take the default template (else the first) and the next number in their group', () => {
    withTemplate();
    const first = s().addSheet('A1', 'One', { groupId: 'da' });
    expect(s().model.sheets[first]).toMatchObject({ masterId: 'tplA', number: 'DA-100', groupId: 'da' });
    expectOneUndoStep((st) => st.setDefaultTemplate('tplB'));
    const second = s().addSheet('A1', 'Two', { groupId: 'da' });
    expect(s().model.sheets[second]).toMatchObject({ masterId: 'tplB', number: 'DA-110' });
    // Not a template: refused.
    s().setDefaultTemplate('space_model');
    expect(s().model.docSettings.defaultTemplateId).toBe('tplB');
  });

  it('a view dropped on a sheet group makes a sheet holding it, as one undo step', () => {
    withTemplate();
    const before = s().history.past.length;
    const id = s().placeViewOnNewSheet('v1', 'da')!;
    expect(s().history.past.length).toBe(before + 1);
    const sheet = s().model.sheets[id];
    expect(sheet).toMatchObject({ groupId: 'da', number: 'DA-100', masterId: 'tplA' });
    expect(Object.values(sheet.viewports).map((vp) => [vp.viewId, vp.number])).toEqual([['v1', '1']]);
    expect(s().model.sheetOrder).toEqual(['s1', 's2', id]);
    s().undo();
    expect(s().model.sheets[id]).toBeUndefined();
  });
});

describe('drawing titles', () => {
  it('follow the view by default, take their own text, hide, and print below the frame', () => {
    load();
    const a = s().addDrawing('s1', 'v1', { x: 20, y: 100, w: 120, h: 80 })!;
    let svg = sheetToSvg(s().model, 's1');
    expect(svg).toContain(`y="${594 - 100 + 6.5}" font-size="5" fill="#64748b">1 · Ground floor · 1:100 @ A1</text>`);
    expectOneUndoStep((st) => st.setDrawingTitle('s1', a, 'GROUND FLOOR PLAN'));
    svg = sheetToSvg(s().model, 's1');
    expect(svg).toContain('>1 · GROUND FLOOR PLAN · 1:100 @ A1<');
    expect(new TextDecoder('latin1').decode(sheetsToPdf(s().model, ['s1']))).toContain('(1 - GROUND FLOOR PLAN - 1:100 @ A1) Tj');
    s().setDrawingTitleHidden('s1', a, true);
    expect(sheetToSvg(s().model, 's1')).not.toContain('GROUND FLOOR PLAN');
    // Blank follows the view's name again.
    s().setDrawingTitleHidden('s1', a, false);
    s().setDrawingTitle('s1', a, '  ');
    expect(sheetToSvg(s().model, 's1')).toContain('>1 · Ground floor · 1:100 @ A1<');
  });
});

describe('a 2D drawing on a sheet (the survey, A4)', () => {
  const placeStack = () => {
    load();
    const plan = s().addDrawing('s1', 'v1', { x: 100, y: 100, w: 200, h: 150 })!;
    const survey = s().placeItemDrawing('s1', REF, { alignWith: plan })!;
    return { plan, survey };
  };

  it('is listed for render with its own model', () => {
    load();
    const items = s().itemsForRender();
    expect(items[REF].name).toBe('Reference');
    expect(items[REF].model.edges.b1).toBeTruthy();
  });

  it('lined up with a plan drawing: same frame, the plan scale, shared coordinates', () => {
    const { plan, survey } = placeStack();
    const m = s().model;
    const sheet = m.sheets.s1;
    expect(sheet.viewports[survey]).toMatchObject({ itemId: REF, alignWith: plan, number: '2', viewId: '' });
    expect(sheet.viewports[survey].sheetRect).toEqual(sheet.viewports[plan].sheetRect);
    const items: ItemDrawings = s().itemsForRender();
    const at = itemDrawingPlacement(m, sheet, sheet.viewports[survey], items)!;
    expect(at.scale).toBe(100);
    // Any model point lands where the plan drawing puts it.
    const op = drawingOrigin(m, m.views.v1, sheet.viewports[plan])!;
    const p: [number, number] = [5000, -1000];
    expect(placeModelPointOnPaper(p, at.origin, at.scale, sheet.viewports[survey].sheetRect)).toEqual(
      placeModelPointOnPaper(p, op, 100, sheet.viewports[plan].sheetRect),
    );
  });

  it('prints in SVG and PDF, with its title on the next line under the plan title', () => {
    const { plan } = placeStack();
    const m = s().model;
    const items = s().itemsForRender();
    const svg = sheetToSvg(m, 's1', undefined, undefined, { items });
    // The survey line (-2000,-1000)..(12000,-1000) at 1:100; the 10 x 6 m plan sits centred in its 200 x 150 frame at (100,100).
    expect(svg).toContain('M130.000 459.000L270.000 459.000');
    expect(svg).toContain('>2 · Reference · 1:100 @ A1<');
    expect(svg).toContain(`y="${594 - 100 + 6.5 + 6}" font-size="5" fill="#64748b">2 · Reference · 1:100 @ A1`);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, ['s1'], undefined, undefined, { items }));
    expect(pdf).toContain('(2 - Reference - 1:100 @ A1) Tj');
    expect(pdf).toContain(`${(130 * 72 / 25.4).toFixed(2)} ${(135 * 72 / 25.4).toFixed(2)} m`);
    // Without the items map a renderer skips it rather than printing something else.
    expect(sheetToSvg(m, 's1')).not.toContain('Reference');
    expect(plan).toBeTruthy();
  });

  it('moves with its plan drawing (the stack), and stands alone when the plan drawing goes', () => {
    const { plan, survey } = placeStack();
    s().nudgeDrawing('s1', plan, 10, -5);
    const vps = s().model.sheets.s1.viewports;
    expect(vps[survey].sheetRect).toEqual(vps[plan].sheetRect);
    s().removeViewport('s1', plan);
    expect(s().model.sheets.s1.viewports[survey]).toMatchObject({ scale: 100 });
    expect(s().model.sheets.s1.viewports[survey].alignWith).toBeUndefined();
  });

  describe('export waits for the survey underlay (un-primed DXF cache)', () => {
    const DXF = 'ref_survey';
    const prepared = {
      polylines: [
        [
          [0, 0],
          [10, 0],
        ],
      ],
      polylineMeta: [{ layer: 'BOUNDARY', color: null }],
      textLabels: [],
      layers: { BOUNDARY: { visible: true, color: 0xff0000 } },
    } as unknown as PreparedDxf;
    const DXF_INITIAL = useDxfDrawings.getState();
    afterEach(() => useDxfDrawings.setState(DXF_INITIAL, true));

    /** The stack, with a DXF underlay on the 2D drawing and a cache that loads it asynchronously. */
    const withSurvey = (loads: boolean) => {
      placeStack();
      const ref = s().inactiveSpaceData[REF].model;
      ref.references = { [DXF]: { id: DXF, name: 'Survey', kind: 'dxf' } };
      useDxfDrawings.setState({
        entries: {},
        ensure: (id: string) => {
          if (useDxfDrawings.getState().entries[id]) return;
          useDxfDrawings.setState((d) => ({ entries: { ...d.entries, [id]: { status: 'loading' } } }));
          if (loads)
            setTimeout(
              () => useDxfDrawings.setState((d) => ({ entries: { ...d.entries, [id]: { status: 'ready', prepared } } })),
              5,
            );
        },
      });
    };

    it('the synchronous read leaves it out; the export read waits and prints it', async () => {
      withSurvey(true);
      expect(s().itemsForRender()[REF].underlays).toHaveLength(0);
      const items = await itemsForRenderReady(useStore.getState, s().model, ['s1']);
      expect(items?.[REF].underlays).toHaveLength(1);
      expect(sheetToSvg(s().model, 's1', undefined, undefined, { items: items! })).toContain('#ff0000');
    });

    it('refuses (null) while the survey is still loading after the wait', async () => {
      withSurvey(false);
      expect(await itemsForRenderReady(useStore.getState, s().model, ['s1'], 20)).toBeNull();
      // A sheet with no 2D drawing does not wait.
      expect(await itemsForRenderReady(useStore.getState, s().model, ['s2'], 20)).not.toBeNull();
      expect(UNDERLAY_LOADING_NOTICE).toBe('Survey still loading, try again.');
    });
  });

  it('can stand alone at its own scale and line up again', () => {
    const { plan, survey } = placeStack();
    s().setDrawingAlign('s1', survey, null);
    expect(s().model.sheets.s1.viewports[survey]).toMatchObject({ scale: 100 });
    s().setItemDrawingScale('s1', survey, 500);
    const items = s().itemsForRender();
    expect(sheetToSvg(s().model, 's1', undefined, undefined, { items })).toContain('>2 · Reference · 1:500 @ A1<');
    s().setDrawingAlign('s1', survey, plan);
    expect(s().model.sheets.s1.viewports[survey].scale).toBeUndefined();
  });
});

describe('DXF underlays flattened for paper', () => {
  it('apply placement, drop hidden layers and keep colours', () => {
    const prepared = {
      polylines: [
        [
          [0, 0],
          [10, 0],
        ],
        [
          [0, 0],
          [0, 10],
        ],
      ],
      polylineMeta: [
        { layer: 'BOUNDARY', color: null },
        { layer: 'HIDDEN', color: null },
      ],
      textLabels: [
        { text: 'LOT 1', x: 5, y: 5, height: 2, rotation: 0, layer: 'BOUNDARY', color: null, anchorX: 'left', anchorY: 'bottom' },
      ],
      layers: { BOUNDARY: { visible: true, color: 0xff0000 }, HIDDEN: { visible: false, color: 0x00ff00 } },
      bounds: null,
      entityCount: 3,
      renderedCount: 3,
      skipped: {},
    } as unknown as PreparedDxf;
    const u = underlayPrintOf(
      { id: 'r', name: 'Survey', kind: 'dxf', placement: { x: 1000, y: 2000, scale: 1000, rotation: 0 } },
      prepared,
    );
    expect(u.lines).toEqual([{ color: '#ff0000', points: [[1000, 2000], [11000, 2000]] }]);
    expect(u.texts).toHaveLength(1);
    expect(u.texts[0]).toMatchObject({ text: 'LOT 1', at: [6000, 7000], height: 2000, color: '#ff0000' });
  });
});
