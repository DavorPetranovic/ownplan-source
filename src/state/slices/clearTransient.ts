/**
 * Centralized selection / transient-command clearing (P0-T3).
 *
 * The store has many setters that need to "drop every other selection kind" or
 * "stand down every in-progress command". Before, each one inlined the full
 * `selectedEdgeIds: [], selectedLinkId: null, …` list, so adding a new selection
 * kind meant editing a dozen call sites (the assessment flagged this churn).
 *
 * Now there is **one** place:
 *  - `clearedSelection()` — every `selected*` field reset. The unit kinds come
 *    from the selection table (src/state/selectionTable.ts), so a new kind added
 *    there is cleared by every setter that spreads this, for free.
 *  - `clearedTransient()` — the full wipe (selection + editing context + palette
 *    + hover + every transient command), used when the active model is swapped
 *    out (switch/add/delete Space, load a file).
 */
import { LEVEL_0_ID, type Id, type PastedRefs } from '@core/index';
import type { AppState, SelectedRef } from '../store';
import { clearedUnitSlots, type UnitField } from '../selectionTable';

/** Every `selected*` field reset to empty/null. The single source for "clear selection". */
export const clearedSelection = (): Pick<
  AppState,
  | 'selection'
  | UnitField
  | 'selectedEdgeIds'
  | 'selectedVertex'
  | 'selectedDrawing'
  | 'multiSelection'
  | 'wallNodePickId'
  | 'railItem'
> => ({
  // The single-unit record and every per-kind mirror (src/state/selectionTable.ts).
  ...clearedUnitSlots(),
  selectedEdgeIds: [] as Id[],
  selectedVertex: null,
  selectedDrawing: null,
  multiSelection: [],
  wallNodePickId: null,
  // The rail follows the last thing selected (UI-40): a canvas selection takes it over.
  railItem: null,
});

/**
 * Selection state that selects a freshly cloned/pasted set (its new top-level
 * ids). Open paths / loose edges select as edges; every other kind as an object
 * in the multi-selection. Shared by paste ({@link ../slices/clipboard}) and the
 * Move / Rotate / Mirror "+ Copy" commits, which all leave the copy selected.
 */
export const selectedFromPasted = (pasted: PastedRefs): ReturnType<typeof clearedSelection> => ({
  ...clearedSelection(),
  selectedEdgeIds: pasted.edgeIds,
  multiSelection: [
    ...pasted.extrusionIds.map((id): SelectedRef => ({ kind: 'extrusion', id })),
    ...pasted.wallIds.map((id): SelectedRef => ({ kind: 'wall', id })),
    ...pasted.terrainIds.map((id): SelectedRef => ({ kind: 'terrain', id })),
    ...pasted.groupIds.map((id): SelectedRef => ({ kind: 'group', id })),
    ...pasted.filledRegionIds.map((id): SelectedRef => ({ kind: 'filledRegion', id })),
    ...pasted.annotationIds.map((id): SelectedRef => ({ kind: 'annotation', id })),
    ...pasted.revolveIds.map((id): SelectedRef => ({ kind: 'revolve', id })),
    ...(pasted.openingIds ?? []).map((id): SelectedRef => ({ kind: 'opening', id })),
    ...pasted.importedModelIds.map((id): SelectedRef => ({ kind: 'importedModel', id })),
    ...(pasted.stairIds ?? []).map((id): SelectedRef => ({ kind: 'stair', id })),
    ...(pasted.structuralIds ?? []).map((id): SelectedRef => ({ kind: 'structural', id })),
    ...(pasted.roomIds ?? []).map((id): SelectedRef => ({ kind: 'room', id })),
    ...(pasted.roofIds ?? []).map((id): SelectedRef => ({ kind: 'roof', id })),
    ...(pasted.railingIds ?? []).map((id): SelectedRef => ({ kind: 'railing', id })),
    ...(pasted.freeformIds ?? []).map((id): SelectedRef => ({ kind: 'freeform', id })),
    ...(pasted.plantIds ?? []).map((id): SelectedRef => ({ kind: 'plant', id })),
    ...(pasted.plantingAreaIds ?? []).map((id): SelectedRef => ({ kind: 'plantingArea', id })),
    ...(pasted.lampIds ?? []).map((id): SelectedRef => ({ kind: 'lamp', id })),
  ],
});

/**
 * The display state a freshly opened file starts from: every layer shown, no
 * works status, the default 3D style. Space swaps keep these (the model's own
 * context comes back on return), so they sit outside {@link clearedTransient};
 * a file load resets them, and the file's saved session then applies its own.
 */
export const clearedViewState = (): Pick<AppState, 'hiddenLayerIds' | 'activeRenovationFilterId' | 'activeStyle3dId'> => ({
  hiddenLayerIds: {},
  activeRenovationFilterId: null,
  activeStyle3dId: null,
});

/**
 * Full transient wipe: selection + editing context + palette + hover + every
 * in-progress command, returned fresh each call (no shared references). Used
 * whenever the active model is swapped out.
 */
let modelEpochs = 0;
export const clearedTransient = (): Partial<AppState> => ({
  // A model swapped in from outside the history: a new epoch (BodyWarmup's cold-load gate).
  modelEpoch: ++modelEpochs,
  ...clearedSelection(),
  activeGroupId: null,
  activeTerrainId: null,
  freeformEditId: null,
  freeformTool: null,
  freeformHoverFace: null,
  freeformPushPullArmed: false,
  freeformHoverEdge: null,
  freeformEdgeMoveArmed: false,
  // Each Space's model has its own levels; reset the plan to the ground storey.
  activeLevelId: LEVEL_0_ID,
  // The object editor's 2D sketch plane resets to plan on every space swap.
  objectSketchPlane: 'top',
  // Paper-space selection is per-model view state too (both panes).
  activeViewId: null,
  activeView3dId: null,
  // The shared working copy's link and fields (S7) belong to the model swapped out.
  settingsViewId: null,
  workingLayerPresetId: null,
  workingScale: null,
  // The Space opened next sets its own (restoredWorkingCopy, the file's session).
  workingTrace: null,
  viewSettingsCardTileId: null,
  // The Navigator eye's hides name elements of the model being swapped out.
  hiddenElementIds: {},
  pendingCamera2d: null,
  pendingCamera3d: null,
  activeSheetId: null,
  sheetTool: null,
  sheetBoundaryOp: null,
  sheetPlaceArm: null,
  pendingFolderPreset: null,
  annoDim: null,
  alignDim: null,
  textTool: null,
  annoTool: null,
  sectionTool: null,
  openingTool: null,
  stairTool: null,
  structuralTool: null,
  plantTool: null,
  lampTool: null,
  siteTool: null,
  roomTool: null,
  roofTool: null,
  levelTool: null,
  roofGablePick: null,
  // A stair editor's drag draft names a stair of the model being swapped out.
  stairDraft: null,
  placePanelOpen: false,
  linkSourceId: null,
  vertexLinkSource: null,
  datumLinkSource: null,
  datumTool: null,
  linkWarnings: null,
  glueWarnings: null,
  // The swap sites set the incoming model's own conflicts over this (sharedDefWarningsOf).
  sharedDefWarnings: null,
  solidOpDraft: null,
  offset: null,
  regionCombine: null,
  palette: null,
  hover: null,
  move: null,
  split: null,
  reassign: null,
  pushpull: null,
  moveDim: null,
  jog: null,
  draw: null,
  measure: null,
  crop: null,
  setOrigin: null,
  rotateRef: null,
  rotate: null,
  mirror: null,
  objectTilt: null,
  objectMemberFocus: null,
  copyArray: null,
  contour: null,
  spot: null,
  region: null,
});
