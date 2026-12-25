/**
 * Where the demo opens: on a 3D view, alone, whatever was showing when it was
 * published. A demo with nothing in 3D opens on the plan.
 */
import type { SceneModel } from '@core/index';
import { FILE_DEFAULT_LAYOUT, useStore } from './store';
import { primaryTile } from './tileLayout';

/** Whether a 3D view of this model would be empty. */
export const nothingIn3d = (m: SceneModel): boolean =>
  [
    m.walls, m.extrusions, m.revolves, m.sweeps, m.lofts, m.solidOps, m.roofs, m.stairs, m.structuralMembers,
    m.railings, m.freeforms, m.importedModels, m.terrains, m.plants, m.plantingAreas, m.lamps,
  ].every((all) => !Object.keys(all ?? {}).length);

/**
 * The published 3D view with its camera, when one was showing; else the 3D
 * view in use then, the first saved one, or the default camera (CameraSync3D).
 */
export const showDemoIn3d = (): void => {
  const get = useStore.getState;
  // Published from inside a 2D drawing or an object: the model is the demo.
  get().ensureHostActive();
  const { model, tiles, activeView3dId, notice } = get();
  if (nothingIn3d(model)) return get().setViewportLayout(FILE_DEFAULT_LAYOUT);
  const showing = primaryTile(tiles, '3d');
  if (showing) {
    get().focusTile(showing);
    get().setViewportLayout('3d');
    return;
  }
  const last = activeView3dId && model.views[activeView3dId] ? activeView3dId : null;
  const view = last ?? Object.values(model.views).find((v) => v.kind === '3d' && !v.itemId)?.id ?? null;
  // The camera of the save belongs to the view it was left on.
  if (!last) useStore.setState({ pendingCamera3d: null });
  get().setActiveView3d(null);
  get().setViewportLayout('3d');
  if (view) get().setActiveView3d(view);
  // Nobody here has changed the plan's settings that this view replaces.
  useStore.setState({ notice });
};
