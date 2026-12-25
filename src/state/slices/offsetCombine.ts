/**
 * Offset and region combine commands (G34).
 *
 * Offset: the palette of a polyline, a fill, a slab or a wall starts it; the
 * palette then shows the distance field and a side flip while the plan draws
 * the preview (`OffsetOverlay`); Enter or Apply adds the parallel copy in one
 * undo step (`applyOffset`), Escape cancels.
 *
 * Region combine: Union / Subtract / Intersect on a fill's or a slab's palette
 * arms a pick; the next fill (or slab) picked is combined into the first one
 * (`combineRegions`, through the polygon-boolean-2d slot) in one undo step.
 * The first region keeps its properties; the picked one is consumed.
 */
import { applyOffset, combineRefusal, combineRegions, offsetForTarget, type Id } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';

type OffsetCombineSlice = Pick<
  AppState,
  | 'offset'
  | 'lastOffsetDistance'
  | 'startOffset'
  | 'setOffsetDistance'
  | 'flipOffset'
  | 'commitOffset'
  | 'cancelOffset'
  | 'regionCombine'
  | 'startRegionCombine'
  | 'cancelRegionCombine'
  | 'applyRegionCombine'
>;

export const createOffsetCombineSlice: StoreSlice<OffsetCombineSlice> = (set, get, commit) => ({
  offset: null,
  lastOffsetDistance: 200,

  startOffset: (target) =>
    set({ offset: { target, distance: get().lastOffsetDistance, flip: false }, move: null, rotate: null, mirror: null, regionCombine: null }),

  setOffsetDistance: (mm) => {
    const o = get().offset;
    if (o && Number.isFinite(mm) && mm > 0) set({ offset: { ...o, distance: mm } });
  },

  flipOffset: () => {
    const o = get().offset;
    if (o) set({ offset: { ...o, flip: !o.flip } });
  },

  commitOffset: () => {
    const o = get().offset;
    if (!o) return null;
    if (!offsetForTarget(get().model, o.target, o.distance, o.flip)) {
      get().setNotice('That distance is too large for this shape on this side.');
      return null;
    }
    let id: Id | null = null;
    commit((m) => {
      id = applyOffset(m, o.target, o.distance, o.flip);
      return m;
    }, 'offset');
    set({ offset: null, lastOffsetDistance: o.distance, palette: null });
    return id;
  },

  cancelOffset: () => set({ offset: null }),

  regionCombine: null,

  // The plan banner names the pick (ViewTiles PlanHuds), so no notice here.
  startRegionCombine: (op, kind, firstId) => set({ regionCombine: { op, kind, firstId }, palette: null, offset: null }),

  cancelRegionCombine: () => set({ regionCombine: null }),

  applyRegionCombine: (kind, op, firstId, otherIds) => {
    let refusal: string | null = null;
    commit((m) => {
      const r = combineRegions(m, kind, op, firstId, otherIds);
      if (!r.ok) refusal = combineRefusal(r.reason, op);
      return m;
    }, `region.${op}`);
    if (refusal) {
      get().setNotice(refusal);
      return false;
    }
    set({ ...clearedSelection(), regionCombine: null, palette: null });
    return true;
  },
});
