/**
 * References slice (P0-T4): the reference-document model edits (add / rename /
 * place / rotate / clip / delete). Reference documents (DXF underlays, PDFs,
 * images) live in the active Space's model; the interactive crop / set-origin /
 * rotate commands are separate slices that delegate the committed edit here.
 */
import { DEFAULT_PLACEMENT, rotatePlacementAround, makeId, editCrossesItself } from '@core/index';
import { dropDxf } from '@state/dxf/dxfDrawings';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { unitSlotPatch } from '../selectionTable';
import { SELF_CROSSING_NOTICE } from './draw';
import { referencePartCommandsEnded, referenceRings } from './underlayEdit';

type ReferencesSlice = Pick<
  AppState,
  | 'addReference'
  | 'renameReference'
  | 'setReferencePlacement'
  | 'rotateReferenceAround'
  | 'setReferenceClip'
  | 'clearReferenceClip'
  | 'setReferenceOpacity'
  | 'deleteReference'
  | 'selectReference'
>;

export const createReferencesSlice: StoreSlice<ReferencesSlice> = (set, get, commit) => ({
  addReference: (meta) => {
    const id = makeId('ref');
    commit((m) => {
      m.references[id] = { id, ...meta };
      return m;
    });
    return id;
  },

  renameReference: (referenceId, name) =>
    commit((m) => {
      const ref = m.references[referenceId];
      const trimmed = name.trim();
      if (ref && trimmed) ref.name = trimmed;
      return m;
    }),

  setReferencePlacement: (referenceId, patch) =>
    commit((m) => {
      const ref = m.references[referenceId];
      if (ref) ref.placement = { ...DEFAULT_PLACEMENT, ...ref.placement, ...patch };
      return m;
    }),

  rotateReferenceAround: (referenceId, pivot, deltaDeg) =>
    commit((m) => {
      const ref = m.references[referenceId];
      if (ref) ref.placement = rotatePlacementAround(ref.placement ?? DEFAULT_PLACEMENT, pivot, deltaDeg);
      return m;
    }),

  setReferenceClip: (referenceId, clip) => {
    // A ring that would cross itself is refused, as a plan region's outline is.
    const before = referenceRings(get().model, referenceId) ?? [];
    if ([clip.outer, ...clip.holes].some((ring, i) => editCrossesItself(before[i] ?? [], ring))) {
      get().setNotice(SELF_CROSSING_NOTICE);
      return;
    }
    commit((m) => {
      const ref = m.references[referenceId];
      if (ref) ref.clip = clip;
      return m;
    });
  },

  clearReferenceClip: (referenceId) => {
    commit((m) => {
      const ref = m.references[referenceId];
      if (ref) delete ref.clip;
      return m;
    });
    // End an in-progress crop or boundary edit on this reference (its rings are gone now).
    if (get().crop?.referenceId === referenceId) set({ crop: null });
    set(referencePartCommandsEnded(get(), referenceId));
  },

  setReferenceOpacity: (referenceId, opacity) =>
    commit((m) => {
      const ref = m.references[referenceId];
      if (ref && Number.isFinite(opacity)) ref.opacity = Math.min(1, Math.max(0.05, opacity));
      return m;
    }),

  deleteReference: (referenceId) => {
    // Free the in-memory parsed-underlay cache, but deliberately keep the
    // out-of-band bytes (IndexedDB): the model edit below is undoable, so undo
    // must be able to redraw the underlay. Orphaned bytes are a future GC
    // concern, not deleted here.
    dropDxf(referenceId);
    commit((m) => {
      delete m.references[referenceId];
      return m;
    });
    // End any in-progress command that targeted the now-deleted reference.
    const s = get();
    if (s.crop?.referenceId === referenceId) set({ crop: null });
    if (s.setOrigin?.referenceId === referenceId) set({ setOrigin: null });
    if (s.rotateRef?.referenceId === referenceId) set({ rotateRef: null });
    set(referencePartCommandsEnded(s, referenceId));
    if (s.selection?.kind === 'reference' && s.selection.id === referenceId) set({ ...clearedSelection(), palette: null });
  },

  selectReference: (id) =>
    set(
      id && get().model.references[id]
        ? { ...clearedSelection(), ...unitSlotPatch('reference', id) }
        : { ...clearedSelection(), palette: null },
    ),
});
