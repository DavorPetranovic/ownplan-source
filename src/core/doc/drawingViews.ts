/**
 * One view list (v115, 2026-12-08). A 2D drawing's views live in the
 * model's `views` with `View.itemId` naming the drawing, so they sit in the
 * Views tab's folders and take presets like any view, and go on sheets like any view. What a
 * drawing view SHOWS (layers, underlays, renovation filters, linework) is the
 * drawing's; how it is organised (folders, view presets) is the model's.
 *
 * This file holds the load migration and the pure readers every surface uses
 * to find a view and the model its settings resolve against.
 */
import type { Id, SceneModel, Space, View } from '../types';
import { hostModelOf, hostSpaceIdOf, itemKindOfSpace, type LensState } from './items';
import { resolveViewSettings } from './viewSettings';
import { makeId } from '../model';
import { removeViews } from './cascade';

/** Store state, or a slice of it that may lack its Spaces (a test harness, a narrow selector). */
export type PartialLens = Pick<LensState, 'model'> & Partial<LensState>;

/** The host model; a state slice without its Spaces has only the open model. */
const hostOf = (s: PartialLens): SceneModel => {
  const { spaces, spaceOrder, activeSpaceId, inactiveSpaceData } = s;
  if (!spaces || !spaceOrder || activeSpaceId === undefined || !inactiveSpaceData) return s.model;
  return hostModelOf({ spaces, spaceOrder, activeSpaceId, inactiveSpaceData, model: s.model });
};

/**
 * A view by id, from the model's one view list (whichever Space is open).
 * The open item's own list answers for a view the model does not hold: an
 * editor's own views (a revolve or object editor) stay its own.
 */
export const viewOf = (s: PartialLens, id: Id | null | undefined): View | undefined =>
  id ? (hostOf(s).views[id] ?? s.model.views[id]) : undefined;

/** Whether a view looks at a 2D drawing (absent `itemId` = the model). */
export const isDrawingView = (v: View | undefined | null): v is View & { itemId: Id } => !!v?.itemId;

/** A drawing's views in the model's view list (any order). */
export const viewsOfDrawing = (host: SceneModel, itemId: Id): View[] =>
  Object.values(host.views).filter((v) => v.itemId === itemId);

/**
 * The model a view's own content and layers belong to: the drawing's for a
 * drawing view (live when it is the active Space, else its parked copy),
 * else the host's. Null when the drawing is gone.
 */
export const viewContentModelOf = (s: PartialLens, view: View): SceneModel | null => {
  if (!view.itemId) return hostOf(s);
  if (view.itemId === s.activeSpaceId) return s.model;
  return s.inactiveSpaceData?.[view.itemId]?.model ?? null;
};

/**
 * The model a view's settings resolve against: its content model (layers,
 * layer presets, renovation filters, styles) with the host's view list,
 * folders and view presets laid over it. For a model view it is the host.
 */
export const viewResolveModel = (content: SceneModel, host: SceneModel): SceneModel =>
  content === host
    ? host
    : ({ ...content, views: host.views, viewFolders: host.viewFolders, viewPresets: host.viewPresets } as SceneModel);

/**
 * Move every 2D drawing's own plan views into the host's view list (v115).
 * Ids are kept (a clash with a host id gets a fresh one, and the drawing's
 * view-bound notes follow it); a view in preset or inherit mode is baked to
 * manual with the values it showed, since its folder and presets stay
 * behind. 3D and section views of a drawing (none are made) stay put.
 * Idempotent: a moved view is no longer in the drawing. Returns the moved
 * ids by the id they had, so a caller can remap session references.
 */
export const migrateDrawingViews = (
  spaces: Record<Id, Space>,
  spaceOrder: Id[],
  activeSpaceId: Id,
  models: Record<Id, SceneModel>,
): Record<Id, Id> => {
  const renamed: Record<Id, Id> = {};
  const hostId = hostSpaceIdOf({ spaces, spaceOrder, activeSpaceId });
  const host = models[hostId];
  if (!host) return renamed;
  for (const sid of spaceOrder) {
    if (sid === hostId || itemKindOfSpace(spaces[sid]) !== 'drawing-2d') continue;
    const m = models[sid];
    if (!m) continue;
    for (const v of Object.values(m.views)) {
      if (v.kind === '3d' || v.kind === 'section' || v.kind === 'elevation' || v.sectionLineId) continue;
      const mode = v.settingsMode ?? 'manual';
      if (mode !== 'manual') {
        const resolved = resolveViewSettings(v, m);
        v.scale = resolved.scale;
        v.hiddenLayers = [...resolved.hiddenLayers];
        if (resolved.layerPresetId) v.layerPresetId = resolved.layerPresetId;
        else delete v.layerPresetId;
        if (resolved.renovationFilterId) v.renovationFilterId = resolved.renovationFilterId;
        else delete v.renovationFilterId;
        if (resolved.trace) v.trace = { ...resolved.trace };
        v.settingsMode = 'manual';
        delete v.viewPresetId;
      }
      let id = v.id;
      if (host.views[id]) {
        id = makeId('view');
        renamed[v.id] = id;
        for (const a of Object.values(m.annotations)) {
          const bound = a as { viewId?: Id };
          if (bound.viewId === v.id) bound.viewId = id;
        }
      }
      delete m.views[v.id];
      for (const f of Object.values(m.viewFolders)) {
        if (f.items.includes(v.id)) f.items = f.items.filter((x) => x !== v.id);
      }
      host.views[id] = { ...v, id, itemId: sid, spaceId: sid };
    }
  }
  // A view whose drawing is gone (one an undo brought back after the drawing
  // was deleted) goes, with its sheet drawings and folder entries.
  const orphans = Object.values(host.views)
    .filter((v) => v.itemId && itemKindOfSpace(spaces[v.itemId]) !== 'drawing-2d')
    .map((v) => v.id);
  if (orphans.length) removeViews(host, orphans);
  return renamed;
};

/** The model a view's settings resolve against, from store state (null when its drawing is gone). */
export const viewResolveModelOf = (s: PartialLens, view: View): SceneModel | null => {
  const content = viewContentModelOf(s, view);
  return content ? viewResolveModel(content, hostOf(s)) : null;
};

/** The model's one view list (v115), from store state or a slice of it. */
export const viewListOf = (s: PartialLens): SceneModel['views'] => hostOf(s).views;
