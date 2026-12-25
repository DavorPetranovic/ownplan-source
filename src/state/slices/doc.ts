/**
 * Documentation slice (v71, DM-47 / INV-04 / INV-05): folders, view presets,
 * settings modes, layer presets, sheet groups and numbers, book order, and the
 * view delete cascade. Each action wraps ONE pure `core/doc/ops.ts` operation
 * in ONE `commit()`, so every documentation edit is one undo step, logs one
 * ActionEvent, and clears redo. Every action is also a registry command
 * (ui/commands/docCommands.ts), which is how gestures and the dev handle
 * (`window.__caddRun`) reach it.
 *
 * Live sync: an edit that changes what the view the tiles are linked to
 * resolves to (a preset edit, a mode switch, a folder preset) re-applies the
 * resolved settings to the working copy at once, the way `toggleViewLayer`
 * does; an edit that leaves them alone leaves the working copy (and any
 * temporary changes) alone.
 *
 * S7 adds the working copy itself (K-21 / K-23, M9 B): the view the tiles are
 * linked to, the working layer preset and scale, the View settings card, and
 * Update view / Restore.
 *
 * Section layout (A7): later slices APPEND to their own section below rather
 * than editing shared lines. S2 owns folders / presets / sheets / views; S7
 * (working copy), S8 (sheet editor) and S9 (issue sets) have stubs.
 */
import { cloneData } from '@core/cloneData';
import {
  makeId,
  docOps,
  cascadeOf,
  removeViews,
  viewIdsOfSource,
  resolveViewSettings,
  writeWorkingToView,
  workingSettings,
  layerPresetStates,
  PAPER_SIZES_MM,
  effectiveSheetSize,
  freeDrawingRect,
  fitDrawing,
  nextSheetNumber,
  type Sheet,
  hostSpaceIdOf,
  isHostActiveOf,
  type Id,
  type LayerState,
  type ResolvedViewSettings,
  type SceneModel,
  type SheetGroup,
  type ViewCascade,
  type ViewPreset,
  type ViewSettingsMode,
  issueSetOps,
  scheduleOps,
  newScheduleDefinition,
  scheduleTablePaperSize,
  projectScheduleData,
  drawingFrameRect,
  type ScheduleDefinition,
  type ScheduleReport,
  hostModelOf,
  newIssueDocument,
  defaultIssueEntries,
  type IssueDocumentPatch,
  type IssueEntry,
  type SpaceTraceRef,
  type DatumLabelFormat,
  viewOf,
  viewResolveModelOf,
  itemKindOfSpace,
  type View,
} from '@core/index';
import type { AppState } from '../store';
import type { Commit, StoreGet, StoreSet, StoreSlice } from './types';
import { setHiddenDxfLayersImperative } from '@state/dxf/dxfDrawings';
import { useDisplayPrefs } from '@state/displayPrefs';
import { settingsViewOf, workingPatchFromView } from '@state/workingCopy';
import { MAX_HISTORY } from './history';
import { drawingFrameActions, type DrawingFrameSlice } from './drawingFrames';
import { commitOnHost, commitOnView } from './hostCommit';
import { newSheetName, staleDrawingPalette } from './sheets';
import { drawsViews as kindDrawsViews } from '@state/tileLayout';

/** What a view delete takes with it (`deleteViewCascade` target). */
export type ViewDeleteTarget =
  | { kind: 'views'; viewIds: Id[] }
  | { kind: 'storey'; levelId: Id }
  | { kind: 'section'; sectionLineId: Id };

/** Partial view-preset settings patch: a key set to null clears it. */
export type ViewPresetSettingsPatch = {
  [K in keyof ViewPreset['settings']]?: ViewPreset['settings'][K] | null;
};

export interface DocSlice extends DrawingFrameSlice {
  // --- folders (Views tab) ---
  addViewFolder: (name: string, parentId?: Id) => Id | null;
  renameFolder: (folderId: Id, name: string) => void;
  /** Move a folder under another (null = top level); refuses a move into itself or its subfolders. */
  moveFolder: (folderId: Id, parentId: Id | null, index?: number) => boolean;
  /** Delete a folder; its contents move up (default) or its views go too, with their drawings. */
  deleteFolder: (folderId: Id, mode?: 'keepContents' | 'deleteViews') => void;
  moveViewToFolder: (viewId: Id, folderId: Id | null, index?: number) => void;
  /**
   * Give a folder a view preset (null clears). Returns the Manual views the
   * preview lists (UI-5 A); `'apply'` makes them follow the folder,
   * `'keepManual'` leaves them. Null when refused.
   */
  setFolderPreset: (folderId: Id, presetId: Id | null, policy?: 'apply' | 'keepManual') => Id[] | null;
  /**
   * A folder preset picked while Manual views in scope wait for Keep manual
   * views / Apply (UI-5 A). Transient and shared: the Navigator's folder
   * options and the Properties rail both show and resolve the same choice.
   */
  pendingFolderPreset: PendingFolderPreset | null;
  /**
   * Pick a folder's preset (null = none). When Manual views in scope would be
   * made to inherit, the choice waits in `pendingFolderPreset`; otherwise it is
   * set at once, keeping Manual views.
   */
  chooseFolderPreset: (folderId: Id, presetId: Id | null, origin?: FolderPresetOrigin) => void;
  /** Confirm the waiting choice with a policy, or cancel it (null). */
  resolveFolderPreset: (policy: 'apply' | 'keepManual' | null) => void;
  // --- view settings ---
  addViewPreset: (name: string, settings?: ViewPreset['settings'], fromViewId?: Id) => Id | null;
  updateViewPreset: (presetId: Id, patch: { name?: string; settings?: ViewPresetSettingsPatch }) => void;
  deleteViewPreset: (presetId: Id) => void;
  /** Switch a view's settings mode; Manual copies the values in effect (nothing changes on screen). */
  setViewSettingsMode: (viewId: Id, mode: ViewSettingsMode, presetId?: Id) => boolean;
  setViewPreset: (viewId: Id, presetId: Id) => boolean;
  /** The view stops following its folder (Manual with the values in effect). */
  detachFromFolder: (viewId: Id) => void;
  // --- layer presets ---
  addLayerPreset: (name: string, hiddenLayerIds?: Id[]) => Id | null;
  /** One layer's state (layerId null = every layer the preset does not name, incl. later ones). */
  setLayerPresetState: (presetId: Id, layerId: Id | null, state: LayerState | 'locked' | 'unlocked') => void;
  renameLayerPreset: (presetId: Id, name: string) => void;
  deleteLayerPreset: (presetId: Id) => void;
  // --- sheets ---
  addSheetGroup: (
    name: string,
    opts?: { parentId?: Id; numberPrefix?: string; numbering?: SheetGroup['numbering'] },
  ) => Id | null;
  updateSheetGroup: (
    groupId: Id,
    patch: { name?: string; numberPrefix?: string | null; numbering?: SheetGroup['numbering'] | null },
  ) => void;
  deleteSheetGroup: (groupId: Id) => void;
  setSheetGroup: (sheetId: Id, groupId: Id | null) => void;
  /** Set a sheet's stored number; refuses (with a notice) an empty one or one another sheet prints. */
  setSheetNumber: (sheetId: Id, number: string) => boolean;
  reorderSheets: (order: Id[]) => void;
  /** Duplicate a sheet with its drawings, right after it in the book (UI-23). Returns the new id. */
  duplicateSheet: (sheetId: Id) => Id | null;
  // --- views ---
  duplicateView: (viewId: Id, name?: string) => Id | null;
  /** What a delete would take with it, for the confirm that names it (UI-22 / UI-29). */
  viewDeletePreview: (target: ViewDeleteTarget) => ViewCascade;
  /**
   * Delete views, a storey or a section line together with every view of it
   * and every drawing of those views, in ONE commit (D3 / DM-14 / A11).
   */
  deleteViewCascade: (target: ViewDeleteTarget) => ViewCascade;
  // --- S4 Navigator: folder sort and the view options block ---
  setFolderSort: (folderId: Id, sort: 'name' | 'source' | null) => void;
  /** A view's own scale (Manual, or under a view preset that leaves the scale to the view). */
  setViewScale: (viewId: Id, scale: number) => void;
  /** A plan view's own cut height (mm above its storey); null = the storey's. */
  setViewCutHeight: (viewId: Id, cutHeight: number | null) => void;
  /** A plan view as a roof plan (v87), or back to a floor plan. */
  setViewRoofPlan: (viewId: Id, on: boolean) => void;
  /** A roof plan's ridge and eave RL labels (v87). */
  setViewRoofPlanRl: (viewId: Id, on: boolean) => void;
  /** A plan view's type (v87): floor plan, roof plan, or roof plan with RLs, as one undo step. */
  setViewPlanType: (viewId: Id, type: docOps.ViewPlanType) => void;
  /** A plan view's Site levels switch (v104): contours and spot levels on screen and in print. */
  setViewSiteLevels: (viewId: Id, on: boolean) => void;
  /**
   * A view's own trace (v72; Manual, or under a view preset that leaves the
   * trace to the view): the drawing traced under it on screen, or null. A
   * trace of a missing Space, or of the model itself, is refused.
   */
  setViewTrace: (viewId: Id, trace: SpaceTraceRef | null) => void;
  /** The view preset open in the edit dialog (ViewPresetDialog); null = closed. */
  presetEditorId: Id | null;
  openPresetEditor: (presetId: Id) => void;
  closePresetEditor: () => void;
  /** A Manual view's layer preset (null = its own layer set, keeping what the preset hid). */
  setViewLayerPreset: (viewId: Id, presetId: Id | null) => void;
  // --- S4b Navigator: the Unused lens ---
  /** Purge: remove the listed views on no sheet and unused presets, as one undo step. */
  purgeUnused: (pick: Partial<docOps.UnusedItems>) => boolean;
  // --- S7 working copy (K-21 / K-23, M9 B, OQ-22, D9) ---
  /**
   * The view whose settings every tile draws through: the one the link badge
   * names. Set by opening a view (plan, section, elevation or 3D); null until
   * one opens. Its settings are the working copy's starting point.
   */
  settingsViewId: Id | null;
  /** The layer preset the working hidden-layer set came from; null for an own set. */
  workingLayerPresetId: Id | null;
  /** The working drawing scale (D9 A); null = the browser's default (a plain storey). */
  workingScale: number | null;
  /**
   * The drawing traced under the 2D canvas (v72, a view setting): opening a 2D
   * view applies its trace; Update view writes it back. Screen only.
   */
  workingTrace: SpaceTraceRef | null;
  /**
   * The trace each 2D drawing (item Space) showed last, by Space id: drawings
   * have no views, so this is where their trace is kept and saved (v72).
   */
  itemTraces: Record<Id, SpaceTraceRef>;
  /** The tile whose link badge holds the open View settings card; null = closed. */
  viewSettingsCardTileId: string | null;
  /** Show the layers through a layer preset (null keeps the layers as they are, as an own set). */
  setWorkingLayerPreset: (presetId: Id | null) => void;
  /** The working scale; with no view scale in effect, the browser's default scale. */
  setWorkingScale: (scale: number) => void;
  /** Put the linked view's stored settings back into the working copy (no undo step). */
  restoreView: () => void;
  /**
   * Update view: write the working copy into the linked view, keeping its id
   * and name, as one undo step. A view on a view preset (own or inherited)
   * needs `how`: `'preset'` updates the preset, `'manual'` makes the view
   * Manual first. Returns false when refused (nothing linked, no `how`).
   */
  updateViewFromWorking: (how?: 'preset' | 'manual') => boolean;
  /** Open the View settings card at a tile's link badge (default: the focused tile); a second call closes it. */
  openViewSettingsCard: (tileId?: string | null) => void;
  closeViewSettingsCard: () => void;
  // --- S8 sheet editor (UI-60..77, DM-28..33, A4) ---
  /** A drawing's custom title; null or blank follows its view's name again (D6 A). */
  setDrawingTitle: (sheetId: Id, viewportId: Id, title: string | null) => void;
  setDrawingTitleHidden: (sheetId: Id, viewportId: Id, hidden: boolean) => void;
  /** Show or hide a drawing's scale bar or north point (G20). */
  setDrawingMark: (sheetId: Id, viewportId: Id, mark: 'scaleBar' | 'northPoint', on: boolean) => void;
  /** The project's true north, degrees clockwise from plan up (G20); null clears it. */
  setTrueNorth: (deg: number | null) => void;
  /** A drawing's stored number; refuses (with a notice) an empty one or one the sheet already prints. */
  setDrawingNumber: (sheetId: Id, viewportId: Id, number: string) => boolean;
  /** Move a drawing (and its stack) by paper mm: drag and the arrow nudge (UI-63). One undo step. */
  nudgeDrawing: (sheetId: Id, viewportId: Id, dx: number, dy: number) => boolean;
  /** Move a drawing to another sheet, keeping its proportional position (UI-66). */
  moveDrawingToSheet: (sheetId: Id, viewportId: Id, toSheetId: Id) => boolean;
  /** Line a 2D drawing up with a plan drawing on its sheet, or (null) let it stand alone. */
  setDrawingAlign: (sheetId: Id, viewportId: Id, alignWith: Id | null) => void;
  setItemDrawingScale: (sheetId: Id, viewportId: Id, scale: number) => void;
  /** A sheet's own value for a text field its template exposes (null clears). */
  setSheetField: (sheetId: Id, token: string, value: string | null) => void;
  /** A sheet group's value for a text field its sheets inherit (null clears). */
  setSheetGroupField: (groupId: Id, token: string, value: string | null) => void;
  /** Flag the sheet template new sheets adopt (UI-77); null = the first one. */
  setDefaultTemplate: (templateId: Id | null) => void;
  /** A sheet's 0.4 mm page edge (v110): off stores `pageBorder: false`. */
  setSheetPageBorder: (sheetId: Id, on: boolean) => void;
  /** How storey datums are labelled in sections and elevations (v110). */
  setDatumLabel: (format: DatumLabelFormat) => void;
  /**
   * Drop a view on a sheet group (or, null, the sheet list): a new sheet in
   * that group with the default template, holding the view as a drawing, in
   * ONE undo step (4.2.5). Returns the sheet id; null when refused.
   */
  placeViewOnNewSheet: (viewId: Id, groupId: Id | null) => Id | null;
  /**
   * What the next click on the open sheet places (UI-60 / UI-61): a ghost
   * frame at natural size follows the cursor and the click drops it centred.
   * Armed by the Place view picker; Esc or a drop disarms it.
   */
  sheetPlaceArm: SheetPlaceArm | null;
  armSheetPlace: (arm: SheetPlaceArm | null) => void;
  /**
   * What the Properties rail shows when nothing on the canvas is selected
   * (UI-40): the last documentation row picked in the Navigator, or a crumb
   * the rail itself followed (UI-41). Any canvas selection clears it.
   */
  railItem: RailItem | null;
  setRailItem: (item: RailItem | null) => void;
  // --- S9 issue sets: appended by S9 ---
  /**
   * New issue set (D8 B) with one PDF document listing the project's top
   * sheet groups and loose sheets. Returns its id; null when refused.
   */
  addIssueSet: (name: string) => Id | null;
  updateIssueSet: (setId: Id, patch: { name?: string; purposeDefault?: string | null }) => void;
  deleteIssueSet: (setId: Id) => void;
  /** Add a document (empty unless entries are given); returns its id. */
  addIssueDocument: (setId: Id, name: string, entries?: IssueEntry[]) => Id | null;
  updateIssueDocument: (setId: Id, docId: Id, patch: IssueDocumentPatch) => void;
  /** Remove a document; a set keeps its last one. */
  removeIssueDocument: (setId: Id, docId: Id) => void;
  moveIssueDocument: (setId: Id, docId: Id, index: number) => void;
  // --- v111 schedules as project items (Dev Note 2726109b) ---
  /**
   * New schedule (v114) started from a definition or a calculated report
   * (absent = doors and windows), named `name` or the next free "Schedule N";
   * returns its id, null when refused.
   */
  addProjectSchedule: (start?: ScheduleDefinition | ScheduleReport, name?: string) => Id | null;
  renameProjectSchedule: (id: Id, name: string) => void;
  /** Replace what a schedule lists (v114), one undo step. */
  setProjectScheduleDefinition: (id: Id, definition: ScheduleDefinition) => void;
  /** Show a calculated report in place of a definition (v114). */
  setProjectScheduleReport: (id: Id, report: ScheduleReport) => void;
  /** Delete a schedule and its drawings on sheets. */
  deleteProjectSchedule: (id: Id) => void;
  /** Place a schedule on a sheet (its frame at `rect`, else the first free spot); returns the drawing id. */
  placeScheduleDrawing: (sheetId: Id, scheduleId: Id, rect?: { x: number; y: number; w: number; h: number }) => Id | null;
}

/** A folder preset waiting for the user's choice (UI-5 A). */
export interface PendingFolderPreset {
  folderId: Id;
  presetId: Id;
  /** The Manual views that change on screen when they inherit. */
  viewIds: Id[];
  /** Every Manual view the folder governs: Apply makes all of them inherit. */
  manualIds: Id[];
  /**
   * Where the pick was made: that surface shows the question with Keep manual
   * views / Apply, the other a one-line note pointing there. Absent reads as
   * the Navigator.
   */
  origin?: FolderPresetOrigin;
}

/** The surface a folder preset pick came from. */
export type FolderPresetOrigin = 'navigator' | 'properties';

/** A documentation record the Properties rail edits (UI-40). */
export type RailItem =
  | { kind: 'view'; id: Id }
  | { kind: 'sheet'; id: Id }
  | { kind: 'sheetGroup'; id: Id }
  | { kind: 'drawing'; sheetId: Id; viewportId: Id }
  | { kind: 'template'; id: Id }
  | { kind: 'folder'; id: Id }
  | { kind: 'schedule'; id: Id };

/** What a click on the open sheet places: a view, or a whole 2D drawing (optionally lined up). */
export type SheetPlaceArm = { kind: 'view'; id: Id } | { kind: 'item'; id: Id; alignWith?: Id } | { kind: 'schedule'; id: Id };

/** Every view of a section line: its driving view and the views that look from it. */
const sectionLineViewIds = (m: SceneModel, sectionLineId: Id): Id[] => {
  const line = m.sectionLines[sectionLineId];
  return [...new Set([...(line ? [line.viewId] : []), ...viewIdsOfSource(m, { kind: 'section', sectionLineId })])];
};

/**
 * Section lines whose driving view is in the list. Deleting that view deletes
 * the line too (D3: no section line without its view), so the line's other
 * views go with it.
 */
const linesDrivenBy = (m: SceneModel, viewIds: Id[]): Id[] => {
  const ids = new Set(viewIds);
  return Object.values(m.sectionLines).filter((l) => ids.has(l.viewId)).map((l) => l.id);
};

/** The views a target names: the explicit list (plus every view of a line it drives), or every view of the source. */
const targetViewIds = (m: SceneModel, t: ViewDeleteTarget): Id[] => {
  if (t.kind === 'views') {
    return [...new Set([...t.viewIds, ...linesDrivenBy(m, t.viewIds).flatMap((id) => sectionLineViewIds(m, id))])];
  }
  if (t.kind === 'storey') return viewIdsOfSource(m, { kind: 'storey', levelId: t.levelId });
  return sectionLineViewIds(m, t.sectionLineId);
};

const sameResolved = (a: ResolvedViewSettings | null, b: ResolvedViewSettings | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Run a model change (a commit, an undo / redo) and re-apply the linked
 * view's settings to the working copy when what it resolves to changed (the
 * `toggleViewLayer` live-sync, generalised). An unchanged view keeps the
 * working copy, temporary changes included. A plain storey keeps the
 * browser's scale.
 */
export const withLiveSync = <T>(get: StoreGet, set: StoreSet, run: () => T): T => {
  // A 2D drawing's view (v115) resolves against its drawing's layers and the model's presets.
  const modelFor = (v: View) => viewResolveModelOf(get(), v) ?? get().model;
  const resolvedOf = () => {
    const v = settingsViewOf(get());
    return v ? resolveViewSettings(v, modelFor(v)) : null;
  };
  const before = resolvedOf();
  const out = run();
  const after = resolvedOf();
  const view = settingsViewOf(get());
  if (view && after && !sameResolved(before, after)) {
    const patch = workingPatchFromView(view, modelFor(view));
    if (get().workingScale === null) delete patch.workingScale;
    set(patch);
  }
  return out;
};

/** Stop showing views a delete removed (plan view, 3D pane). */
const dropGoneViews = (get: StoreGet, set: StoreSet): void => {
  const { model, activeViewId, activeView3dId } = get();
  if (activeViewId && !viewOf(get(), activeViewId)) set({ activeViewId: null, revealHiddenInView: false });
  if (activeView3dId && !viewOf(get(), activeView3dId)) set({ activeView3dId: null });
  const sel = get().selectedDrawing;
  if (sel && !model.sheets[sel.sheetId]?.viewports[sel.viewportId]) set({ selectedDrawing: null });
};

/** Run an edit on the host model; a Space swap it needs keeps the rail on its item. */
const keepRail = (get: StoreGet, fn: () => void): void => {
  const rail = get().railItem;
  get().ensureHostActive();
  if (rail && !get().railItem) get().setRailItem(rail);
  fn();
};

/**
 * Commit one op and hand back its return value (captured inside the
 * transform). Callers probe first (`tryCommit`), so a refused op never lands
 * as an empty undo step.
 */
const commitOp = <T>(commit: Commit, label: string, op: (m: SceneModel) => T): T => {
  let out!: T;
  commit((m) => {
    out = op(m);
    return m;
  }, label);
  return out;
};

export const createDocSlice: StoreSlice<Pick<AppState, keyof DocSlice>> = (set, get, commit) => {
  /** Run `op` on a scratch copy first; commit only when it would succeed (no empty undo steps). */
  const tryCommit = <T>(label: string, op: (m: SceneModel) => T): T => {
    // With a 2D drawing open, the documentation it edits (views, folders,
    // presets) is the model's (v115): the op lands on the parked model.
    const s = get();
    if (!isHostActiveOf(s) && itemKindOfSpace(s.spaces[s.activeSpaceId]) === 'drawing-2d') {
      return withLiveSync(get, set, () => commitOnHost(get, set, commit, label, op));
    }
    const probe = op(cloneData(get().model));
    if (probe === false || probe === null) return probe;
    return withLiveSync(get, set, () => commitOp(commit, label, op));
  };
  /** `tryCommit` for an op on one view: a 2D drawing's view keeps its drawing's layers (v115). */
  const tryCommitView = <T>(label: string, viewId: Id | null, op: (m: SceneModel) => T): T => {
    const s = get();
    const onModel = !s.spaceOrder || isHostActiveOf(s) || itemKindOfSpace(s.spaces[s.activeSpaceId]) === 'drawing-2d';
    if (!onModel) return tryCommit(label, op);
    return withLiveSync(get, set, () => commitOnView(get, set, commit, label, viewId, op));
  };

  return {
    addViewFolder: (name, parentId) => {
      const id = makeId('folder');
      return tryCommit('doc.addViewFolder', (m) => docOps.addViewFolder(m, id, name, parentId)) ? id : null;
    },
    renameFolder: (folderId, name) => {
      tryCommit('doc.renameFolder', (m) => docOps.renameFolder(m, folderId, name));
    },
    moveFolder: (folderId, parentId, index) =>
      tryCommit('doc.moveFolder', (m) => docOps.moveFolder(m, folderId, parentId, index)),
    deleteFolder: (folderId, mode = 'keepContents') => {
      if (!hostModelOf(get()).viewFolders[folderId]) return;
      tryCommit('doc.deleteFolder', (m) => {
        docOps.deleteFolder(m, folderId, mode);
        return true;
      });
      dropGoneViews(get, set);
    },
    moveViewToFolder: (viewId, folderId, index) => {
      tryCommit('doc.moveViewToFolder', (m) => docOps.moveViewToFolder(m, viewId, folderId, index));
    },
    setFolderPreset: (folderId, presetId, policy = 'keepManual') =>
      tryCommit('doc.setFolderPreset', (m) => docOps.setFolderPreset(m, folderId, presetId, policy)),
    pendingFolderPreset: null,
    chooseFolderPreset: (folderId, presetId, origin = 'navigator') => {
      set({ pendingFolderPreset: null });
      const host = hostModelOf(get());
      if (!host.viewFolders[folderId]) return;
      if (presetId) {
        // Any Manual view in scope asks first: Apply makes all of them follow the
        // preset, Keep manual views leaves them as exceptions.
        const manualIds = docOps.folderManualViews(host, folderId, presetId);
        if (manualIds.length) {
          set({
            pendingFolderPreset: {
              folderId,
              presetId,
              viewIds: docOps.folderPresetPreview(host, folderId, presetId),
              manualIds,
              origin,
            },
          });
          return;
        }
      }
      keepRail(get, () => get().setFolderPreset(folderId, presetId, 'keepManual'));
    },
    resolveFolderPreset: (policy) => {
      const p = get().pendingFolderPreset;
      set({ pendingFolderPreset: null });
      if (!p || !policy) return;
      // The folder or the preset may have gone while the choice waited: nothing to set.
      const host = hostModelOf(get());
      if (!host.viewFolders[p.folderId] || !host.viewPresets[p.presetId]) return;
      keepRail(get, () => get().setFolderPreset(p.folderId, p.presetId, policy));
    },

    addViewPreset: (name, settings, fromViewId) => {
      const id = makeId('vpreset');
      return tryCommitView('doc.addViewPreset', fromViewId ?? null, (m) => docOps.addViewPreset(m, id, name, settings, fromViewId)) ? id : null;
    },
    updateViewPreset: (presetId, patch) => {
      tryCommit('doc.updateViewPreset', (m) => docOps.updateViewPreset(m, presetId, patch));
    },
    deleteViewPreset: (presetId) => {
      tryCommit('doc.deleteViewPreset', (m) => docOps.deleteViewPreset(m, presetId));
    },
    setViewSettingsMode: (viewId, mode, presetId) =>
      tryCommitView('doc.setViewSettingsMode', viewId, (m) => docOps.setViewSettingsMode(m, viewId, mode, presetId)),
    setViewPreset: (viewId, presetId) =>
      tryCommitView('doc.setViewPreset', viewId, (m) => docOps.setViewPreset(m, viewId, presetId)),
    detachFromFolder: (viewId) => {
      tryCommitView('doc.detachFromFolder', viewId, (m) => docOps.detachFromFolder(m, viewId));
    },

    addLayerPreset: (name, hiddenLayerIds) => {
      const id = makeId('lpreset');
      return tryCommit('doc.addLayerPreset', (m) => docOps.addLayerPreset(m, id, name, hiddenLayerIds)) ? id : null;
    },
    setLayerPresetState: (presetId, layerId, state) => {
      tryCommit('doc.setLayerPresetState', (m) => docOps.setLayerPresetState(m, presetId, layerId, state));
    },
    renameLayerPreset: (presetId, name) => {
      tryCommit('doc.renameLayerPreset', (m) => docOps.renameLayerPreset(m, presetId, name));
    },
    deleteLayerPreset: (presetId) => {
      tryCommit('doc.deleteLayerPreset', (m) => docOps.deleteLayerPreset(m, presetId));
    },

    addSheetGroup: (name, opts) => {
      const id = makeId('sgroup');
      return tryCommit('doc.addSheetGroup', (m) => docOps.addSheetGroup(m, id, name, opts)) ? id : null;
    },
    updateSheetGroup: (groupId, patch) => {
      tryCommit('doc.updateSheetGroup', (m) => docOps.updateSheetGroup(m, groupId, patch));
    },
    deleteSheetGroup: (groupId) => {
      tryCommit('doc.deleteSheetGroup', (m) => docOps.deleteSheetGroup(m, groupId));
    },
    setSheetGroup: (sheetId, groupId) => {
      tryCommit('doc.setSheetGroup', (m) => docOps.setSheetGroup(m, sheetId, groupId));
    },
    setSheetNumber: (sheetId, number) => {
      const m = get().model;
      const n = number.trim();
      if (m.sheets[sheetId] && n && docOps.sheetsWithNumber(m, n, sheetId).length) {
        get().setNotice(`Sheet number ${n} is already in use.`);
        return false;
      }
      return tryCommit('doc.setSheetNumber', (mm) => docOps.setSheetNumber(mm, sheetId, number));
    },
    reorderSheets: (order) => {
      tryCommit('doc.reorderSheets', (m) => docOps.reorderSheets(m, order));
    },
    duplicateSheet: (sheetId) => {
      const id = makeId('sheet');
      const vpIds = Object.keys(get().model.sheets[sheetId]?.viewports ?? {}).map(() => makeId('vp'));
      return tryCommit('doc.duplicateSheet', (m) => docOps.duplicateSheet(m, sheetId, id, vpIds)) ? id : null;
    },

    duplicateView: (viewId, name) => {
      const id = makeId('view');
      return tryCommit('doc.duplicateView', (m) => docOps.duplicateView(m, viewId, id, name)) ? id : null;
    },
    // Views are the model's (v115: a 2D drawing's too, deletable from inside it).
    viewDeletePreview: (target) => cascadeOf(hostModelOf(get()), targetViewIds(hostModelOf(get()), target)),
    deleteViewCascade: (target) => {
      const m = target.kind === 'views' ? hostModelOf(get()) : get().model;
      const cascade = cascadeOf(m, targetViewIds(m, target));
      // A source delete runs the source's own action: it already removes the
      // source, reassigns what sat on it, and takes its views and drawings,
      // all in its one commit.
      const none = cascadeOf(m, []);
      if (target.kind === 'storey') {
        if (m.levels[target.levelId]) get().deleteLevel(target.levelId);
        return get().model.levels[target.levelId] ? none : cascade;
      }
      if (target.kind === 'section') {
        if (m.sectionLines[target.sectionLineId]) get().deleteSectionLine(target.sectionLineId);
        return get().model.sectionLines[target.sectionLineId] ? none : cascade;
      }
      if (cascade.viewIds.length === 0) return cascade;
      // A listed section driving view takes its line (and the line's other
      // views, already in the cascade) in the same commit.
      const lines = linesDrivenBy(m, target.viewIds);
      commitOnHost(get, set, commit, 'doc.deleteViewCascade', (mm) => {
        for (const id of lines) delete mm.sectionLines[id];
        removeViews(mm, cascade.viewIds);
        return mm;
      });
      const sel = get().selectedSectionLineId;
      if (sel && lines.includes(sel)) set({ selectedSectionLineId: null, palette: null });
      dropGoneViews(get, set);
      return cascade;
    },

    // --- S4 Navigator ---
    setFolderSort: (folderId, sort) => {
      tryCommit('doc.setFolderSort', (m) => docOps.setFolderSort(m, folderId, sort));
    },
    setViewTrace: (viewId, trace) => {
      const s = get();
      const hostId = hostSpaceIdOf(s);
      if (trace && (!s.spaces[trace.spaceId] || trace.spaceId === hostId)) return;
      get().ensureHostActive();
      tryCommit('doc.setViewTrace', (m) => docOps.setViewTrace(m, viewId, trace));
    },
    presetEditorId: null,
    openPresetEditor: (presetId) => {
      if (hostModelOf(get()).viewPresets[presetId]) set({ presetEditorId: presetId });
    },
    closePresetEditor: () => set({ presetEditorId: null }),
    setViewCutHeight: (viewId, cutHeight) => {
      tryCommitView('doc.setViewCutHeight', viewId, (m) => docOps.setViewCutHeight(m, viewId, cutHeight));
    },
    setViewRoofPlan: (viewId, on) => {
      tryCommitView('doc.setViewRoofPlan', viewId, (m) => docOps.setViewRoofPlan(m, viewId, on));
    },
    setViewRoofPlanRl: (viewId, on) => {
      tryCommitView('doc.setViewRoofPlanRl', viewId, (m) => docOps.setViewRoofPlanRl(m, viewId, on));
    },
    setViewPlanType: (viewId, type) => {
      tryCommitView('doc.setViewPlanType', viewId, (m) => docOps.setViewPlanType(m, viewId, type));
    },
    setViewSiteLevels: (viewId, on) => {
      tryCommitView('doc.setViewSiteLevels', viewId, (m) => docOps.setViewSiteLevels(m, viewId, on));
    },
    setViewScale: (viewId, scale) => {
      tryCommitView('doc.setViewScale', viewId, (m) => docOps.setViewScale(m, viewId, scale));
    },
    setViewLayerPreset: (viewId, presetId) => {
      tryCommitView('doc.setViewLayerPreset', viewId, (m) => docOps.setViewLayerPreset(m, viewId, presetId));
    },

    // --- S4b Navigator ---
    purgeUnused: (pick) => {
      const ok = tryCommit('doc.purgeUnused', (m) => docOps.purgeUnused(m, pick));
      if (ok) dropGoneViews(get, set);
      return ok;
    },

    // --- S7 working copy ---
    settingsViewId: null,
    workingLayerPresetId: null,
    workingScale: null,
    workingTrace: null,
    itemTraces: {},
    viewSettingsCardTileId: null,

    setWorkingLayerPreset: (presetId) => {
      const m = get().model;
      if (presetId === null) {
        set({ workingLayerPresetId: null });
        return;
      }
      const preset = m.layerPresets[presetId];
      if (!preset) return;
      set({
        workingLayerPresetId: presetId,
        hiddenLayerIds: Object.fromEntries(layerPresetStates(m, preset).hidden.map((id) => [id, true])),
      });
    },
    setWorkingScale: (scale) => {
      if (!(Number.isFinite(scale) && scale > 0)) return;
      if (get().workingScale === null) useDisplayPrefs.getState().setPlanScale(scale);
      else set({ workingScale: scale });
    },
    restoreView: () => {
      const view = settingsViewOf(get());
      if (!view) return;
      const patch = workingPatchFromView(view, viewResolveModelOf(get(), view) ?? get().model);
      if (get().workingScale === null) delete patch.workingScale;
      set(patch);
      setHiddenDxfLayersImperative(view.hiddenDxfLayers ?? {});
      get().setNotice(`Restored ${view.name}`);
    },
    updateViewFromWorking: (how) => {
      const s = get();
      const view = settingsViewOf(s);
      if (!view) return false;
      const resolved = resolveViewSettings(view, viewResolveModelOf(s, view) ?? s.model);
      const onPreset = resolved.viewPresetId !== null;
      if (onPreset && !how) return false;
      const w = workingSettings(s);
      const mode = how ?? 'view';
      const ok = tryCommitView('doc.updateView', view.id, (m) => writeWorkingToView(m, view.id, w, mode));
      if (!ok) return false;
      const presetName = resolved.viewPresetId ? hostModelOf(s).viewPresets[resolved.viewPresetId]?.name : undefined;
      get().setNotice(
        mode === 'preset'
          ? (presetName ? `View preset ${presetName} updated` : 'View preset updated')
          : mode === 'manual'
            ? `${view.name} updated; it no longer follows a view preset`
            : `${view.name} updated`,
      );
      return true;
    },
    openViewSettingsCard: (tileId) => {
      const s = get();
      const tiles = s.tiles.tiles;
      // A sheet tile has no link badge: fall back to a tile that draws views.
      const drawsViews = (id: string | null | undefined): id is string =>
        !!id && !!tiles[id] && kindDrawsViews(tiles[id].item.kind);
      const id = drawsViews(tileId)
        ? tileId
        : drawsViews(s.tiles.focusedTileId)
          ? s.tiles.focusedTileId
          : Object.keys(tiles).find(drawsViews) ?? null;
      if (!id) return;
      set({ viewSettingsCardTileId: s.viewSettingsCardTileId === id ? null : id });
    },
    closeViewSettingsCard: () => {
      if (get().viewSettingsCardTileId) set({ viewSettingsCardTileId: null });
    },

    // --- S8 sheet editor ---
    setDrawingTitle: (sheetId, viewportId, title) => {
      tryCommit('doc.setDrawingTitle', (m) => docOps.setDrawingTitle(m, sheetId, viewportId, title));
    },
    setDrawingTitleHidden: (sheetId, viewportId, hidden) => {
      tryCommit('doc.setDrawingTitleHidden', (m) => docOps.setDrawingTitleHidden(m, sheetId, viewportId, hidden));
    },
    setDrawingMark: (sheetId, viewportId, mark, on) => {
      tryCommit('doc.setDrawingMark', (m) => docOps.setDrawingMark(m, sheetId, viewportId, mark, on));
    },
    setTrueNorth: (deg) => {
      tryCommit('doc.setTrueNorth', (m) => docOps.setTrueNorth(m, deg));
    },
    setDrawingNumber: (sheetId, viewportId, number) => {
      const sheet = get().model.sheets[sheetId];
      const n = number.trim();
      if (sheet && n && docOps.drawingsWithNumber(sheet, n, viewportId).length) {
        get().setNotice(`Drawing number ${n} is already on this sheet.`);
        return false;
      }
      return tryCommit('doc.setDrawingNumber', (m) => docOps.setDrawingNumber(m, sheetId, viewportId, number));
    },
    nudgeDrawing: (sheetId, viewportId, dx, dy) =>
      tryCommit('doc.moveDrawing', (m) => docOps.moveDrawingBy(m, sheetId, viewportId, dx, dy)),
    moveDrawingToSheet: (sheetId, viewportId, toSheetId) => {
      const s = get();
      const from = s.model.sheets[sheetId];
      const to = s.model.sheets[toSheetId];
      if (!from || !to) return false;
      // A drop on a sheet that already shows the view says why nothing moved.
      if (docOps.drawingViewOnSheet(s.model, sheetId, viewportId, toSheetId)) {
        s.setNotice(docOps.ALREADY_ON_THAT_SHEET);
        return false;
      }
      const masters = s.mastersForRender();
      const ok = tryCommit('doc.moveDrawingToSheet', (m) =>
        docOps.moveDrawingToSheet(
          m,
          sheetId,
          viewportId,
          toSheetId,
          PAPER_SIZES_MM[effectiveSheetSize(from, masters)],
          PAPER_SIZES_MM[effectiveSheetSize(to, masters)],
        ),
      );
      if (ok) {
        const sel = get().selectedDrawing;
        if (sel && sel.sheetId === sheetId && sel.viewportId === viewportId) set({ selectedDrawing: null });
      }
      return ok;
    },
    ...drawingFrameActions({ get, tryCommit, commitHost: (label, op) => commitOnHost(get, set, commit, label, op) }),
    setDrawingAlign: (sheetId, viewportId, alignWith) => {
      tryCommit('doc.setDrawingAlign', (m) => docOps.setDrawingAlign(m, sheetId, viewportId, alignWith));
    },
    setItemDrawingScale: (sheetId, viewportId, scale) => {
      tryCommit('doc.setItemDrawingScale', (m) => docOps.setItemDrawingScale(m, sheetId, viewportId, scale));
    },
    setSheetField: (sheetId, token, value) => {
      tryCommit('doc.setSheetField', (m) => docOps.setSheetField(m, sheetId, token, value));
    },
    setSheetGroupField: (groupId, token, value) => {
      tryCommit('doc.setSheetGroupField', (m) => docOps.setSheetGroupField(m, groupId, token, value));
    },
    setDefaultTemplate: (templateId) => {
      const s = get();
      if (templateId && !s.spaces[templateId]?.master) return;
      if (isHostActiveOf(s)) {
        tryCommit('doc.setDefaultTemplate', (m) => docOps.setDefaultTemplate(m, templateId));
        return;
      }
      // Flagged from inside the template itself (its rail): the model is
      // parked, so the edit lands on the parked copy with its own undo step,
      // there when the model is open again, and the template stays open.
      const hostId = hostSpaceIdOf(s);
      const parked = s.inactiveSpaceData[hostId];
      if (!parked) return;
      const next = cloneData(parked.model);
      if (!docOps.setDefaultTemplate(next, templateId)) return;
      set({
        inactiveSpaceData: {
          ...s.inactiveSpaceData,
          [hostId]: {
            model: next,
            history: { past: [...parked.history.past, parked.model].slice(-MAX_HISTORY), future: [] },
          },
        },
      });
    },
    setSheetPageBorder: (sheetId, on) => {
      tryCommit('doc.setSheetPageBorder', (m) => {
        const sh = m.sheets[sheetId];
        if (!sh || (sh.pageBorder !== false) === on) return false;
        if (on) delete sh.pageBorder;
        else sh.pageBorder = false;
        return true;
      });
    },
    setDatumLabel: (format) => {
      tryCommit('doc.setDatumLabel', (m) => {
        if ((m.docSettings.datumLabel ?? 'name-rl') === format) return false;
        if (format === 'rl-name') m.docSettings.datumLabel = format;
        else delete m.docSettings.datumLabel;
        return true;
      });
    },
    placeViewOnNewSheet: (viewId, groupId) => {
      const s = get();
      const view = viewOf(s, viewId);
      if (!view) return null;
      const group = groupId && s.model.sheetGroups[groupId] ? groupId : undefined;
      const isTemplate = (id: Id | undefined): id is Id => !!id && !!s.spaces[id]?.master;
      const flagged = s.model.docSettings.defaultTemplateId;
      const templateId = isTemplate(flagged) ? flagged : s.spaceOrder.find(isTemplate);
      const masters = s.mastersForRender();
      // A view of a 2D drawing (v115) is sized from the drawing's content.
      const items = view.itemId ? s.itemsForRender() : undefined;
      const sheetId = makeId('sheet');
      const vpId = makeId('vp');
      const name = newSheetName(s.model.sheets);
      commit((m) => {
        const sheet: Sheet = {
          id: sheetId,
          name,
          number: nextSheetNumber(m, group),
          size: 'A1',
          viewports: {},
          titleStrip: 'margin',
          ...(group ? { groupId: group } : {}),
          ...(templateId ? { masterId: templateId } : {}),
        };
        const page = PAPER_SIZES_MM[effectiveSheetSize(sheet, masters)];
        const { size, center } = fitDrawing(s.model, view, page, items);
        sheet.viewports[vpId] = { id: vpId, viewId, sheetRect: freeDrawingRect([], size, page), number: '1', ...(center ? { center } : {}) };
        m.sheets[sheetId] = sheet;
        m.sheetOrder = [...m.sheetOrder, sheetId];
        return m;
      }, 'doc.placeViewOnNewSheet');
      return sheetId;
    },
    sheetPlaceArm: null,
    armSheetPlace: (arm) => set({ sheetPlaceArm: arm }),
    railItem: null,
    // A rail moved to another record closes a palette left on another drawing.
    setRailItem: (item) =>
      set(
        item && staleDrawingPalette(get().palette, item.kind === 'drawing' ? item.viewportId : null)
          ? { railItem: item, palette: null }
          : { railItem: item },
      ),

    // --- S9 issue sets ---
    addIssueSet: (name) => {
      const id = makeId('iset');
      const doc = newIssueDocument(makeId('idoc'), 'Drawings', defaultIssueEntries(get().model));
      return tryCommit('doc.addIssueSet', (m) => issueSetOps.addIssueSet(m, id, name, doc)) ? id : null;
    },
    updateIssueSet: (setId, patch) => {
      tryCommit('doc.updateIssueSet', (m) => issueSetOps.updateIssueSet(m, setId, patch));
    },
    deleteIssueSet: (setId) => {
      tryCommit('doc.deleteIssueSet', (m) => issueSetOps.deleteIssueSet(m, setId));
    },
    addIssueDocument: (setId, name, entries = []) => {
      const id = makeId('idoc');
      return tryCommit('doc.addIssueDocument', (m) => issueSetOps.addIssueDocument(m, setId, newIssueDocument(id, name, entries)))
        ? id
        : null;
    },
    updateIssueDocument: (setId, docId, patch) => {
      tryCommit('doc.updateIssueDocument', (m) => issueSetOps.updateIssueDocument(m, setId, docId, patch));
    },
    removeIssueDocument: (setId, docId) => {
      tryCommit('doc.removeIssueDocument', (m) => issueSetOps.removeIssueDocument(m, setId, docId));
    },
    addProjectSchedule: (start, name) => {
      const id = makeId('sched');
      const base = name?.trim() || 'Schedule';
      const taken = new Set(Object.values(get().model.schedules ?? {}).map((s) => s.name));
      let n = base;
      for (let i = 2; taken.has(n); i++) n = `${base} ${i}`;
      return tryCommit('doc.addSchedule', (m) => scheduleOps.addSchedule(m, id, n, typeof start === 'string' ? { report: start } : { definition: start ?? newScheduleDefinition() })) ? id : null;
    },
    renameProjectSchedule: (id, name) => {
      tryCommit('doc.renameSchedule', (m) => scheduleOps.renameSchedule(m, id, name));
    },
    setProjectScheduleDefinition: (id, definition) => {
      tryCommit('doc.setScheduleDefinition', (m) => scheduleOps.setScheduleDefinition(m, id, definition));
    },
    setProjectScheduleReport: (id, report) => {
      tryCommit('doc.setScheduleReport', (m) => scheduleOps.setScheduleReport(m, id, report));
    },
    placeScheduleDrawing: (sheetId, scheduleId, rect) => {
      const s = get();
      const sheet = s.model.sheets[sheetId];
      const sc = s.model.schedules?.[scheduleId];
      if (!sheet || !sc) return null;
      const page = PAPER_SIZES_MM[effectiveSheetSize(sheet, s.mastersForRender())];
      const size = scheduleTablePaperSize(projectScheduleData(s.model, sc));
      const spot =
        rect ??
        freeDrawingRect(
          Object.values(sheet.viewports).map((o) => drawingFrameRect(s.model, o)),
          size,
          page,
        );
      // Stored at the table's own size, hung from the spot's top (a spot clamped
      // to the page would otherwise disagree with the live frame).
      const frame = { x: spot.x, y: spot.y + spot.h - size.h, w: size.w, h: size.h };
      const id = makeId('vp');
      return tryCommit('doc.placeScheduleDrawing', (m) => scheduleOps.placeScheduleDrawing(m, sheetId, id, scheduleId, frame)) ? id : null;
    },
    deleteProjectSchedule: (id) => {
      const gone = new Set(
        Object.values(get().model.sheets).flatMap((sh) => Object.values(sh.viewports).filter((vp) => vp.scheduleId === id).map((vp) => vp.id)),
      );
      if (!tryCommit('doc.deleteSchedule', (m) => scheduleOps.deleteSchedule(m, id))) return;
      // A selection, rail or palette on one of its sheet drawings would point at nothing.
      dropGoneViews(get, set);
      const { railItem: rail, palette: p } = get();
      if (rail?.kind === 'drawing' && gone.has(rail.viewportId)) set({ railItem: null });
      if (p && (p.target.kind === 'drawing' || p.target.kind === 'drawingEdge' || p.target.kind === 'drawingVertex') && gone.has(p.target.id))
        set({ palette: null });
    },
    moveIssueDocument: (setId, docId, index) => {
      tryCommit('doc.moveIssueDocument', (m) => issueSetOps.moveIssueDocument(m, setId, docId, index));
    },
  };
};
