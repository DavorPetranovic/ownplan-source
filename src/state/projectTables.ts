import type { SceneModel } from '@core/index';
import type { AppState } from './store';

/**
 * Text styles are project-wide (Dev Note 2bba999f): put the active Space's table on every
 * parked Space's model, so a parked sheet template or 2D drawing draws with the current
 * styles. Undo steps are left as they are (item creation undo keys on their identity);
 * undo and redo carry the current table forward instead (`withCurrentTextStyles`).
 * Null when every parked Space already has it.
 */
export const shareTextStyles = (
  inactive: AppState['inactiveSpaceData'],
  table: SceneModel['textStyles'],
): AppState['inactiveSpaceData'] | null => {
  const out = { ...inactive };
  let changed = false;
  for (const [sid, d] of Object.entries(inactive ?? {})) {
    if (!d || d.model.textStyles === table) continue;
    out[sid] = { ...d, model: { ...d.model, textStyles: table } };
    changed = true;
  }
  return changed ? out : null;
};

/**
 * The models a text style edit committed: undoing from one of them takes the edit back;
 * any other undo or redo keeps the project's current table, so a step recorded in this
 * Space before a style was changed elsewhere cannot bring the older table back.
 */
export const textStyleSteps = new WeakSet<SceneModel>();

/** `restored` as undo or redo shows it: with the current table unless the step is a style edit. */
export const withCurrentTextStyles = (restored: SceneModel, current: SceneModel, styleStep: boolean): SceneModel =>
  styleStep || restored.textStyles === current.textStyles ? restored : { ...restored, textStyles: current.textStyles };
