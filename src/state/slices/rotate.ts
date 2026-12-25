/**
 * Rotate-selection slice: rotate a whole (single or multi-kind) selection rigidly
 * about a pivot. Modelled on the rotate-reference command
 * ([refTransform.ts](./refTransform.ts)) — a 3-click flow (pivot → start line →
 * end) whose swept angle is applied via the shared engine `transformSelection`
 * ([@core/transformSelection](../../core/transformSelection.ts)). The user can
 * instead type an exact angle (the Move HUD's keyboard pattern). `refs` is snapshot
 * at start so the command survives the live selection being cleared.
 */
import {
  rotationDegrees,
  transformSelection,
  cloneAndTransform,
  isEmptySelection,
  type SelectionRefs,
  type PastedRefs,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { plantVaryOf } from './planting';
import { planTransformRefused } from './tiles';
import { selectedFromPasted } from './clearTransient';

type RotateSlice = Pick<
  AppState,
  | 'rotate'
  | 'startSelectionRotate'
  | 'setRotateCursor'
  | 'addRotatePoint'
  | 'setRotateAngle'
  | 'beginRotateKeyboard'
  | 'commitRotate'
  | 'cancelRotate'
>;

export const createRotateSlice: StoreSlice<RotateSlice> = (set, get, commit) => {
  /** Apply `deg` about the captured pivot (one undoable step) and end the command. */
  const apply = (deg: number) => {
    const r = get().rotate;
    if (!r || !r.base) {
      set({ rotate: null });
      return;
    }
    const pivot = r.base;
    if (deg !== 0) {
      if (r.copy) {
        // "+ Copy": clone the selection in place, rotate the clone, and select it;
        // arm the post-copy array (SketchUp *n / /n) with the exact rotation used.
        let pasted!: PastedRefs;
        commit((m) => {
          pasted = cloneAndTransform(m, r.refs, { kind: 'rotate', pivot, deg }, get().activeLevelId, get().activeGroupId, plantVaryOf(get()));
          return m;
        });
        set({
          rotate: null,
          palette: null,
          ...selectedFromPasted(pasted),
          copyArray: { kind: 'rotate', refs: r.refs, copyIds: pasted, op: { kind: 'rotate', pivot, deg }, input: null },
        });
        return;
      }
      commit((m) => transformSelection(m, r.refs, { kind: 'rotate', pivot, deg }));
    }
    // End the command but keep the selection so the user can rotate again.
    set({ rotate: null, palette: null });
  };

  /**
   * "+ Multi": stamp a clone about the pivot at the live swept angle (from the
   * fixed start line) and stay armed (Esc/cancel finishes). Not cumulative — the
   * pivot + start line never move, so each click/Enter drops a copy at the current
   * angle. Each stamp is its own undo step.
   */
  const applyMulti = (deg: number) => {
    const r = get().rotate;
    if (!r || !r.base) {
      set({ rotate: null });
      return;
    }
    if (deg === 0) return;
    const pivot = r.base;
    commit((m) => {
      cloneAndTransform(m, r.refs, { kind: 'rotate', pivot, deg }, get().activeLevelId, get().activeGroupId, plantVaryOf(get()));
      return m;
    });
    set({ rotate: { ...r, multiCount: (r.multiCount ?? 0) + 1 } });
  };

  return {
    rotate: null,

    startSelectionRotate: (refs?: SelectionRefs, copy = false, multi = false) => {
      if (planTransformRefused(get())) return;
      const r = refs ?? get().currentSelectionRefs();
      if (isEmptySelection(r)) return;
      const p = get().palette;
      set({
        rotate: {
          refs: r,
          stage: 'base',
          base: null,
          start: null,
          cursor: null,
          keyboard: false,
          angle: 0,
          copy: copy || multi, // "+ Multi" is a repeated "+ Copy"
          multi,
          multiCount: 0,
        },
        // Owns the cursor like the other pointer commands; stand the rest down.
        move: null,
        mirror: null,
        roofGablePick: null,
        // Switch to the unified selection palette (keep its position) so the shared
        // Rotate HUD takes over regardless of which palette launched the command.
        palette: p ? { target: { kind: 'selection' }, x: p.x, y: p.y } : null,
      });
    },

    setRotateCursor: (point) => {
      const r = get().rotate;
      if (!r || r.keyboard) return;
      set({ rotate: { ...r, cursor: point } });
    },

    addRotatePoint: (point) => {
      const r = get().rotate;
      if (!r) return;
      if (r.stage === 'base') {
        // 1st click: the pivot.
        set({ rotate: { ...r, base: point, cursor: point, stage: 'start' } });
      } else if (r.stage === 'start') {
        // 2nd click: the reference (start) line out of the pivot.
        set({ rotate: { ...r, start: point, cursor: point, stage: 'rotate' } });
      } else {
        // 3rd click: apply the swept angle (or the typed angle if the user is in
        // keyboard mode) about the pivot. "+ Multi" stamps a copy and stays armed.
        const { base, start } = r;
        if (base && start) {
          const swept = r.keyboard ? r.angle : rotationDegrees(base, start, point);
          if (r.multi) applyMulti(swept);
          else apply(swept);
        } else set({ rotate: null });
      }
    },

    setRotateAngle: (value) => {
      const r = get().rotate;
      if (!r) return;
      set({ rotate: { ...r, keyboard: true, angle: value } });
    },

    beginRotateKeyboard: () => {
      const r = get().rotate;
      if (r && !r.keyboard) set({ rotate: { ...r, keyboard: true } });
    },

    commitRotate: () => {
      const r = get().rotate;
      if (!r || !r.base) {
        set({ rotate: null });
        return;
      }
      const deg = r.keyboard
        ? r.angle
        : r.start && r.cursor
          ? rotationDegrees(r.base, r.start, r.cursor)
          : 0;
      // "+ Multi": Enter stamps a copy and stays armed; Esc (cancelRotate) finishes.
      if (r.multi) applyMulti(deg);
      else apply(deg);
    },

    cancelRotate: () => set({ rotate: null }),
  };
};
