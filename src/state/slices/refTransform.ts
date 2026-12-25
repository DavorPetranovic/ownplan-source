/**
 * Reference-transform slices (P0-T4): the two interactive commands that
 * re-place a reference underlay —
 *  - **set-origin**: pick a point; translate the reference so it lands on (0,0);
 *  - **rotate-reference**: 3-click pivot / start-line / end-line rotate, previewed
 *    at render time and applied on the final click.
 * Both delegate the committed model edit to the references slice
 * (`setReferencePlacement` / `rotateReferenceAround`).
 */
import { DEFAULT_PLACEMENT, rotationDegrees } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';

/**
 * What an underlay command does to the selection as it starts. Started from the
 * selected underlay's palette, the underlay stays selected and its palette stays
 * open (the running verb highlighted), as the shared Move keeps its element;
 * otherwise the command clears the selection and the palette, as before.
 */
export const refCommandSelection = (
  s: Pick<AppState, 'selection'>,
  referenceId: string,
): Partial<AppState> =>
  s.selection?.kind === 'reference' && s.selection.id === referenceId ? {} : { palette: null, ...clearedSelection() };

type SetOriginSlice = Pick<
  AppState,
  'setOrigin' | 'startSetOrigin' | 'setOriginCursor' | 'commitSetOrigin' | 'cancelSetOrigin'
>;

export const createSetOriginSlice: StoreSlice<SetOriginSlice> = (set, get) => ({
  setOrigin: null,

  startSetOrigin: (referenceId) => {
    if (!get().model.references[referenceId]) return;
    set({
      setOrigin: { referenceId, cursor: null },
      // Owns the cursor like the other pointer commands: stand them down and
      // clear the selection/palette (mirrors how crop / measure start).
      draw: null,
      measure: null,
      crop: null,
      rotateRef: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      ...refCommandSelection(get(), referenceId),
      linkSourceId: null,
    });
  },

  setOriginCursor: (point) => {
    const { setOrigin } = get();
    if (!setOrigin) return;
    set({ setOrigin: { ...setOrigin, cursor: point } });
  },

  commitSetOrigin: (point) => {
    const so = get().setOrigin;
    if (!so) {
      return;
    }
    const ref = get().model.references[so.referenceId];
    if (ref) {
      // Translate the whole reference by -point so the picked world point lands
      // on the project origin (0,0); rotation/scale are untouched. Goes through
      // setReferencePlacement so it commits to history (undoable).
      const p = ref.placement ?? DEFAULT_PLACEMENT;
      get().setReferencePlacement(so.referenceId, { x: p.x - point[0], y: p.y - point[1] });
    }
    set({ setOrigin: null });
  },

  cancelSetOrigin: () => set({ setOrigin: null }),
});

type RotateRefSlice = Pick<
  AppState,
  'rotateRef' | 'startRotateRef' | 'addRotateRefPoint' | 'setRotateRefCursor' | 'cancelRotateRef'
>;

export const createRotateRefSlice: StoreSlice<RotateRefSlice> = (set, get) => ({
  rotateRef: null,

  startRotateRef: (referenceId) => {
    if (!get().model.references[referenceId]) return;
    set({
      rotateRef: { referenceId, stage: 'base', base: null, start: null, cursor: null },
      // Owns the cursor like the other pointer commands (mirrors set-origin).
      draw: null,
      measure: null,
      crop: null,
      setOrigin: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      ...refCommandSelection(get(), referenceId),
      linkSourceId: null,
    });
  },

  setRotateRefCursor: (point) => {
    const { rotateRef } = get();
    if (!rotateRef) return;
    // No model mutation: the rotation is previewed at render time from this
    // cursor (References2D), so the committed placement stays put until commit.
    set({ rotateRef: { ...rotateRef, cursor: point } });
  },

  addRotateRefPoint: (point) => {
    const { rotateRef } = get();
    if (!rotateRef) return;
    if (rotateRef.stage === 'base') {
      // 1st click: the pivot.
      set({ rotateRef: { ...rotateRef, base: point, cursor: point, stage: 'start' } });
    } else if (rotateRef.stage === 'start') {
      // 2nd click: the reference (start) line out of the pivot.
      set({ rotateRef: { ...rotateRef, start: point, cursor: point, stage: 'rotate' } });
    } else {
      // 3rd click: sweep from the start line to here and apply (one undoable step).
      const { base, start, referenceId } = rotateRef;
      if (base && start) {
        const delta = rotationDegrees(base, start, point);
        if (delta !== 0) get().rotateReferenceAround(referenceId, base, delta);
      }
      set({ rotateRef: null });
    }
  },

  cancelRotateRef: () => set({ rotateRef: null }),
});
