/**
 * Mirror-selection slice: reflect a whole (single or multi-kind) selection across
 * an arbitrary axis. A 2-click flow (axis start → axis end) whose reflection is
 * applied via the shared engine `transformSelection`
 * ([@core/transformSelection](../../core/transformSelection.ts)) with a `mirror`
 * op. The `copy` variant reflects a clone (via `cloneAndTransform`) and leaves the
 * original — the mirror counterpart of Move / Rotate "+ Copy". `refs` is snapshot
 * at start so the command survives the live selection being cleared.
 *
 * Group instances are intentionally left in place under a mirror: a group's
 * `Transform` carries no reflection, so flipping an instance's contents is a later
 * milestone (see {@link ../../core/transformSelection#transformSelection}).
 */
import {
  transformSelection,
  cloneAndTransform,
  isEmptySelection,
  type SelectionRefs,
  type PastedRefs,
  type TransformOp,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { plantVaryOf } from './planting';
import { planTransformRefused } from './tiles';
import { selectedFromPasted } from './clearTransient';

type MirrorSlice = Pick<
  AppState,
  | 'mirror'
  | 'startSelectionMirror'
  | 'setMirrorCursor'
  | 'addMirrorPoint'
  | 'commitMirror'
  | 'cancelMirror'
>;

export const createMirrorSlice: StoreSlice<MirrorSlice> = (set, get, commit) => {
  /** Reflect the selection across the `a`→`b` axis (one undoable step) and end. */
  const apply = (a: [number, number], b: [number, number]) => {
    const mir = get().mirror;
    if (!mir) {
      set({ mirror: null });
      return;
    }
    // A degenerate axis (both points coincident) is a no-op — just end the command.
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) {
      set({ mirror: null, palette: null });
      return;
    }
    const op: TransformOp = { kind: 'mirror', a, b };
    if (mir.copy) {
      // "+ Copy": clone the selection in place, reflect the clone, and select it.
      let pasted!: PastedRefs;
      commit((m) => {
        pasted = cloneAndTransform(m, mir.refs, op, get().activeLevelId, get().activeGroupId, plantVaryOf(get()));
        return m;
      });
      set({ mirror: null, palette: null, ...selectedFromPasted(pasted) });
      return;
    }
    commit((m) => transformSelection(m, mir.refs, op));
    // End the command but keep the selection so the user can mirror again.
    set({ mirror: null, palette: null });
  };

  return {
    mirror: null,

    startSelectionMirror: (refs?: SelectionRefs, copy = false) => {
      if (planTransformRefused(get())) return;
      const r = refs ?? get().currentSelectionRefs();
      if (isEmptySelection(r)) return;
      const p = get().palette;
      set({
        mirror: { refs: r, stage: 'start', start: null, cursor: null, copy },
        // Owns the cursor like the other pointer commands; stand the rest down.
        move: null,
        rotate: null,
        roofGablePick: null,
        // Switch to the unified selection palette (keep its position) so the shared
        // Mirror HUD takes over regardless of which palette launched the command.
        palette: p ? { target: { kind: 'selection' }, x: p.x, y: p.y } : null,
      });
    },

    setMirrorCursor: (point) => {
      const mir = get().mirror;
      if (!mir) return;
      set({ mirror: { ...mir, cursor: point } });
    },

    addMirrorPoint: (point) => {
      const mir = get().mirror;
      if (!mir) return;
      if (mir.stage === 'start') {
        // 1st click: the first axis point.
        set({ mirror: { ...mir, start: point, cursor: point, stage: 'end' } });
      } else {
        // 2nd click: the second axis point — reflect across the line and apply.
        if (mir.start) apply(mir.start, point);
        else set({ mirror: null });
      }
    },

    commitMirror: () => {
      const mir = get().mirror;
      if (!mir || !mir.start || !mir.cursor) {
        set({ mirror: null });
        return;
      }
      apply(mir.start, mir.cursor);
    },

    cancelMirror: () => set({ mirror: null }),
  };
};
