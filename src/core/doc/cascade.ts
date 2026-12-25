/**
 * Source -> view -> drawing cascade (v71, D3 C / DM-14). Each view looks from
 * one source (a storey for a plan, a section line for a section); deleting a
 * source deletes every view with that source and every drawing of those
 * views, inside the same commit, so it is one undo step and no view outlives
 * its source. `cascadeOf` lists what would go, for the confirm that names the
 * views and sheets affected (UI-22).
 */
import type { Id, SceneModel, View } from '../types';
import { hostOf } from '../annotation/viewHost';
import { removeTextBox } from '../model';

/** What a view looks from. Legacy views with neither field have no source. */
export type ViewSource = { kind: 'storey'; levelId: Id } | { kind: 'section'; sectionLineId: Id };

/** A view's source, or null for a view that names none (3D, legacy elevations). */
export const viewSourceOf = (view: View): ViewSource | null => {
  if (view.kind === 'section' && view.sectionLineId) return { kind: 'section', sectionLineId: view.sectionLineId };
  if (view.kind === 'plan' && view.levelId) return { kind: 'storey', levelId: view.levelId };
  return null;
};

/** Ids of every view with this source. */
export const viewIdsOfSource = (m: SceneModel, source: ViewSource): Id[] =>
  Object.values(m.views)
    .filter((v) => {
      const s = viewSourceOf(v);
      if (!s || s.kind !== source.kind) return false;
      return s.kind === 'storey'
        ? s.levelId === (source as { levelId: Id }).levelId
        : s.sectionLineId === (source as { sectionLineId: Id }).sectionLineId;
    })
    .map((v) => v.id);

/** What deleting these views takes with it: their drawings, by sheet. */
export interface ViewCascade {
  viewIds: Id[];
  drawings: { sheetId: Id; viewportId: Id }[];
  /** Sheets that lose at least one drawing. */
  sheetIds: Id[];
}

export const cascadeOf = (m: SceneModel, viewIds: Id[]): ViewCascade => {
  const ids = new Set(viewIds.filter((id) => m.views[id]));
  const drawings: ViewCascade['drawings'] = [];
  for (const sheet of Object.values(m.sheets)) {
    for (const vp of Object.values(sheet.viewports)) {
      if (ids.has(vp.viewId)) drawings.push({ sheetId: sheet.id, viewportId: vp.id });
    }
  }
  return { viewIds: [...ids], drawings, sheetIds: [...new Set(drawings.map((d) => d.sheetId))] };
};

/**
 * Delete views with their drawings, folder entries and the annotations bound
 * to them (mutates; call inside a commit). Other drawings keep their stored
 * numbers. Model-space annotations (no `viewId`) stay.
 */
export const removeViews = (m: SceneModel, viewIds: Id[]): void => {
  const ids = new Set(viewIds);
  if (!ids.size) return;
  for (const id of ids) delete m.views[id];
  for (const [annoId, a] of Object.entries(m.annotations)) {
    const bound = 'viewId' in a ? a.viewId : undefined;
    if ((bound && ids.has(bound)) || (hostOf(a) && ids.has(hostOf(a)!))) {
      removeTextBox(m, annoId);
      delete m.annotations[annoId];
    }
  }
  for (const sheet of Object.values(m.sheets)) {
    for (const [vpId, vp] of Object.entries(sheet.viewports)) {
      if (ids.has(vp.viewId)) delete sheet.viewports[vpId];
    }
  }
  for (const f of Object.values(m.viewFolders)) {
    if (f.items.some((id) => ids.has(id))) f.items = f.items.filter((id) => !ids.has(id));
  }
};

/** Delete a source's views and their drawings (mutates; inside the source's own delete commit). */
export const removeViewsOfSource = (m: SceneModel, source: ViewSource): Id[] => {
  const ids = viewIdsOfSource(m, source);
  removeViews(m, ids);
  return ids;
};
