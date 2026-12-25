/**
 * Free forms (v119): the model actions of the element kind. The Free form
 * tool, push/pull on a face, the in-place edit mode, the move of an edge and
 * Add vertex / Divide on an edge (freeformSplit.ts) add their state and actions to this slice (state types live here, not in
 * store.ts).
 */
import type { Id, RenovationStatus } from '@core/index';
import type { StoreSlice } from './types';
import { createFreeformToolSlice, type FreeformToolSlice } from './freeformTool';
import { createFreeformEdgeSlice, type FreeformEdgeSlice } from './freeformEdge';
import { createFreeformSplitSlice, type FreeformSplitSlice } from './freeformSplit';

export { pruneFreeformTransient } from './freeformTool';
export type { FreeformEdgeMoveSnap } from './freeformEdge';

/** What Properties writes on a free form. `null` clears a layer or a material (back to the default). */
export interface FreeformPatch {
  name?: string;
  layerId?: Id | null;
  /** 'existing' is stored as absent, as on every kind. */
  renovation?: RenovationStatus;
  materialId?: Id | null;
}

export interface FreeformSlice extends FreeformToolSlice, FreeformEdgeSlice, FreeformSplitSlice {
  /** Delete a free form. One undo step; clears its selection. */
  deleteFreeform: (id: Id) => void;
  /** Patch a free form's name, layer, renovation status or material. One undo step; an unchanged patch writes nothing. */
  updateFreeform: (id: Id, patch: FreeformPatch) => void;
}

export const createFreeformSlice: StoreSlice<FreeformSlice> = (set, get, commit) => ({
  ...createFreeformToolSlice(set, get, commit),
  ...createFreeformEdgeSlice(set, get, commit),
  ...createFreeformSplitSlice(set, get, commit),

  deleteFreeform: (id) => {
    if (!get().model.freeforms?.[id]) return;
    commit((m) => {
      if (m.freeforms) delete m.freeforms[id];
      return m;
    }, 'freeform.delete');
    const s = get();
    const patch: { selection?: null; multiSelection?: typeof s.multiSelection } = {};
    if (s.selection?.kind === 'freeform' && s.selection.id === id) patch.selection = null;
    if (s.multiSelection.some((r) => r.kind === 'freeform' && r.id === id))
      patch.multiSelection = s.multiSelection.filter((r) => !(r.kind === 'freeform' && r.id === id));
    if ('selection' in patch || patch.multiSelection) set(patch);
  },

  updateFreeform: (id, patch) => {
    const m0 = get().model;
    const ff = m0.freeforms?.[id];
    if (!ff || !patch) return;
    const next: { name?: string; layerId?: Id; renovation?: RenovationStatus; materialId?: Id } = {
      name: ff.name,
      layerId: ff.layerId,
      renovation: ff.renovation,
      materialId: ff.materialId,
    };
    if (patch.name !== undefined) next.name = patch.name.trim() || undefined;
    if (patch.layerId !== undefined) next.layerId = patch.layerId && m0.layers[patch.layerId] ? patch.layerId : patch.layerId === null ? undefined : ff.layerId;
    if (patch.renovation !== undefined) next.renovation = patch.renovation === 'existing' ? undefined : patch.renovation;
    if (patch.materialId !== undefined)
      next.materialId = patch.materialId && m0.materials[patch.materialId] ? patch.materialId : patch.materialId === null ? undefined : ff.materialId;
    const keys = ['name', 'layerId', 'renovation', 'materialId'] as const;
    if (keys.every((k) => next[k] === ff[k])) return;
    commit((m) => {
      const rec = m.freeforms?.[id];
      if (!rec) return m;
      for (const k of keys) {
        if (next[k] === undefined) delete rec[k];
        else (rec as unknown as Record<string, unknown>)[k] = next[k];
      }
      return m;
    }, 'freeform.update');
  },
});
