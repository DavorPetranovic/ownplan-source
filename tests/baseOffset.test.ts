/**
 * Per-solid bottom elevation offset (`Extrusion.baseOffset` / `Wall.baseOffset`):
 * the base Z = home-storey elevation + offset, so the whole solid/wall shifts in Z
 * while `height` stays its extent. Ported alongside the boolean work because the
 * CSG operands derive their base Z through `baseZOf*`, so the offset composes with
 * cuts (see tests/booleanGeometry.test.ts for that composition).
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  baseZOfExtrusion,
  baseZOfWall,
  type SceneModel,
} from '@core/index';
import { createWallsSlice } from '@state/slices/walls';

const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = { model, history: { past: [], future: [] } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const set = (patch: any) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    state.model = fn(structuredClone(state.model));
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const install = (...slices: any[]) => {
    for (const slice of slices) Object.assign(state, slice(set, get, commit));
  };
  return { get, install, state: () => state };
};

describe('baseOffset (per-solid bottom elevation)', () => {
  it('baseZOfExtrusion adds the offset to the storey elevation', () => {
    const m = emptyModel();
    m.extrusions['ex'] = {
      id: 'ex',
      name: 'B',
      type: 'extrudeRegion',
      outerProfileId: 'p',
      holeProfileIds: [],
      height: 3000,
    };
    expect(baseZOfExtrusion(m, 'ex')).toBe(0);
    m.extrusions['ex'].baseOffset = 1500;
    expect(baseZOfExtrusion(m, 'ex')).toBe(1500);
    m.extrusions['ex'].baseOffset = -500;
    expect(baseZOfExtrusion(m, 'ex')).toBe(-500);
  });

  it('baseZOfWall adds the offset to the storey elevation', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [4000, 0]], 'W');
    expect(baseZOfWall(m, id)).toBe(0);
    m.walls[id].baseOffset = 900;
    expect(baseZOfWall(m, id)).toBe(900);
  });

  it('setWallBaseOffset sets a value and clears the field at 0 (stays absent)', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [4000, 0]], 'W');
    const h = harness(m);
    h.install(createWallsSlice);
    h.get().setWallBaseOffset(id, 750);
    expect(h.state().model.walls[id].baseOffset).toBe(750);
    h.get().setWallBaseOffset(id, 0);
    expect('baseOffset' in h.state().model.walls[id]).toBe(false);
  });
});
