/**
 * Dimension alignment (rotated dimensions): `direction` turns a dimension into
 * a rotated one — the line runs along the picked reference direction and the
 * value is the a→b span projected onto it (for when the wanted length is not
 * the shortest distance between the two points). Covers the shared geometry
 * (renderer + picker), the derived value, and the store action.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createOpenPathProfile,
  dimensionValue,
  dimensionGeometry,
  dimensionLineSegment,
  visibleWorldEdges,
  type SceneModel,
  type DimensionAnno,
  type Id,
} from '../src/core/index';
import { createAnnotationsSlice } from '@state/slices/annotations';

const withDim = (): { m: SceneModel; dimId: Id; dim: DimensionAnno } => {
  const m = emptyModel();
  const dimId = 'dim_t';
  m.annotations[dimId] = {
    id: dimId,
    kind: 'dimension',
    dimType: 'aligned',
    a: { point: [0, 0] },
    b: { point: [3000, 4000] },
    offset: 500,
  };
  return { m, dimId, dim: m.annotations[dimId] as DimensionAnno };
};

describe('rotated dimension value + geometry', () => {
  it('direction projects the a→b span (x-axis → 3000, y-axis → 4000)', () => {
    const { m, dim } = withDim();
    expect(dimensionValue(m, dim)).toBeCloseTo(5000); // aligned = true distance
    dim.direction = 0;
    expect(dimensionValue(m, dim)).toBeCloseTo(3000);
    dim.direction = Math.PI / 2;
    expect(dimensionValue(m, dim)).toBeCloseTo(4000);
    // Direction is an axis: the opposite way measures the same span.
    dim.direction = Math.PI;
    expect(dimensionValue(m, dim)).toBeCloseTo(3000);
  });

  it('geometry: the dimension line runs along the direction, anchors project onto it', () => {
    const { m, dim } = withDim();
    dim.direction = 0; // horizontal dimension line, offset 500 along +y
    const geo = dimensionGeometry(m, dim)!;
    expect(geo.a2[0]).toBeCloseTo(0);
    expect(geo.a2[1]).toBeCloseTo(500);
    expect(geo.b2[0]).toBeCloseTo(3000); // b projected along the normal
    expect(geo.b2[1]).toBeCloseTo(500);
    // The picker sees the same line the renderer draws.
    const seg = dimensionLineSegment(m, dim)!;
    expect(seg.a2).toEqual(geo.a2);
    expect(seg.b2).toEqual(geo.b2);
  });

  it('aligned geometry is unchanged (b2 = b + n·offset, the pre-feature shape)', () => {
    const { m, dim } = withDim();
    const geo = dimensionGeometry(m, dim)!;
    // u = (3,4)/5 → n = (-4,3)/5; b2 = b + n*500 = (3000-400, 4000+300).
    expect(geo.b2[0]).toBeCloseTo(2600);
    expect(geo.b2[1]).toBeCloseTo(4300);
    expect(geo.a2[0]).toBeCloseTo(-400);
    expect(geo.a2[1]).toBeCloseTo(300);
  });

  it('offsetOverride substitutes the stored offset (live drag preview)', () => {
    const { m, dim } = withDim();
    dim.direction = 0;
    const geo = dimensionGeometry(m, dim, 1200)!;
    expect(geo.a2[1]).toBeCloseTo(1200);
  });
});

describe('align reference picker candidates', () => {
  it('edges inside groups are reachable in world coords; hidden layers drop out', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'P');
    const edgeId = m.profiles[pid].edgeIds[0];
    m.componentDefs['def_a'] = { id: 'def_a', name: 'D', memberIds: [pid] };
    m.groups['g_a'] = {
      id: 'g_a',
      name: 'G',
      transform: { position: [500, 500], rotation: Math.PI / 2 },
      defId: 'def_a',
      layerId: 'lay_x',
    };
    // The picker's candidate set (visibleWorldEdges) bakes the member edge to
    // world: local (1000,0) rotated 90° → (0,1000), translated → (500,1500).
    const we = visibleWorldEdges(m, {}).find((e) => e.id === edgeId);
    expect(we).toBeDefined();
    expect(we!.end[0]).toBeCloseTo(500);
    expect(we!.end[1]).toBeCloseTo(1500);
    // A hidden layer hides the group — its edges leave the candidate set.
    expect(visibleWorldEdges(m, { lay_x: true }).some((e) => e.id === edgeId)).toBe(false);
  });
});

describe('setDimensionDirection store action', () => {
  it('sets a direction and clears back to aligned (null)', () => {
    const { m, dimId } = withDim();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = { model: m, history: { past: [], future: [] } };
    const set = (patch: any) => (state = { ...state, ...patch });
    const get = () => state;
    const commit = (fn: (mm: SceneModel) => SceneModel) =>
      set({ model: fn(structuredClone(state.model)) });
    Object.assign(state, createAnnotationsSlice(set, get, commit));

    state.setDimensionDirection(dimId, Math.PI / 4);
    expect((state.model.annotations[dimId] as DimensionAnno).direction).toBeCloseTo(Math.PI / 4);
    state.setDimensionDirection(dimId, null);
    expect((state.model.annotations[dimId] as DimensionAnno).direction).toBeUndefined();
  });

  it('startAlignDimension arms the pick for a dimension only', () => {
    const { m, dimId } = withDim();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = { model: m, history: { past: [], future: [] } };
    const set = (patch: any) => (state = { ...state, ...patch });
    const get = () => state;
    const commit = (fn: (mm: SceneModel) => SceneModel) =>
      set({ model: fn(structuredClone(state.model)) });
    Object.assign(state, createAnnotationsSlice(set, get, commit));

    state.startAlignDimension('nope', 'parallel');
    expect(state.alignDim).toBeNull();
    state.startAlignDimension(dimId, 'perpendicular');
    expect(state.alignDim).toEqual({ dimId, mode: 'perpendicular' });
    state.cancelAlignDimension();
    expect(state.alignDim).toBeNull();
  });
});
