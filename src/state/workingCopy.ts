/**
 * The shared working copy of the view settings (S7; K-21 / K-23, M9 B): one
 * set of display settings every tile draws through. Its fields live on the
 * store (`hiddenLayerIds`, `workingLayerPresetId`, `activeRenovationFilterId`,
 * `activeStyle3dId`, `workingScale`); `settingsViewId` names the view they
 * came from, the one the tiles' link badge shows. The pure parts (drift,
 * Update view) are in core/doc/drift.ts; these helpers bind them to the store.
 */
import {
  hostModelOf,
  hostSpaceIdOf,
  isHostActiveOf,
  viewDrift,
  workingFromView,
  workingSettings,
  type DriftItem,
  type Id,
  type SceneModel,
  type View,
  viewOf,
  viewResolveModelOf,
} from '@core/index';
import type { AppState } from './store';

/** The working-copy fields of the store. */
export type WorkingCopyFields = Pick<
  AppState,
  | 'hiddenLayerIds'
  | 'workingLayerPresetId'
  | 'activeRenovationFilterId'
  | 'activeStyle3dId'
  | 'workingScale'
  | 'workingTrace'
>;

/**
 * The store patch that puts a view's stored settings into the working copy
 * and links the tiles to it. A 3D view has no drawing scale: the working
 * scale stays as it is. A 2D view has no 3D style (K-24): the 3D tiles keep
 * theirs.
 */
export const workingPatchFromView = (view: View, m: SceneModel): Partial<AppState> => {
  const w = workingFromView(view, m);
  return {
    settingsViewId: view.id,
    hiddenLayerIds: w.hiddenLayerIds,
    workingLayerPresetId: w.layerPresetId,
    activeRenovationFilterId: w.worksFilterId,
    ...(view.kind === '3d' ? { activeStyle3dId: w.styleId } : {}),
    ...(w.scale !== null ? { workingScale: w.scale } : {}),
    // The trace draws in 2D only: a 3D view leaves the canvas's trace alone.
    ...(view.kind === '3d' ? {} : { workingTrace: w.trace }),
  };
};

/**
 * The trace the 2D canvas draws now (v72, a view setting): the working
 * trace while it is on and its drawing still exists and is not the open
 * Space itself; null otherwise. Every renderer and snap reads this.
 */
export const activeTraceOf = (
  s: Pick<AppState, 'workingTrace' | 'spaces' | 'activeSpaceId'>,
): AppState['workingTrace'] => {
  const t = s.workingTrace;
  return t && t.enabled && s.spaces[t.spaceId] && t.spaceId !== s.activeSpaceId ? t : null;
};

/** The traced drawing's parked model while a trace is drawn; null otherwise. */
export const activeTraceModelOf = (
  s: Pick<AppState, 'workingTrace' | 'spaces' | 'activeSpaceId' | 'inactiveSpaceData'>,
): SceneModel | null => {
  const t = activeTraceOf(s);
  return t ? (s.inactiveSpaceData[t.spaceId]?.model ?? null) : null;
};

/** The view the tiles are linked to, when the model still has it. */
export const settingsViewOf = (s: Pick<AppState, 'settingsViewId' | 'model'>): View | null =>
  (s.settingsViewId && viewOf(s, s.settingsViewId)) || null;

/** Where the working copy departs from the linked view (empty with no view linked). */
export const driftOf = (s: AppState): DriftItem[] => {
  const view = settingsViewOf(s);
  return view ? viewDrift(workingSettings(s), view, viewResolveModelOf(s, view) ?? s.model) : [];
};

/** True while the working copy differs from the linked view (the Changed dot). */
export const hasDrift = (s: AppState): boolean => driftOf(s).length > 0;

/**
 * The model's linked view while its working copy differs from it, read
 * through the host (A1): while a 2D drawing or another item is open, the
 * model's working copy is parked in `workingCopies`, and the Navigator's
 * Views tab still marks the row. Null with no drift.
 */
export const hostDriftViewId = (s: AppState): Id | null => {
  if (isHostActiveOf(s)) return s.settingsViewId && hasDrift(s) ? s.settingsViewId : null;
  const wc = s.workingCopies[hostSpaceIdOf(s)];
  const m = hostModelOf(s);
  const view = wc?.settingsViewId ? m.views[wc.settingsViewId] : undefined;
  if (!wc || !view) return null;
  return viewDrift(workingSettings(wc), view, m).length ? view.id : null;
};
