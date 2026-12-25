/**
 * Post-copy **array** slice (SketchUp `*n` / `/n`). The transient itself
 * ({@link AppState.copyArray}) is *armed* by the Move / Rotate slices when a single
 * "+ Copy" commits — this slice owns the typing phase and the apply:
 *  - `beginCopyArray('*'|'/')` — enter the count-typing phase (from the hint pill).
 *  - `setCopyArrayValue` — digits typed into the count.
 *  - `applyCopyArray` — clone the original `refs` at the remaining array offsets
 *    ({@link arrayAdditionalOps}); the single copy already placed fills the last slot.
 *  - `cancelCopyArray` — dismiss (the single copy stays).
 *
 * The live ghost preview (as the count changes) is a render-only overlay; only the
 * apply touches the model, so a whole array is one undo step.
 */
import { cloneAndTransform, arrayAdditionalOps, UNIT_REF_KEYS, type PastedRefs } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { plantVaryOf } from './planting';
import { selectedFromPasted } from './clearTransient';

/** Clamp so a stray large number can't spawn thousands of clones in one commit. */
const MAX_COPIES = 500;

/** Merge several {@link PastedRefs} (the single copy + each added clone) into one. */
const mergePasted = (parts: PastedRefs[]): PastedRefs => {
  const out: PastedRefs = {
    edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [],
    filledRegionIds: [], importedModelIds: [],
  };
  for (const p of parts) {
    out.edgeIds.push(...p.edgeIds);
    out.extrusionIds.push(...p.extrusionIds);
    out.revolveIds.push(...p.revolveIds);
    out.wallIds.push(...p.wallIds);
    out.terrainIds.push(...p.terrainIds);
    out.groupIds.push(...p.groupIds);
    out.annotationIds.push(...p.annotationIds);
    out.filledRegionIds.push(...p.filledRegionIds);
    out.importedModelIds.push(...p.importedModelIds);
    for (const k of UNIT_REF_KEYS) if (p[k]?.length) (out[k] ??= []).push(...p[k]!);
  }
  return out;
};

/** The count from the typed value, clamped to [0, MAX_COPIES]. */
export const copyArrayCount = (value: string): number =>
  Math.min(parseInt(value, 10) || 0, MAX_COPIES);

type CopyArraySlice = Pick<
  AppState,
  'copyArray' | 'beginCopyArray' | 'setCopyArrayValue' | 'applyCopyArray' | 'cancelCopyArray'
>;

export const createCopyArraySlice: StoreSlice<CopyArraySlice> = (set, get, commit) => {
  /**
   * If an array is already committed (and still adjustable), `undo()` it back to the
   * single copy before a new count is applied — so `/5` then `/4` replaces rather than
   * stacks. Safe because nothing else commits while the window is armed, so the array
   * commit is the top of history. Restores the selection to the single copy.
   */
  const revertIfCommitted = () => {
    const ca = get().copyArray;
    if (!ca || !ca.committed) return;
    get().undo();
    set({ copyArray: { ...ca, committed: false }, ...selectedFromPasted(ca.copyIds) });
  };

  return {
    copyArray: null,

    beginCopyArray: (mode) => {
      revertIfCommitted();
      const ca = get().copyArray;
      if (!ca) return;
      set({ copyArray: { ...ca, input: { mode, value: '' } } });
    },

    setCopyArrayValue: (value) => {
      revertIfCommitted();
      const ca = get().copyArray;
      if (!ca || !ca.input) return;
      // Digits only; clamp length so the count stays sane.
      const digits = value.replace(/\D/g, '').slice(0, 4);
      set({ copyArray: { ...ca, input: { ...ca.input, value: digits } } });
    },

    applyCopyArray: () => {
      const ca = get().copyArray;
      if (!ca || !ca.input || ca.committed) return; // already applied — repeat Enter is a no-op
      const n = copyArrayCount(ca.input.value);
      if (n < 2) {
        // 1 (or blank) means just the copy already placed — confirm & dismiss.
        set({ copyArray: null });
        return;
      }
      const ops = arrayAdditionalOps(ca.op, ca.input.mode, n);
      const level = get().activeLevelId;
      const added: PastedRefs[] = [];
      const before = get().model;
      commit((m) => {
        added.length = 0; // the transform may run twice (store.ts runCommitTransform)
        for (const op of ops) added.push(cloneAndTransform(m, ca.refs, op, level, get().activeGroupId, plantVaryOf(get())));
        return m;
      });
      // Stay armed + committed so a follow-up *n / /n can replace this array; select
      // the whole array (the single copy plus every added clone).
      // A commit that changed nothing records no undo step: nothing for a
      // follow-up count to undo (it would undo the paste instead).
      set({
        copyArray: { ...ca, committed: get().model !== before },
        ...selectedFromPasted(mergePasted([ca.copyIds, ...added])),
      });
    },

    cancelCopyArray: () => set({ copyArray: null }),
  };
};
