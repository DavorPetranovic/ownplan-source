/**
 * The store side of a 3D click (decision 6): the editing context the plan's
 * selection rules read ({@link Pick3dContext}), and the commit of a picked
 * candidate. The rules themselves live in core (`pick3d.ts`).
 */
import { useMemo } from 'react';
import {
  pickCandidate3d,
  workingBlockedLayers,
  type Id,
  type Pick3dContext,
  type PickCandidate,
  type SceneModel,
  type Solid3dTarget,
  type TopLevel3dKind,
} from '@core/index';
import { useStore } from '@state/store';

const NO_HIDDEN: Record<string, boolean> = {};

/** The store fields a 3D pick context is read from. */
export interface Pick3dContextSource {
  model: SceneModel;
  activeGroupId: Id | null;
  activeTerrainId: Id | null;
  objectMemberFocus: { memberId: Id } | null;
  workingLayerPresetId: Id | null;
  /** The free form open for editing in place (slices/freeform.ts; absent = none). */
  freeformEditId?: Id | null;
}

/** The locks a 3D pick skips: the layers' own and the working preset's. Hidden
 *  layers are left out, since a hidden element is not drawn in 3D at all. */
const lockedOf = (model: SceneModel, presetId: Id | null): Record<Id, boolean> =>
  workingBlockedLayers(model, NO_HIDDEN, presetId);

/** The 3D pick context of a store state, outside React (tests, scripts). */
export const pick3dContextOf = (s: Pick3dContextSource): Pick3dContext => ({
  activeGroupId: s.activeGroupId,
  activeTerrainId: s.activeTerrainId,
  focusMemberId: s.objectMemberFocus?.memberId ?? null,
  lockedLayerIds: lockedOf(s.model, s.workingLayerPresetId),
  freeformEditId: s.freeformEditId ?? null,
});

/**
 * A pick read at click time: the store's model and context when the click
 * lands, so the solid holds no subscription for it (as OpeningObjects3D).
 */
export const lazyPick3d =
  (target: Solid3dTarget) =>
  (): PickCandidate | null => {
    const s = useStore.getState();
    return pickCandidate3d(s.model, target, pick3dContextOf(s));
  };

/** {@link lazyPick3d} for one element, stable while its kind and id are. */
export const useLazyPick3d = (kind: TopLevel3dKind, id: Id) =>
  useMemo(() => lazyPick3d({ kind, id }), [kind, id]);

/** The current 3D pick context; a new object only when one of its inputs changed. */
export const usePick3dContext = (): Pick3dContext => {
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const focusMemberId = useStore((s) => s.objectMemberFocus?.memberId ?? null);
  const layers = useStore((s) => s.model.layers);
  const layerPresets = useStore((s) => s.model.layerPresets);
  const presetId = useStore((s) => s.workingLayerPresetId);
  const freeformEditId = useStore((s) => s.freeformEditId);
  // Locks read only the layers and the presets; the model is read here so a
  // commit that leaves both alone keeps the same context object.
  const lockedLayerIds = useMemo(
    () => lockedOf(useStore.getState().model, presetId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layers, layerPresets, presetId],
  );
  return useMemo(
    () => ({ activeGroupId, activeTerrainId, focusMemberId, lockedLayerIds, freeformEditId }),
    [activeGroupId, activeTerrainId, focusMemberId, lockedLayerIds, freeformEditId],
  );
};
