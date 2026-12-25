/**
 * The one reader of a view's display settings (v71, DM-72 / K-44 A).
 *
 * A view takes its settings in one of three modes (D4 A): Manual (its own
 * fields, today's reading), View preset (one chosen preset) or Inherit (the
 * nearest folder up the parentId chain that carries a preset). Every surface
 * that shows a view (canvas activation, on-screen sheet, SVG, PDF, sections)
 * asks `resolveViewSettings` instead of reading `View.hiddenLayers`,
 * `renovationFilterId` or `style3dId`; tests/viewSettingsResolver.test.ts
 * scans the source and fails on a direct read anywhere else.
 *
 * "Absent means none" stays the rule for every setting: an absent preset id
 * means the inline value beside it, and an absent inline value means none,
 * never "inherit the previous view". Inherit is the one exception, by choice.
 */
import { DEFAULT_OPENING_LINES, isOpeningLinesMode } from '../types';
import type {
  Id,
  LayerPreset,
  OpeningLinesMode,
  SceneModel,
  SpaceTraceRef,
  View,
  ViewFolder,
  ViewPreset,
  ViewSettingsMode,
} from '../types';

/** A view's settings as they apply, whatever mode supplied them. */
export interface ResolvedViewSettings {
  /** The stored mode (absent = manual). */
  mode: ViewSettingsMode;
  /** The view preset in effect; null when the view's own fields apply. */
  viewPresetId: Id | null;
  /** The folder that supplied the preset (Inherit only); null otherwise. */
  folderId: Id | null;
  /** The layer preset in effect; null when an inline hidden-layer set applies. */
  layerPresetId: Id | null;
  /** Layers that are OFF. */
  hiddenLayers: Id[];
  /** Layers a layer preset marks grey (drawn as visible for now). */
  greyLayers: Id[];
  /** Layers the layer preset locks (on top of `Layer.locked`). */
  lockedLayers: Id[];
  renovationFilterId: Id | null;
  style3dId: Id | null;
  /** Drawing scale denominator: the preset's when it sets one, else the view's. */
  scale: number;
  /**
   * The drawing traced under the view on screen (v72): the preset's when it
   * sets one, else the view's; null = none, and always null for a 3D view.
   * `enabled: false` means off. Never printed.
   */
  trace: SpaceTraceRef | null;
  /**
   * How operable doors and windows are marked (v81): the view's own when it
   * sets one, else the project's ({@link projectOpeningLines}). A view preset
   * leaves it to the view, like scale.
   */
  openingLines: OpeningLinesMode;
  /**
   * Whether a section or elevation shows what stands behind glass (v128):
   * the view's own, off when absent. A view preset leaves it to the view.
   */
  seeThroughGlass: boolean;
}

/** The project's opening lines convention (`DocSettings.openingLines`; absent or unknown = the default). */
export const projectOpeningLines = (m: Pick<SceneModel, 'docSettings'>): OpeningLinesMode => {
  const v = m.docSettings?.openingLines;
  return isOpeningLinesMode(v) ? v : DEFAULT_OPENING_LINES;
};

/** The settings a view or a view preset carries itself (one bundle shape). */
interface SettingsBundle {
  layerPresetId?: Id;
  hiddenLayers?: Id[];
  renovationFilterId?: Id;
  style3dId?: Id;
  trace?: SpaceTraceRef;
}

/**
 * A view's OWN setting fields, the values Manual mode shows. For editors that
 * write those fields (toggle a layer in the view's inline set); every display
 * reads `resolveViewSettings` instead.
 */
export const ownViewSettings = (view: View): SettingsBundle & { hiddenLayers: Id[] } => ({
  hiddenLayers: view.hiddenLayers ?? [],
  ...(view.layerPresetId ? { layerPresetId: view.layerPresetId } : {}),
  ...(view.renovationFilterId ? { renovationFilterId: view.renovationFilterId } : {}),
  ...(view.style3dId ? { style3dId: view.style3dId } : {}),
  ...(view.trace ? { trace: view.trace } : {}),
});

/** Layer ids a layer preset leaves OFF / grey / locked, over the model's layers. */
export const layerPresetStates = (
  m: SceneModel,
  preset: LayerPreset,
): { hidden: Id[]; grey: Id[]; locked: Id[] } => {
  const hidden: Id[] = [];
  const grey: Id[] = [];
  const locked = new Set(preset.locked ?? []);
  for (const id of Object.keys(m.layers)) {
    const named = id in preset.states;
    const state = named ? preset.states[id] : preset.otherLayers;
    if (state === 'hidden') hidden.push(id);
    else if (state === 'grey') grey.push(id);
    if (!named && preset.otherLayersLocked) locked.add(id);
  }
  return { hidden, grey, locked: [...locked].filter((id) => m.layers[id]) };
};

/**
 * The hidden-layer set a bundle resolves to: its layer preset when that
 * exists, else its inline set (a dangling preset id falls back to the inline
 * set, so a deleted preset never blanks a drawing).
 */
export const effectiveHiddenLayers = (m: SceneModel, bundle: SettingsBundle): Id[] => {
  const preset = bundle.layerPresetId ? m.layerPresets[bundle.layerPresetId] : undefined;
  return preset ? layerPresetStates(m, preset).hidden : bundle.hiddenLayers ?? [];
};

/** The folder holding a view (a view sits in at most one; first wins on bad data). */
export const folderOf = (m: SceneModel, viewId: Id): ViewFolder | null =>
  Object.values(m.viewFolders).find((f) => f.items.includes(viewId)) ?? null;

/** A folder and its ancestors, nearest first (cycle-safe). */
export const folderChain = (m: SceneModel, folderId: Id | undefined): ViewFolder[] => {
  const out: ViewFolder[] = [];
  const seen = new Set<Id>();
  let f = folderId ? m.viewFolders[folderId] : undefined;
  while (f && !seen.has(f.id)) {
    seen.add(f.id);
    out.push(f);
    f = f.parentId ? m.viewFolders[f.parentId] : undefined;
  }
  return out;
};

/**
 * The view preset a folder hands its Inherit views: its own, else the nearest
 * ancestor's. A subfolder with its own preset starts a new branch. Dangling
 * preset ids are skipped. Null when no folder up the chain carries one.
 */
export const inheritedPresetOf = (
  m: SceneModel,
  folderId: Id | undefined,
): { presetId: Id; folderId: Id } | null => {
  for (const f of folderChain(m, folderId)) {
    if (f.viewPresetId && m.viewPresets[f.viewPresetId]) return { presetId: f.viewPresetId, folderId: f.id };
  }
  return null;
};

/**
 * Whether a view departs from what its folder hands down: `'manual'` or
 * `'preset'` (a different preset) when its folder chain carries a preset and
 * the view does not take it; null when it inherits, matches, or there is
 * nothing to inherit. The Navigator marks these rows as exceptions.
 */
export const exceptionOf = (m: SceneModel, view: View): 'manual' | 'preset' | null => {
  const inherited = inheritedPresetOf(m, folderOf(m, view.id)?.id);
  if (!inherited) return null;
  const mode = view.settingsMode ?? 'manual';
  if (mode === 'inherit') return null;
  if (mode === 'preset') return view.viewPresetId === inherited.presetId ? null : 'preset';
  return 'manual';
};

/** The view preset a view's mode points at, with the folder that supplied it. */
const presetInEffect = (m: SceneModel, view: View): { preset: ViewPreset; folderId: Id | null } | null => {
  const mode = view.settingsMode ?? 'manual';
  if (mode === 'preset') {
    const preset = view.viewPresetId ? m.viewPresets[view.viewPresetId] : undefined;
    return preset ? { preset, folderId: null } : null;
  }
  if (mode === 'inherit') {
    const inherited = inheritedPresetOf(m, folderOf(m, view.id)?.id);
    return inherited ? { preset: m.viewPresets[inherited.presetId], folderId: inherited.folderId } : null;
  }
  return null;
};

/**
 * Work out a view's display settings from its mode, folder, view preset and
 * own values. A preset or inherit view with nothing to take (dangling preset,
 * no folder preset) shows its own fields, so it never goes blank.
 */
export const resolveViewSettings = (view: View, m: SceneModel): ResolvedViewSettings => {
  const mode = view.settingsMode ?? 'manual';
  const found = presetInEffect(m, view);
  const bundle: SettingsBundle = found ? found.preset.settings : ownViewSettings(view);
  const layerPreset = bundle.layerPresetId ? m.layerPresets[bundle.layerPresetId] : undefined;
  const states = layerPreset ? layerPresetStates(m, layerPreset) : null;
  return {
    mode,
    viewPresetId: found ? found.preset.id : null,
    folderId: found ? found.folderId : null,
    layerPresetId: layerPreset ? layerPreset.id : null,
    hiddenLayers: states ? states.hidden : bundle.hiddenLayers ?? [],
    greyLayers: states ? states.grey : [],
    lockedLayers: states ? states.locked : [],
    renovationFilterId: bundle.renovationFilterId ?? null,
    style3dId: bundle.style3dId ?? null,
    scale: (found ? found.preset.settings.scale : undefined) ?? view.scale,
    // Like scale, a preset that sets no trace leaves each view its own.
    trace: view.kind === '3d' ? null : ((found ? found.preset.settings.trace : undefined) ?? view.trace ?? null),
    openingLines: isOpeningLinesMode(view.openingLines) ? view.openingLines : projectOpeningLines(m),
    seeThroughGlass: view.seeThroughGlass === true,
  };
};

/**
 * The scale a view draws at: its view preset's (own or inherited) when that
 * sets one, else its own. Every sheet surface (placement, frame size, title,
 * scale bar, screen, SVG, PDF) reads this, never `View.scale`.
 */
export const viewScaleOf = (view: View, m: SceneModel): number => resolveViewSettings(view, m).scale;

/** `{ id: true }` map of a resolved hidden-layer list (the renderers' shape). */
export const hiddenLayerMap = (s: Pick<ResolvedViewSettings, 'hiddenLayers'>): Record<Id, boolean> =>
  Object.fromEntries(s.hiddenLayers.map((id) => [id, true]));

/**
 * Layers whose elements cannot be selected or edited: every `Layer.locked`
 * plus the layers the active view's layer preset locks (DM-20).
 */
export const lockedLayerIds = (
  m: SceneModel,
  settings?: Pick<ResolvedViewSettings, 'lockedLayers'> | null,
): Record<Id, boolean> => {
  const out: Record<Id, boolean> = {};
  for (const l of Object.values(m.layers)) if (l.locked) out[l.id] = true;
  for (const id of settings?.lockedLayers ?? []) out[id] = true;
  return out;
};

/**
 * The layers whose elements selection skips: the hidden ones (not drawn) plus
 * the locked ones (drawn, but cannot be selected or edited). Returns `hidden`
 * itself when nothing is locked, so callers keep a stable reference.
 */
export const selectionBlockedLayers = (
  m: SceneModel,
  hidden: Record<Id, boolean>,
  activeViewId: Id | null,
): Record<Id, boolean> => {
  const view = activeViewId ? m.views[activeViewId] : undefined;
  const locked = lockedLayerIds(m, view ? resolveViewSettings(view, m) : null);
  return Object.keys(locked).length ? { ...hidden, ...locked } : hidden;
};

/**
 * The layers selection skips under the shared working copy (S7): the hidden
 * ones plus every `Layer.locked` and the layers the working layer preset
 * locks. Returns `hidden` itself when nothing is locked.
 */
export const workingBlockedLayers = (
  m: SceneModel,
  hidden: Record<Id, boolean>,
  layerPresetId: Id | null,
): Record<Id, boolean> => {
  const preset = layerPresetId ? m.layerPresets[layerPresetId] : undefined;
  const locked = lockedLayerIds(m, preset ? { lockedLayers: layerPresetStates(m, preset).locked } : null);
  return Object.keys(locked).length ? { ...hidden, ...locked } : hidden;
};

/**
 * Drop every reference to a deleted resource from views and view presets
 * (inside a commit). Clearing means "none", the absent-field rule.
 */
export const clearViewSettingRefs = (
  m: SceneModel,
  field: 'renovationFilterId' | 'style3dId' | 'layerPresetId',
  id: Id,
): void => {
  for (const v of Object.values(m.views)) if (v[field] === id) delete v[field];
  for (const p of Object.values(m.viewPresets)) if (p.settings[field] === id) delete p.settings[field];
};

/**
 * Drop every trace of a deleted Space: views lose it; a view preset that set
 * one keeps control as an explicit Off (no drawing), so its views do not
 * fall back to their own traces.
 */
export const clearTraceRefs = (m: SceneModel, spaceId: Id): void => {
  for (const v of Object.values(m.views)) if (v.trace?.spaceId === spaceId) delete v.trace;
  for (const p of Object.values(m.viewPresets)) {
    if (p.settings.trace?.spaceId === spaceId) p.settings.trace = { ...p.settings.trace, spaceId: '', enabled: false };
  }
};

/**
 * Traces of Spaces a project no longer has (a file saved by an older build,
 * an undo across a delete): cleared like a delete would. `spaceIds` are the
 * project's Spaces; `ownerId` the Space this model belongs to.
 */
export const sweepDanglingTraces = (m: SceneModel, spaceIds: Set<Id>, ownerId: Id): void => {
  const gone = (id: Id) => id !== '' && (!spaceIds.has(id) || id === ownerId);
  // A drawing's view (v115) lives in the model's list but traces from its drawing.
  for (const v of Object.values(m.views)) {
    if (!v.trace) continue;
    const id = v.trace.spaceId;
    if (id !== '' && (!spaceIds.has(id) || id === (v.itemId ?? ownerId))) delete v.trace;
  }
  for (const p of Object.values(m.viewPresets)) {
    const t = p.settings.trace;
    if (t && gone(t.spaceId)) p.settings.trace = { ...t, spaceId: '', enabled: false };
  }
};
