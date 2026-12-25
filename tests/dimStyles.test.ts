/**
 * Dimension styles (Resources ▸ Dimension Styles): the seeded default, style
 * resolution (dimension → style → built-in fallback), the number's text-style
 * chain (per-dimension ▸ dim style ▸ built-in), pre-v28 file seeding, and the
 * store CRUD incl. reference cleanup when styles / text styles / line types are
 * deleted.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  resolveDimStyle,
  resolveDimTextStyle,
  serializeModel,
  deserializeModel,
  DEFAULT_DIM_STYLE_ID,
  DEFAULT_TEXT_STYLE_ID,
  type SceneModel,
  type DimensionAnno,
  type Id,
} from '../src/core/index';
import { createAppearanceSlice } from '@state/slices/appearance';
import { createAnnotationsSlice } from '@state/slices/annotations';

/** Minimal store harness (same shape as tests/slices.test.ts). */
const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = { model, history: { past: [], future: [] } };
  const set = (patch: any) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    const prev = state.model;
    set({ model: fn(structuredClone(state.model)), history: { past: [...state.history.past, prev], future: [] } });
  };
  const install = (...slices: any[]) => {
    for (const slice of slices) Object.assign(state, slice(set, get, commit));
  };
  return { get, install, state: () => state };
};

/** A model holding one free-anchored dimension; returns it with the model. */
const withDimension = (): { m: SceneModel; dimId: Id } => {
  const m = emptyModel();
  const dimId = 'dim_test';
  m.annotations[dimId] = {
    id: dimId,
    kind: 'dimension',
    dimType: 'aligned',
    a: { point: [0, 0] },
    b: { point: [4000, 0] },
  };
  return { m, dimId };
};

const dimOf = (m: SceneModel, id: Id): DimensionAnno => {
  const a = m.annotations[id];
  if (!a || a.kind !== 'dimension') throw new Error('missing dimension');
  return a;
};

describe('dimension styles — seeding + resolution', () => {
  it('every new model seeds the default style with the built-in constants', () => {
    const m = emptyModel();
    const st = m.dimStyles[DEFAULT_DIM_STYLE_ID];
    expect(st).toBeDefined();
    expect(st.lineWidth).toBeCloseTo(1.2);
    expect(st.witnessWidth).toBeCloseTo(0.8);
    expect(st.tickWidth).toBeCloseTo(1.4);
    expect(st.tickAngle).toBe(45);
    expect(st.tickLength).toBe(7);
    expect(st.textStyleId).toBeUndefined(); // built-in constant-size number
  });

  it('resolveDimStyle: no styleId → default; explicit → that style; dangling → default', () => {
    const { m, dimId } = withDimension();
    const dim = dimOf(m, dimId);
    expect(resolveDimStyle(m, dim).id).toBe(DEFAULT_DIM_STYLE_ID);

    m.dimStyles['dim_bold'] = { ...m.dimStyles[DEFAULT_DIM_STYLE_ID], id: 'dim_bold', name: 'Bold', lineWidth: 3 };
    dim.styleId = 'dim_bold';
    expect(resolveDimStyle(m, dim).lineWidth).toBe(3);

    dim.styleId = 'dim_gone';
    expect(resolveDimStyle(m, dim).id).toBe(DEFAULT_DIM_STYLE_ID);
  });

  it('resolveDimStyle survives a model without a dimStyles map (hard fallback)', () => {
    const { m, dimId } = withDimension();
    const dim = dimOf(m, dimId);
    delete (m as Partial<SceneModel>).dimStyles;
    const st = resolveDimStyle(m, dim);
    expect(st.lineWidth).toBeCloseTo(1.2);
    expect(st.tickAngle).toBe(45);
  });

  it('resolveDimTextStyle: built-in by default, dim style supplies one, per-dimension overrides', () => {
    const { m, dimId } = withDimension();
    const dim = dimOf(m, dimId);
    expect(resolveDimTextStyle(m, dim)).toBeNull(); // built-in number

    m.textStyles['text_big'] = { id: 'text_big', name: 'Big', height: 500, color: '#ff0000' };
    m.dimStyles[DEFAULT_DIM_STYLE_ID].textStyleId = 'text_big';
    expect(resolveDimTextStyle(m, dim)?.height).toBe(500);

    dim.textStyleId = DEFAULT_TEXT_STYLE_ID;
    expect(resolveDimTextStyle(m, dim)?.id).toBe(DEFAULT_TEXT_STYLE_ID); // override wins

    dim.textStyleId = 'text_gone';
    expect(resolveDimTextStyle(m, dim)).toBeNull(); // dangling override → built-in
  });
});

describe('dimension styles — persistence', () => {
  it('a pre-v28 file (no dimStyles) seeds the default on load', () => {
    const { m } = withDimension();
    const raw = JSON.parse(serializeModel(m));
    delete raw.dimStyles;
    raw.version = 27;
    const loaded = deserializeModel(JSON.stringify(raw));
    expect(loaded.dimStyles[DEFAULT_DIM_STYLE_ID]).toBeDefined();
  });

  it('custom styles + assignments round-trip', () => {
    const { m, dimId } = withDimension();
    m.dimStyles['dim_fine'] = { ...m.dimStyles[DEFAULT_DIM_STYLE_ID], id: 'dim_fine', name: 'Fine', tickAngle: 60 };
    dimOf(m, dimId).styleId = 'dim_fine';
    const loaded = deserializeModel(serializeModel(m));
    expect(loaded.dimStyles['dim_fine'].tickAngle).toBe(60);
    expect(dimOf(loaded, dimId).styleId).toBe('dim_fine');
  });
});

describe('dimension styles — store CRUD + reference cleanup', () => {
  it('addDimStyle seeds the built-in look; updateDimStyle patches (id immutable)', () => {
    const h = harness();
    h.install(createAppearanceSlice);
    const id = h.get().addDimStyle('Site');
    const st = h.state().model.dimStyles[id];
    expect(st.name).toBe('Site');
    expect(st.lineWidth).toBeCloseTo(1.2);
    h.get().updateDimStyle(id, { tickAngle: 90, id: 'nope' });
    expect(h.state().model.dimStyles[id].tickAngle).toBe(90);
    expect(h.state().model.dimStyles[id].id).toBe(id);
  });

  it('deleteDimStyle removes it and clears dimensions back to the default; the default is protected', () => {
    const { m, dimId } = withDimension();
    const h = harness(m);
    h.install(createAppearanceSlice);
    const id = h.get().addDimStyle();
    // Assign then delete → the dimension's styleId reference is dropped.
    (h.state().model.annotations[dimId] as DimensionAnno).styleId = id;
    h.get().deleteDimStyle(id);
    expect(h.state().model.dimStyles[id]).toBeUndefined();
    expect((h.state().model.annotations[dimId] as DimensionAnno).styleId).toBeUndefined();

    h.get().deleteDimStyle(DEFAULT_DIM_STYLE_ID);
    expect(h.state().model.dimStyles[DEFAULT_DIM_STYLE_ID]).toBeDefined();
  });

  it('deleteTextStyle clears the number-style references on dimensions and dim styles', () => {
    const { m, dimId } = withDimension();
    m.textStyles['text_dim'] = { id: 'text_dim', name: 'Dim text', height: 300, color: '#333333' };
    m.dimStyles[DEFAULT_DIM_STYLE_ID].textStyleId = 'text_dim';
    dimOf(m, dimId).textStyleId = 'text_dim';
    const h = harness(m);
    h.install(createAppearanceSlice);
    h.get().deleteTextStyle('text_dim');
    expect(h.state().model.dimStyles[DEFAULT_DIM_STYLE_ID].textStyleId).toBeUndefined();
    expect((h.state().model.annotations[dimId] as DimensionAnno).textStyleId).toBeUndefined();
  });

  it('deleteLineType clears a dim style’s main/witness dash references', () => {
    const m = emptyModel();
    m.dimStyles[DEFAULT_DIM_STYLE_ID].lineTypeId = 'line-dashed';
    m.dimStyles[DEFAULT_DIM_STYLE_ID].witnessTypeId = 'line-dashed';
    const h = harness(m);
    h.install(createAppearanceSlice);
    h.get().deleteLineType('line-dashed');
    expect(h.state().model.dimStyles[DEFAULT_DIM_STYLE_ID].lineTypeId).toBeUndefined();
    expect(h.state().model.dimStyles[DEFAULT_DIM_STYLE_ID].witnessTypeId).toBeUndefined();
  });

  it('setDimensionStyle / setDimensionTextStyle set and clear (null → inherit)', () => {
    const { m, dimId } = withDimension();
    m.dimStyles['dim_x'] = { ...m.dimStyles[DEFAULT_DIM_STYLE_ID], id: 'dim_x', name: 'X' };
    const h = harness(m);
    h.install(createAnnotationsSlice);
    h.get().setDimensionStyle(dimId, 'dim_x');
    expect((h.state().model.annotations[dimId] as DimensionAnno).styleId).toBe('dim_x');
    h.get().setDimensionStyle(dimId, null);
    expect((h.state().model.annotations[dimId] as DimensionAnno).styleId).toBeUndefined();

    h.get().setDimensionTextStyle(dimId, DEFAULT_TEXT_STYLE_ID);
    expect((h.state().model.annotations[dimId] as DimensionAnno).textStyleId).toBe(DEFAULT_TEXT_STYLE_ID);
    h.get().setDimensionTextStyle(dimId, null);
    expect((h.state().model.annotations[dimId] as DimensionAnno).textStyleId).toBeUndefined();
  });
});
