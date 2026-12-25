/**
 * Documentation operations (v71, DM-47 / UI-100..102). Each is a pure,
 * mutating transform over the host model, meant to run inside ONE `commit()`
 * (so it is one undo step and one ActionEvent); the store slice
 * (state/slices/doc.ts) wraps each in a commit, the registry commands
 * (ui/commands/docCommands.ts) call the slice, and a headless session can call
 * these directly on a save file. Ids are passed in, never minted here, so a
 * caller (and a test) knows them up front.
 *
 * Every operation refuses quietly (returns false / leaves the model as it was)
 * on a missing id or an edit that would break an invariant (a folder cycle, an
 * empty name), so a bad argument never half-applies.
 */
import { cloneData } from '../cloneData';
import type {
  Id,
  LayerPreset,
  LayerState,
  SceneModel,
  Sheet,
  SheetGroup,
  View,
  ViewFolder,
  ViewPreset,
  ViewSettingsMode,
  SpaceTraceRef,
} from '../types';
import type { Vec2 } from '../geometry/vec2';
import { folderChain, folderOf, layerPresetStates, resolveViewSettings, type ResolvedViewSettings } from './viewSettings';
import { removeViews } from './cascade';
import { nextDrawingNumber, nextSheetNumber } from './numbering';
import { drawingStack, dropRectAt, releaseAligned } from '../layout/drawings';
import { drawingFrameRect } from '../layout/drawingPlacement';
import { isBuiltInToken } from '../layout/sheetText';
import { drawingShowsNorthPoint, drawingShowsScaleBar, drawingTakesNorthPoint } from '../layout/drawingMarks';
import { normalizeTrueNorth, projectTrueNorth } from './trueNorth';

// --- folders -----------------------------------------------------------------

/** Folders under `parentId` (absent = top level), in display order. */
export const childFolders = (m: SceneModel, parentId?: Id): ViewFolder[] =>
  Object.values(m.viewFolders)
    .filter((f) => (f.parentId ?? undefined) === (parentId ?? undefined))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

/** A folder's subfolders at every depth (cycle-safe), not including itself. */
export const folderDescendants = (m: SceneModel, folderId: Id): Id[] => {
  const out: Id[] = [];
  const seen = new Set<Id>([folderId]);
  const queue = [folderId];
  while (queue.length) {
    const id = queue.shift()!;
    for (const f of Object.values(m.viewFolders)) {
      if (f.parentId === id && !seen.has(f.id)) {
        seen.add(f.id);
        out.push(f.id);
        queue.push(f.id);
      }
    }
  }
  return out;
};

/** Rewrite sibling `order` values 0..n-1, placing `moving` at `index` (end when absent). */
const reorderSiblings = (m: SceneModel, parentId: Id | undefined, moving: Id, index?: number): void => {
  const sibs = childFolders(m, parentId).filter((f) => f.id !== moving);
  const at = index === undefined ? sibs.length : Math.max(0, Math.min(index, sibs.length));
  const f = m.viewFolders[moving];
  if (f) sibs.splice(at, 0, f);
  sibs.forEach((s, i) => (s.order = i));
};

export const addViewFolder = (m: SceneModel, id: Id, name: string, parentId?: Id): boolean => {
  const n = name.trim();
  if (!n || m.viewFolders[id]) return false;
  if (parentId && !m.viewFolders[parentId]) return false;
  m.viewFolders[id] = { id, name: n, order: childFolders(m, parentId).length, items: [], ...(parentId ? { parentId } : {}) };
  return true;
};

export const renameFolder = (m: SceneModel, folderId: Id, name: string): boolean => {
  const f = m.viewFolders[folderId];
  const n = name.trim();
  if (!f || !n || f.name === n) return false;
  f.name = n;
  return true;
};

/**
 * Move a folder under `parentId` (null = top level) at `index` among its new
 * siblings. Refuses a move into itself or one of its own subfolders.
 */
export const moveFolder = (m: SceneModel, folderId: Id, parentId: Id | null, index?: number): boolean => {
  const f = m.viewFolders[folderId];
  if (!f) return false;
  if (parentId && (!m.viewFolders[parentId] || parentId === folderId || folderDescendants(m, folderId).includes(parentId)))
    return false;
  const oldParent = f.parentId;
  if (parentId) f.parentId = parentId;
  else delete f.parentId;
  if (oldParent !== f.parentId) childFolders(m, oldParent).forEach((s, i) => (s.order = i));
  reorderSiblings(m, f.parentId, folderId, index);
  return true;
};

/**
 * Delete a folder. `'keepContents'` (the default) hands its views and
 * subfolders to its parent (top level when it has none), so no view is lost;
 * `'deleteViews'` deletes its views and every subfolder's views too, with their
 * drawings (the D3 cascade), in this same step.
 */
export const deleteFolder = (m: SceneModel, folderId: Id, mode: 'keepContents' | 'deleteViews' = 'keepContents'): Id[] => {
  const f = m.viewFolders[folderId];
  if (!f) return [];
  const parent = f.parentId ? m.viewFolders[f.parentId] : undefined;
  if (mode === 'deleteViews') {
    const all = [folderId, ...folderDescendants(m, folderId)];
    const viewIds = all.flatMap((id) => m.viewFolders[id]?.items ?? []);
    for (const id of all) delete m.viewFolders[id];
    removeViews(m, viewIds);
    childFolders(m, f.parentId).forEach((s, i) => (s.order = i));
    return viewIds;
  }
  if (parent) parent.items = [...parent.items, ...f.items.filter((id) => !parent.items.includes(id))];
  const subs = childFolders(m, folderId);
  delete m.viewFolders[folderId];
  for (const s of subs) {
    if (f.parentId) s.parentId = f.parentId;
    else delete s.parentId;
  }
  childFolders(m, f.parentId).forEach((s, i) => (s.order = i));
  return [];
};

/** Move a view into `folderId` (null = no folder) at `index`; a view sits in at most one folder. */
export const moveViewToFolder = (m: SceneModel, viewId: Id, folderId: Id | null, index?: number): boolean => {
  if (!m.views[viewId]) return false;
  if (folderId && !m.viewFolders[folderId]) return false;
  for (const f of Object.values(m.viewFolders)) {
    if (f.items.includes(viewId)) f.items = f.items.filter((id) => id !== viewId);
  }
  if (folderId) {
    const items = [...m.viewFolders[folderId].items];
    items.splice(index === undefined ? items.length : Math.max(0, Math.min(index, items.length)), 0, viewId);
    m.viewFolders[folderId].items = items;
  }
  return true;
};

/**
 * The views a folder's preset reaches: those in the folder and in subfolders
 * that carry no preset of their own (a subfolder with its own preset starts a
 * new branch, and so does everything under it).
 */
export const viewsGovernedByFolder = (m: SceneModel, folderId: Id): Id[] => {
  const out: Id[] = [];
  const walk = (id: Id, seen: Set<Id>) => {
    const f = m.viewFolders[id];
    if (!f || seen.has(id)) return;
    seen.add(id);
    out.push(...f.items.filter((v) => m.views[v]));
    for (const c of childFolders(m, id)) if (!c.viewPresetId || !m.viewPresets[c.viewPresetId]) walk(c.id, seen);
  };
  walk(folderId, new Set());
  return out;
};

/** What a view shows, as one comparable key (layer order does not matter). */
const shownKey = (resolved: ResolvedViewSettings): string =>
  JSON.stringify([
    resolved.layerPresetId,
    resolved.renovationFilterId,
    resolved.style3dId,
    resolved.scale,
    [...resolved.hiddenLayers].sort(),
  ]);

const sameSettings = (a: ResolvedViewSettings, b: ResolvedViewSettings): boolean => shownKey(a) === shownKey(b);

/** The folder as it would be with `presetId`, or null when either does not exist. */
const folderTrial = (m: SceneModel, folderId: Id, presetId: Id | null): SceneModel | null => {
  if (!m.viewFolders[folderId] || !presetId || !m.viewPresets[presetId]) return null;
  return { ...m, viewFolders: { ...m.viewFolders, [folderId]: { ...m.viewFolders[folderId], viewPresetId: presetId } } };
};

/**
 * Every Manual view the folder would govern with `presetId`: the views Apply
 * switches to Inherit, including those whose values already match (they show
 * no change now, and follow later edits of the preset).
 */
export const folderManualViews = (m: SceneModel, folderId: Id, presetId: Id | null): Id[] => {
  const trial = folderTrial(m, folderId, presetId);
  if (!trial) return [];
  return viewsGovernedByFolder(trial, folderId).filter((id) => (m.views[id].settingsMode ?? 'manual') === 'manual');
};

/**
 * UI-5 A preview: the Manual views that would change on screen if the folder
 * took `presetId` and they were made to follow it. A Manual view whose own
 * values already equal what the folder would hand down is not listed.
 */
export const folderPresetPreview = (m: SceneModel, folderId: Id, presetId: Id | null): Id[] => {
  const trial = folderTrial(m, folderId, presetId);
  if (!trial) return [];
  return folderManualViews(m, folderId, presetId).filter((id) => {
    const v = m.views[id];
    return !sameSettings(resolveViewSettings(v, m), resolveViewSettings({ ...v, settingsMode: 'inherit' }, trial));
  });
};

/**
 * Give a folder a view preset (null clears it). `'keepManual'` leaves Manual
 * views as they are (they show as exceptions); `'apply'` switches every Manual
 * view the folder governs to Inherit, the ones that already match included, so
 * the whole folder follows the preset. Returns the Manual views that change on screen.
 */
export const setFolderPreset = (
  m: SceneModel,
  folderId: Id,
  presetId: Id | null,
  policy: 'apply' | 'keepManual' = 'keepManual',
): Id[] | null => {
  const f = m.viewFolders[folderId];
  if (!f) return null;
  if (presetId && !m.viewPresets[presetId]) return null;
  const changed = folderPresetPreview(m, folderId, presetId);
  const manual = folderManualViews(m, folderId, presetId);
  if (presetId) f.viewPresetId = presetId;
  else delete f.viewPresetId;
  if (policy === 'apply') for (const id of manual) m.views[id].settingsMode = 'inherit';
  return changed;
};

// --- view settings -----------------------------------------------------------

/**
 * Write the settings in effect into a view's own (Manual) fields, so turning it
 * Manual changes nothing on screen. Scale is the view's own field in every
 * mode; when a preset supplied the scale, that value is kept.
 */
// A layer preset in effect stays the Manual view's layer source (it wins over
// the inline set); `toggleViewLayer` drops it and edits the inline set.
const materializeManual = (v: View, resolved: ResolvedViewSettings): void => {
  if (resolved.layerPresetId) v.layerPresetId = resolved.layerPresetId;
  else delete v.layerPresetId;
  v.hiddenLayers = [...resolved.hiddenLayers];
  if (resolved.renovationFilterId) v.renovationFilterId = resolved.renovationFilterId;
  else delete v.renovationFilterId;
  if (resolved.style3dId) v.style3dId = resolved.style3dId;
  else delete v.style3dId;
  if (resolved.trace) v.trace = { ...resolved.trace };
  else delete v.trace;
  v.scale = resolved.scale;
};

/**
 * Switch how a view takes its settings (D4 A). To Manual: the values in effect
 * are copied into the view first, so nothing changes on screen. To View
 * preset: `presetId` (or the view's last one) must exist. To Inherit: follows
 * its folder. The view's own scale is kept in every switch; a preset that sets
 * a scale shows that scale while it applies.
 */
export const setViewSettingsMode = (m: SceneModel, viewId: Id, mode: ViewSettingsMode, presetId?: Id): boolean => {
  const v = m.views[viewId];
  if (!v) return false;
  if (mode === 'manual') {
    materializeManual(v, resolveViewSettings(v, m));
    v.settingsMode = 'manual';
    return true;
  }
  if (mode === 'preset') {
    const pid = presetId ?? v.viewPresetId;
    if (!pid || !m.viewPresets[pid]) return false;
    v.settingsMode = 'preset';
    v.viewPresetId = pid;
    return true;
  }
  v.settingsMode = 'inherit';
  return true;
};

/** Put a view on a view preset (mode `'preset'`). */
export const setViewPreset = (m: SceneModel, viewId: Id, presetId: Id): boolean =>
  setViewSettingsMode(m, viewId, 'preset', presetId);

/**
 * Stop a view following its folder: it becomes Manual with the values in
 * effect (it stays in the folder and shows as an exception there).
 */
export const detachFromFolder = (m: SceneModel, viewId: Id): boolean => setViewSettingsMode(m, viewId, 'manual');

// --- view presets ------------------------------------------------------------

/**
 * A new view preset: `settings` as given, or, with `fromViewId`, the settings
 * that view shows now, its drawing scale included (a 3D view has none, so a
 * preset taken from one leaves the scale to each view, UI-3).
 */
export const addViewPreset = (
  m: SceneModel,
  id: Id,
  name: string,
  settings?: ViewPreset['settings'],
  fromViewId?: Id,
): boolean => {
  const n = name.trim();
  if (!n || m.viewPresets[id]) return false;
  let s: ViewPreset['settings'] = { ...(settings ?? {}) };
  const from = fromViewId ? m.views[fromViewId] : undefined;
  if (from) {
    const resolved = resolveViewSettings(from, m);
    s = {
      ...(resolved.layerPresetId ? { layerPresetId: resolved.layerPresetId } : { hiddenLayers: [...resolved.hiddenLayers] }),
      ...(resolved.renovationFilterId ? { renovationFilterId: resolved.renovationFilterId } : {}),
      ...(resolved.style3dId ? { style3dId: resolved.style3dId } : {}),
      ...(from.kind !== '3d' && resolved.scale > 0 ? { scale: resolved.scale } : {}),
      // No trace: a preset made from a view leaves the trace to each view (v72).
    };
  }
  m.viewPresets[id] = { id, name: n, settings: s };
  return true;
};

/**
 * Rename a preset and / or patch its settings. A settings key set to
 * `undefined` (or null) is cleared ("none"; for scale, "each view's own").
 */
export const updateViewPreset = (
  m: SceneModel,
  presetId: Id,
  patch: { name?: string; settings?: { [K in keyof ViewPreset['settings']]?: ViewPreset['settings'][K] | null } },
): boolean => {
  const p = m.viewPresets[presetId];
  if (!p) return false;
  const before = JSON.stringify(p);
  if (patch.name !== undefined) {
    const n = patch.name.trim();
    if (!n) return false;
    p.name = n;
  }
  if (patch.settings) {
    const next: Record<string, unknown> = { ...p.settings };
    for (const [k, val] of Object.entries(patch.settings)) {
      if (val === undefined || val === null) delete next[k];
      else next[k] = val;
    }
    if (typeof next.scale === 'number' && !(next.scale > 0)) delete next.scale;
    p.settings = next as ViewPreset['settings'];
  }
  // A patch that changes nothing (a rename to the same name) takes no undo step.
  return JSON.stringify(p) !== before;
};

/**
 * Delete a view preset. Every view it currently styles (directly or through a
 * folder) is first made Manual with the values it shows, and every folder
 * stops pointing at it, so nothing changes on screen.
 */
export const deleteViewPreset = (m: SceneModel, presetId: Id): boolean => {
  if (!m.viewPresets[presetId]) return false;
  for (const v of Object.values(m.views)) {
    if (resolveViewSettings(v, m).viewPresetId === presetId) setViewSettingsMode(m, v.id, 'manual');
    if (v.viewPresetId === presetId) delete v.viewPresetId;
  }
  for (const f of Object.values(m.viewFolders)) if (f.viewPresetId === presetId) delete f.viewPresetId;
  delete m.viewPresets[presetId];
  return true;
};

// --- layer presets -----------------------------------------------------------

/**
 * A new layer preset. With `hiddenLayerIds` (the layers OFF now) every named
 * layer is captured; later layers take `otherLayers` (visible by default).
 */
export const addLayerPreset = (m: SceneModel, id: Id, name: string, hiddenLayerIds: Id[] = []): boolean => {
  const n = name.trim();
  if (!n || m.layerPresets[id]) return false;
  const hidden = new Set(hiddenLayerIds);
  const states: Record<Id, LayerState> = {};
  for (const lid of Object.keys(m.layers)) states[lid] = hidden.has(lid) ? 'hidden' : 'visible';
  const locked = Object.values(m.layers).filter((l) => l.locked).map((l) => l.id);
  m.layerPresets[id] = { id, name: n, states, otherLayers: 'visible', ...(locked.length ? { locked } : {}) };
  return true;
};

/**
 * Set one layer's state in a preset, or (`layerId` null) the state of every
 * layer the preset does not name, including layers created later. `'locked'`
 * / `'unlocked'` change the lock and keep the visibility state (A11).
 */
export const setLayerPresetState = (
  m: SceneModel,
  presetId: Id,
  layerId: Id | null,
  state: LayerState | 'locked' | 'unlocked',
): boolean => {
  const p: LayerPreset | undefined = m.layerPresets[presetId];
  if (!p) return false;
  if (layerId !== null && !m.layers[layerId]) return false;
  if (state === 'locked' || state === 'unlocked') {
    const lock = state === 'locked';
    if (layerId === null) {
      if (lock) p.otherLayersLocked = true;
      else delete p.otherLayersLocked;
      return true;
    }
    // Lock is per layer: a named layer keeps its visibility state.
    if (!(layerId in p.states)) p.states = { ...p.states, [layerId]: p.otherLayers };
    const set = new Set(p.locked ?? []);
    if (lock) set.add(layerId);
    else set.delete(layerId);
    if (set.size) p.locked = [...set];
    else delete p.locked;
    return true;
  }
  if (layerId === null) p.otherLayers = state;
  else p.states = { ...p.states, [layerId]: state };
  return true;
};

export const renameLayerPreset = (m: SceneModel, presetId: Id, name: string): boolean => {
  const p = m.layerPresets[presetId];
  const n = name.trim();
  if (!p || !n || p.name === n) return false;
  p.name = n;
  return true;
};

/**
 * Delete a layer preset. Views and view presets that showed through it keep
 * the hidden set it gave them (written inline), so the visible layers do not
 * change. Its lock and grey states are NOT carried: views have no inline lock
 * or grey set, so layers only the preset locked become selectable again and
 * grey layers draw as visible (as grey already does). The delete confirm
 * (S4 / S7) should name the lost locks; `Layer.locked` is untouched.
 */
export const deleteLayerPreset = (m: SceneModel, presetId: Id): boolean => {
  const p = m.layerPresets[presetId];
  if (!p) return false;
  const hidden = layerPresetStates(m, p).hidden;
  for (const v of Object.values(m.views)) {
    if (v.layerPresetId === presetId) {
      delete v.layerPresetId;
      v.hiddenLayers = [...hidden];
    }
  }
  for (const vp of Object.values(m.viewPresets)) {
    if (vp.settings.layerPresetId === presetId) {
      const { layerPresetId: _gone, ...rest } = vp.settings;
      vp.settings = { ...rest, hiddenLayers: [...hidden] };
    }
  }
  delete m.layerPresets[presetId];
  return true;
};

// --- sheets ------------------------------------------------------------------

export const addSheetGroup = (
  m: SceneModel,
  id: Id,
  name: string,
  opts: { parentId?: Id; numberPrefix?: string; numbering?: SheetGroup['numbering'] } = {},
): boolean => {
  const n = name.trim();
  if (!n || m.sheetGroups[id]) return false;
  if (opts.parentId && !m.sheetGroups[opts.parentId]) return false;
  const order = Object.values(m.sheetGroups).filter((g) => g.parentId === opts.parentId).length;
  m.sheetGroups[id] = {
    id,
    name: n,
    order,
    ...(opts.parentId ? { parentId: opts.parentId } : {}),
    ...(opts.numberPrefix ? { numberPrefix: opts.numberPrefix } : {}),
    ...(opts.numbering ? { numbering: opts.numbering } : {}),
  };
  return true;
};

/** Patch a sheet group's name, prefix or numbering (null clears prefix / numbering). */
export const updateSheetGroup = (
  m: SceneModel,
  groupId: Id,
  patch: { name?: string; numberPrefix?: string | null; numbering?: SheetGroup['numbering'] | null },
): boolean => {
  const g = m.sheetGroups[groupId];
  if (!g) return false;
  const before = JSON.stringify(g);
  if (patch.name !== undefined) {
    const n = patch.name.trim();
    if (!n) return false;
    g.name = n;
  }
  if (patch.numberPrefix !== undefined) {
    if (patch.numberPrefix) g.numberPrefix = patch.numberPrefix;
    else delete g.numberPrefix;
  }
  if (patch.numbering !== undefined) {
    if (patch.numbering) g.numbering = patch.numbering;
    else delete g.numbering;
  }
  // A patch that changes nothing (a rename to the same name) takes no undo step.
  return JSON.stringify(g) !== before;
};

/** Delete a sheet group; its sheets (and subgroups) move to its parent, numbers unchanged. */
export const deleteSheetGroup = (m: SceneModel, groupId: Id): boolean => {
  const g = m.sheetGroups[groupId];
  if (!g) return false;
  for (const s of Object.values(m.sheets)) {
    if (s.groupId !== groupId) continue;
    if (g.parentId) s.groupId = g.parentId;
    else delete s.groupId;
  }
  for (const c of Object.values(m.sheetGroups)) {
    if (c.parentId !== groupId) continue;
    if (g.parentId) c.parentId = g.parentId;
    else delete c.parentId;
  }
  delete m.sheetGroups[groupId];
  return true;
};

/** Put a sheet in a group (null = ungrouped). Its stored number does not change. */
export const setSheetGroup = (m: SceneModel, sheetId: Id, groupId: Id | null): boolean => {
  const s = m.sheets[sheetId];
  if (!s || (groupId && !m.sheetGroups[groupId])) return false;
  if (groupId) s.groupId = groupId;
  else delete s.groupId;
  return true;
};

/** Sheets that print this number, other than `exceptSheetId`. */
export const sheetsWithNumber = (m: SceneModel, number: string, exceptSheetId?: Id): Id[] =>
  Object.values(m.sheets)
    .filter((s) => s.id !== exceptSheetId && s.number === number)
    .map((s) => s.id);

/** Set a sheet's stored number. Refuses an empty number or one another sheet prints. */
export const setSheetNumber = (m: SceneModel, sheetId: Id, number: string): boolean => {
  const s = m.sheets[sheetId];
  const n = number.trim();
  if (!s || !n || sheetsWithNumber(m, n, sheetId).length) return false;
  s.number = n;
  return true;
};

/**
 * Duplicate a sheet under `newId` (UI-23): same page, template, group and
 * drawings (each one more drawing of the same view, under the matching id in
 * `viewportIds`, which lists one id per drawing in the original's key order),
 * a new name ("Name 2", ...) and the next free number in its group, placed
 * right after the original in the book.
 */
export const duplicateSheet = (m: SceneModel, sheetId: Id, newId: Id, viewportIds: Id[]): boolean => {
  const s = m.sheets[sheetId];
  const vpKeys = s ? Object.keys(s.viewports) : [];
  if (!s || m.sheets[newId] || viewportIds.length < vpKeys.length) return false;
  const used = new Set(Object.values(m.sheets).map((x) => x.name));
  const stem = s.name.replace(/\s+\d+$/, '');
  let n = 2;
  while (used.has(`${stem} ${n}`)) n += 1;
  const viewports: Sheet['viewports'] = {};
  // Old drawing id -> its copy's id, so a lined-up 2D drawing on the copy
  // lines up with the copied plan drawing, never the original sheet's.
  const remap = new Map<Id, Id>(vpKeys.map((k, i) => [k, viewportIds[i]]));
  vpKeys.forEach((k, i) => {
    const id = viewportIds[i];
    const vp = { ...cloneData(s.viewports[k]), id };
    if (vp.alignWith) {
      const to = remap.get(vp.alignWith);
      if (to) vp.alignWith = to;
      else delete vp.alignWith;
    }
    viewports[id] = vp;
  });
  m.sheets[newId] = { ...cloneData(s), id: newId, name: `${stem} ${n}`, number: nextSheetNumber(m, s.groupId), viewports };
  const order = m.sheetOrder.filter((id) => id !== newId);
  const at = order.indexOf(sheetId);
  order.splice(at < 0 ? order.length : at + 1, 0, newId);
  m.sheetOrder = order;
  return true;
};

/** Set the book order: `order` first (unknown ids dropped), then every sheet it misses, in today's order. */
export const reorderSheets = (m: SceneModel, order: Id[]): boolean => {
  const first = order.filter((id, i) => m.sheets[id] && order.indexOf(id) === i);
  const rest = [...m.sheetOrder, ...Object.keys(m.sheets)].filter(
    (id, i, a) => m.sheets[id] && !first.includes(id) && a.indexOf(id) === i,
  );
  m.sheetOrder = [...first, ...rest];
  return true;
};

// --- views -------------------------------------------------------------------

/** "Name 2", "Name 3", ...: the first name no view uses. */
export const nextViewName = (m: SceneModel, base: string): string => {
  const used = new Set(Object.values(m.views).map((v) => v.name));
  const stem = base.replace(/\s+\d+$/, '');
  let n = 2;
  while (used.has(`${stem} ${n}`)) n += 1;
  return `${stem} ${n}`;
};

/**
 * Duplicate a view under `newId`: same source, settings and camera, a new
 * name, placed right after the original in its folder. A section line keeps
 * its driving view; the duplicate is one more view of the same source.
 */
export const duplicateView = (m: SceneModel, viewId: Id, newId: Id, name?: string): boolean => {
  const v = m.views[viewId];
  if (!v || m.views[newId]) return false;
  m.views[newId] = { ...cloneData(v), id: newId, name: name?.trim() || nextViewName(m, v.name) };
  const f = folderOf(m, viewId);
  if (f) {
    const items = [...f.items];
    items.splice(items.indexOf(viewId) + 1, 0, newId);
    f.items = items;
  }
  return true;
};

/** Folder names from the top down to `folderId` (for breadcrumbs and confirms). */
export const folderPath = (m: SceneModel, folderId: Id): string[] => folderChain(m, folderId).map((f) => f.name).reverse();

// --- S4 Navigator: folder sort and the view options block ------------------

/** Set how the Navigator orders a folder's views (null = as placed). */
export const setFolderSort = (m: SceneModel, folderId: Id, sort: 'name' | 'source' | null): boolean => {
  const f = m.viewFolders[folderId];
  if (!f) return false;
  if (sort) f.sort = sort;
  else delete f.sort;
  return true;
};

/** A plan view's type (v87): a floor plan, a roof plan, or a roof plan with its ridge and eave RLs. */
export type ViewPlanType = 'floor' | 'roof' | 'roofRl' | 'ceiling' | 'footing';

/** A plan view's type as the Plan type picker reads it. */
export const viewPlanTypeOf = (v: Pick<View, 'roofPlan' | 'roofPlanRl' | 'partsPlan'>): ViewPlanType =>
  v.roofPlan ? (v.roofPlanRl ? 'roofRl' : 'roof') : v.partsPlan === 'ceiling' ? 'ceiling' : v.partsPlan === 'footing' ? 'footing' : 'floor';

/**
 * Set a plan view's type (v87) in one step, so the Plan type picker makes one
 * undo step. Refused on a view that is not a plan, or when nothing changes.
 */
export const setViewPlanType = (m: SceneModel, viewId: Id, type: ViewPlanType): boolean => {
  const v = m.views[viewId];
  if (!v || v.kind !== 'plan') return false;
  if (viewPlanTypeOf(v) === type) return false;
  const roof = type === 'roof' || type === 'roofRl';
  if (roof) v.roofPlan = true;
  else delete v.roofPlan;
  if (type === 'roofRl') v.roofPlanRl = true;
  else delete v.roofPlanRl;
  // A parts plan (v99): a reflected ceiling plan or a footing plan.
  if (type === 'ceiling' || type === 'footing') v.partsPlan = type;
  else delete v.partsPlan;
  return true;
};

/** A plan view's Site levels switch (v104): terrain contours and spot levels on screen and in print. Refused off a plan or when unchanged. */
export const setViewSiteLevels = (m: SceneModel, viewId: Id, on: boolean): boolean => {
  const v = m.views[viewId];
  if (!v || v.kind !== 'plan' || (v.siteLevels === true) === on) return false;
  if (on) v.siteLevels = true;
  else delete v.siteLevels;
  return true;
};

/** A plan view as a roof plan (v87), or back to a floor plan. Turning it off drops the RL option too. */
export const setViewRoofPlan = (m: SceneModel, viewId: Id, on: boolean): boolean => {
  const v = m.views[viewId];
  if (!v || v.kind !== 'plan' || (v.roofPlan === true) === on) return false;
  if (on) {
    v.roofPlan = true;
    delete v.partsPlan;
  } else {
    delete v.roofPlan;
    delete v.roofPlanRl;
  }
  return true;
};

/** A roof plan's ridge and eave RL labels (v87). Refused on a view that is not a roof plan. */
export const setViewRoofPlanRl = (m: SceneModel, viewId: Id, on: boolean): boolean => {
  const v = m.views[viewId];
  if (!v || v.kind !== 'plan' || v.roofPlan !== true || (v.roofPlanRl === true) === on) return false;
  if (on) v.roofPlanRl = true;
  else delete v.roofPlanRl;
  return true;
};

/** The top storey: the highest elevation (ties: the first in id order). Null when the model has none. */
export const topStoreyId = (m: Pick<SceneModel, 'levels'>): Id | null => {
  let best: { id: Id; z: number } | null = null;
  for (const l of Object.values(m.levels).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)))
    if (!best || l.elevation > best.z) best = { id: l.id, z: l.elevation };
  return best?.id ?? null;
};

/** A plan view's own cut height (mm above its storey); null = the storey's. */
export const setViewCutHeight = (m: SceneModel, viewId: Id, cutHeight: number | null): boolean => {
  const v = m.views[viewId];
  if (!v || v.kind !== 'plan') return false;
  if (cutHeight === null) {
    if (v.cutHeight === undefined) return false;
    delete v.cutHeight;
    return true;
  }
  if (!Number.isFinite(cutHeight) || cutHeight === v.cutHeight) return false;
  v.cutHeight = cutHeight;
  return true;
};

/**
 * Set a view's own drawing scale (the value Manual mode shows, and the scale
 * a view preset without one leaves to the view). Refuses a non-positive scale.
 */
export const setViewScale =(m: SceneModel, viewId: Id, scale: number): boolean => {
  const v = m.views[viewId];
  if (!v || !(Number.isFinite(scale) && scale > 0)) return false;
  v.scale = scale;
  return true;
};

/**
 * A view's own trace (v72): the drawing traced under it on screen, or (null)
 * none. A 3D view draws no trace. The caller checks the traced Space exists
 * (Spaces live outside the model).
 */
export const setViewTrace = (m: SceneModel, viewId: Id, trace: SpaceTraceRef | null): boolean => {
  const v = m.views[viewId];
  if (!v || v.kind === '3d') return false;
  if (trace) v.trace = { spaceId: trace.spaceId, color: trace.color, enabled: trace.enabled };
  else delete v.trace;
  return true;
};

/**
 * Show a Manual view's layers through a layer preset, or (null) through its
 * own inline set again. Leaving a preset keeps the layers it hid, so nothing
 * changes on screen until the user edits them.
 */
export const setViewLayerPreset = (m: SceneModel, viewId: Id, presetId: Id | null): boolean => {
  const v = m.views[viewId];
  if (!v) return false;
  if (presetId) {
    if (!m.layerPresets[presetId]) return false;
    v.layerPresetId = presetId;
    return true;
  }
  if (!v.layerPresetId) return false;
  const preset = m.layerPresets[v.layerPresetId];
  if (preset) v.hiddenLayers = layerPresetStates(m, preset).hidden;
  delete v.layerPresetId;
  return true;
};

// --- S4b Navigator: the Unused lens and Purge (UI-26 / UI-99) ----------------

/** What the Unused lens lists (and Purge may remove). */
export interface UnusedItems {
  /** Views on no sheet, except a section line's own view (it is the source). */
  viewIds: Id[];
  /** View presets no view and no folder uses. */
  viewPresetIds: Id[];
  /** Layer presets no view and no view preset uses. */
  layerPresetIds: Id[];
  /** View folders with no view anywhere in their subtree. */
  folderIds: Id[];
}

/** The views on no sheet, the presets nothing uses and the folders with no views. Nothing is removed here. */
export const unusedOf = (m: SceneModel): UnusedItems => {
  const placed = new Set<Id>();
  for (const sh of Object.values(m.sheets)) for (const vp of Object.values(sh.viewports)) placed.add(vp.viewId);
  const lineViews = new Set(Object.values(m.sectionLines).map((l) => l.viewId));
  const viewIds = Object.keys(m.views).filter((id) => !placed.has(id) && !lineViews.has(id));
  const usedVp = new Set<Id>();
  const usedLp = new Set<Id>();
  for (const v of Object.values(m.views)) {
    if (v.viewPresetId) usedVp.add(v.viewPresetId);
    if (v.layerPresetId) usedLp.add(v.layerPresetId);
  }
  for (const f of Object.values(m.viewFolders)) if (f.viewPresetId) usedVp.add(f.viewPresetId);
  for (const p of Object.values(m.viewPresets)) if (p.settings.layerPresetId) usedLp.add(p.settings.layerPresetId);
  const holdsView = (fid: Id) =>
    [fid, ...folderDescendants(m, fid)].some((id) => (m.viewFolders[id]?.items ?? []).some((v) => !!m.views[v]));
  return {
    viewIds,
    viewPresetIds: Object.keys(m.viewPresets).filter((id) => !usedVp.has(id)),
    layerPresetIds: Object.keys(m.layerPresets).filter((id) => !usedLp.has(id)),
    folderIds: Object.keys(m.viewFolders).filter((id) => !holdsView(id)),
  };
};

/**
 * Purge: remove the listed views, presets and folders that are still unused (an item
 * that gained a use since the preview stays). Returns false when nothing
 * would go, so the store never records an empty undo step.
 */
export const purgeUnused = (m: SceneModel, pick: Partial<UnusedItems>): boolean => {
  const now = unusedOf(m);
  const keep = (ids: Id[] | undefined, allowed: Id[]) => {
    const ok = new Set(allowed);
    return (ids ?? []).filter((id) => ok.has(id));
  };
  const viewIds = keep(pick.viewIds, now.viewIds);
  const viewPresetIds = keep(pick.viewPresetIds, now.viewPresetIds);
  const layerPresetIds = keep(pick.layerPresetIds, now.layerPresetIds);
  const folderIds = keep(pick.folderIds, now.folderIds);
  if (!viewIds.length && !viewPresetIds.length && !layerPresetIds.length && !folderIds.length) return false;
  removeViews(m, viewIds);
  // Each folder goes on its own: an unticked empty subfolder moves up to its parent.
  for (const id of folderIds) deleteFolder(m, id, 'keepContents');
  for (const id of viewPresetIds) deleteViewPreset(m, id);
  for (const id of layerPresetIds) deleteLayerPreset(m, id);
  return true;
};

// --- S8 sheet editor: drawings, fields, the default template ----------------

const drawingOf = (m: SceneModel, sheetId: Id, viewportId: Id) => m.sheets[sheetId]?.viewports[viewportId];

/** Give a drawing its own title, or (null or blank) let it follow its view's name again (D6 A). */
export const setDrawingTitle = (m: SceneModel, sheetId: Id, viewportId: Id, title: string | null): boolean => {
  const vp = drawingOf(m, sheetId, viewportId);
  if (!vp) return false;
  const t = title?.trim();
  if (t) {
    if (vp.title === t) return false;
    vp.title = t;
  } else {
    if (vp.title === undefined) return false;
    delete vp.title;
  }
  return true;
};

/** Show or hide a drawing's title line. */
export const setDrawingTitleHidden = (m: SceneModel, sheetId: Id, viewportId: Id, hidden: boolean): boolean => {
  const vp = drawingOf(m, sheetId, viewportId);
  if (!vp || !!vp.titleHidden === hidden) return false;
  if (hidden) vp.titleHidden = true;
  else delete vp.titleHidden;
  return true;
};

/**
 * Show or hide a drawing's scale bar or north point (G20). The switch is
 * stored only when it differs from the drawing's default (shown on plan
 * views), so a drawing left alone follows the default.
 */
export const setDrawingMark = (m: SceneModel, sheetId: Id, viewportId: Id, mark: 'scaleBar' | 'northPoint', on: boolean): boolean => {
  const vp = drawingOf(m, sheetId, viewportId);
  if (!vp) return false;
  const shown = mark === 'scaleBar' ? drawingShowsScaleBar(m, vp) : drawingShowsNorthPoint(m, vp);
  if (shown === on) return false;
  if (mark === 'northPoint' && on && !drawingTakesNorthPoint(m, vp)) return false;
  delete vp[mark];
  const byDefault = mark === 'scaleBar' ? drawingShowsScaleBar(m, vp) : drawingShowsNorthPoint(m, vp);
  if (byDefault !== on) vp[mark] = on;
  return true;
};

/** Set the project's true north in degrees clockwise from plan up (G20); 0 or null clears it. */
export const setTrueNorth = (m: SceneModel, deg: number | null): boolean => {
  const t = deg === null ? 0 : normalizeTrueNorth(deg);
  if (t === null || t === projectTrueNorth(m)) return false;
  m.docSettings = { ...m.docSettings };
  if (t === 0) delete m.docSettings.trueNorth;
  else m.docSettings.trueNorth = t;
  return true;
};

/** Drawings on a sheet that print this number, other than `exceptId`. */
export const drawingsWithNumber = (sheet: Sheet, number: string, exceptId?: Id): Id[] =>
  Object.values(sheet.viewports)
    .filter((vp) => vp.id !== exceptId && vp.number === number)
    .map((vp) => vp.id);

/** Set a drawing's stored number (UI-71, a custom number). Refuses an empty one or one the sheet already prints. */
export const setDrawingNumber = (m: SceneModel, sheetId: Id, viewportId: Id, number: string): boolean => {
  const sheet = m.sheets[sheetId];
  const vp = sheet?.viewports[viewportId];
  const n = number.trim();
  if (!sheet || !vp || !n || vp.number === n || drawingsWithNumber(sheet, n, viewportId).length) return false;
  vp.number = n;
  return true;
};

/**
 * Move a drawing by (dx, dy) paper mm (UI-63: drag and the arrow nudge).
 * Its stack moves with it (a plan drawing and the 2D drawings lined up with
 * it), so stacked drawings never come apart.
 */
export const moveDrawingBy = (m: SceneModel, sheetId: Id, viewportId: Id, dx: number, dy: number): boolean => {
  const sheet = m.sheets[sheetId];
  const vp = sheet?.viewports[viewportId];
  if (!sheet || !vp || !(Number.isFinite(dx) && Number.isFinite(dy)) || (dx === 0 && dy === 0)) return false;
  for (const id of drawingStack(m, sheet, vp)) {
    const r = sheet.viewports[id].sheetRect;
    sheet.viewports[id].sheetRect = { ...r, x: r.x + dx, y: r.y + dy };
  }
  return true;
};

/** The notice when a drawing is moved to a sheet that already shows its view. */
export const ALREADY_ON_THAT_SHEET = 'Already on that sheet';

/**
 * True when sheet `toSheetId` already has a drawing of the view that drawing
 * `viewportId` of sheet `sheetId` shows (a 2D drawing has no view and never
 * counts), so moving it there would put the same view twice on one sheet.
 */
export const drawingViewOnSheet = (m: SceneModel, sheetId: Id, viewportId: Id, toSheetId: Id): boolean => {
  const vp = m.sheets[sheetId]?.viewports[viewportId];
  const to = m.sheets[toSheetId];
  if (!vp || vp.itemId || vp.scheduleId || !to || sheetId === toSheetId) return false;
  return Object.values(to.viewports).some((d) => !d.itemId && !d.scheduleId && d.viewId === vp.viewId);
};

/**
 * Move a drawing to another sheet (UI-66), keeping its proportional position
 * on the page (`fromPage` / `toPage` are the two effective page sizes). Its
 * number stays when the target sheet does not print it yet, else it takes the
 * next free one. A plan drawing takes the 2D drawings lined up with it; a
 * lined-up 2D drawing leaves its plan drawing behind and stands alone.
 */
export const moveDrawingToSheet = (
  m: SceneModel,
  sheetId: Id,
  viewportId: Id,
  toSheetId: Id,
  fromPage: { width: number; height: number },
  toPage: { width: number; height: number },
): boolean => {
  const from = m.sheets[sheetId];
  const to = m.sheets[toSheetId];
  const vp = from?.viewports[viewportId];
  if (!from || !to || !vp || sheetId === toSheetId) return false;
  // A second drawing of the same view on one sheet is refused, the rule the
  // Place view picker and `addDrawing` keep (another sheet may hold it).
  if (drawingViewOnSheet(m, sheetId, viewportId, toSheetId)) return false;
  const ids = vp.alignWith ? [viewportId] : drawingStack(m, from, vp);
  for (const id of ids) {
    const d = from.viewports[id];
    const r = drawingFrameRect(m, d);
    const cx = ((r.x + r.w / 2) / fromPage.width) * toPage.width;
    const cy = ((r.y + r.h / 2) / fromPage.height) * toPage.height;
    const moved = cloneData(d);
    // Standing alone now: keep printing at the scale and the place it printed at.
    if (id === viewportId) releaseAligned(m, from, moved);
    const at = dropRectAt([cx, cy], { w: r.w, h: r.h }, toPage);
    // A cropped drawing's frame is its crop: the placed rectangle goes along with it.
    const placed = moved.sheetRect;
    moved.sheetRect = moved.scheduleId || (r.w === placed.w && r.h === placed.h) ? at : { ...placed, x: placed.x + at.x - r.x, y: placed.y + at.y - r.y };
    if (!moved.number || drawingsWithNumber(to, moved.number).length) moved.number = nextDrawingNumber(to);
    to.viewports[id] = moved;
    delete from.viewports[id];
  }
  return true;
};

/**
 * Place a whole 2D drawing on a sheet (A4, follow-up 1 B) under `id`. With
 * `alignWith`, it is lined up with that plan drawing: same frame, same
 * scale, shared coordinates. The caller passes the frame (`rect`); the item
 * itself lives outside the model, so the store checks that it exists.
 */
export const placeItemDrawing = (
  m: SceneModel,
  sheetId: Id,
  id: Id,
  itemId: Id,
  rect: { x: number; y: number; w: number; h: number },
  opts: { alignWith?: Id; scale?: number; center?: Vec2 } = {},
): boolean => {
  const sheet = m.sheets[sheetId];
  if (!sheet || sheet.viewports[id] || !itemId) return false;
  const host = opts.alignWith ? sheet.viewports[opts.alignWith] : undefined;
  if (opts.alignWith && (!host || host.itemId || m.views[host.viewId]?.itemId)) return false;
  // The same item already lined up with this plan drawing would print as an
  // identical copy stacked on it: refuse the duplicate.
  if (host && Object.values(sheet.viewports).some((vp) => vp.itemId === itemId && vp.alignWith === host.id)) return false;
  sheet.viewports[id] = {
    id,
    viewId: '',
    itemId,
    sheetRect: host ? { ...host.sheetRect } : rect,
    number: nextDrawingNumber(sheet),
    ...(host ? { alignWith: host.id } : { scale: opts.scale && opts.scale > 0 ? opts.scale : 100, ...(opts.center ? { center: opts.center } : {}) }),
  };
  return true;
};

/**
 * Line a 2D drawing up with a plan drawing on its sheet (its frame takes the
 * plan drawing's), or (null) let it stand alone at the scale it printed at.
 */
export const setDrawingAlign = (m: SceneModel, sheetId: Id, viewportId: Id, alignWith: Id | null): boolean => {
  const sheet = m.sheets[sheetId];
  const vp = sheet?.viewports[viewportId];
  if (!sheet || !vp || !vp.itemId) return false;
  if (alignWith) {
    const host = sheet.viewports[alignWith];
    if (!host || host.itemId || m.views[host.viewId]?.itemId || host.id === vp.id || vp.alignWith === alignWith) return false;
    vp.alignWith = alignWith;
    vp.sheetRect = { ...host.sheetRect };
    delete vp.scale;
    delete vp.center;
    return true;
  }
  return releaseAligned(m, sheet, vp);
};

/** A standing-alone 2D drawing's scale (a lined-up one takes its plan drawing's), or the size of a schedule drawing's table (0.5 = twice its natural size). */
export const setItemDrawingScale = (m: SceneModel, sheetId: Id, viewportId: Id, scale: number): boolean => {
  const vp = drawingOf(m, sheetId, viewportId);
  if (!vp || !(vp.itemId || vp.scheduleId) || vp.alignWith || !(Number.isFinite(scale) && scale > 0) || vp.scale === scale) return false;
  vp.scale = scale;
  return true;
};

const withField = (fields: Record<string, string> | undefined, token: string, value: string | null) => {
  const out = { ...(fields ?? {}) };
  const key = Object.keys(out).find((k) => k.trim().toLowerCase() === token.trim().toLowerCase()) ?? token.trim();
  if (value === null || value === '') delete out[key];
  else out[key] = value;
  return out;
};

/**
 * Set a sheet's own value for a text field its template exposes (DM-33;
 * null or empty clears it, so the group's or the project's value shows).
 * Built-in tokens have one source and are refused.
 */
export const setSheetField = (m: SceneModel, sheetId: Id, token: string, value: string | null): boolean => {
  const s = m.sheets[sheetId];
  if (!s || !token.trim() || isBuiltInToken(token)) return false;
  const next = withField(s.fields, token, value);
  if (JSON.stringify(next) === JSON.stringify(s.fields ?? {})) return false;
  if (Object.keys(next).length) s.fields = next;
  else delete s.fields;
  return true;
};

/** Set a sheet group's value for a text field; its sheets inherit it unless they set their own. */
export const setSheetGroupField = (m: SceneModel, groupId: Id, token: string, value: string | null): boolean => {
  const g = m.sheetGroups[groupId];
  if (!g || !token.trim() || isBuiltInToken(token)) return false;
  const next = withField(g.fields, token, value);
  if (JSON.stringify(next) === JSON.stringify(g.fields ?? {})) return false;
  if (Object.keys(next).length) g.fields = next;
  else delete g.fields;
  return true;
};

/** Flag the sheet template new sheets adopt (UI-77); null = the first one again. */
export const setDefaultTemplate = (m: SceneModel, templateId: Id | null): boolean => {
  if ((m.docSettings.defaultTemplateId ?? null) === templateId) return false;
  if (templateId) m.docSettings.defaultTemplateId = templateId;
  else delete m.docSettings.defaultTemplateId;
  return true;
};
