/**
 * Text backgrounds (v106, Dev Note 78e75d34): a text note or a dimension can
 * paint a background that hides the fills under it. Print draws it in paper
 * white before the text (SVG, PDF), the DXF keeps it white (ACI 255) and
 * writes it after the plan's linework; the setting saves and loads, and a
 * plan without it prints as before.
 */
import { describe, expect, it } from 'vitest';
import {
  annoStackOn,
  annotationPrintSet,
  blendHexColors,
  createFilledRegion,
  deserializeModel,
  emptyModel,
  makeId,
  serializeModel,
  sheetToSvg,
  sheetsToPdf,
  textBackgroundRing,
  viewToDxf,
  LEVEL_0_ID,
  SCHEMA_VERSION,
  type DimensionAnno,
  type Id,
  type SceneModel,
  type TextAnno,
  type View,
} from '@core/index';
import { createAnnotationsSlice } from '../src/state/slices/annotations';

const planView = (): View => ({ id: 'v', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 });

const note = (m: SceneModel, text: string, extra: Partial<TextAnno> = {}): Id => {
  const id = makeId('text');
  m.annotations[id] = { id, kind: 'text', position: [2_000, 2_000], text, levelId: LEVEL_0_ID, ...extra } as TextAnno;
  return id;
};

const dim = (m: SceneModel, extra: Partial<DimensionAnno> = {}): Id => {
  const id = makeId('dim');
  m.annotations[id] = { id, kind: 'dimension', dimType: 'aligned', a: { point: [0, 0] }, b: { point: [4_000, 0] }, offset: 600, ...extra } as DimensionAnno;
  return id;
};

const planSheet = (m: SceneModel): Id => {
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name: 'A-101', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
  return sheetId;
};

describe('the background ring', () => {
  it('is the text box grown by the margin, turned with the text', () => {
    const r = textBackgroundRing([0, 0], 0, [10, 5], 1, 100);
    expect(r).toEqual([
      [-110, -105],
      [110, -105],
      [110, 105],
      [-110, 105],
    ]);
    const turned = textBackgroundRing([0, 0], Math.PI / 2, [10, 5], 0, 1);
    expect(turned[1][0]).toBeCloseTo(5, 9);
    expect(turned[1][1]).toBeCloseTo(10, 9);
  });
});

describe('print', () => {
  it('a note with its background prints a paper fill round the text; without, none', () => {
    const m = emptyModel();
    const on = note(m, 'LIVING', { background: true });
    note(m, 'KITCHEN');
    const set = annotationPrintSet(m, planView(), LEVEL_0_ID);
    const paper = set.fills.filter((f) => f.paper);
    expect(paper).toHaveLength(1);
    expect(paper[0].id).toBe(on);
    expect(paper[0].color).toBe('#ffffff');
    const xs = paper[0].ring.map((p) => p[0]);
    const ys = paper[0].ring.map((p) => p[1]);
    // The ring holds the anchor and the glyphs above the baseline.
    expect(Math.min(...xs)).toBeLessThan(2_000);
    expect(Math.max(...xs)).toBeGreaterThan(2_000);
    expect(Math.min(...ys)).toBeLessThan(2_000);
    expect(Math.max(...ys)).toBeGreaterThan(2_000 + 100);
  });

  it('a dimension with a number background prints a paper fill; the margin follows the note setting', () => {
    const m = emptyModel();
    dim(m, { textBackground: true });
    const a = note(m, 'A', { background: true, backgroundPadding: 0 });
    const b = note(m, 'A', { background: true, backgroundPadding: 3 });
    const set = annotationPrintSet(m, planView(), LEVEL_0_ID);
    expect(set.fills.filter((f) => f.paper)).toHaveLength(3);
    const width = (id: Id) => {
      const xs = set.fills.find((f) => f.id === id)!.ring.map((p) => p[0]);
      return Math.max(...xs) - Math.min(...xs);
    };
    // 3 mm of paper each side at 1:100 = 600 model mm wider.
    expect(width(b) - width(a)).toBeCloseTo(600, 6);
  });

  it('SVG and PDF paint the background before the text', () => {
    const m = emptyModel();
    createFilledRegion(m, [[1_000, 1_000], [3_000, 1_000], [3_000, 3_000], [1_000, 3_000]], 'Paving');
    note(m, 'LIVING', { background: true });
    const sheetId = planSheet(m);
    const svg = sheetToSvg(m, sheetId);
    const bg = svg.indexOf('fill="#ffffff" stroke="none"');
    expect(bg).toBeGreaterThan(-1);
    expect(bg).toBeLessThan(svg.indexOf('>LIVING</text>'));
    // The region's fill (its solid on paper) comes first: the background covers it.
    const region = svg.indexOf(`fill="${blendHexColors('#ffffff', '#cbd5e1', 0.8)}"`);
    expect(region).toBeGreaterThan(-1);
    expect(region).toBeLessThan(bg);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    const white = pdf.indexOf('1.000 1.000 1.000 rg');
    expect(white).toBeGreaterThan(-1);
    expect(white).toBeLessThan(pdf.indexOf('(LIVING) Tj'));
  });

  it('DXF writes the background as a white hatch (ACI 255) after the linework, the text after it', () => {
    const m = emptyModel();
    createFilledRegion(m, [[1_000, 1_000], [3_000, 1_000], [3_000, 3_000], [1_000, 3_000]], 'Paving');
    note(m, 'LIVING', { background: true });
    const dxf = viewToDxf(m, planView());
    const bg = dxf.search(/\n 62\n255\n/);
    expect(bg).toBeGreaterThan(-1);
    // The region's outline polyline is written before the background, the note after it.
    expect(dxf.indexOf('LWPOLYLINE')).toBeLessThan(bg);
    expect(dxf.indexOf('\nLIVING\n')).toBeGreaterThan(bg);
  });

  it('a plan without backgrounds prints no paper fill and keeps the plain DXF order', () => {
    const m = emptyModel();
    note(m, 'LIVING');
    dim(m);
    expect(annotationPrintSet(m, planView(), LEVEL_0_ID).fills).toEqual([]);
    expect(viewToDxf(m, planView())).not.toMatch(/\n 62\n255\n/);
    expect(annoStackOn(m)).toBe(false);
  });
});

describe('save and load (v106)', () => {
  it('round-trips the settings and drops bad values', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const m = emptyModel();
    const good = note(m, 'A', { background: true, backgroundPadding: 1.5, drawOrder: 3 });
    const d = dim(m, { textBackground: true, drawOrder: -2 });
    const back = deserializeModel(serializeModel(m));
    expect(back.annotations[good]).toMatchObject({ background: true, backgroundPadding: 1.5, drawOrder: 3 });
    expect(back.annotations[d]).toMatchObject({ textBackground: true, drawOrder: -2 });

    const raw = JSON.parse(serializeModel(m));
    raw.annotations[good].background = 'yes';
    raw.annotations[good].backgroundPadding = -1;
    raw.annotations[good].drawOrder = 'top';
    raw.annotations[d].textBackground = 1;
    const bad = deserializeModel(JSON.stringify(raw));
    expect(bad.annotations[good]).not.toHaveProperty('background');
    expect(bad.annotations[good]).not.toHaveProperty('backgroundPadding');
    expect(bad.annotations[good]).not.toHaveProperty('drawOrder');
    expect(bad.annotations[d]).not.toHaveProperty('textBackground');
  });
});

describe('store', () => {
  // A minimal store harness (as tests/fills.test.ts).
  const harness = (model: SceneModel) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = { model };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const set = (patch: any) => (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
    const get = () => state;
    let commits = 0;
    const commit = (fn: (m: SceneModel) => SceneModel) => {
      commits++;
      state.model = fn(structuredClone(state.model));
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const slice = (createAnnotationsSlice as any)(set, get, commit);
    return { slice, get, commits: () => commits };
  };

  it('turns a background on and off in one step each, and skips a no-op', () => {
    const m = emptyModel();
    const t = note(m, 'A');
    const d = dim(m);
    const h = harness(m);
    h.slice.setTextBackground(t, true);
    expect((h.get().model.annotations[t] as TextAnno).background).toBe(true);
    h.slice.setTextBackground(t, true, 2);
    expect((h.get().model.annotations[t] as TextAnno).backgroundPadding).toBe(2);
    h.slice.setTextBackground(t, true, 2);
    h.slice.setTextBackground(t, false, null);
    expect(h.get().model.annotations[t]).not.toHaveProperty('background');
    expect(h.get().model.annotations[t]).not.toHaveProperty('backgroundPadding');
    h.slice.setDimensionTextBackground(d, true);
    expect((h.get().model.annotations[d] as DimensionAnno).textBackground).toBe(true);
    expect(h.commits()).toBe(4);
  });
});
