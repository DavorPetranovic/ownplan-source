/**
 * Application state (Zustand).
 *
 * Holds the authoritative SceneModel plus transient editor state (current
 * tool, selection). All model edits go through actions that re-run the
 * parametric solver and push onto an undo/redo history. Rendering and UI
 * subscribe to this store; the geometry core stays UI-agnostic.
 */

import { create, type StateCreator } from 'zustand';
import { syncSelectionPatch, type SelectionRecord, type UnitKind } from '@state/selectionTable';
import {
  type SceneModel,
  type Id,
  type LevelToolKind,
  type insertLevelsDemo,
  type OpeningLinesMode,
  type PlanRegion,
  type Level,
  type LineStyle,
  type WallJustification,
  type WallType,
  type Pen,
  type SurfaceMaterial,
  type Fill,
  type HatchPattern,
  type TextStyle,
  type DimStyle,
  type StairStyle,
  type SectionProfile,
  type SlabType,
  type AnchorRef,
  type ViewKind,
  type View,
  type ViewCamera,
  type ViewCamera3D,
  type SessionSnapshot,
  type Style3D,
  type PaperSize,
  type SiteLocation,
  type MasterRef,
  type ItemDrawings,
  type TitleBlock,
  type AttrDelta,
  type Space,
  type SpaceKind,
  type Reference,
  type ReferencePlacement,
  type ReferenceClip,
  emptyModel,
  resolveModel,
  type LinkViolation,
  type GlueViolation,
  type Anchor,
  type JogConnector,
  type ReassignTask,
  type SolidOperation,
  type SolidOpExtrude,
  sampleModel,
  projectSaveRoot,
  deserializeSaveObject,
  type PickCandidate,
  type OffsetTarget,
  type RegionCombineOp,
  type RegionCombineKind,
  type RectSelection,
  type SelectionRefs,
  type PastedRefs,
  type TransformOp,
  type SnapEdge,
  type SnapVisibility,
  type AlignSnap,
  type ClipboardData,
  type RegionTarget,
  type RenovationFilter,
  type RenovationStatus,
  type PlanDisplay,
  type PlanDisplayRule,
  type RenovationStyle,
  type ParameterKind,
  type VariableTarget,
  type AreaClass,
  type SurfaceClass,
  type ScheduleTable,
  type OpeningSpecPatch,
  type Extrusion,
  type OpeningKind,
  type ObjectHostKind,
  type MemberArray,
  type OpeningSpec,
  type StairParams,
  type StairPatch,
  type RoofSpec,
  type RoofPatch,
  type RailingSpec,
  type RailingPatch,
  type StairSeed,
  type StairSpec,
  type StructuralSpec,
  type StructuralPatch,
  type RoomSpec,
  type RoomPatch,
  type SketchPlane,
  type TerrainGroundKind,
  type TerrainSectionDisplay,
  type SiteEdgeSetback,
  hostSpaceIdOf,
  hostModelOf,
  type SiteMarkAnno,
  type SiteMarkKind,
  type SiteWallKind,
  type StackOp,
  viewOf,
  viewsOfDrawing,
} from '@core/index';
import { seedExampleDxf, EXAMPLE_SPACE_ID, EXAMPLE_REFERENCE_ID } from '@state/dxf/exampleReference';
import { changeSetTouched, sameModelData, shareUnchanged, type ChangeSet } from '@core/changeSet';
import { derivedShadowEnabled, draftFallbackEnabled, draftTransform, freezeModel, isDraftFailure, modelsFrozen, transformReportOf, verifyCommit, verifyCommitsEnabled } from '@state/commitDraft';
import { derivedConfig, pruneDerived, runDerivedShadow } from '@core/index';
import { runCommitPasses } from '@core/commitPipeline';
import { followSolvedEdges } from '@core/solver/resolve';
import { copyTable } from '@core/modelWriter';
import { announceCommitChanges, logModelStep } from '@state/changeLog';
import { noteModelStep } from '@core/deps/depsIndex';
import { scopedGlueViolations, scopedLinkViolations } from '@core/solver/scopedViolations';
import { modelWarnings } from '@state/modelWarnings';
import { applyVerified, verifyPassesOn } from '@core/linkVerify';
import { sharedDefConflicts, type SharedDefConflict } from '@core/sharedDefs';
import { linkViolations as fullLinkViolations, glueViolations as fullGlueViolations } from '@core/index';
import type { CurrentProject } from '@state/projects';
import { isActionLogEnabled, recordActionEvent } from '@state/actionLog';
import { activeCommitProfile, startCommitProfile, stopCommitProfile, type CommitPhase } from '@state/commitProfile';
import { COALESCE_WINDOW_MS, endGesture, gestureNow, gestureScope, gestureStats, gestureTick, inGesture, installGestureEnd, noteGesturePipeline, recordGesturePipelineTimes, gesturePipelineTimes, resetGestureStats, setGesturesEnabled, schedulePreviewFrame, type GestureEndOptions } from '@state/gesture';
import type { CommitOptions } from '@state/slices/types';
import { activeCommitTap, type CommitTapRecord } from '@state/commitTap';
import { recordingIds, withIdReplay, withIdSource } from '@core/model';
// The live cameras for the session snapshot (v44). cameraBridge has no store
// dependency (it only re-exports registered canvas getters), so this import
// cannot cycle back into the render layer.
import { setCameraPreference, type PaperView } from '@render/cameraBridge';
import { stripStrayReference, stripStrayReferenceFromModel } from '@state/projectSanitize';
import { clearedTransient, clearedViewState } from '@state/slices/clearTransient';
import { type History, MAX_HISTORY } from '@state/slices/history';
import { createMeasureSlice } from '@state/slices/measure';
import { axisLockRunning } from '@state/axisLock';
import { createJogSlice } from '@state/slices/jog';
import { createMoveDimSlice } from '@state/slices/moveDim';
import { createPushPullSlice, withoutStaleRef, type PushPullRefActions, type PushPullState } from '@state/slices/pushpull';
export type { PushPullState, PushPullTarget } from '@state/slices/pushpull';
import { createSplitSlice, type SplitSlice } from '@state/slices/split';
export type { SplitState, SplitTarget, SplitEnd, SplitBox } from '@state/slices/split';
import { createMoveSlice } from '@state/slices/move';
import { createDrawSlice, DEFAULT_EXTRUSION_HEIGHT } from '@state/slices/draw';
import { createWallsSlice } from '@state/slices/walls';
import { createOpeningsSlice } from '@state/slices/openings';
import { createOpeningTypesSlice, withRefreshedOpeningTypes } from '@state/slices/openingTypes';
import { createOpeningLibrarySlice, type StarterOpeningLibrary } from '@state/slices/openingLibrary';
import { createOpeningCatalogSlice } from '@state/slices/openingCatalog/slice';
import { createObjectCatalogSlice } from '@state/slices/objectCatalog/slice';
import type { ObjectTypeDefinition } from '@state/slices/objectCatalog/kit';
import type { OpeningTypeDefinition } from '@state/slices/openingCatalog/kit';
import { createStairsSlice } from '@state/slices/stairs';
import { createRoofsSlice } from '@state/slices/roofs';
import { createStairEditSlice } from '@state/slices/stairEdit';
import { createToolDefaultsSlice, toolValuesFromSaved } from '@state/slices/toolDefaults';
import { createRevolvesSlice } from '@state/slices/revolves';
import { createImportedModelsSlice, type ImportedClothActions } from '@state/slices/importedModels';
import { createPlanDisplaySlice } from '@state/slices/planDisplay';
import { createRevolveSpaceSlice } from '@state/slices/revolveSpace';
import { createObjectSpaceSlice } from '@state/slices/objectSpace';
import { createSolidOpsSlice } from '@state/slices/solidOps';
import { createOffsetCombineSlice } from '@state/slices/offsetCombine';
import { createTerrainSlice } from '@state/slices/terrain';
import { createCropSlice } from '@state/slices/crop';
import { createUnderlayEditSlice } from '@state/slices/underlayEdit';
import { createPlanRegionsSlice } from '@state/slices/planRegions';
import { createSetOriginSlice, createRotateRefSlice } from '@state/slices/refTransform';
import { createRotateSlice } from '@state/slices/rotate';
import { createMirrorSlice } from '@state/slices/mirror';
import { createObjectTiltSlice } from '@state/slices/objectTilt';
import { createCopyArraySlice } from '@state/slices/copyArray';
import {
  createSpacesSlice,
  captureSessionCameras,
  captureTileCameras,
  rememberTrace,
  validTrace,
  type WorkingCopy,
  type ItemRef,
} from '@state/slices/spaces';
import { createReferencesSlice } from '@state/slices/references';
import { createLayersSlice } from '@state/slices/layers';
import { createLevelsSlice } from '@state/slices/levels';
import { createAppearanceSlice, type MaterialTextureSlice } from '@state/slices/appearance';
import { createSectionProfilesSlice } from '@state/slices/sectionProfiles';
import { createProfileSpaceSlice } from '@state/slices/profileSpace';
import { createWallTypesSlice } from '@state/slices/wallTypes';
import { createSlabsSlice } from '@state/slices/slabs';
import { createPartsSlice } from '@state/slices/parts';
import { createStructuralSlice } from '@state/slices/structural';
import { createSiteSlice } from '@state/slices/siteMarks';
import { createRoomsSlice } from '@state/slices/rooms';
import { createRailingsSlice } from '@state/slices/railings';
import { createPlantingSlice, type PlantingSlice } from '@state/slices/planting';
import type { PlantToolDefaults, PlantingAreaToolDefaults } from '@state/slices/plantDefaults';
import { createLampSlice, type LampSlice } from '@state/slices/lamps';
import type { LampToolDefaults } from '@state/slices/lampDefaults';
import { createFreeformSlice, pruneFreeformTransient, type FreeformEdgeMoveSnap, type FreeformSlice } from '@state/slices/freeform';
import { createSelectionBulkSlice } from '@state/slices/selectionBulk';
import { createSheetsSlice } from '@state/slices/sheets';
import { useDisplayPrefs, type NavTab } from '@state/displayPrefs';
import { navKeyLive } from '@state/navOpenKeys';
import { createDocSlice, withLiveSync, type DocSlice } from '@state/slices/doc';
import { createIssuesSlice, type IssuesSlice } from '@state/slices/issues';
import { createAnnoKitSlice, type AnnoKitSlice } from '@state/slices/annoKit';
import type { FreeOpeningActions } from '@state/slices/openings';
import { createReviewSlice, type ReviewSlice } from '@state/slices/review';
import { getCommand, type CommandArgs } from '@ui/commands/registry';
import { createAnnotationsSlice } from '@state/slices/annotations';
import { createLevelAnnotationsSlice } from '@state/slices/levelAnnotations';
import { createSectionsSlice } from '@state/slices/sections';
import { createSolarSlice, type SolarConfig } from '@state/slices/solar';
import { createViewspacesSlice, type Viewspace } from '@state/slices/viewspaces';
import { createProjectInfoSlice } from '@state/slices/projectInfo';
import { createClipboardSlice } from '@state/slices/clipboard';
import { createRenovationSlice } from '@state/slices/renovation';
import { createStyles3dSlice } from '@state/slices/styles3d';
import { createParametersSlice } from '@state/slices/parameters';
import { createVariablesSlice, type VariableOwner } from '@state/slices/variables';
import { createUiTogglesSlice } from '@state/slices/uiToggles';
import { createTilesSlice, defaultTilesFor, reconcileTiles, type TileCameras } from '@state/slices/tiles';
import { drawsViews, primaryTile, validLayout, type TileItem, type TileLayout } from '@state/tileLayout';
import { createAgentSlice } from '@state/slices/agent';
import type { AgentMessage, AgentStatus } from '../agent/types';
import { createAuthSlice } from '@state/slices/auth';
import { createGroupsSlice } from '@state/slices/groups';
import { createPaletteLinkSlice } from '@state/slices/paletteLink';
import { createSelectionSlice } from '@state/slices/selection';
import { createHoverSlice } from '@state/slices/hover';
import { createElementHidesSlice, openSignature, opensNew } from '@state/slices/elementHides';
import { shareTextStyles, textStyleSteps, withCurrentTextStyles } from '@state/projectTables';

// Re-export for any callers that imported these from the store before P0-T4.
export { DEFAULT_EXTRUSION_HEIGHT };

/**
 * Transient hover / pre-selection state for the "hover-pick" feature. While
 * idle, moving the cursor recomputes the ranked candidates under it;
 * `candidates[index]` is the pre-highlighted element that a click will commit
 * and that Tab cycles. Pure UI state: never solved, never pushed to history.
 */
export interface HoverState {
  candidates: PickCandidate[];
  index: number;
  screen: [number, number]; // client (px) cursor position when last computed
  listVisible: boolean; // the disambiguation list only opens on Tab (hidden on move)
  chosen?: boolean; // the user picked `index` with Tab or the list: it survives cursor moves
}

/** The whole-unit entity kinds a marquee can multi-select (edges held separately). */
export type SelectedKind =
  | 'group' | 'wall' | 'extrusion' | 'terrain' | 'annotation' | 'filledRegion' | 'revolve' | 'importedModel'
  | 'opening' | 'stair' | 'structural' | 'room' | 'roof' | 'railing' | 'freeform' | 'plant' | 'plantingArea' | 'lamp';

/** A selection kind for bulk-edit filters: the object kinds plus loose edges. */
export type SelectableKind = 'edge' | SelectedKind;

/** One member of a multi-object (marquee) selection. */
export interface SelectedRef {
  kind: SelectedKind;
  id: Id;
}

/** True when `(kind, id)` is part of the current multi-object selection. */
export const isMultiSelected = (refs: SelectedRef[], kind: SelectedKind, id: Id): boolean =>
  refs.some((r) => r.kind === kind && r.id === id);

/** What a contextual palette is acting on. */
export type PaletteTarget =
  | { kind: 'edge'; id: Id }
  | { kind: 'openPath'; id: Id } // a standalone polyline selected as a whole (id = openPath profile id)
  | { kind: 'link'; id: Id }
  | { kind: 'vertex'; point: [number, number] }
  | { kind: 'group'; id: Id }
  | { kind: 'face'; id: Id } // a solid selected by its polygon face (id = extrusion id)
  | { kind: 'wall'; id: Id } // a wall selected as a unit
  | { kind: 'wallSegment'; wallId: Id; segIndex: number } // a wall baseline run
  // A wall baseline vertex; `wallIds` are the walls whose ends a Move of it
  // carries (captured from the selection when the node was picked).
  | { kind: 'wallVertex'; wallId: Id; index: number; wallIds?: Id[] }
  | { kind: 'terrain'; id: Id } // a site mesh selected as a unit
  | { kind: 'boundaryPoint'; terrainId: Id; index: number } // a terrain boundary vertex
  | { kind: 'boundaryEdge'; terrainId: Id; index: number; hole?: number } // a boundary outline / hole-rim segment
  | { kind: 'contour'; terrainId: Id; id: Id } // a contour on a terrain
  | { kind: 'contourVertex'; terrainId: Id; contourId: Id; index: number } // a vertex of a contour
  | { kind: 'spot'; terrainId: Id; id: Id } // a spot height on a terrain
  | { kind: 'region'; terrainId: Id; id: Id } // a material region on a terrain
  | { kind: 'filledRegion'; id: Id } // a 2D filled region selected as a unit
  | { kind: 'datum'; id: Id } // an object-editor reference plane (datum) — offset + Link to member (v57)
  | { kind: 'drawing'; sheetId: Id; id: Id } // a drawing (viewport) on an open layout sheet
  | { kind: 'drawingEdge'; sheetId: Id; id: Id; index: number } // one edge of a drawing's boundary polygon
  | { kind: 'drawingVertex'; sheetId: Id; id: Id; index: number } // one corner of a drawing's boundary polygon
  | { kind: 'sectionLine'; id: Id } // a section-line marker — Move / flip / open / delete (v64)
  | { kind: 'opening'; id: Id } // a wall opening (door/window) — width / kind / flips / delete (v66)
  | { kind: 'stair'; id: Id } // a placed stair: Move / Rotate / Delete (values in Properties)
  | { kind: 'structural'; id: Id } // a beam or column (v82): Move / Delete (values in Properties)
  | { kind: 'beamEnd'; id: Id; end: 'start' | 'end' } // an end of a beam's reference line: Move
  | { kind: 'room'; id: Id } // a room (v85): Move / Detach / Delete (values in Properties)
  | { kind: 'roof'; id: Id } // a roof (v83): Move / Gable ends / Delete (values in Properties)
  | { kind: 'sweep'; id: Id } // a swept solid: Move / Edit profile / Edit path / Delete
  | { kind: 'loft'; id: Id } // a lofted solid: Move / Edit sections / Delete
  | { kind: 'railing'; id: Id } // a railing (v95): height, type, spacing, Move / Delete
  | { kind: 'freeform'; id: Id } // a free form (v119): Edit / Move / Rotate / Mirror / Delete
  | { kind: 'freeformFace'; id: Id; face: number } // a face of the free form in edit (v119): Push/pull
  | { kind: 'freeformEdge'; id: Id; a: number; b: number } // an edge of the free form in edit: Move
  | { kind: 'plant'; id: Id } | { kind: 'lamp'; id: Id } // a plant (v124), a lamp (v126): Move / Rotate / Mirror / Delete (values in Properties)
  | { kind: 'plantingArea'; id: Id; ring?: number; edge?: number; vertex?: number } // a planting area (v124), picked whole or by a part of its outline
  // An underlay (PDF page, image, DXF); `ring` with `edge` / `vertex` names the boundary part it was picked by.
  | { kind: 'reference'; id: Id; ring?: number; edge?: number; vertex?: number }
  // A plan region (v73). `edge` / `vertex` name the outline edge / corner it was
  // picked by, for Push/pull, Add node, Move and Delete node.
  | { kind: 'planRegion'; id: Id; edge?: number; vertex?: number }
  | { kind: 'selection' }; // a whole (single or multi-kind) selection — Move / Rotate

/** Open contextual palette: a target + screen position (client coords). */
export interface PaletteState {
  target: PaletteTarget;
  x: number;
  y: number;
}

/** What a move command is acting on: a whole edge, a shared vertex, a group, or a contour vertex. */
export type MoveTarget =
  | { kind: 'edge'; edgeId: Id }
  | { kind: 'vertex'; point: [number, number] }
  | { kind: 'group'; groupId: Id }
  | { kind: 'contourVertex'; terrainId: Id; contourId: Id; index: number }
  | { kind: 'boundaryVertex'; terrainId: Id; index: number }
  // A corner of a plan region's outline, or of ring `ring` of a planting area's.
  | { kind: 'planRegionVertex'; id: Id; index: number } | { kind: 'plantingAreaVertex'; id: Id; ring?: number; index: number }
  // A wall node; `wallIds` limits the coincident wall ends that follow it.
  | { kind: 'wallVertex'; wallId: Id; index: number; wallIds?: Id[] }
  // A section-line marker, slid rigidly (both endpoints) — the section re-cuts.
  | { kind: 'sectionLine'; id: Id }
  // A stair, moved from a picked base point.
  | { kind: 'stair'; id: Id }
  // A beam or column, moved from a picked base point (v82).
  | { kind: 'structural'; id: Id }
  | { kind: 'beamEnd'; id: Id; end: 'start' | 'end' }
  // A room, moved from a picked base point (v85): seed, outline and holes.
  | { kind: 'room'; id: Id }
  // A roof, moved from a picked base point (its footprint moves).
  | { kind: 'roof'; id: Id }
  // A free railing, moved from a picked base point (its path moves; v95).
  | { kind: 'railing'; id: Id }
  // A door / window, moved from a picked base point: along its wall or onto another.
  | { kind: 'opening'; id: Id }
  // A stair's anchor point, re-placed on the stair (the stair stays where it is).
  | { kind: 'stairAnchor'; id: Id }
  // An underlay (PDF page, image, DXF) in a 2D drawing, moved from a picked base point.
  | { kind: 'reference'; id: Id }
  // A corner of an underlay's boundary (`ring` 0 = outer, then the holes), or one of its edges.
  | { kind: 'referenceVertex'; id: Id; ring: number; index: number }
  | { kind: 'referenceEdge'; id: Id; ring: number; edge: number }
  // An edge of the free form in edit (vertex indices a < b), moved in the 3D view (slices/freeformEdge.ts).
  | { kind: 'freeformEdge'; id: Id; a: number; b: number }
  // A whole (single or multi-kind) selection, moved as one rigid body. `refs` is
  // captured at start so the command survives the selection being cleared.
  | { kind: 'selection'; refs: SelectionRefs };

/**
 * In-progress CAD-style move command. Activated from an edge or vertex palette.
 * Flow: pick a base point (canvas click), then the X/Y distance from that base
 * is driven by the cursor (or typed). `keyboard` freezes cursor tracking once
 * the user starts entering values. On commit the delta is applied to the target
 * via shared-vertex topology, so connected geometry reshapes.
 */
export interface MoveState {
  target: MoveTarget;
  base: [number, number] | null; // null while awaiting the base point
  dx: number;
  dy: number;
  // A `freeformEdge` move runs in 3D: its base point (`base` holds its X / Y), the move's Z part, and what the cursor locked onto.
  base3?: [number, number, number] | null;
  dz?: number;
  snap3?: FreeformEdgeMoveSnap | null;
  dir3?: [number, number, number]; // the direction a typed distance runs along
  keyboard: boolean;
  typedX?: boolean; // which plan fields were typed: an axis lock keeps the one on its axis
  typedY?: boolean;
  // The live snap lock (for the shared marker), or null. Set by `moveCursor`;
  // cleared on typed/keyboard input.
  snap?: AlignSnap | null;
  // Persistent axis lock from the arrow keys: motion is constrained to this axis
  // until toggled off / switched. `undefined`/`null` = free (cursor drives both).
  // Up/Down lock `y`, Left/Right lock `x` (a tap of the locked axis unlocks).
  axisLock?: 'x' | 'y' | null;
  // Copy variant ("+ Copy"): commit clones the selection and moves the clone,
  // leaving the original in place. Only meaningful for a `selection` target.
  copy?: boolean;
  // Multi variant ("+ Multi"): each commit stamps another clone at the live delta
  // from the fixed base (the copy lands where the cursor is) and stays armed until
  // Esc. Not cumulative — the base never moves, so repeated placements are each
  // measured from it. `multiCount` drives the HUD's "N copies" readout. `multi`
  // implies `copy`.
  multi?: boolean;
  multiCount?: number;
  // Wall node or beam end move only: Alt is held, so the commit moves this end on
  // its own (what is joined to it stays). Tracked live for the ghost preview.
  detach?: boolean;
}

/**
 * In-progress **rotate selection** command (3-click, modelled on the rotate-
 * reference tool): click a `base` pivot, a `start` point (the reference line out of
 * the pivot), then a third point — the angle swept from the start line is applied
 * to the whole selection about the pivot. `refs` is captured at start so the
 * command survives the selection being cleared. All points are in the active
 * editing-context frame. The user may instead type an exact `angle` (degrees),
 * which sets `keyboard` and freezes cursor tracking — mirroring the Move HUD.
 */
export interface RotateState {
  refs: SelectionRefs;
  stage: 'base' | 'start' | 'rotate';
  base: [number, number] | null; // pivot
  start: [number, number] | null; // start-line endpoint
  cursor: [number, number] | null; // live cursor
  keyboard: boolean; // typed-angle mode (freezes cursor tracking)
  angle: number; // typed angle (degrees, CCW) when keyboard
  // Copy variant ("+ Copy"): commit clones the selection and rotates the clone,
  // leaving the original in place.
  copy?: boolean;
  // Multi variant ("+ Multi"): each apply stamps another clone about the same pivot
  // at the live swept angle (from the fixed start line) and stays armed until Esc.
  // Not cumulative — the pivot + start line never move, so each placement is
  // measured from them. `multiCount` drives the HUD's "N copies" readout. `multi`
  // implies `copy`.
  multi?: boolean;
  multiCount?: number;
}

/**
 * In-progress **mirror selection** command (2-click): click two points to define
 * the mirror axis (`start` → second point), then the selection is reflected across
 * that line. Points are in the active editing-context frame and snap onto nearby
 * geometry; holding Shift locks the axis to horizontal/vertical from `start`. The
 * `copy` variant reflects a clone, leaving the original. Group instances are left
 * in place (a group's transform carries no reflection — a later milestone).
 */
export interface MirrorState {
  refs: SelectionRefs;
  stage: 'start' | 'end';
  start: [number, number] | null; // first axis point
  cursor: [number, number] | null; // live second axis point
  copy: boolean;
}

/**
 * In-progress **tilt** command (v59 — the Object Editor's Front/Side elevation
 * rotate gesture). A 2-click flow, simpler than the plan Rotate's 3-click: the elevation
 * gives the axis an unambiguous reference ("straight up" from the pivot), so
 * there's no separate start-line click.
 *   1. `pivot` — click sets the hinge point (elevation coords `[h, z]`) and,
 *      via `plane`, the hinge's world axis (Front → world Y, Side → world X).
 *   2. `angle` — drag away from the pivot; the signed angle from "straight
 *      up" to the cursor IS the lean (see `ObjectTiltOverlay`'s `liveAngleRad`
 *      for the exact atan2 — the sign convention is baked into
 *      `ELEVATION_AXIS_DIR` below so it always matches what gets committed).
 * The user may instead type an exact `angleDeg`, which sets `keyboard` and
 * freezes cursor tracking (mirrors the Rotate/Move HUDs).
 */
export interface ObjectTiltState {
  extrusionId: Id;
  plane: 'front' | 'side' | 'left';
  stage: 'pivot' | 'angle';
  pivot: [number, number] | null; // elevation coords [h, z]
  cursor: [number, number] | null; // live elevation coords [h, z]
  keyboard: boolean; // typed-angle mode (freezes cursor tracking)
  angleDeg: number; // typed angle (degrees) when keyboard
}

/**
 * Post-copy **array** transient (SketchUp `*n` / `/n`). Armed the instant a single
 * "+ Copy" (Move or Rotate) commits: it remembers the original selection (`refs`, to
 * re-clone), the single copy just placed (`copyIds`), and the exact `op` that made it.
 * While armed the user can type `*n` (external array — spaced by `op`) or `/n`
 * (internal array — subdividing `op`) in a top-screen pill to turn the one copy into
 * `n`. `input` is null in the **hint phase** (pill shows the affordance, auto-fades)
 * and holds the typed count once the user presses `*` / `/`. Cleared on apply, Esc,
 * the next canvas interaction, another command, or a short idle timeout.
 */
export interface CopyArrayState {
  kind: 'move' | 'rotate';
  refs: SelectionRefs;
  copyIds: PastedRefs;
  op: TransformOp;
  input: { mode: '*' | '/'; value: string } | null;
  // True once an array has been committed and is still adjustable: retyping a count
  // (or switching `*`/`/`) first `undo()`s this array, then applies the new one — so
  // `/5` immediately followed by `/4` replaces (undoes the 5, does the 4) rather than
  // stacking. Stays live until the window disarms; then the array is just geometry.
  committed?: boolean;
}

/**
 * Active "move dimension" command: interactively repositions a link's dimension
 * marker along the edges (its display-only lateral `dimOffset`). The cursor
 * drives `offset` (its lateral projection) until the user types a value, which
 * sets `keyboard` and freezes cursor tracking; commit writes `dimOffset`.
 */
export interface MoveDimState {
  linkId: Id;
  offset: number;
  keyboard: boolean;
}

/**
 * Follow-up to a push-pull where a jog connector's two neighbouring faces
 * shared no common offset link, so the dependent connector was left flat
 * (collinear). The user steps through each such `JogConnector`, optionally
 * assigning an existing parameter to give the return wall a real thickness.
 */
export interface JogState {
  items: JogConnector[];
  index: number;
}

/**
 * Follow-up to a split: the original edge's links must each be reassigned to one
 * of the two halves. `tasks` lists every (link, role) that pointed at the split
 * edge; the user steps through them, clicking a half to reassign. `halfIds` are
 * the two candidate edges (first = original id, second = new edge).
 */
export interface ReassignState {
  halfIds: [Id, Id];
  tasks: ReassignTask[];
  index: number;
}

/**
 * How a draw command places its profile (DrawState: `cursor` is the rubber-band end):
 * - `polygon` — click each vertex (min 3), close on the first vertex / Finish.
 * - `rectangle` — two opposite corners (axis-aligned).
 * - `rotatedRectangle` — a base edge (two clicks) then a perpendicular height.
 */
export type DrawShape = 'polygon' | 'rectangle' | 'rotatedRectangle';

export interface DrawState {
  mode: 'region' | 'hole' | 'terrain' | 'polyline' | 'wall' | 'filledRegion' | 'regionAdd' | 'regionSubtract' | 'planRegion' | 'room' | 'railing' | 'textBox' | 'plantingArea';
  textBoxTarget?: Id; // textBox mode: the note that gets the box (absent = a new note)
  textSpace?: 'model' | 'paper'; // textBox mode: the size the note before it was set to, for the next one
  shape: DrawShape;
  /** Polyline mode only: finalize the open path as a construction / reference line
   *  (dashed datum linework) rather than ordinary linework (v56). */
  construction?: boolean;
  /** Wall mode only (v104): the walls drawn are fences or retaining walls. */
  siteKind?: SiteWallKind;
  targetExtrusionId?: Id;
  /**
   * Target region for a `regionAdd` / `regionSubtract` boolean edit (the drawn
   * polygon is unioned into / subtracted from it on finish). A {@link RegionTarget}
   * discriminated union over the boolean-editable kinds (solid / filled region /
   * terrain / terrain material region).
   */
  regionTarget?: RegionTarget;
  points: [number, number][];
  cursor: [number, number] | null;
  /**
   * When on, each newly placed segment (point-by-point `polygon` shape) is drawn
   * as a circular arc tangent to the previous segment ("flowing" arc drawing).
   * The first segment has no predecessor, so it stays straight.
   */
  arcMode?: boolean;
  /**
   * Signed sweep (radians) of each placed segment: `sweeps[i]` curves the run
   * from `points[i]` to `points[i+1]`. Absent/0 = straight. Parallel to the
   * segments, so it has one fewer entry than `points`.
   */
  sweeps?: number[];
  /** Live X/Y distance from the last placed point. */
  dx: number;
  dy: number;
  /**
   * Per-axis input locks. The mouse always drives unlocked axes; typing a value
   * into a field locks that axis to the typed value while leaving the other axis
   * still following the cursor. Locks reset when a point is placed.
   */
  lockX: boolean;
  lockY: boolean;
  /**
   * Camera zoom (world to screen px) of the canvas that last drove the cursor.
   * Lets keyboard handlers outside the canvas (Enter in the HUD) apply the same
   * screen-pixel tolerance as a click. Absent until the mouse has moved.
   */
  cursorZoom?: number;
}

/**
 * In-progress measure command. A purely transient tape measure: the user clicks
 * a path of points and the overlay reports the running distance (and, once the
 * path closes a loop, its enclosed area) live. It never touches the model or
 * history (no geometry is created), so it has no keyboard/axis-lock machinery —
 * just placed points and a live cursor.
 */
export interface MeasureState {
  points: [number, number][];
  cursor: [number, number] | null;
  /** Explicit axis lock (arrow keys): constrain the next point to X or Y from the last. */
  axisLock?: 'x' | 'y' | null;
  /** Transient ortho (Shift held): lock to the dominant axis from the last point. */
  ortho?: boolean;
}

/**
 * In-progress reference-crop command. The user draws a mask polygon over a DXF
 * underlay: the `outer` ring first, then any number of `hole` rings. Points are
 * collected in **world** coordinates (so they snap to the placed drawing) and
 * converted to the reference's local frame when a ring is finished and committed
 * to `reference.clip`. `stage` tracks which ring is being drawn.
 */
export interface CropState {
  referenceId: Id;
  stage: 'outer' | 'hole';
  points: [number, number][]; // world coords
  cursor: [number, number] | null; // world coords
}

/**
 * In-progress set-origin command. The user picks a single point (with snapping)
 * on a placed reference; committing translates the reference so that point lands
 * on the project origin (0,0). No ring/keyboard machinery — just a live cursor.
 */
export interface SetOriginState {
  referenceId: Id;
  cursor: [number, number] | null; // world coords
}

/**
 * In-progress rotate-reference command (3-click). The user clicks a `base` pivot,
 * then a `start` point defining the reference line, then a third point — the angle
 * swept between the start line and that point is applied to the reference about the
 * pivot. All points are world coords; the rotation is previewed purely at render
 * time (References2D feeds the underlay group an effective placement), so the
 * committed model is untouched until the final click. `stage` tracks the click.
 */
export interface RotateRefState {
  referenceId: Id;
  stage: 'base' | 'start' | 'rotate';
  base: [number, number] | null; // pivot (world)
  start: [number, number] | null; // start-line endpoint (world)
  cursor: [number, number] | null; // live cursor (world)
}

/**
 * In-progress "draw contour" command. The user draws an iso-elevation polyline
 * on a target terrain: each click places a plan point (world coords); the whole
 * contour shares one `elevation` (Z) typed in the HUD. Committing writes a
 * `TerrainContour` (each vertex lifted to `elevation`) and re-arms a fresh
 * contour at the same elevation, so successive contours are quick to draw.
 */
export interface ContourState {
  terrainId: Id;
  elevation: number; // shared Z for every vertex (mm)
  points: [number, number][]; // plan points placed so far (world)
  cursor: [number, number] | null; // live cursor (world)
  closed: boolean; // ring back to the first vertex?
}

/**
 * In-progress "add spot heights" command. Each click commits one `TerrainPoint`
 * at the current `elevation` on the target terrain; the command stays armed for
 * rapid placement until Escape. No path/keyboard machinery — just a live cursor
 * and the typed elevation.
 */
export interface SpotState {
  terrainId: Id;
  elevation: number; // Z for the next placed point (mm)
  cursor: [number, number] | null; // live cursor (world)
}

/**
 * In-progress "draw material region" command. The user places a closed plan
 * polygon on the open terrain; committing writes a `TerrainRegion` carrying the
 * chosen `materialId`, which splits the surface (soil/grass/paving). The outline
 * has no authored Z — it drapes onto the derived surface — so this mirrors
 * `ContourState` minus the elevation field, plus the material to assign.
 */
export interface RegionState {
  terrainId: Id;
  materialId: Id; // material assigned to the region on commit
  points: [number, number][]; // plan points placed so far (world)
  cursor: [number, number] | null; // live cursor (world)
}

/**
 * In-progress two-click dimension placement (P5). The first click binds the
 * first associative anchor (`aRef`, an edge endpoint); the second creates the
 * dimension. `cursor` is the live endpoint for the rubber-band preview.
 */
export interface AnnoDimState {
  aRef: AnchorRef | null;
  cursor: [number, number] | null;
  /** The section or elevation view the first point was picked in (v86); absent = the plan. */
  hostViewId?: Id;
}

/**
 * The armed **Door / Window tool**: each click on a wall inserts an opening of
 * `kind` and `width` where `openingPlacementAt` puts it; `cursor` drives the
 * preview. Stays armed until Escape or another command.
 */
/**
 * What each creating tool makes next (edited in Properties while the tool is
 * armed, saved with the project). `null` heights follow the wall / storey. The Stair tool
 * holds a whole SEED (builder id + that builder's params, v78), the same shape a
 * placed stair stores, so the stair it places is editable from the same settings.
 */
export interface ToolDefaults {
  /**
   * The layer new layer-bearing elements go on (null = no layer), and the plan
   * display a new revolve, sweep, loft, imported model or placed object starts
   * with (v108; 'follow' = follow the plan).
   */
  common: { layerId: Id | null; planDisplay: PlanDisplay | 'follow' };
  /** The Free form tool (v119): the shape of the next face. */
  freeform: { shape: 'rectangle' | 'polygon' };
  plant: PlantToolDefaults; plantingArea: PlantingAreaToolDefaults; lamp: LampToolDefaults; // the Plant and Planting Area tools (v124), the Lamp tool (v126)
  /** Pen and line type of a new polyline / reference line (null = default). */
  polyline: { penId: Id | null; lineTypeId: Id | null };
  /** Fill of a new filled region (null = the default fill). */
  fill: { fillId: Id | null };
  /** Styles of a new dimension (null = default / from the dimension style). */
  dimension: { styleId: Id | null; textStyleId: Id | null };
  /** Height of a new note (null = from its text style) and its text style (null = the default style). */
  text: { height: number | null; styleId: Id | null };
  /** `wallTypeId`: the wall type of a new wall (v96; null = a plain wall of `thickness`). */
  wall: { thickness: number; justification: WallJustification; height: number | null; baseOffset: number; wallTypeId: Id | null };
  slab: { height: number; baseOffset: number; slabTypeId?: Id | null; edgeOffset?: number };
  /** `standalone` (v118): Host None, the next one stands free on the active storey, `thickness` deep. */
  door: { width: number; headHeight: number | null; standalone: boolean; thickness: number };
  window: { width: number; sillHeight: number; headHeight: number | null; standalone: boolean; thickness: number };
  stair: StairSeed;
  /**
   * The stair style of a new stair (null = the default style). Its own slot:
   * `stair` is a seed behind its builder's gate, and a style is no part of a seed.
   */
  stairDisplay: { styleId: Id | null };
  /**
   * Where a new stair starts and ends (v80, the `Stair` height fields): foot
   * above the active storey, top linked (to `topLevelId`, null = the next
   * storey above) with an offset, or not linked at `height`.
   */
  stairHeight: { baseOffset: number; topLinked: boolean; topLevelId: Id | null; topOffset: number; height: number };
  /**
   * The object type (v81) the Door and Window tools give a new opening: the id
   * of an object Space hosted as that kind (null = an untyped opening).
   */
  openingType: { door: Id | null; window: Id | null };
  /**
   * A new beam (v82): its profile (null = the default profile), material (null =
   * default), reference point (cardinal 1-10), roll (radians), mirrored, and the
   * height of its reference line above the active storey at both ends.
   */
  beam: {
    sectionProfileId: Id | null;
    materialId: Id | null;
    anchor: number;
    roll: number;
    mirrored: boolean;
    startZ: number;
    endZ: number;
  };
  /** A new column (v82): profile, material, reference point, plan rotation (radians), mirrored, and the stair height fields. */
  column: {
    sectionProfileId: Id | null;
    materialId: Id | null;
    anchor: number;
    rotation: number;
    mirrored: boolean;
    baseOffset: number;
    topLinked: boolean;
    topLevelId: Id | null;
    topOffset: number;
    height: number;
  };
  /**
   * A new roof (v83): pitch (radians), plate height above the storey (null =
   * the top of the walls under it, else the storey height), eave and verge
   * overhangs, thickness and material (null = default).
   */
  roof: {
    pitch: number;
    plateHeight: number | null;
    overhang: number;
    vergeOverhang: number;
    thickness: number;
    materialId: Id | null;
  };
}

/**
 * Beam / Column tool (v82). Beam: the first click sets `start`, the second
 * places the beam. Column: every click places a column; the tool stays armed.
 */
/**
 * Roof tool (v83, stage 3). `outline`: the first click sets a corner; a second
 * click off the axes places the rectangle on that diagonal, one near an axis
 * starts an axis-locked outline that closes on its first point or on a
 * double-click. `walls`: a click inside a closed loop of walls places a roof
 * on the loop's outer face. `note` is the last refusal, shown in the status bar.
 */
export interface RoofToolState {
  mode: 'outline' | 'walls';
  points: [number, number][];
  cursor: [number, number] | null;
  note?: string;
}

/** Site tool (v104): the mark it places, a two-click mark's start, and the values new marks take. */
export interface SiteToolState {
  mark: SiteMarkKind;
  start: [number, number] | null;
  cursor: [number, number] | null;
  pitSize: number;
  downpipeSize: number;
  pipeSize: number;
  /** Pipe fall (percent). */
  grade: number;
  /** Grid labels: letters (A, B, C...) or numbers (1, 2, 3...). */
  gridFamily: 'letter' | 'number';
}

/** The fields of a site mark Properties edits; null clears one. */
export type SiteMarkPatch = {
  label?: string | null;
  size?: number | null;
  grade?: number | null;
  levels?: [number | null, number | null] | null;
  layerId?: Id | null;
};

/**
 * A level tool in hand (v94): level marker, spot level, angular or level
 * dimension. `clicks` are the points picked so far, in the frame of
 * `hostViewId` (a section or elevation view) or the plan.
 */
export interface LevelToolState {
  kind: LevelToolKind;
  clicks: [number, number][];
  cursor: [number, number] | null;
  hostViewId?: Id;
}

export interface StructuralToolState {
  kind: 'beam' | 'column';
  start: [number, number] | null;
  cursor: [number, number] | null;
}

/** Room tool (v85): every click inside walls places a room; `cursor` drives the preview. */
export interface RoomToolState {
  cursor: [number, number] | null;
}

/** Stair tool: the first click sets `base` (the foot of the flight), the second its direction. */
export interface StairToolState {
  base: [number, number] | null;
  cursor: [number, number] | null;
}

export interface OpeningToolState {
  kind: 'door' | 'window';
  width: number;
  cursor: [number, number] | null;
  /** A door placed by the first click, waiting for the second to set its hinge and swing. */
  pending?: OpeningSpec | null;
  /** Host None (v118): the centre the first click fixed, waiting for the second to set the direction. */
  pendingFree?: { at: [number, number] } | null;
}

/**
 * In-progress two-click **section-line placement** (v64). The first click
 * anchors the line's start (`a`); the second commits the marker + its section
 * view. `cursor` drives the rubber-band preview.
 */
export interface SectionToolState {
  a: [number, number] | null;
  cursor: [number, number] | null;
  /** v84: the two clicks place an interior elevation (a point in the room, then the direction it looks). */
  mode?: 'interior';
}

/**
 * In-progress **text placement** (text tool). The user types the note + picks a
 * text style in the HUD, then clicks the plan to place it; `cursor` drives the
 * ghost preview. Re-arms (text cleared) after each placement for multi-drop.
 *
 * The same HUD doubles as the **edit** UI: when `editingId` is set the tool is
 * editing that existing note in place — Done/Enter writes back to it (no plan
 * click), so editing gets the style / space / autotext controls placing has.
 */
export interface TextToolState {
  text: string;
  styleId: Id;
  space: 'model' | 'paper'; // model = constant size; paper = sized by the plan's drawing scale (neither zooms)
  cursor: [number, number] | null;
  editingId?: Id; // editing an existing note in place, not placing a new one
  runs?: import('@core/index').TextRun[]; // styled words (c99c9f83); absent = one style; runsText(runs) === text
  boundary?: import('@core/geometry/vec2').Vec2[]; // a text box being placed (v112), as chords: the note goes at its centre
  box?: import('@core/index').TextBoxShape; // ...and as drawn (arcs kept): the outline the note gets
}

/** `DEFAULT_SNAP_TOLERANCE` lives in the uiToggles slice. */
export { DEFAULT_SNAP_TOLERANCE } from '@state/slices/uiToggles';

// One-model lens selectors (S3 / A1): documentation surfaces read the model
// through `hostModel`, never `s.model`, so they keep showing the model's views
// and sheets while a 2D drawing or definition is open.
export {
  hostSpaceId,
  hostModel,
  isHostActive,
  currentItem,
  itemBackTarget,
  projectItems,
  type WorkingCopy,
  type ItemRef,
} from '@state/slices/spaces';

// Work-area split (Window ▸ Viewport): the layout type + its pure derivations
// live in a side-effect-free module so they're testable without the store
// singleton; re-export them so consumers can keep importing from `@state/store`.
export {
  type ViewportLayout,
  type SplitFraction,
  canShow3D,
  effectiveViewportLayout,
  clampSplitFraction,
} from '@state/viewportLayout';
import { type ViewportLayout, type SplitFraction } from '@state/viewportLayout';

/**
 * The floating windows toggled open/closed from the menus — the reusable-
 * definition editors under **Resources**, plus **Window ▸ Dev Notes**. Their
 * on-screen rect persists (per window, in FloatingPalette); the open/closed
 * flags here are transient (you open one when you need it), unlike the docked
 * properties panel.
 */
export type ResourceWindow =
  | 'pens'
  | 'lines'
  | 'materials'
  | 'fills'
  | 'hatchPatterns'
  | 'parameters'
  | 'links'
  | 'layers'
  | 'textStyles'
  | 'dimStyles'
  | 'stairStyles'
  | 'sectionProfiles'
  | 'wallTypes'
  | 'slabTypes'
  | 'shadowStudy'
  | 'renovation'
  | 'devNotes'
  // The reviewer's Corrections panel (G37).
  | 'corrections'
  | 'styles3d'
  // The sheet settings window (moved from the old Navigator cogs, S4). View
  // settings moved to the tiles' View settings card (S7).
  | 'sheetSettings'
  // File > Model Library: free models from the Worker's /api/library.
  | 'modelLibrary';

export interface AppState extends DocSlice, IssuesSlice, ReviewSlice, AnnoKitSlice, MaterialTextureSlice, FreeOpeningActions, FreeformSlice, PlantingSlice, LampSlice, SplitSlice, PushPullRefActions, ImportedClothActions {
  // `model` + `history` are always the *active* Space's live working state.
  // Inactive Spaces' models/histories are parked in `inactiveSpaceData` and
  // swapped in on `switchSpace`.
  model: SceneModel;
  history: History;
  /**
   * Counts the times a model was swapped in from outside the edit history (a
   * file load, a Space switch, a reset): bumped by `clearedTransient()`. A
   * commit, undo, redo or gesture tick leaves it alone. The 3D view's cold-load
   * gate (BodyWarmup) reads it to tell a load from an edit.
   */
  modelEpoch: number;

  // --- spaces (independent canvases; each owns its own model + history) ---
  spaces: Record<Id, Space>;
  spaceOrder: Id[]; // display order (tabs / list)
  activeSpaceId: Id;
  inactiveSpaceData: Record<Id, { model: SceneModel; history: History }>;
  addSpace: (name: string, kind: SpaceKind) => Id; // creates + switches to a new empty Space
  switchSpace: (spaceId: Id) => void;
  renameSpace: (spaceId: Id, name: string) => void;
  setSpaceKind: (spaceId: Id, kind: SpaceKind) => void;
  deleteSpace: (spaceId: Id) => void; // no-op on the last remaining Space
  /**
   * Copy a definition (an object or revolve editor) under "<name> copy": its
   * record and its whole model, parked next to it. One undo step on the active
   * Space; opens nothing. Returns the new id, or null for anything else.
   */
  duplicateSpace: (spaceId: Id) => Id | null;

  // --- one-model lens (S3): the host Space is the model, every other Space a project item ---
  /** Each parked Space's working copy (open view/sheet, storey, layers, cameras, layout). Transient. */
  workingCopies: Record<Id, WorkingCopy>;
  /**
   * The opened-from trail (M7 A): the Spaces left on the way to the open item,
   * oldest first. The back crumb and Esc return to its last entry. Transient.
   */
  itemTrail: Id[];
  /** Open a project item (its Space id) in the work area; false when it does not exist or the kind differs. */
  openItem: (ref: ItemRef) => boolean;
  /** Leave the open item for the item it was opened from (`itemBackTarget`), its working copy restored. No-op on the model. */
  closeItem: () => void;
  /** Make the model active (closes any open item); documentation actions call this first. */
  ensureHostActive: () => void;
  /** Create and open a new 2D drawing or sheet template; returns its id. */
  addItem: (kind: 'drawing-2d' | 'sheet-template') => Id;
  /** Open a view: in place when the open item holds it, else on the model (3D views go to the 3D pane). */
  openView: (viewId: Id | null) => void;
  /** Open a sheet, returning to the model first when an item is open. */
  openSheet: (sheetId: Id | null) => void;

  // --- master layouts (a 2D Space that IS a paper page at 1:1; sheets render through it) ---
  addMasterSpace: (size?: PaperSize) => Id; // creates + switches to a new master-layout Space
  setMasterSize: (spaceId: Id, size: PaperSize) => void;
  setMasterMargins: (spaceId: Id, margins: NonNullable<NonNullable<Space['master']>['margins']>) => void; // clamped to the page
  /** The master Space's model (active or parked), or null if not a master. */
  masterModelById: (spaceId: Id) => SceneModel | null;
  /** Every master resolved for rendering/export: id → { size, model }. */
  mastersForRender: () => Record<Id, MasterRef>;
  /** Every 2D drawing resolved for placing on sheets and printing (A4): id -> model + underlays. */
  itemsForRender: () => ItemDrawings;

  // --- revolve spaces (a Space whose drawn regions revolve instead of extrude) ---
  addRevolveSpace: () => Id; // creates + switches; remembers the source Space as the place target
  setSpaceRevolveAngle: (spaceId: Id, deg: number) => void; // sweep angle (1..360°)
  setSpaceRevolveTarget: (spaceId: Id, targetSpaceId: Id) => void;
  /** Copy a revolve Space's regions into the target Space as one multi-section RevolveSolid.
   *  No arg (from inside the editor): resolves + switches to the target Space.
   *  With `fromSpaceId` (the Place tool): places that parked editor's solid into the ACTIVE Space.
   *  Returns the new instance id (null when nothing could be placed). */
  placeRevolve: (fromSpaceId?: Id) => Id | null;
  /** Rebuild the active model's placed revolves whose editor definition changed (v49; runs on space switch). */
  syncPlacedRevolves: () => void;

  // --- object spaces (a Space that composes primitives into one placeable object) ---
  addObjectSpace: () => Id; // creates + switches; remembers the source Space as the place target
  setSpaceObjectTarget: (spaceId: Id, targetSpaceId: Id) => void;
  /** Copy an object Space's members into the target Space as one component instance.
   *  No arg (from inside the editor): resolves + switches to the target Space.
   *  With `fromSpaceId` (the Place tool): places that parked editor's object into the ACTIVE Space.
   *  Returns the new group id (null when nothing could be placed). */
  placeObject: (fromSpaceId?: Id) => Id | null;
  /** Rebuild the active model's placed objects whose editor definition changed (v56; runs on space switch). */
  syncPlacedObjects: () => void;

  // --- opening object types (v81: a door or window is an object Space hosted as that kind) ---
  /** New object editor hosted as a door or window, with its Width / Height / WallThickness (+ OpenAngle) variables. Switches to it. */
  addOpeningObjectSpace: (kind: ObjectHostKind) => Id;
  /** Host an object Space as a door or window type (null: an ordinary object again). */
  setSpaceObjectHost: (spaceId: Id, host: ObjectHostKind | null) => void;
  /** Set a hosted type's schedule data (v103, frame and glazing) on its Space (no undo step, like a rename); host snapshots follow on the next Space activation. */
  setOpeningTypeSpec: (spaceId: Id, patch: OpeningSpecPatch) => void;
  /** Give an opening an object type (an object Space id; null = untyped). Snapshots the type into the model when absent or stale. */
  setOpeningType: (openingId: Id, spaceId: Id | null) => void;
  /** Set (null clears) an opening's own value of one of its type's variables. */
  setOpeningValue: (openingId: Id, varId: Id, value: number | null) => void;
  /** Rebuild the active model's opening type snapshots whose object Space changed (runs on space switch). */
  syncOpeningTypes: () => void;
  /**
   * The opening lines convention (v81): the project's (`viewId` absent; null
   * = the default) or one view's own (`viewId` given; null = the project's).
   */
  setOpeningLines: (mode: OpeningLinesMode | null, viewId?: Id) => void;
  /** Set a member's fixed placement offset on one axis (mm; rotation in deg) — v56 object editors. */
  setMemberOffset: (memberId: Id, axis: 'x' | 'y' | 'z' | 'rotation', value: number) => void;
  /**
   * Give a member an array of copies, or change it (v81): a patch of axis /
   * fixed count / fixed spacing; a new array starts as 2 copies 500 mm apart
   * along X. `null` removes the array and the variable bindings that drove it.
   */
  setMemberArray: (memberId: Id, patch: Partial<Pick<MemberArray, 'axis' | 'count' | 'spacing'>> | null) => void;
  /**
   * Add Frame (v81): in a hosted object editor, add jamb, head (and, with 4
   * sides, sill) boxes as ordinary extrusions whose links and offsets follow
   * Width, Height, WallThickness and a Frame variable (created at 50 mm when
   * missing). One undo step. Returns the new member ids, or null (not a hosted
   * editor, or a host variable is missing).
   */
  addFrameMembers: (opts?: { sides?: 3 | 4 }) => Id[] | null;
  /**
   * Add the three starter opening types (v81) as ordinary object Spaces (a
   * single hinged door, a fixed window, a casement window with glazing bars),
   * reusing any already present by name, then return to the model and make the
   * door and the fixed window the Door and Window tool types. Null on failure.
   */
  addStarterOpeningLibrary: () => StarterOpeningLibrary | null;
  /**
   * Insert a 6 x 4 m demo room with one door and three windows of the starter
   * types (adding the library first). One undo step for the room. Returns the
   * wall id, or null (already inserted, or the library failed).
   */
  insertOpeningDemo: () => Id | null;
  /**
   * Build one opening catalog definition (openingCatalog/kit.ts) as an
   * ordinary hosted object Space, or reuse the Space built from that catalog
   * id, then return to the Space in hand. Returns the Space id, or null on failure.
   */
  addOpeningTypeFromDefinition: (def: OpeningTypeDefinition) => Id | null;
  /** Add one registered catalog type by id (idempotent by catalog id). */
  addCatalogType: (id: string) => Id | null;
  /** Add every registered catalog type; returns the Space ids by catalog id. */
  addAllCatalogTypes: () => Record<string, Id>;
  /**
   * The Type select's catalog entry: add catalog type `catalogId` to the
   * project (or reuse its Space) and, with `openingId`, assign it to that
   * opening. A newly added type and the assignment are one undo step (the
   * Undo command removes the new Space too). `fileLater` leaves the history
   * alone: the caller files a new Space (fileItemCreation) under the model
   * step it commits next. Returns the Space id, or null.
   */
  adoptCatalogType: (catalogId: string, openingId?: Id, opts?: { fileLater?: boolean }) => Id | null;
  /**
   * The Door / Window tool's type (null = none). A type built from the catalog
   * also sets the tool to its nominal width, sill and head.
   */
  setToolOpeningType: (kind: OpeningKind, spaceId: Id | null) => void;
  /**
   * Rebuild the project type `spaceId` from the current catalog definition it
   * was built from (its Space keeps its id and name), refresh the snapshots
   * and carry each opening's overrides over by variable name. Returns false
   * (with a notice) when the Space is not a catalog type or the catalog no
   * longer has it.
   */
  updateCatalogType: (spaceId: Id) => boolean;
  /**
   * Insert the catalog demo: four straight walls (doors and windows at their
   * nominal size, then doors wider and lower, windows narrower and taller),
   * every opening typed with its catalog type. `only` limits it to those
   * catalog ids (unknown ids are named in a notice). One undo step for the
   * walls. Returns the first wall id, or null (already inserted, nothing to
   * build, or a type failed).
   */
  insertCatalogDemo: (only?: string[]) => Id | null;
  /**
   * Object catalog (v90): build one fixture, furniture or fitting definition
   * as an Object Editor type (or find the one built before) and return its
   * Space id; the Space in hand stays active. Null when the build failed.
   */
  addObjectTypeFromDefinition: (def: ObjectTypeDefinition) => Id | null;
  /** The same for the registered object catalog entry `id`. */
  addCatalogObjectType: (id: string) => Id | null;
  /**
   * Place object catalog entry `id` in the active Space (building its type
   * first when the project has none), at `at` (its origin, mm) turned by
   * `rotation` (radians) when given. A wall-mount type placed or later moved
   * onto a wall face hosts there. Returns the placed object's group id.
   */
  placeCatalogObject: (id: string, at?: [number, number], rotation?: number) => Id | null;
  /**
   * Insert the fixtures demo: a room of four walls with every object catalog
   * entry placed, wall-mount ones hosted on the walls. Returns the first
   * wall id, or null (already inserted or nothing to place).
   */
  insertFixturesDemo: () => Id | null;
  /** Add an axis-aligned reference plane (datum) at `offset` mm — v57 object editors. Returns its id. */
  addReferencePlane: (normal: 'x' | 'y' | 'z', offset: number, name?: string) => Id | null;
  /** Set a reference plane's fixed offset (mm) — no effect while a variable drives it. */
  setReferencePlaneOffset: (planeId: Id, offset: number) => void;
  /** Drive a reference plane's offset by a global parameter (null clears it) — v57. */
  assignPlaneParameter: (planeId: Id, parameterId: Id | null) => void;
  /** Rename a reference plane. */
  renameReferencePlane: (planeId: Id, name: string) => void;
  /** Delete a reference plane; any `planeOffset` binding driving it is dropped. */
  removeReferencePlane: (planeId: Id) => void;
  /** The object editor's 2D-pane sketch plane (v57): Top = plan XY, Front = XZ
   *  elevation, Side = YZ elevation. Transient view state (reset on space swap). */
  objectSketchPlane: 'top' | 'front' | 'side' | 'left';
  /** Switch the object editor's 2D-pane sketch plane. */
  setObjectSketchPlane: (plane: 'top' | 'front' | 'side' | 'left') => void;
  /** Which member is isolated for focused editing in an object editor (v60):
   *  its flat authored profile shown alone in 2D (no world-orientation overlay),
   *  everything else ghosted in 3D. Transient view state — reset on space swap,
   *  not undoable, same family as `objectSketchPlane`. */
  objectMemberFocus: { memberId: Id; kind: 'extrusion' | 'filledRegion' } | null;
  /** Enter focus on a member (no-op outside an object editor Space); also selects
   *  it and snaps the sketch plane to Top since a member's profile is authored
   *  in plan XY. */
  focusObjectMember: (memberId: Id, kind: 'extrusion' | 'filledRegion') => void;
  /** Leave focus mode, back to the normal object editor view. */
  exitObjectMemberFocus: () => void;
  /** Select a reference plane (datum) as a unit — clears other selection (v57). */
  selectPlane: (planeId: Id | null) => void;
  /** Link a member's face (top / bottom) to a datum (v57): a top face drives the
   *  member's height, a bottom face its Z base — both by the datum's offset
   *  variable (auto-created if Fixed), so the face sits on the datum and follows it. */
  linkMemberToDatum: (memberId: Id, face: 'top' | 'bottom', planeId: Id) => void;
  /** Arm the elevation "Link to member" gesture: the next member pick links to this datum. */
  beginDatumLink: (planeId: Id) => void;
  cancelDatumLink: () => void;
  /** The datum awaiting a member pick to link (elevation two-click gesture), or null. */
  datumLinkSource: Id | null;
  /**
   * The armed Datum tool (object editor): two clicks in one tile draw a line and
   * `datumFromLine` turns it into a datum. `a` is the first click, `plane` the
   * sketch plane of the tile it was in, `cursor` drives the rubber band.
   */
  datumTool: { a: [number, number] | null; cursor: [number, number] | null; plane: SketchPlane | null } | null;
  startDatumTool: () => void;
  setDatumToolCursor: (point: [number, number], plane: SketchPlane) => void;
  /** First click sets the line's start; the second adds the datum and returns its id. */
  datumToolClick: (point: [number, number], plane: SketchPlane) => Id | null;
  cancelDatumTool: () => void;

  // --- references (per-Space reference documents; metadata-only scaffold) ---
  addReference: (meta: Omit<Reference, 'id'>) => Id;
  renameReference: (referenceId: Id, name: string) => void;
  setReferencePlacement: (referenceId: Id, patch: Partial<ReferencePlacement>) => void;
  rotateReferenceAround: (referenceId: Id, pivot: [number, number], deltaDeg: number) => void;
  setReferenceClip: (referenceId: Id, clip: ReferenceClip) => void;
  clearReferenceClip: (referenceId: Id) => void;
  /** Underlay opacity (image references), clamped to 0.05..1. */
  setReferenceOpacity: (referenceId: Id, opacity: number) => void;
  deleteReference: (referenceId: Id) => void;
  /** Select an underlay as a unit (Properties shows its values, its palette its verbs); null clears. */
  selectReference: (id: Id | null) => void;

  // --- trace (a view setting since v72): the working canvas's trace ---
  // Set the drawing traced under the 2D canvas; not undoable, like the other
  // working-copy fields. Update view writes it into the linked view.
  setTraceRefSpace: (refSpaceId: Id | null) => void; // set/replace/clear the traced Space
  setTraceRefColor: (color: string) => void;
  setTraceRefEnabled: (enabled: boolean) => void;

  selectedEdgeIds: Id[];
  /**
   * The single unit selected now (G35 selection table, src/state/selectionTable.ts).
   * The `selected*Id` fields below are its compatibility mirrors, kept in step
   * by the store's set; new code reads this (or `selectedIdOf`) and writes it
   * through `select`.
   */
  selection: SelectionRecord | null;
  /** Select one unit (clearing every other selection), or clear the selection with `null`. */
  select: (kind: UnitKind, id: Id | null) => void;
  selectedLinkId: Id | null;
  selectedVertex: [number, number] | null; // a picked shared-vertex position
  selectedGroupId: Id | null; // a group selected as a single unit
  selectedExtrusionId: Id | null; // a solid selected by its polygon face
  selectedTerrainId: Id | null; // a terrain (site mesh) selected as a unit
  selectedWallId: Id | null; // a wall selected as a unit
  // The wall a wall-node pick selected by itself (the user had no wall on the
  // node selected). A later node pick ignores it, so a selection the pick made
  // never narrows which walls follow. Reset with every `selected*` field.
  wallNodePickId: Id | null;
  selectedRevolveId: Id | null; // a revolve (lathe) solid selected as a unit
  selectedImportedModelId: Id | null; // an imported 3D model selected as a unit (v61)
  selectedSweepId: Id | null; // a swept solid selected as a unit
  selectedLoftId: Id | null; // a lofted solid selected as a unit
  selectedSolidOpId: Id | null; // a solid operation (SEO) selected as a unit
  selectedAnnotationId: Id | null; // a text/annotation selected as a unit
  selectedFilledRegionId: Id | null; // a 2D filled region selected as a unit
  selectedPlaneId: Id | null; // an object-editor reference plane (datum) selected as a unit (v57)
  selectedSectionLineId: Id | null; // a section-line marker selected as a unit (v64)
  selectedPlanRegionId: Id | null; // a plan region (v73) selected as a unit: outline handles + Properties
  selectedOpeningId: Id | null; // a door / window selected as a unit: Properties shows its values
  selectedStairId: Id | null; // a stair selected as a unit: Properties shows its values
  selectedStructuralId: Id | null; // a beam or column (v82) selected as a unit: Properties shows its values
  selectedRoomId: Id | null; // a room (v85) selected as a unit: Properties shows its values
  selectedRoofId: Id | null; // a roof (v83) selected as a unit: Properties shows its values
  // Multi-object (marquee) selection: the whole-unit kinds a box can gather at
  // once (groups/walls/solids/terrains/text). Edges live in `selectedEdgeIds`;
  // this holds everything else, flat, so a renderer can highlight by membership
  // and the properties panel can group it by kind. Empty for a single-click
  // selection (which uses the single-id slots above for detailed editing).
  multiSelection: SelectedRef[];
  activeGroupId: Id | null; // the open group editing context (null = top level / model)
  activeTerrainId: Id | null; // the open terrain editing context (mutually exclusive with activeGroupId)
  linkSourceId: Id | null; // edge awaiting a link target (transient pick)
  linkMode: 'parallel' | 'rigid'; // how the pending link will relate the two edges
  /** Driven corner awaiting its reference edge (v50 vertex ← edge gesture). */
  vertexLinkSource: { edgeId: Id; field: 'start' | 'end' } | null;
  /**
   * Links the last solve could NOT satisfy (conflicting/over-determined
   * constraints) — set by `commit`, shown in the status bar + red markers.
   * Null = everything consistent.
   */
  linkWarnings: LinkViolation[] | null;
  /**
   * Glues the last commit left open (stage 12 behaviour fix 3, report only):
   * glue runs before the link solver, so a link-driven move can leave its
   * glue partner behind. Shown beside the link warnings. Null = every glue holds.
   */
  glueWarnings: GlueViolation[] | null;
  /**
   * Shared object definitions whose instances drive their members with
   * different values (stage 13, decision 2): the members can only follow one
   * of them. Editing such an instance gives it its own definition.
   */
  sharedDefWarnings: SharedDefConflict[] | null;
  palette: PaletteState | null; // contextual action popup
  snapTolerance: number; // screen px; move-snap radius to other vertices/edges (0 = off)
  setSnapTolerance: (px: number) => void;
  showLinkLabels: boolean; // global toggle for the plan's link distance labels
  toggleLinkLabels: () => void;
  viewportLayout: ViewportLayout; // how the plan & 3D preview share the work area
  setViewportLayout: (layout: ViewportLayout) => void;
  splitFraction: SplitFraction; // draggable divider position per split, persisted
  setSplitFraction: (orientation: 'h' | 'v', fraction: number) => void;

  // --- view tiles (S5, slices/tiles.ts): the work area's tile tree and focus ---
  tiles: TileLayout;
  /** The tile under the cursor (null off the tiles); Tab and Fit act on it. */
  hoveredTileId: string | null;
  /** Cameras parked per tile (a restored session or working copy), applied when the canvas mounts. */
  pendingTileCameras: Record<string, TileCameras>;
  /** The tile the last split added (transient): its viewpoint menu opens (M9 B). */
  lastSplitTileId: string | null;
  focusTile: (id: string) => void;
  /** Add a tile beside (right) or under (down) one, showing the same item; returns its id (null at six). */
  splitTile: (id: string, side: 'right' | 'down') => string | null;
  closeTile: (id: string) => void;
  closeOtherTiles: (id?: string) => void;
  /** Give one tile an item and focus it (the tile's viewpoint menu). */
  showInTile: (id: string, item: TileItem) => void;
  /** Open an item in a new tile beside the plan in hand, focused; returns its id (null at six tiles). */
  openBeside: (item: TileItem) => string | null;
  /** Open an item in the tile the routing rule picks (K-20); returns that tile, or null. */
  routeOpen: (item: TileItem) => string | null;
  /** Resize the kids of the split at `path` (kid indexes from the root). */
  setTileSizes: (path: number[], sizes: number[]) => void;
  /** Restore a saved tile layout (session, viewspace); false when it cannot be used. */
  applyTileLayout: (layout: unknown, cameras?: Record<string, TileCameras>) => boolean;
  setHoveredTile: (id: string | null) => void;
  clearTileCamera: (id: string, which: 'camera' | 'camera3d' | 'paper') => void;
  /** Park a sheet tile's page pan/zoom (its sheet view unmounts, or a test seeds it). */
  parkTilePaper: (id: string, paper: PaperView) => void;
  showSettingsPanel: boolean; // left properties panel visibility (persisted)
  toggleSettingsPanel: () => void;
  placePanelOpen: boolean; // the Object tool is armed: Properties lists the objects to place (transient)
  togglePlacePanel: () => void;
  showSettingsWindow: boolean; // the File ▸ Settings… floating dialog (transient)
  toggleSettingsWindow: () => void;

  // --- accounts (gate the online Save; anyone can load/edit regardless) ---
  loggedIn: boolean; // mirrors the server's /api/auth/me at last check
  username: string | null;
  role: 'owner' | 'member' | null; canRequests: boolean; // what the server says the account may do (worker/logic.ts `can`); Requests is granted per person
  needsSetup: boolean; openRegistration: boolean; // true until the one-time owner account exists; whether anyone may register
  /** An invite link's token, read from `?invite=` at startup; the Account window offers the join form. */
  inviteToken: string | null;
  /** True once the live account server answered (/api/auth/me); dev has none, so no Projects page. */
  accountServer: boolean;
  /** The project on the canvas (state/projects.ts); null in dev, where saves go to dev-saves/. */
  currentProject: CurrentProject | null;
  setCurrentProject: (p: CurrentProject | null) => void;
  showProjects: boolean; // the Projects page (transient)
  toggleProjects: (open?: boolean) => void;
  setAuth: (patch: {
    loggedIn: boolean;
    username: string | null;
    needsSetup: boolean;
    role?: 'owner' | 'member' | null; requests?: boolean; registration?: boolean;
    inviteToken?: string | null;
  }) => void;
  showLoginWindow: boolean; // the Login floating dialog (transient)
  toggleLoginWindow: () => void;

  // --- project information (named fields, referenceable from text) ---
  showProjectInfo: boolean; // the File ▸ Project Information… floating window (transient)
  toggleProjectInfo: () => void;
  addProjectInfo: (name: string, value?: string) => Id;
  updateProjectInfo: (id: Id, patch: { name?: string; value?: string }) => void;
  deleteProjectInfo: (id: Id) => void;
  resourceWindows: Record<ResourceWindow, boolean>; // open floating Resources editors (transient)
  toggleResourceWindow: (id: ResourceWindow) => void;
  closeResourceWindow: (id: ResourceWindow) => void;
  /**
   * The style the Stair Styles window is asked to show (transient). A fresh
   * object on every request, so asking for the same style again reselects it.
   */
  stairStylesFocus: { id: Id } | null;
  /** Open the Stair Styles window (it stays open when it already is) on `styleId`. */
  openStairStyles: (styleId: Id) => void;

  // --- agent (AI harness; manual transport in v1 — see src/agent/) ---
  agentWindowOpen: boolean; // the floating AI Assistant window (transient)
  agentMessages: AgentMessage[]; // conversation so far (session-scoped)
  agentStatus: AgentStatus;
  agentPrompt: string | null; // copy-ready prompt while a turn awaits a pasted reply
  agentError: string | null;
  agentTasks: string[]; // open Dev Notes folded into the prompt as the task queue
  toggleAgentWindow: () => void;
  agentSendTask: (text: string, tasks?: string[]) => void; // append user msg + start the loop
  agentDeliverReply: (reply: string) => void; // paste-in: advances the awaiting turn
  agentCancel: () => void;
  agentClear: () => void;

  // --- viewspaces (named window-arrangement snapshots; persisted) ---
  viewspaces: Record<Id, Viewspace>;
  viewspaceOrder: Id[];
  showViewspaces: boolean; // the floating Viewspaces manager palette (transient)
  toggleViewspaces: () => void;
  saveViewspace: (name?: string) => Id; // capture the current arrangement
  applyViewspace: (id: Id) => void; // re-apply a saved arrangement
  renameViewspace: (id: Id, name: string) => void;
  deleteViewspace: (id: Id) => void;

  // --- levels (storeys; definitions are model data, active level is view state) ---
  activeLevelId: Id; // the storey the plan is filtered to (transient view state)
  setActiveLevel: (levelId: Id) => void;
  addLevel: (name?: string, elevation?: number) => Id;
  renameLevel: (levelId: Id, name: string) => void;
  setLevelElevation: (levelId: Id, elevation: number) => void;
  setLevelHeight: (levelId: Id, height: number) => void; // gap to next; cascades levels above (explicit on top)
  deleteLevel: (levelId: Id) => void; // reassigns occupants; never deletes the last level
  applyLevels: (levels: Level[]) => void; // batch-commit an edited level list (Levels window draft → model)
  assignToLevel: (extrusionIds: Id[], levelId: Id) => void;
  assignSelectionToLevel: (levelId: Id) => void; // assign the current selection's solids/group/terrain
  setSelectionLevelSpan: (above: number, below: number) => void; // relative storey reach (0/0 = home only)
  setSelectionAllLevels: (on: boolean) => void; // show the selection on every storey
  storeyVisibilityOpen: boolean; // the floating Storey Visibility span editor (transient)
  openStoreyVisibility: () => void;
  closeStoreyVisibility: () => void;

  // --- solar / shadow study (view config) ---
  solar: SolarConfig;
  setSolar: (patch: Partial<SolarConfig>) => void;
  /** The site's latitude, longitude and UTC offset (G21; project data, undoable). */
  setSiteLocation: (patch: Partial<SiteLocation>) => boolean;
  /** True north in degrees clockwise from plan up (G21 shares G20's field); null clears it. */
  setSiteTrueNorth: (deg: number | null) => boolean;
  /** The council shadow set: three shadow study plans (21 June 9 am, 12 noon, 3 pm) on a new sheet; returns the sheet. */
  makeShadowDiagrams: (year?: number) => Id | null;

  // --- annotations (associative dimensions, text, area labels, tags) ---
  annoDim: AnnoDimState | null;
  // Text placement tool (text + style chosen in the HUD, then clicked to place).
  textTool: TextToolState | null;
  startTextTool: () => void;
  // Open the same text HUD to edit an existing note in place (pre-fills its
  // text/style/space; commits back to it on Done/Enter rather than placing).
  startEditText: (id: Id) => void;
  commitTextEdit: () => void;
  setTextToolText: (text: string) => void;
  setTextToolStyled: (styled: boolean) => void; // one style (false) or styled words (true)
  styleTextToolRange: (from: number, to: number, patch: Partial<Omit<import('@core/index').TextRun, 'text'>>) => void; // [from, to) or all
  setTextToolStyle: (styleId: Id) => void;
  setTextToolSpace: (space: 'model' | 'paper') => void;
  textToolCursor: (point: [number, number]) => void;
  /** Place the typed note; `hostViewId` places it in that section or elevation view (v86). */
  placeText: (point: [number, number], hostViewId?: Id) => void;
  cancelTextTool: () => void;
  startDimension: () => void;
  dimensionCursor: (point: [number, number]) => void;
  /** One dimension click; `hostViewId` picks a free (h, v) point in that section or elevation view (v86). */
  placeDimensionPoint: (point: [number, number], hostViewId?: Id) => void;
  cancelDimension: () => void;
  addText: (position: [number, number], text: string, styleId?: Id, space?: 'model' | 'paper', height?: number | null, hostViewId?: Id, runs?: import('@core/index').TextRun[], box?: import('@core/index').TextBoxShape) => Id; // runs kept only if styled
  /** A note's text box (v112), one commit; refuses < 3 points or a self-crossing ring; null removes box and frame. */
  setTextBox: (id: Id, box: import('@core/index').TextBoxShape | null) => boolean; // give a plan note a box outline (v112), or remove it
  setTextFrame: (id: Id, on: boolean) => void; // draw the box outline (v112), one commit
  updateText: (id: Id, text: string) => void;
  setTextHeight: (id: Id, height: number | null) => void; // per-instance height (null = from style)
  setTextSpace: (id: Id, space: 'model' | 'paper') => void;
  setTextStyleId: (id: Id, styleId: Id) => void;
  /** A note's background on or off (v106); `padding` (paper mm) sets its margin, null restores the default. One undo step. */
  setTextBackground: (id: Id, on: boolean, padding?: number | null) => void;
  /** A dimension's number background on or off (v106). One undo step. */
  setDimensionTextBackground: (id: Id, on: boolean) => void;
  /** Display order (v106): move the selected polylines, filled regions, notes and dimensions to the front or back, or one step. One undo step. */
  reorderSelection: (op: StackOp) => void;
  selectAnnotation: (id: Id | null) => void;
  addAreaLabel: (extrusionId: Id) => Id | null;
  addTag: (extrusionId: Id, position: [number, number], field: 'level' | 'height' | 'area') => Id | null;
  addSchedule: (position: [number, number], title?: string, table?: ScheduleTable) => Id;
  /** Set the columns a schedule shows (v103); null restores the table's defaults. One undo step. */
  setScheduleColumns: (id: Id, columns: string[] | null) => void;
  /** Rename a schedule; blank restores the table's default title. */
  setScheduleTitle: (id: Id, title: string) => void;
  setDimensionOffset: (id: Id, offset: number) => void;
  setDimensionStyle: (id: Id, styleId: Id | null) => void; // null = the default dim style
  setDimensionTextStyle: (id: Id, styleId: Id | null) => void; // null = from the dim style
  setDimensionLayer: (id: Id, layerId: Id | null) => void; // null = no layer (always visible)
  // Align-dimension pick: the next edge click aligns the dimension's line
  // parallel / perpendicular to that edge (a rotated dimension). Escape cancels.
  alignDim: { dimId: Id; mode: 'parallel' | 'perpendicular' } | null;
  startAlignDimension: (dimId: Id, mode: 'parallel' | 'perpendicular') => void;
  cancelAlignDimension: () => void;
  setDimensionDirection: (id: Id, direction: number | null) => void; // null = back to aligned
  deleteAnnotation: (id: Id) => void;

  // --- sections (v64): section-line markers + the two-click placement tool ---
  sectionTool: SectionToolState | null;
  startSectionLine: () => void;
  sectionCursor: (point: [number, number]) => void;
  placeSectionPoint: (point: [number, number]) => void;
  cancelSectionLine: () => void;
  selectSectionLine: (id: Id | null) => void;
  renameSectionLine: (id: Id, name: string) => void;
  setSectionDepth: (id: Id, depth: number | null) => void; // null = infinite depth
  /** Where an elevation or section reads its ground (mm from the line along the view, v93 UI); null = at the line. */
  setSectionGroundAt: (id: Id, mm: number | null) => void;
  setSectionBelowGround: (id: Id, hidden: boolean) => void;
  flipSectionLineSide: (id: Id) => void;
  setSectionLayer: (id: Id, layerId: Id | null) => void; // null = no layer (always visible)
  setSectionRenovation: (id: Id, status: RenovationStatus) => void;
  deleteSectionLine: (id: Id) => void;
  startMoveSectionLine: (id: Id) => void; // arm the shared move gesture on a marker
  // v84 elevations: four named exterior elevations around the building in one
  // step (returns the new marker ids, empty for an empty model), and the
  // two-click interior elevation tool (the section tool in its interior mode).
  createElevations: () => Id[];
  startInteriorElevation: () => void;

  // --- sheets / views (paper-space; active view/sheet is view state) ---
  activeViewId: Id | null;
  // The view the 3D tiles show (independent of the plan's activeViewId); its
  // settings, like any opened view's, become the shared working copy (S7).
  activeView3dId: Id | null;
  // Session cameras from a loaded file (v44), waiting for their canvas to
  // mount — applied + cleared by CameraSync / CameraSync3D.
  pendingCamera2d: ViewCamera | null;
  pendingCamera3d: ViewCamera3D | null;
  activeSheetId: Id | null;
  // Open a view: its viewpoint, and (unless `keepSettings`, a tile's viewpoint
  // menu) its settings as the working copy every tile draws through (S7).
  setActiveView: (viewId: Id | null, opts?: { keepSettings?: boolean }) => void;
  setActiveView3d: (viewId: Id | null, opts?: { keepSettings?: boolean }) => void;
  setActiveSheet: (sheetId: Id | null) => void;
  addView: (kind: ViewKind, name?: string, opts?: { levelId?: Id; scale?: number }) => Id;
  /**
   * Create a roof plan view (v87) of the top storey and open it, with its ridge
   * and eave RLs when `opts.rl`, in one undo step; null when the model has no storey.
   */
  addRoofPlanView: (opts?: { rl?: boolean }) => Id | null;
  /** A reflected ceiling plan or a footing plan (v99) of the active storey, opened; null when the storey is gone. */
  addPartsPlanView: (kind: 'ceiling' | 'footing') => Id | null;
  saveCurrentView: (camera: ViewCamera | null) => Id; // capture the live viewport as a new view
  saveCurrentView3d: (camera3d: ViewCamera3D | null) => Id; // capture the live 3D pane as a new 3d view
  toggleViewLayer: (viewId: Id, layerId: Id) => void; // per-view layer visibility (+ live sync)
  toggleViewDxfLayer: (viewId: Id, refId: Id, layerName: string) => void; // per-view DXF layer visibility
  renameView: (viewId: Id, name: string) => void;
  // setViewScale is owned by the doc slice (DocSlice).
  setViewLevel: (viewId: Id, levelId: Id | null) => void;
  setViewRenovationFilter: (viewId: Id, filterId: Id | null) => void; // live-applies on the active view
  setViewStyle3d: (viewId: Id, styleId: Id | null) => void; // per-view 3D style preset (null = global; live-applies)
  updateView: (viewId: Id, patch: Partial<View>) => void;

  // --- 3D style presets (definitions are model data; the active pick is view state) ---
  activeStyle3dId: Id | null;
  setActiveStyle3d: (styleId: Id | null) => void;
  addStyle3dPreset: (name?: string, style?: Style3D) => Id;
  updateStyle3dPreset: (styleId: Id, patch: Partial<Style3D> & { name?: string }) => void;
  deleteStyle3dPreset: (styleId: Id) => void;
  deleteView: (viewId: Id) => void;
  /** A new sheet with a stored number: `opts.number` when free, else the next in its group (v71). */
  addSheet: (size?: PaperSize, name?: string, opts?: { groupId?: Id; number?: string }) => Id;
  renameSheet: (sheetId: Id, name: string) => void;
  setSheetSize: (sheetId: Id, size: PaperSize) => void;
  setSheetMaster: (sheetId: Id, masterId: Id | null) => void;
  deleteSheet: (sheetId: Id) => void;
  /**
   * Place a view on a sheet as a drawing with a stored number; null when the
   * view or sheet is gone or the sheet already shows it. The default frame sits on the page
   * the sheet prints on (its master's size when it has one).
   */
  addDrawing: (sheetId: Id, viewId: Id, rect?: { x: number; y: number; w: number; h: number }) => Id | null;
  /** Alias of {@link AppState.addDrawing}, kept for existing callers. */
  addViewport: (sheetId: Id, viewId: Id, rect?: { x: number; y: number; w: number; h: number }) => Id | null;
  moveViewport: (sheetId: Id, viewportId: Id, rect: Partial<{ x: number; y: number; w: number; h: number }>) => void;
  /** Set / clear a drawing's crop polygon (model coords; null clears). */
  setViewportClip: (sheetId: Id, viewportId: Id, clip: { outer: [number, number][]; holes: [number, number][][] } | null) => void;
  /** Move an edge or a corner of a drawing's frame by `d`: its crop in the drawing's mm, a picture's rectangle in paper mm. */
  moveFrameHandle: (sheetId: Id, viewportId: Id, kind: 'edge' | 'vertex', index: number, d: [number, number]) => void;
  /**
   * The selected drawing on the open sheet (a `selected*` sibling — cleared by
   * `clearedSelection`): highlights its boundary + handles on the sheet and
   * surfaces its properties in the Properties panel.
   */
  selectedDrawing: { sheetId: Id; viewportId: Id } | null;
  /** Select a drawing on the open sheet (null clears). */
  selectDrawing: (sel: { sheetId: Id; viewportId: Id } | null) => void;
  /**
   * The armed sheet-overlay gesture for a drawing (from its palette): the next
   * rectangle drag crops its boundary (Add / Subtract area are the shared region draw). Transient.
   */
  sheetTool: { kind: 'crop'; sheetId: Id; viewportId: Id } | null;
  startSheetTool: (kind: 'crop', sheetId: Id, viewportId: Id) => void;
  cancelSheetTool: () => void;
  /**
   * An armed boundary command on a drawing (the plan's Push/pull / Move
   * grammar): the cursor drives the live value, the palette mirrors it as
   * editable fields (Tab → type exact), click / Enter commits, Esc cancels.
   * `distance` is the push/pull offset (model mm, + = outward); `dx`/`dy` the
   * vertex move (model mm). `keyboard` freezes cursor-driving while typing.
   */
  sheetBoundaryOp: {
    kind: 'pushpull' | 'vertexMove';
    sheetId: Id;
    viewportId: Id;
    index: number;
    distance: number;
    dx: number;
    dy: number;
    keyboard: boolean;
  } | null;
  startSheetBoundaryOp: (kind: 'pushpull' | 'vertexMove', sheetId: Id, viewportId: Id, index: number) => void;
  /** Live value from the cursor (ignored while `keyboard`) or from typing (sets `keyboard`). */
  setSheetBoundaryOpValue: (v: { distance?: number; dx?: number; dy?: number }, keyboard?: boolean) => void;
  beginSheetBoundaryOpKeyboard: () => void;
  commitSheetBoundaryOp: () => void;
  cancelSheetBoundaryOp: () => void;
  removeViewport: (sheetId: Id, viewportId: Id) => void;
  setTitleBlock: (sheetId: Id, patch: Partial<TitleBlock>) => void;
  setViewOverride: (viewId: Id, entityId: Id, delta: AttrDelta | null) => void;
  // --- per-view element hiding (dev-note feature) ---
  revealHiddenInView: boolean; // transient: ghost the active view's hidden elements for editing
  toggleRevealHidden: () => void;
  hideSelectionInView: () => void; // hide the selection's edges in the active view
  unhideEntityInView: (entityId: Id) => void;
  unhideAllInView: () => void;

  // --- appearance (pen + material tables; assignment) ---
  addPen: (name?: string) => Id;
  updatePen: (penId: Id, patch: Partial<Pen>) => void;
  deletePen: (penId: Id) => void;
  addLineType: (name?: string) => Id;
  updateLineType: (lineTypeId: Id, patch: Partial<LineStyle>) => void;
  deleteLineType: (lineTypeId: Id) => void;
  addMaterial: (name?: string) => Id;
  updateMaterial: (materialId: Id, patch: Partial<Omit<SurfaceMaterial, 'texture'>>) => void;
  deleteMaterial: (materialId: Id) => void;
  // --- fills (2D plan poché resource) ---
  addFill: (name?: string) => Id;
  updateFill: (fillId: Id, patch: Partial<Fill>) => void;
  deleteFill: (fillId: Id) => void;
  setExtrusionFill: (extrusionId: Id, fillId: Id | null) => void;
  setWallFill: (wallId: Id, fillId: Id | null) => void;
  setTerrainFill: (terrainId: Id, fillId: Id | null) => void;
  setTerrainRegionFill: (terrainId: Id, regionId: Id, fillId: Id | null) => void;
  assignFillToSelection: (fillId: Id | null) => void;
  // --- custom hatch patterns (line families behind a fill's pattern) ---
  addHatchPattern: (name?: string) => Id;
  updateHatchPattern: (patternId: Id, patch: Partial<HatchPattern>) => void;
  deleteHatchPattern: (patternId: Id) => void;
  addTextStyle: (name?: string) => Id;
  updateTextStyle: (styleId: Id, patch: Partial<TextStyle>) => void;
  deleteTextStyle: (styleId: Id) => void;
  addDimStyle: (name?: string) => Id;
  updateDimStyle: (styleId: Id, patch: Partial<DimStyle>) => void;
  deleteDimStyle: (styleId: Id) => void;
  // --- stair styles (the plan look of stairs: break line, storey display, arrow) ---
  /** A new stair style with the default look; returns its id. */
  addStairStyle: (name?: string) => Id;
  /** A deep copy of a stair style, named "<name> copy"; returns its id ('' when the source is missing). */
  duplicateStairStyle: (styleId: Id) => Id;
  /** Patch a stair style (id immutable). A nested block is replaced whole, so spread it; the result is normalised. */
  updateStairStyle: (styleId: Id, patch: Partial<Omit<StairStyle, 'id'>>) => void;
  /** Delete a stair style (never the default); stairs using it fall back to the default. */
  deleteStairStyle: (styleId: Id) => void;
  // --- slabs (v89; slices/slabs.ts) ---
  /** A new slab type (default build-up unless `spec` gives one); returns its id ('' when refused). */
  addSlabType: (spec?: { name?: string; layers?: SlabType['layers'] }) => Id;
  /** A copy named "<name> copy"; returns its id ('' when the source is missing). */
  duplicateSlabType: (id: Id) => Id;
  /** Patch a slab type; every slab using it takes the new total thickness. A type with no usable layer is refused. */
  updateSlabType: (id: Id, patch: Partial<Omit<SlabType, 'id'>>) => void;
  /** Delete a slab type; its slabs stay at their thickness, untyped. */
  deleteSlabType: (id: Id) => void;
  /** Give a slab a slab type (null = untyped); its thickness becomes the type's total. */
  setExtrusionSlabType: (extrusionId: Id, typeId: Id | null) => void;
  /** A new one-layer slab type from a slab's thickness and material, assigned to it; returns its id. */
  slabTypeFromExtrusion: (extrusionId: Id) => Id;
  /** Set a slab's edge offset (mm, + out); moves its outline. False (with a notice) when refused. */
  setSlabEdgeOffset: (extrusionId: Id, value: number) => boolean;
  /** Stairwells: stairs passing through this slab cut their footprint out of it. */
  setSlabStairwells: (extrusionId: Id, on: boolean) => void;
  /** Dev demo (`?demo=slabs`): two typed slabs, a hole, a stair with its stairwell and a section; returns the section line id. */
  insertSlabDemo: () => Id;
  // --- building parts (v99; slices/parts.ts) ---
  /** A ceiling over each room (absent = every room on the active storey) that has none; returns the new ceiling ids. */
  addCeilingsFromRooms: (roomIds?: Id[]) => Id[];
  /** Make a solid a ceiling or a ramp, or a plain solid again (null). Footings are made by Generate Footings only. */
  setExtrusionPart: (extrusionId: Id, part: 'ceiling' | 'ramp' | null) => void;
  /** A ceiling's height above its storey (the underside, mm). */
  setCeilingHeight: (extrusionId: Id, height: number) => void;
  /** A ramp's start and end heights, thickness, or its run reversed. */
  setRamp: (extrusionId: Id, patch: { from?: number; to?: number; reverse?: boolean; thickness?: number }) => void;
  /** Footings under every wall and column of the active storey (or every storey); existing ones follow their hosts. */
  generateFootings: (opts?: { allStoreys?: boolean }) => { created: Id[]; updated: Id[]; removed: Id[] };
  /** A footing's width or depth (mm). */
  setFootingSize: (extrusionId: Id, patch: { width?: number; depth?: number }) => void;
  /** The curtain wall type over every straight run of a wall (a wall with openings is refused); returns the opening ids. */
  addCurtainWall: (wallId: Id) => Id[];
  /** Dev demo (`?demo=parts`): ceilings, a ramp, footings, a curtain wall and the parts plans; returns the two plan view ids. */
  insertPartsDemo: () => { ceiling: Id; footing: Id };
  // --- section profiles (v82, UI: Profiles; slices/sectionProfiles.ts) ---
  /** A new profile (default: a 100 x 50 rectangle, or `spec` when it can be drawn); returns its id ('' when refused). */
  addSectionProfile: (spec?: Partial<Omit<SectionProfile, 'id'>>) => Id;
  /** A copy named "<name> copy"; returns its id ('' when the source is missing). */
  duplicateSectionProfile: (id: Id) => Id;
  /** Patch a profile (id immutable). An edit that could not be drawn is refused (no change). */
  updateSectionProfile: (id: Id, patch: Partial<Omit<SectionProfile, 'id'>>) => void;
  /** Delete a profile (never the default); members using it fall back to the default. */
  deleteSectionProfile: (id: Id) => void;
  /** Import a catalogue size (the existing profile when that size is already in the project); returns its id ('' for an unknown key). */
  importCatalogueProfile: (key: string) => Id;
  /**
   * A custom profile from the selected closed outline (a filled region or a slab
   * / extrusion, holes included), recentred on its bounding box; returns its id,
   * or '' when nothing closed is selected.
   */
  sectionProfileFromSelection: (name?: string) => Id;
  /**
   * Open the profile editor (Dev Note 0994667d) on a profile of the active model:
   * a 2D Space seeded with its outline, reused when one is open for it already.
   * Returns the editor Space id, or null (unknown or default profile, inside an editor).
   */
  editSectionProfile: (profileId: Id) => Id | null;
  /** Profile editors on a Space switch: the host takes back changed outlines; an opened editor catches up with its profile. */
  syncEditedProfiles: () => void;
  /** The Profiles window asked to show this profile (transient). */
  sectionProfilesFocus: { id: Id } | null;
  /** Open the Profiles window (it stays open when it already is) on `id`. */
  openSectionProfiles: (id: Id) => void;
  // --- wall types (v96, UI: Wall Types; slices/wallTypes.ts) ---
  /** A new wall type from preset `preset` (index in WALL_TYPE_PRESETS; default the first); returns its id. */
  addWallType: (preset?: number) => Id;
  /** A copy named "<name> copy" with the next free mark; returns its id ('' when the source is missing). */
  duplicateWallType: (id: Id) => Id;
  /** Patch a wall type (id immutable). An edit that could not draw is refused (no change). */
  updateWallType: (id: Id, patch: Partial<Omit<WallType, 'id'>>) => void;
  /** Delete a wall type; its walls keep the type's total thickness as their own. */
  deleteWallType: (id: Id) => void;
  /** Give walls a type (null = none; the wall keeps its current thickness). */
  setWallType: (wallIds: Id | Id[], typeId: Id | null) => void;
  /** Lay a typed wall's skins from its right face (true) or left face (false). */
  setWallTypeFlipped: (wallIds: Id | Id[], flipped: boolean) => void;
  /** The Wall Types window asked to show this type (transient). */
  wallTypesFocus: { id: Id } | null;
  /** Open the Wall Types window on `id`. */
  openWallTypes: (id: Id) => void;
  setEdgePen: (edgeId: Id, penId: Id | null) => void;
  setExtrusionPen: (extrusionId: Id, penId: Id | null) => void;
  setExtrusionMaterial: (extrusionId: Id, materialId: Id | null) => void;
  assignPenToSelection: (penId: Id | null) => void;
  assignLineTypeToSelection: (lineTypeId: Id | null) => void;

  // --- layers (organizational; visibility is transient view state) ---
  hiddenLayerIds: Record<Id, boolean>; // layerId → true when toggled off (view-only)
  /**
   * Elements the Navigator's eye hides (UI-97 / K-30a A / K-30b A): the
   * element itself, never its layer; in every pane; never stored, never undone,
   * and cleared when another item opens (see the subscription at the end of
   * this file).
   */
  hiddenElementIds: Record<Id, true>;
  setElementsHidden: (ids: Id[], hidden: boolean) => void;
  showAllElements: () => void;
  toggleLayerVisibility: (layerId: Id) => void;
  addLayer: (name: string) => Id; // create a named layer (model edit)
  renameLayer: (layerId: Id, name: string) => void;
  deleteLayer: (layerId: Id) => void; // unassigns it from every element first
  assignGroupLayer: (groupId: Id, layerId: Id | null) => void;
  /** Assign (or clear with `null`) the layer across every layer-bearing element in
   *  the selection — solids, walls, terrains, groups, polylines, filled regions. */
  assignLayerToSelection: (layerId: Id | null) => void;

  // --- renovation (statuses + filters; definitions are model data, the active
  // filter + working status are transient view state — see slices/renovation.ts) ---
  activeRenovationFilterId: Id | null; // filter the viewports display through (null = show all)
  setActiveRenovationFilter: (filterId: Id | null) => void;
  workingRenovationStatus: RenovationStatus; // stamped onto newly drawn elements
  setWorkingRenovationStatus: (status: RenovationStatus) => void;
  addRenovationFilter: (name?: string) => Id;
  updateRenovationFilter: (filterId: Id, patch: Partial<RenovationFilter>) => void;
  deleteRenovationFilter: (filterId: Id) => void; // the seeded default is undeletable
  updateRenovationStyle: (status: RenovationStatus, patch: Partial<RenovationStyle>) => void;
  assignSelectionRenovation: (status: RenovationStatus) => void; // one undo step over the selection

  // --- hover / pre-selection (transient "hover-pick") ---
  // Which viewspace the cursor is over (focus-follows-mouse). Gates the
  // viewport-only Tab key so it never hops into the surrounding UI chrome.
  hoveredViewport: '2d' | '3d' | null;
  setHoveredViewport: (v: '2d' | '3d' | null) => void;
  // Live plan cursor (active-frame mm), tracked on every idle pointer-move so the
  // status bar shows X/Y on plain hover — not only while a command/snap is active.
  pointerWorld: [number, number] | null;
  hover: HoverState | null;
  // `at`: the storey and view of the tile under the cursor (S6), else the shared ones.
  updateHoverAt: (
    pointLocal: [number, number],
    radiusWorld: number,
    screen: [number, number],
    /** The hovered tile's storey and view, and in an object editor its sketch plane (Top when absent). */
    at?: { levelId: Id; viewId: Id | null; plane?: 'top' | 'front' | 'side' | 'left' },
  ) => void;
  /** Sheet-overlay hover: candidates at a page point (paper-mm, y-up) on the open layout. */
  updateSheetHoverAt: (pagePt: [number, number], tol: number, screen: [number, number]) => void;
  cycleHover: () => void; // Tab → step to the next overlapping candidate
  setHoverIndex: (index: number) => void; // pick a candidate directly (hover list click)
  clearHover: () => void;
  commitPick: (shiftKey: boolean, clientX: number, clientY: number) => void;
  /**
   * A click on a solid in the 3D view (G34): the raycast hit names one element,
   * so it becomes the sole hover candidate and goes through `commitPick` like a
   * plan pick (pending gestures, selection table, palette).
   */
  commitPick3d: (candidate: PickCandidate, shiftKey: boolean, clientX: number, clientY: number) => void;

  // --- selection / palette ---
  selectEdge: (edgeId: Id, additive: boolean) => void;
  selectEdges: (edgeIds: Id[], additive: boolean) => void; // marquee/box selection
  // Multi-kind marquee result → selection. Edges fill `selectedEdgeIds`; every
  // other kind fills `multiSelection`. `additive` (Shift) unions with whatever
  // is already selected (single-id slots are folded in first).
  selectEntities: (sel: RectSelection, additive: boolean) => void;
  // Shift+click: toggle one element in/out of a unified multi-kind selection.
  // Folds any current single-object selection in first so clicking a second kind
  // adds to it rather than replacing it. Pass `at` (the click, client px) to
  // reopen the selection action palette there while the selection stays non-empty.
  toggleInSelection: (ref: { kind: SelectableKind; id: Id }, at?: { x: number; y: number }) => void;
  // Bulk attribute edits across the whole multi-selection (or one kind of it),
  // each a single undo step. Used by the grouped multi-selection panel. `null`
  // clears the attribute (→ ByLayer / default); `only` narrows to one kind.
  assignSelectionPen: (penId: Id | null, only?: SelectableKind) => void;
  assignSelectionLineType: (lineTypeId: Id | null, only?: SelectableKind) => void;
  assignSelectionMaterial: (materialId: Id | null, only?: SelectableKind) => void;
  assignSelectionFill: (fillId: Id | null, only?: SelectableKind) => void;
  assignSelectionLevel: (levelId: Id, only?: SelectableKind) => void;
  assignSelectionLayer: (layerId: Id | null, only?: SelectableKind) => void;
  assignSelectionTextStyle: (styleId: Id) => void;
  assignSelectionTextSpace: (space: 'model' | 'paper') => void;
  clearSelection: () => void;
  selectLink: (linkId: Id | null) => void;
  // The current selection (edges + multi-kind objects + single-id slots) folded
  // into one flat {@link SelectionRefs} bundle. Backs the Move / Rotate commands.
  currentSelectionRefs: () => SelectionRefs;
  openPalette: (target: PaletteTarget, x: number, y: number) => void;
  // Open the Move / Rotate action palette at (x, y) when something is selected.
  openSelectionPalette: (x: number, y: number) => void;
  closePalette: () => void;
  beginLink: (edgeId: Id, mode?: 'parallel' | 'rigid') => void;
  cancelLink: () => void;
  /** Arm the vertex ← edge gesture from a corner; the next edge click is the reference. */
  beginVertexLink: (point: [number, number]) => void;
  /** Complete the armed vertex link with the picked reference edge. */
  createVertexLink: (referenceEdgeId: Id) => void;
  // Interactive glue: begin from a selected edge (line) or vertex (point), then
  // the next canvas pick of a compatible feature completes the coupling.
  glueSource: Anchor | null;
  // Whether `glueSource`'s wall segment is inferred (true → re-resolve to the run
  // nearest the partner at completion, as `beginGlueWall` does) vs explicitly
  // picked (false → trust the captured `segIndex`, as `beginGlueWallSegment`).
  glueSourceInferSeg: boolean;
  beginGlueEdge: (edgeId: Id) => void;
  beginGlueVertex: (point: [number, number]) => void;
  beginGlueWall: (wallId: Id) => void; // start a line glue from a wall (segment resolved at completion)
  beginGlueWallSegment: (wallId: Id, segIndex: number) => void; // start a line glue from an explicit run
  beginGlueWallVertex: (wallId: Id, index: number) => void; // start a point glue from a wall baseline node
  cancelGlue: () => void;
  deleteEdge: (edgeId: Id) => void;
  deleteExtrusion: (extrusionId: Id) => void; // delete a whole solid (selected by its face)
  setFilledRegionFill: (id: Id, fillId: Id | null) => void; // assign / clear a filled region's plan fill
  setFilledRegionLevel: (id: Id, levelId: Id) => void; // move a filled region to a storey
  renameFilledRegion: (id: Id, name: string) => void;
  deleteSelection: () => void;

  // --- clipboard (copy/paste of model items across storeys) ---
  // A transient snapshot of the copied selection (NOT persisted, NOT in undo
  // history); lives at store top level so it survives Space switches.
  clipboard: ClipboardData | null;
  copySelection: () => void; // snapshot the current selection to the clipboard
  cutSelection: () => void; // copy, then delete the originals (paste brings them back)
  pasteClipboard: () => void; // paste in place onto the active storey (into the open group, if any); selects the result

  // --- walls (first-class wall element; body derived) ---
  selectWall: (wallId: Id) => void;
  renameWall: (wallId: Id, name: string) => void;
  /** Thickness, justification and height take one wall or a multi-selection (one undo step). */
  setWallThickness: (wallId: Id | Id[], thickness: number) => void;
  setWallThicknessParameter: (wallId: Id, parameterId: Id | null) => void;
  setWallJustification: (wallId: Id | Id[], justification: WallJustification) => void;
  setWallHeight: (wallId: Id | Id[], height: number | null) => void; // null = inherit level height
  setWallBaseOffset: (wallId: Id, offset: number) => void; // bottom Z relative to the home storey
  /** v104: make a wall a fence or a retaining wall, or (null) a building wall again. */
  setWallSiteKind: (wallId: Id, kind: SiteWallKind | null) => void;
  /** v104: set a wall's base and height from the terrain on each side; false when the terrain does not cover both. */
  fitRetainingWall: (wallId: Id) => boolean;
  /** Curve baseline run `segIndex` with a signed sweep (radians); ~0 straightens it. */
  setWallSegmentSweep: (wallId: Id, segIndex: number, sweep: number) => void;
  assignWallLevel: (wallId: Id, levelId: Id | null) => void;
  deleteWall: (wallId: Id) => void;
  /**
   * Select the walls joined end to end with `wallId` (default: the selected
   * wall): the chain or room it was drawn with (v77 stores each run as a wall).
   */
  selectConnectedWalls: (wallId?: Id) => void;
  /** Wall openings (v66, stage 1): add returns the new id or null (invalid spec). */
  addOpening: (spec: OpeningSpec) => Id | null;
  /** Door / Window tool (click a wall to insert, or two clicks with Host None): see {@link OpeningToolState}. */
  openingTool: OpeningToolState | null;
  startOpeningTool: (kind: 'door' | 'window') => void;
  /** Move a door / window (the shared Move: base point, then destination). */
  startMoveOpening: (id: Id) => void;
  setOpeningToolCursor: (point: [number, number] | null) => void;
  /** A tool click. A window inserts at the wall under `point`. A door takes two: the first fixes
   *  its place in the wall, the second its hinge and swing side. With Host None (v118) both take
   *  two: the centre, then the direction (a door opens towards it). Returns the new id, else null. */
  placeOpeningAt: (point: [number, number]) => Id | null;
  /** End the tool. `step`: an opening waiting for its second click is dropped first, the tool stays on. */
  cancelOpeningTool: (step?: boolean) => void;
  /**
   * Make an opening a door or a window: it keeps its place and width and takes
   * the sill, head and type of the new kind's tool values. One undo step.
   */
  setOpeningKind: (id: Id, kind: OpeningKind) => void;
  /** Toggle a door's hinge jamb / swing side. */
  flipOpening: (id: Id, which: 'hinge' | 'swing') => void;
  /**
   * Set an opening's own schedule data (v103): frame and glazing override its
   * type's (null clears the override), remarks are the opening's. One undo step.
   */
  setOpeningScheduleData: (id: Id, patch: OpeningSpecPatch & { remarks?: string | null }) => void;
  deleteOpening: (id: Id) => void;
  // --- structural members (v82; slices/structural.ts): beams and columns ---
  /** Place a beam or column on the active storey (working renovation status, tools' layer); returns its id ('' when refused). */
  addStructural: (spec: StructuralSpec) => Id;
  /** Patch a beam or column. Keys of the other kind, and values that are no number / no id of the model, are ignored. */
  updateStructural: (id: Id, patch: StructuralPatch) => void;
  deleteStructural: (id: Id) => void;
  selectStructural: (id: Id | null) => void;
  /** Site tool (v104): gradient arrows, stormwater pits, downpipes, pipes and grid lines. */
  siteTool: SiteToolState | null;
  startSiteTool: (mark: SiteMarkKind) => void;
  setSiteToolOptions: (patch: Partial<Omit<SiteToolState, 'start' | 'cursor'>>) => void;
  setSiteToolCursor: (point: [number, number] | null) => void;
  /** A tool click: places a mark, or sets a two-click mark's start. Returns the new id when one was placed. */
  clickSiteTool: (point: [number, number]) => Id | null;
  /** Escape: `step` drops a two-click mark's start; otherwise ends the tool. */
  cancelSiteTool: (step?: boolean) => void;
  /** Add a site mark on the active storey (grid lines on every storey); returns its id. */
  addSiteMark: (spec: Omit<SiteMarkAnno, 'id' | 'kind'>) => Id;
  updateSiteMark: (id: Id, patch: SiteMarkPatch) => void;
  /** `?demo=site` (dev): a fresh model with the site plan demo, its trees, a section and a site plan view with levels on. */
  insertSiteDemo: () => void;
  /** Beam / Column tool. */
  structuralTool: StructuralToolState | null;
  startBeamTool: () => void;
  startColumnTool: () => void;
  setStructuralToolCursor: (point: [number, number] | null) => void;
  /** A tool click: places a column, or sets a beam's start / places the beam. Returns the new id when one was placed. */
  clickStructuralTool: (point: [number, number]) => Id | null;
  /** Escape: `step` backs out of a beam's first click; otherwise ends the tool. */
  cancelStructuralTool: (step?: boolean) => void;
  /** Move a beam or column (the shared Move: base point, then destination). */
  startMoveStructural: (id: Id) => void;
  startMoveBeamEnd: (id: Id, end: 'start' | 'end') => void;
  /** Move a room (the shared Move: base point, then destination). A wall-bound room re-binds to the walls around its moved seed. */
  startMoveRoom: (id: Id) => void;
  /** Move an underlay (PDF page, image, DXF): the shared Move, base point then destination. */
  startMoveReference: (id: Id) => void;
  // --- rooms (v85; slices/rooms.ts) ---
  /** Add a room on the active storey (unless the spec names one); returns its id ('' when refused). */
  addRoom: (spec: RoomSpec) => Id;
  /** Patch a room (name, number, finishes, fill, layer, renovation, outline; `seed: null` detaches it from the walls). */
  updateRoom: (id: Id, patch: RoomPatch) => void;
  deleteRoom: (id: Id) => void;
  selectRoom: (id: Id | null) => void;
  /** Room tool: a click inside walls places a wall-bound room. */
  roomTool: RoomToolState | null;
  startRoomTool: () => void;
  setRoomToolCursor: (point: [number, number] | null) => void;
  /** A tool click: the new room's id, or null (and a notice) when the walls do not enclose the point. */
  clickRoomTool: (point: [number, number]) => Id | null;
  cancelRoomTool: () => void;
  /** Dev demo (`?demo=rooms`): a plan of walls with two rooms placed, one free, and a room schedule. */
  insertRoomsDemo: () => void;
  /** Stairs (v67 stage 1): placed on the active level; returns the new id. */
  addStair: (spec: StairSpec) => Id;
  /**
   * Common fields only (name / rotation / position / layer / renovation / stair style); it cannot
   * touch the stair's seed. `styleId`: an id of `model.stairStyles` sets it; the default id,
   * an unknown id or `undefined` clears it (absent = the default style).
   */
  updateStair: (id: Id, patch: StairPatch) => void;
  /** The seed edit (v78): merge into the stair's builder params; an edit its builder refuses is a no-op. */
  updateStairParams: (id: Id, patch: StairParams) => void;
  /** Another stair builder for a placed stair (straight, L, U), keeping the values the two share; one undo step. */
  updateStairBuilder: (id: Id, builderId: string) => void;
  /** Dev demo (`?demo=stairs`): a straight, an L (landing and winders) and a U stair on a two-storey model. */
  insertStairsDemo: () => void;
  deleteStair: (id: Id) => void;
  // --- railings (v95; slices/railings.ts) ---
  /** Add a railing on the spec's storey, else the active one (working renovation status, tools' layer); returns its id ('' when refused). */
  addRailing: (spec: RailingSpec) => Id;
  /** Patch a railing (core patchedRailing); a patch with a bad value writes nothing. */
  updateRailing: (id: Id, patch: RailingPatch) => void;
  deleteRailing: (id: Id) => void;
  selectRailing: (id: Id | null) => void;
  /** Railing tool: draw the path point by point (draw mode 'railing'); Enter or Finish ends it. */
  startDrawRailing: () => void;
  /** Railings along a stair flight (one per side asked for), in one commit; returns their ids. */
  addRailingsOnStair: (stairId: Id, sides: 'both' | 'left' | 'right') => Id[];
  /** A railing around a slab's edge, on the slab top; returns its id ('' when the slab has no outline). */
  addRailingOnSlab: (extrusionId: Id) => Id;
  /** Move a free railing (the shared Move). A hosted railing follows its host: a notice says so. */
  startMoveRailing: (id: Id) => void;
  /** Roofs (v83): a new roof on the spec's storey, else the active one; returns its id. */
  createRoof: (spec: RoofSpec) => Id;
  /** Patch a roof's stored fields (core/roofs/element.ts patchRoof); a bad value keeps its field. */
  updateRoof: (id: Id, patch: RoofPatch) => void;
  deleteRoof: (id: Id) => void;
  /**
   * Trim walls to roof (v92, stage 5): link every wall on the roof's storey whose
   * baseline lies under its eave outline, so its top follows the roof underside.
   * One undo step; returns the number of walls linked (0 = nothing changed).
   */
  trimWallsToRoof: (id: Id) => number;
  /** Release walls: drop the link of every wall trimmed to this roof (one undo step); returns the count. */
  releaseWallsFromRoof: (id: Id) => number;
  /** Dev demo (`?demo=roof`): an L-shaped house of walls under a hip roof with one gable end; returns the roof id. */
  insertRoofDemo: () => Id;
  selectRoof: (id: Id | null) => void;
  /** Roof tool (stage 3, slices/roofs.ts). */
  roofTool: RoofToolState | null;
  /** Level tools (v87, slices/levelAnnotations.ts). */
  levelTool: LevelToolState | null;
  startLevelTool: (kind: LevelToolKind) => void;
  levelToolCursor: (point: [number, number]) => void;
  /** One tool click; `hostViewId` names the section or elevation view it landed in. Returns the new annotation's id when one was placed. */
  placeLevelToolPoint: (point: [number, number], hostViewId?: Id) => Id | null;
  cancelLevelTool: () => void;
  /** Project datum (v94): the AHD height of model z = 0 (mm); 0 clears it. */
  setDatumOffset: (mm: number) => void;
  /** Dev demo (`?demo=levels`): the roof demo house on a sloping site with one of each level annotation. */
  insertLevelsDemo: () => ReturnType<typeof insertLevelsDemo>;
  startRoofTool: (mode?: RoofToolState['mode']) => void;
  setRoofToolCursor: (point: [number, number] | null) => void;
  /**
   * A tool click. `closeRadius`: a click this near the outline's first point
   * closes it. Returns the new roof's id when one was placed.
   */
  clickRoofTool: (point: [number, number], closeRadius?: number) => Id | null;
  /** Double-click / Enter: close the outline square and place the roof. */
  finishRoofTool: () => Id | null;
  /** Escape: `step` drops the outline in progress first; otherwise ends the tool. */
  cancelRoofTool: (step?: boolean) => void;
  /** Move a roof (the shared Move: base point, then destination). */
  startMoveRoof: (id: Id) => void;
  /**
   * Gable ends: an edge pick on this roof's footprint in plan; each click
   * toggles one edge. v101: `mode` 'downpipe' or 'skylight' turns the same pick
   * into placing that part at each click (absent = gable ends).
   */
  roofGablePick: { roofId: Id; mode?: 'downpipe' | 'skylight' } | null;
  startRoofGablePick: (id: Id, mode?: 'downpipe' | 'skylight') => void;
  /** Roof parts (v101): a downpipe on the gutter at the eave point nearest `at`; returns its id. */
  addRoofDownpipe: (roofId: Id, at: [number, number]) => Id | null;
  /**
   * A skylight on the face under `at` (v101): of skylight type `typeId`, else
   * the project's first skylight type, else the starter catalog skylight
   * (adopted into the project). Sized to the type's Width and Height. Returns
   * its id, or null when `at` is on no face of the roof.
   */
  addRoofSkylight: (roofId: Id, at: [number, number], typeId?: Id) => Id | null;
  /** Patch one roof opening (size, type); a bad value keeps its field. */
  updateRoofOpening: (roofId: Id, openingId: Id, patch: { width?: number; length?: number; typeId?: Id | null }) => void;
  /** Remove one downpipe or roof opening. */
  removeRoofPart: (roofId: Id, kind: 'downpipe' | 'opening', id: Id) => void;
  toggleRoofGable: (id: Id, edge: number) => void;
  endRoofGablePick: () => void;
  /** Stair tool: click a base point, then a second point for the climb direction. */
  stairTool: StairToolState | null;
  startStairTool: () => void;
  setStairToolCursor: (point: [number, number] | null) => void;
  /** A tool click: the first sets the base, the second places the stair (returns its id). */
  clickStairTool: (point: [number, number]) => Id | null;
  /** End the tool. `step`: a placed base point is dropped first, the tool stays on. */
  cancelStairTool: (step?: boolean) => void;
  /** Move a stair (the shared Move: base point, then destination). */
  startMoveStair: (id: Id) => void;
  /** Re-place a stair's anchor point: it follows the cursor and snaps, the stair stays. */
  startMoveStairAnchor: (id: Id) => void;
  /** Select a door / window or a stair as a unit (clears every other kind); null just clears. */
  selectOpening: (id: Id | null) => void;
  selectStair: (id: Id | null) => void;
  // --- stair editor (slices/stairEdit.ts): a tile of kind 'stair'; the tile is the edit context ---
  /** The parameters a running handle drag draws in place of the stored ones (transient, never saved). */
  stairDraft: { id: Id; params: StairParams } | null;
  /**
   * The window layout the stair editor took over (with the Space it belongs
   * to), put back when the editor closes; null = no editor took one over.
   * Transient, never saved.
   */
  stairEditorBack: { spaceId: Id; layout: TileLayout } | null;
  /**
   * Open the stair editor on a stair: it takes over the whole work area as one
   * tile (the layout before is kept in `stairEditorBack`); an editor already
   * open switches to this stair. Selects the stair.
   */
  openStairEditor: (id: Id) => void;
  /** Close the stair editor (of one stair, or every one): the windows go back to what they were before it opened. */
  closeStairEditor: (id?: Id) => void;
  /** Draw a stair with `patch` over its stored parameters (a refused patch keeps the last draft); null ends the draft. */
  setStairDraft: (id: Id, patch: StairParams | null) => void;
  /** Write the draft to the stair as one edit, and end it. */
  commitStairDraft: () => void;
  toolDefaults: ToolDefaults;
  setToolDefaults: <K extends keyof ToolDefaults>(kind: K, patch: Partial<ToolDefaults[K]>) => void;
  // --- revolve solids (the lathe verb) ---
  /** Create a revolve from a closed profile (default axis + full sweep); returns its id or null. */
  revolveProfile: (
    profileId: Id,
    opts?: { axisOrigin?: [number, number]; axisDir?: [number, number]; sweepAngle?: number },
  ) => Id | null;
  /** Set a revolve's fixed sweep angle (radians); clears any sweep-parameter binding. */
  setRevolveSweep: (revolveId: Id, sweep: number) => void;
  /** Bind (or clear) the 'angle' parameter driving a revolve's sweep. */
  setRevolveSweepParameter: (revolveId: Id, parameterId: Id | null) => void;
  /** Set a revolve's home storey (levelId); level-0 is stored implicitly. */
  setRevolveLevel: (revolveId: Id, levelId: Id) => void;
  /** Set a revolve's height offset above the level base (mm; 0 clears). */
  setRevolveBaseOffset: (revolveId: Id, mm: number) => void;
  /** Set (or clear with null) a revolve's organizational layer. */
  setRevolveLayer: (revolveId: Id, layerId: Id | null) => void;
  /** Set a revolve's renovation status ('existing' is stored implicitly). */
  setRevolveRenovation: (revolveId: Id, status: RenovationStatus) => void;
  /** Set how a floor plan draws revolves, sweeps, lofts and imported models (v105; null = follow the plan). One undo step. */
  setPlanDisplay: (ids: Id[], value: PlanDisplay | null) => void;
  /** Set the per-storey plan display rules of `ids` (v108; null or [] = none). Rules naming a missing storey are dropped. One undo step. */
  setPlanDisplayRules: (ids: Id[], rules: PlanDisplayRule[] | null) => void;
  deleteRevolve: (revolveId: Id) => void;
  /** Create a swept solid: the closed `profileId` cross-section along the open `railProfileId`. */
  sweepProfile: (profileId: Id, railProfileId: Id) => Id | null;
  deleteSweep: (sweepId: Id) => void;
  /** Create a lofted solid through ≥2 closed section profiles (bottom → top). */
  loftProfiles: (sectionProfileIds: Id[]) => Id | null;
  deleteLoft: (loftId: Id) => void;
  /** Select a revolve / sweep / loft as a unit (from the navigator), clearing other selections. */
  selectRevolve: (revolveId: Id) => void;
  selectSweep: (sweepId: Id) => void;
  selectLoft: (loftId: Id) => void;
  renameRevolve: (revolveId: Id, name: string) => void;
  renameSweep: (sweepId: Id, name: string) => void;
  renameLoft: (loftId: Id, name: string) => void;

  // --- imported 3D models (v61; external files flattened to embedded meshes) ---
  /** Import a model file SET (one model file + optional companion .mtl /
   *  textures, or a zip of an export folder) into the active Space at the plan
   *  origin. Resolves to the new record's id, or null with a notice on failure. */
  importModelFromFiles: (files: File[]) => Promise<Id | null>;
  selectImportedModel: (modelId: Id) => void;
  renameImportedModel: (modelId: Id, name: string) => void;
  /** Set the home storey (levelId); level-0 is stored implicitly. */
  setImportedModelLevel: (modelId: Id, levelId: Id) => void;
  /** Set the height offset above the level base (mm; 0 clears). */
  setImportedModelBaseOffset: (modelId: Id, mm: number) => void;
  /** Set (or clear with null) the organizational layer. */
  setImportedModelLayer: (modelId: Id, layerId: Id | null) => void;
  /** Set the renovation status ('existing' is stored implicitly). */
  setImportedModelRenovation: (modelId: Id, status: RenovationStatus) => void;
  /** Set both tilts (radians, about world X / Y; 0 clears). Re-keys the plan projection. */
  setImportedModelTilt: (modelId: Id, tiltX: number, tiltY: number) => void;
  /** Set the uniform scale factor on the stored mesh (> 0; 1 clears). */
  setImportedModelScale: (modelId: Id, factor: number) => void;
  /** Set (or clear with null) the whole-model surface material. */
  setImportedModelMaterial: (modelId: Id, materialId: Id | null) => void;
  deleteImportedModel: (modelId: Id) => void;
  // Baseline editing (act on a single vertex of a wall's baseline polyline).
  startMoveWallVertex: (wallId: Id, index: number, wallIds?: Id[]) => void;
  insertWallVertex: (wallId: Id, index: number) => void; // insert after index, then move it
  deleteWallVertex: (wallId: Id, index: number) => void;
  // Baseline-run editing (act on one segment baseline[i]→baseline[i+1]).
  insertWallSegmentNode: (wallId: Id, segIndex: number) => void; // split the wall at the run's midpoint, then move the new node

  // --- Offset and region combine commands (G34; slice offsetCombine.ts) ---
  /** A running Offset: the element, the typed distance (mm) and the side. Preview only until applied. */
  offset: { target: OffsetTarget; distance: number; flip: boolean } | null;
  /** The last applied offset distance (the next Offset starts from it). */
  lastOffsetDistance: number;
  startOffset: (target: OffsetTarget) => void;
  setOffsetDistance: (mm: number) => void;
  flipOffset: () => void;
  /** Add the offset copy (one undo step); a degenerate offset keeps the command running with a notice. */
  commitOffset: () => Id | null;
  cancelOffset: () => void;
  /** A pending region combine: the kept (first) region awaits the other operand's pick. */
  regionCombine: { op: RegionCombineOp; kind: RegionCombineKind; firstId: Id } | null;
  startRegionCombine: (op: RegionCombineOp, kind: RegionCombineKind, firstId: Id) => void;
  cancelRegionCombine: () => void;
  /** Union / subtract / intersect `otherIds` into `firstId` in one undo step; false (with a notice) when refused. */
  applyRegionCombine: (kind: RegionCombineKind, op: RegionCombineOp, firstId: Id, otherIds: Id[]) => boolean;

  // --- solid operations (Solid Element Operations; target body derived by CSG) ---
  /** A pending relate gesture: a chosen op + target awaiting an operator pick. */
  solidOpDraft: { operation: SolidOperation; targetId: Id; extrude?: SolidOpExtrude } | null;
  selectSolidOp: (opId: Id) => void;
  /** Arm the two-click gesture: next solid pick becomes the operator (like beginLink). */
  beginSolidOp: (operation: SolidOperation, targetId: Id, extrude?: SolidOpExtrude) => void;
  cancelSolidOp: () => void;
  /** Relate a target solid to operator(s) via an operation; null if invalid (cycle/missing). */
  addSolidOp: (operation: SolidOperation, targetId: Id, operatorIds: Id[], extrude?: SolidOpExtrude) => Id | null;
  /** Change an op's operation; `extrude` applies to a subtraction only (absent = plain). */
  changeSolidOpOperation: (opId: Id, operation: SolidOperation, extrude?: SolidOpExtrude) => void;
  removeSolidOp: (opId: Id) => void;

  // --- groups (organizational layer) ---
  selectGroup: (groupId: Id) => void;
  enterGroup: (groupId: Id) => void; // open a group as the editing context
  exitGroup: () => void; // step back out to the model
  enterTerrain: (terrainId: Id) => void; // open a terrain as the editing context
  exitTerrain: () => void; // step back out of a terrain to the model
  createGroupFromSelection: () => void; // group the selected edges' extrusions
  ungroupGroup: (groupId: Id) => void; // dissolve a group, baking geometry to world
  duplicateInstance: (groupId: Id) => void; // linked copy: new instance of the same def
  makeInstanceUnique: (groupId: Id) => void; // detach an instance to a private def so it can diverge
  /**
   * Freeze or unfreeze links (stage 13, decision 3): 'selection' = the links
   * of the selected edges, solids and objects; 'space' = every link of the
   * Space; `{ defId }` = the links of one object definition (every instance).
   * One undoable step; a notice says how many changed.
   */
  freezeLinks: (scope: LinkCommandScope, frozen: boolean) => void;
  /** Bake links: delete the links in scope, keep the geometry (one undoable step). */
  bakeLinks: (scope: LinkCommandScope) => void;
  copyInstanceToLevel: (groupId: Id, levelId: Id) => void; // linked copy onto another storey (same XY)
  renameGroup: (groupId: Id, name: string) => void;
  startMoveGroup: (groupId: Id) => void;
  /** World → active-context-local point conversion (identity at top level). */
  worldToActive: (p: [number, number]) => [number, number];
  /** Active-context-local → world point conversion (identity at top level). */
  activeToWorld: (p: [number, number]) => [number, number];

  // --- move command (CAD-style) ---
  move: MoveState | null;
  startMove: (edgeId: Id) => void;
  startMoveVertex: (point: [number, number]) => void;
  setMoveBase: (point: [number, number]) => void;
  // `vis` = what the pointer's tile draws (default: the live plan).
  moveCursor: (point: [number, number], constrain?: boolean, snapWorld?: number, refCandidates?: SnapEdge[], vis?: SnapVisibility) => void;
  setMoveDelta: (axis: 'x' | 'y', value: number) => void;
  // Toggle a persistent axis lock for the running move (arrow keys): tapping the
  // already-locked axis frees it, a different axis switches. Re-engages the cursor.
  toggleMoveAxisLock: (axis: 'x' | 'y') => void;
  /**
   * Commit the running move. `detach` (Alt held on the click) moves a wall node
   * on its own: by default every wall end sharing the node moves with it.
   */
  commitMove: (opts?: { detach?: boolean }) => void;
  cancelMove: () => void;
  // Move a whole (single or multi-kind) selection as one rigid body. `refs`
  // defaults to the current selection. Reuses the Move HUD + overlay. `copy`
  // moves a clone and leaves the original ("+ Copy"); `multi` keeps stamping an
  // incremental array of copies until Esc ("+ Multi", implies `copy`).
  startSelectionMove: (refs?: SelectionRefs, copy?: boolean, multi?: boolean) => void;

  // --- rotate selection command (3-click, rigid; mirrors rotate-reference) ---
  rotate: RotateState | null;
  startSelectionRotate: (refs?: SelectionRefs, copy?: boolean, multi?: boolean) => void;
  setRotateCursor: (point: [number, number]) => void;
  addRotatePoint: (point: [number, number]) => void;
  setRotateAngle: (value: number) => void;
  beginRotateKeyboard: () => void;
  commitRotate: () => void;
  cancelRotate: () => void;

  // --- mirror selection command (2-click axis; reflects across the line) ---
  mirror: MirrorState | null;
  startSelectionMirror: (refs?: SelectionRefs, copy?: boolean) => void;
  setMirrorCursor: (point: [number, number]) => void;
  addMirrorPoint: (point: [number, number]) => void;
  commitMirror: () => void;
  cancelMirror: () => void;

  // --- object-editor elevation tilt command (v59, 2-click: pivot then angle) ---
  objectTilt: ObjectTiltState | null;
  /** Arm the tilt gesture for `extrusionId` in the current elevation plane (no-op outside Front/Side). */
  startObjectTilt: (extrusionId: Id) => void;
  setObjectTiltCursor: (point: [number, number]) => void;
  addObjectTiltPoint: (point: [number, number]) => void;
  setObjectTiltAngle: (deg: number) => void;
  beginObjectTiltKeyboard: () => void;
  commitObjectTilt: () => void;
  cancelObjectTilt: () => void;

  // --- post-copy array (SketchUp *n / /n after a single Move/Rotate "+ Copy") ---
  copyArray: CopyArrayState | null;
  beginCopyArray: (mode: '*' | '/') => void; // enter the typing phase (from the hint)
  setCopyArrayValue: (value: string) => void; // digits typed into the count
  applyCopyArray: () => void; // commit the array (adds the remaining n-1 copies)
  cancelCopyArray: () => void; // dismiss (keep the single copy already placed)

  // The add-vertex (split edge) and divide commands live in SplitSlice (slices/split.ts).

  // --- push-pull command ---
  pushpull: PushPullState | null;
  startPushPull: (edgeId: Id) => void;
  startPushPullWallSegment: (wallId: Id, segIndex: number) => void;
  pushPullCursor: (point: [number, number], snapWorld?: number, refCandidates?: SnapEdge[], vis?: SnapVisibility) => void;
  setPushPullDistance: (value: number) => void;
  beginPushPullKeyboard: () => void;
  commitPushPull: () => void;
  cancelPushPull: () => void;

  // --- move-dimension command (reposition a link's dimension marker) ---
  moveDim: MoveDimState | null;
  startMoveDim: (linkId: Id) => void;
  moveDimCursor: (point: [number, number]) => void;
  setMoveDimOffset: (value: number) => void;
  beginMoveDimKeyboard: () => void;
  commitMoveDim: () => void;
  cancelMoveDim: () => void;

  // --- jog connector linking (post push-pull, when no shared parameter) ---
  jog: JogState | null;
  linkJogParameter: (parameterId: Id | null) => void; // null = leave flat, advance
  skipJog: () => void;
  cancelJog: () => void;

  // --- polygon draw command ---
  draw: DrawState | null;
  startDrawRegion: (shape?: DrawShape) => void;
  startDrawTerrain: (shape?: DrawShape) => void; // draw a terrain (site mesh) boundary
  startDrawHole: (extrusionId: Id) => void;
  /** Draw a new 2D filled region (poché area); boolean-editable, hole-capable. */
  startDrawFilledRegion: (shape?: DrawShape) => void;
  /** Draw a plan region (v73): an area of the active storey's plan with its own cut height. */
  startDrawPlanRegion: (shape?: DrawShape) => void;
  /** Room by outline (v85): draw a room's outline as a polygon or rectangle. */
  startDrawRoom: (shape?: DrawShape) => void;
  startDrawTextBox: (targetId?: Id) => void; // a text box (v112): for `targetId`, else a new note
  /** Change a plan region's cut height / view depth / outline (undoable); null deletes it. */
  updatePlanRegion: (id: Id, patch: Partial<Omit<PlanRegion, 'id' | 'levelId'>> | null) => void;
  /** Select a plan region as a unit (clears every other kind); null just clears. */
  selectPlanRegion: (id: Id | null) => void;
  /** Move one outline vertex of a plan region to `p` (one undo step). */
  movePlanRegionVertex: (id: Id, index: number, p: [number, number]) => void;
  /** Insert an outline vertex on edge `edgeIndex` (at `at`, else its midpoint); returns the new index. */
  insertPlanRegionVertex: (id: Id, edgeIndex: number, at?: [number, number]) => number | null;
  /** Delete one outline vertex (a region keeps at least 3); false when refused. */
  deletePlanRegionVertex: (id: Id, index: number) => boolean;
  /** Start a Move of one corner of a plan region's outline (the shared Move command). */
  startMovePlanRegionVertex: (id: Id, index: number) => void;
  /** Start a Push/pull of one edge of a plan region's outline. */
  startPushPullPlanRegion: (id: Id, segIndex: number) => void;
  /** Set a storey's plan view range (undoable); `undefined` clears a field to its default. */
  setLevelViewRange: (levelId: Id, patch: { cutHeight?: number; viewDepth?: number; viewTop?: number; showInSections?: boolean }) => void; // v110: showInSections
  /** Draw an area to **union** into the target region (Add area tool). */
  startRegionAdd: (target: RegionTarget) => void;
  /** Draw an area to **subtract** from the target region (Subtract area tool; supersedes holes). */
  startRegionSubtract: (target: RegionTarget) => void;
  /** Transient status/error line (e.g. a rejected boolean); shown in the StatusBar, auto-clears. */
  notice: string | null;
  setNotice: (message: string | null) => void;
  startDrawPolyline: () => void; // draw a standalone open path (2D linework)
  startDrawReferenceLine: () => void; // draw a construction / reference line (dashed datum, v56)
  startDrawWall: (siteKind?: SiteWallKind) => void; // draw a wall (polyline baseline + thickness); a fence or retaining wall with `siteKind` (v104)
  setDrawShape: (shape: DrawShape) => void; // switch the geometry method mid-draw (resets points)
  toggleDrawArc: () => void; // flip arc mode: place tangent-arc segments (point-by-point draw)
  addDrawPoint: (point: [number, number]) => void;
  setDrawCursor: (point: [number, number], constrain?: boolean, zoom?: number) => void;
  setDrawDelta: (axis: 'x' | 'y', value: number | null) => void;
  commitDrawPoint: () => void;
  commitDrawShape: () => void; // complete a rectangle / rotated rectangle
  removeLastDrawPoint: () => void;
  closeDraw: (override?: [number, number][], closed?: boolean) => void; // optional explicit corner loop; `closed` makes a polyline a filled loop
  cancelDraw: (step?: boolean) => void; // `step` (Escape) drops the points placed first; a tool that repeats stays armed

  // --- measure command (transient tape measure; never edits the model) ---
  measure: MeasureState | null;
  startMeasure: () => void;
  addMeasurePoint: (point: [number, number]) => void;
  toggleMeasureAxisLock: (axis: 'x' | 'y') => void; // arrow keys: lock/unlock an axis
  /**
   * The shared arrow-key axis lock of the drafting commands and handle drags
   * (state/axisLock.ts). Cleared when no such command is running.
   */
  axisLock: 'x' | 'y' | null;
  /** The handle being dragged (active frame), the lock's anchor while it is held; null otherwise. */
  axisLockAnchor: [number, number] | null;
  /** Lock to `axis`; a tap of the locked axis frees it. */
  toggleAxisLock: (axis: 'x' | 'y') => void;
  setAxisLockAnchor: (p: [number, number] | null) => void;
  setMeasureOrtho: (on: boolean) => void; // Shift held: dominant-axis lock
  setMeasureCursor: (point: [number, number]) => void;
  removeLastMeasurePoint: () => void;
  cancelMeasure: () => void;

  // --- terrain (site mesh) authoring (act on the open terrain context) ---
  contour: ContourState | null;
  startContour: () => void; // begin a contour on the active terrain (no-op if none open)
  addContourPoint: (point: [number, number]) => void;
  setContourCursor: (point: [number, number]) => void;
  setContourElevation: (z: number) => void; // elevation of the in-progress contour
  setContourClosed: (closed: boolean) => void;
  removeLastContourPoint: () => void;
  commitContour: () => void; // write the contour, re-arm a fresh one at the same Z
  cancelContour: () => void;

  spot: SpotState | null;
  startSpotPoints: () => void; // begin placing spot heights on the active terrain
  setSpotElevation: (z: number) => void; // elevation of the next placed point
  setSpotCursor: (point: [number, number]) => void;
  addSpotPoint: (point: [number, number]) => void; // commit one point, stay armed
  cancelSpot: () => void;

  region: RegionState | null;
  startRegion: () => void; // begin a material region on the active terrain
  addRegionPoint: (point: [number, number]) => void;
  setRegionCursor: (point: [number, number]) => void;
  setRegionMaterial: (materialId: Id) => void; // material for the in-progress region
  removeLastRegionPoint: () => void;
  commitRegion: () => void; // write the closed region, re-arm a fresh one
  cancelRegion: () => void;

  // Terrain edits (palette-driven; each a single undoable step).
  renameTerrain: (terrainId: Id, name: string) => void;
  deleteTerrain: (terrainId: Id) => void;
  assignTerrainLayer: (terrainId: Id, layerId: Id | null) => void;
  setTerrainLineType: (terrainId: Id, lineTypeId: Id | null) => void;
  setTerrainPen: (terrainId: Id, penId: Id | null) => void;
  /** Dev demo (`?demo=envelope`): the roof demo house on a sloping skewed lot with a height limit, setbacks and four elevations. */
  insertEnvelopeDemo: () => void;
  /** Mark a terrain as the existing (natural) or the finished ground (v93). */
  setTerrainGround: (terrainId: Id, kind: TerrainGroundKind) => void;
  /** How sections draw a terrain: merged into its sectionDisplay; a null field clears it (default). */
  setTerrainSectionDisplay: (terrainId: Id, patch: { [K in keyof TerrainSectionDisplay]?: TerrainSectionDisplay[K] | null }) => void;
  /** The site's maximum height above natural ground (mm, v93); null clears it. */
  setSiteMaxHeight: (terrainId: Id, mm: number | null) => void;
  /** One boundary edge's setback (v93): merged into the edge's; null clears it. */
  setSiteEdgeSetback: (terrainId: Id, edge: number, patch: SiteEdgeSetback | null) => void;
  setTerrainBoundaryElevation: (terrainId: Id, index: number, z: number) => void;
  setTerrainContourElevation: (terrainId: Id, contourId: Id, z: number) => void;
  deleteTerrainContour: (terrainId: Id, contourId: Id) => void;
  // Contour vertex editing (act on a single vertex of a contour).
  startMoveContourVertex: (terrainId: Id, contourId: Id, index: number) => void;
  startMoveBoundaryVertex: (terrainId: Id, index: number) => void;
  deleteTerrainHole: (terrainId: Id, holeIndex: number) => void; // remove a mesh void (fills back in)
  addBoundaryVertex: (terrainId: Id, index: number) => void; // split boundary segment `index`, then move the new vertex
  /** Remove one terrain boundary vertex; false when the boundary would drop below 3. */
  deleteBoundaryVertex: (terrainId: Id, index: number) => boolean;
  startPushPullTerrainBoundary: (terrainId: Id, segIndex: number, hole?: number) => void;
  addContourVertex: (terrainId: Id, contourId: Id, index: number) => void; // insert after index, then move it
  deleteContourVertex: (terrainId: Id, contourId: Id, index: number) => void;
  setTerrainPointElevation: (terrainId: Id, pointId: Id, z: number) => void;
  deleteTerrainPoint: (terrainId: Id, pointId: Id) => void;
  // Material regions (split the surface; palette-driven edits).
  setTerrainBaseMaterial: (terrainId: Id, materialId: Id | null) => void; // surface outside every region
  setTerrainRegionMaterial: (terrainId: Id, regionId: Id, materialId: Id) => void;
  setTerrainRegionRenovation: (terrainId: Id, regionId: Id, status: RenovationStatus | null) => void;
  /** v88: the region's site surface class; null = the default (landscaped). */
  setTerrainRegionSurfaceClass: (terrainId: Id, regionId: Id, surfaceClass: SurfaceClass | null) => void;
  /** v88: the region's finished level (mm) for cut and fill; null clears it. */
  setTerrainRegionFinishedLevel: (terrainId: Id, regionId: Id, level: number | null) => void;
  deleteTerrainRegion: (terrainId: Id, regionId: Id) => void;

  // --- reference-crop command (draw a mask polygon over an underlay) ---
  crop: CropState | null;
  startCrop: (referenceId: Id) => void; // draw a fresh outer ring (then holes)
  startCropHole: (referenceId: Id) => void; // add a hole to an existing clip
  addCropPoint: (point: [number, number]) => void; // world coords
  setCropCursor: (point: [number, number]) => void; // world coords
  removeLastCropPoint: () => void;
  finishCropRing: () => void; // commit the current ring (outer or hole) to the clip
  cancelCrop: () => void;

  // --- an underlay's boundary edited by its parts (slices/underlayEdit.ts; `ring` 0 = outer, then holes) ---
  startMoveReferenceVertex: (id: Id, ring: number, index: number) => void; // the shared Move, starting on the corner
  startMoveReferenceEdge: (id: Id, ring: number, edge: number) => void; // the shared Move: base point, then destination
  startPushPullReferenceEdge: (id: Id, ring: number, edge: number) => void;
  startSplitReferenceEdge: (id: Id, ring: number, edge: number) => void; // Add vertex: the split command
  deleteReferenceVertex: (id: Id, ring: number, index: number) => boolean; // false when refused (outer keeps 3)

  // --- set-origin command (re-origin a reference so a picked point becomes 0,0) ---
  setOrigin: SetOriginState | null;
  startSetOrigin: (referenceId: Id) => void;
  setOriginCursor: (point: [number, number]) => void; // world coords
  commitSetOrigin: (point: [number, number]) => void; // pick → translate so point lands on (0,0)
  cancelSetOrigin: () => void;

  // --- rotate-reference command (3-click: base pivot, start line, end line) ---
  rotateRef: RotateRefState | null;
  startRotateRef: (referenceId: Id) => void;
  addRotateRefPoint: (point: [number, number]) => void; // advance base → start → rotate → commit
  setRotateRefCursor: (point: [number, number]) => void; // live cursor (world)
  cancelRotateRef: () => void;

  // --- model edits ---
  createParallelLink: (referenceEdgeId: Id, dependentEdgeId: Id) => void;
  createRigidLink: (referenceEdgeId: Id, dependentEdgeId: Id) => void;
  flipLinkSide: (linkId: Id) => void;
  setLinkDimOffset: (linkId: Id, offset: number) => void; // move the dimension marker (display only)
  breakLink: (linkId: Id) => void;
  assignLinkParameter: (linkId: Id, parameterId: Id | null) => void;
  /** Edit a Fixed link's distance directly (rigid links rescale their offset vector). No-op while a variable/parameter drives it. */
  setLinkDistance: (linkId: Id, distance: number) => void;
  setParameterValue: (parameterId: Id, value: number) => void;
  addParameter: (name: string, value: number, kind?: ParameterKind) => Id; // create a named parameter
  renameParameter: (parameterId: Id, name: string) => void;
  deleteParameter: (parameterId: Id) => void; // no-op while anything uses it (parameterInUse)
  /** Set (null / empty = clear) a parameter's NAME-based formula over other parameters (v74). */
  setParameterExpr: (parameterId: Id, input: string | null) => void;
  // --- variables (v46; on one placed solid — or, v48, on a revolve editor's model) ---
  /** Create a variable; `binding` null = unbound named value (wired up later). */
  addVariable: (owner: VariableOwner, binding: VariableTarget | null, name?: string) => Id | null;
  setVariableValue: (owner: VariableOwner, varId: Id, value: number) => void;
  /** Set/clear a variable's calculation expression (v53); `input` is name-based, null clears. */
  setVariableExpr: (owner: VariableOwner, varId: Id, input: string | null) => void;
  /** Set/clear a variable's floor/ceiling limit (v54); `input` is name-based, null clears. */
  setVariableLimit: (owner: VariableOwner, varId: Id, which: 'min' | 'max', input: string | null) => void;
  /** Hide/show a variable in a placed solid's properties (v55); authored in the editor. */
  setVariableHidden: (owner: VariableOwner, varId: Id, hidden: boolean) => void;
  renameVariable: (owner: VariableOwner, varId: Id, name: string) => void;
  deleteVariable: (owner: VariableOwner, varId: Id) => void; // bakes the driven value where a fixed slot exists
  /** Wire an existing variable to one more target (steals the slot's current driver). */
  bindVariable: (owner: VariableOwner, varId: Id, binding: VariableTarget) => void;
  /** Remove one binding, baking the driven value where a fixed slot exists. */
  unbindVariable: (owner: VariableOwner, varId: Id, binding: VariableTarget) => void;
  /** Set an arc edge's fixed sweep (radians); clears any radius/sweep parameter binding. */
  setEdgeSweep: (edgeId: Id, sweep: number) => void;
  /** Set an arc edge's fixed radius (mm) → recomputed sweep; clears parameter bindings. */
  setEdgeRadius: (edgeId: Id, radius: number) => void;
  /** Bind (or clear) the parameter driving an arc edge's radius. */
  setEdgeRadiusParameter: (edgeId: Id, parameterId: Id | null) => void;
  /** Bind (or clear) the parameter driving an arc edge's sweep (angle). */
  setEdgeSweepParameter: (edgeId: Id, parameterId: Id | null) => void;
  moveEdge: (edgeId: Id, delta: [number, number]) => void;
  setExtrusionHeight: (extrusionId: Id, height: number) => void;
  setExtrusionBaseOffset: (extrusionId: Id, offset: number) => void; // bottom Z relative to the home storey
  /** Statutory area class (v65; 'living' = GFA-counted default, clears the field). */
  setExtrusionAreaClass: (extrusionId: Id, areaClass: AreaClass) => void;
  /** v88: the solid's site surface class; null = the default (building footprint on the ground level). */
  setExtrusionSurfaceClass: (extrusionId: Id, surfaceClass: SurfaceClass | null) => void;
  /** Building/dwelling label (v68; empty = unassigned, clears the field). */
  setExtrusionBuilding: (extrusionId: Id, building: string) => void;
  setExtrusionTaper: (extrusionId: Id, angle: number) => void; // draft angle in radians; 0 = straight prism
  /** Replace a solid's hinge+lean (v59) wholesale, or clear it (`null`/angle 0 = plumb). */
  setExtrusionTilt: (extrusionId: Id, tilt: Extrusion['tilt'] | null) => void;
  /** Set just the lean angle (radians); defaults a hinge from the profile if none exists yet. 0 = plumb (clears the field). */
  setExtrusionTiltAngle: (extrusionId: Id, angle: number) => void;
  /** Set the hinge height above the solid's base plane (mm); no-op if no tilt exists yet. */
  setExtrusionTiltPivotZ: (extrusionId: Id, pivotZ: number) => void;

  // --- persistence / history ---
  undo: () => void;
  redo: () => void;
  exportJson: () => string;
  /**
   * Stage 13 idle verify, run now: the commit passes on the model on screen,
   * scoped and in full, must agree; a difference lands the full result as a
   * "Links settled" step (and is logged in dev builds), and warnings that
   * differ from a full measure are replaced. Save runs it first ("settle
   * before save"). A model already verified costs nothing.
   */
  settleLinks: () => void;
  /** What a save of the workspace is the JSON of (exportJson stringifies it; the parts save cuts it up). */
  exportSaveObject: () => Record<string, unknown>;
  loadJson: (json: string) => void;
  /** loadJson on an already parsed save (a parts save is assembled as an object). The object is consumed. */
  loadSaveObject: (raw: unknown) => void;
  resetToSample: () => void;
}

/**
 * Structural equality, structural sharing and the commit ChangeSet live in
 * core (changeSet.ts, incremental scale stage 2); re-exported here for the
 * callers and tests that import them from the store.
 */
export { sameModelData, shareUnchanged } from '@core/changeSet';

/**
 * The tiles a file without saved tiles opens on: the 2D plan alone, in one
 * pane (the app's default layout, 2026-11-08). Fixed, so the same file
 * always opens the same way, whatever layout the previous file or an editor
 * left behind.
 */
export const FILE_DEFAULT_LAYOUT: ViewportLayout = '2d';

/**
 * The views an edit removed from under the tiles (a purge, a delete): which
 * view the live 2D tile, the 3D tile and the view settings showed, and the
 * model the edit left. Undoing exactly that edit shows them again, so the tile
 * and the Properties rail come back to the restored view together.
 */
let goneShown: {
  after: SceneModel;
  viewId: Id | null;
  view3dId: Id | null;
  settingsViewId: Id | null;
} | null = null;

/** Freeze a value and everything under it (dev builds: catches an in-place edit of a shared snapshot). */
const deepFreeze = (x: unknown): void => {
  if (!x || typeof x !== 'object' || Object.isFrozen(x) || ArrayBuffer.isView(x)) return;
  Object.freeze(x);
  for (const v of Object.values(x)) deepFreeze(v);
};

/**
 * The draft a commit edits: a deep clone of the model, except the opening type
 * table (v81), whose entries are shared by reference with the model (and every
 * history step). A snapshot is up to a few hundred KB and is only ever
 * replaced whole (setOpeningType, stampOpeningType, syncOpeningTypes, paste),
 * so cloning it on every step would only grow the undo history. Dev builds
 * freeze the shared entries so an in-place edit fails loudly.
 */
export const cloneForEdit = (model: SceneModel): SceneModel => {
  const { openingTypes, ...rest } = model;
  const draft = structuredClone(rest) as SceneModel;
  if (openingTypes) {
    if (import.meta.env.DEV) for (const t of Object.values(openingTypes)) deepFreeze(t);
    draft.openingTypes = { ...openingTypes };
  }
  return draft;
};

/**
 * Run a commit's transform (incremental scale, stage 4): on a copy-on-write
 * draft (commitDraft.ts), recording the ids it draws into `ids` so the tap
 * and the shadow check can replay it.
 *
 * A transform the draft cannot run (it hands a draft to structuredClone, keeps
 * one past the commit, or both writes and replaces the draft) falls back to a
 * full clone, so the edit still lands: the rerun gets the ids the failed
 * attempt drew, then fresh ones from the outer source. Vitest leaves the
 * fallback off (draftFallbackEnabled) so such a transform fails its test.
 *
 * Transform contract this relies on: anything a transform does to its
 * closure must give the same result when the transform runs twice. Assign
 * results (`id = createX(m)`), or reset a collector at the top of the closure
 * (`ids.length = 0`) before pushing into it.
 */
export const runCommitTransform = (
  model: SceneModel,
  transform: (m: SceneModel) => SceneModel,
  ids: Id[],
  label?: string,
): SceneModel => {
  try {
    return recordingIds(() => draftTransform(model, transform), ids).value;
  } catch (e) {
    if (!isDraftFailure(e) || !draftFallbackEnabled()) throw e;
    console.error(`commit "${label ?? 'unlabeled'}": the transform failed on the copy-on-write draft, retried on a full clone`, e);
    const drawn = [...ids];
    ids.length = 0;
    // The recorder sits inside the replay so it records the replayed ids too.
    return withIdReplay(drawn, () => recordingIds(() => transform(cloneForEdit(model)), ids).value);
  }
};

/**
 * Store middleware for the selection table (G35): every write, from a slice's
 * `set` or from `useStore.setState`, passes through `syncSelectionPatch`, so
 * the `selection` record and the legacy `selected*Id` mirrors never drift apart.
 */
const withSelectionSync =
  (config: StateCreator<AppState>): StateCreator<AppState> =>
  (set, get, api) => {
    const synced = ((partial: AppState | Partial<AppState> | ((s: AppState) => AppState | Partial<AppState>), replace?: boolean) =>
      set(
        (prev) => syncSelectionPatch(prev, typeof partial === 'function' ? partial(prev) : partial) as AppState,
        replace as false,
      )) as typeof set;
    api.setState = synced;
    return config(synced, get, api);
  };

// ---------------------------------------------------------------- gestures (incremental scale, stage 11)

/** What a commit did: landed a step, changed nothing, or was refused. */
type CommitOutcome = 'committed' | 'unchanged' | 'refused';

/** One preview frame's run of a gesture transform from the gesture's base. */
interface PreviewRun {
  transform: (m: SceneModel) => SceneModel;
  transformed: SceneModel;
  ids: Id[];
  next: SceneModel;
  refusal: string | null;
}

/** A gesture end's commit: from the gesture's base, with the shown preview and maybe its last run. */
interface CommitFrom {
  base: SceneModel;
  history: History;
  shown: SceneModel;
  pre: PreviewRun | null;
}

/** The live preview of a slider or scrub gesture (gesture.ts). */
interface GesturePreview {
  key: string;
  label?: string;
  unhosted?: readonly Id[];
  /** The committed model and history the gesture started from. */
  base: SceneModel;
  history: History;
  /** The model the store shows now (the last preview frame, or the base). */
  shown: SceneModel;
  /** The newest transform not yet run by a frame. */
  pending: ((m: SceneModel) => SceneModel) | null;
  /** The newest transform. */
  latest: (m: SceneModel) => SceneModel;
  /** The inGesture call that gave `latest` (commits in one call compose). */
  tick: number;
  /** That call's transforms in order: `latest` runs them in a loop, so thousands of elements nest no calls. */
  steps: ((m: SceneModel) => SceneModel)[];
  /** The last frame's run, and the last one the pipeline accepted. */
  computed: PreviewRun | null;
  lastGood: PreviewRun | null;
  cancelFrame: (() => void) | null;
  notice: string | null;
}

let gesturePreview: GesturePreview | null = null;

// ---------------------------------------------------------------- idle verify (incremental scale, stage 13)

/** What the idle verify found since the last reset (tests, the stress driver, dev). */
export const idleVerifyStats = { runs: 0, diffs: 0, settled: 0, warningFixes: 0, unstable: 0, lastMs: 0, lastDiffs: [] as string[] };
export const resetIdleVerifyStats = (): void => {
  Object.assign(idleVerifyStats, { runs: 0, diffs: 0, settled: 0, warningFixes: 0, unstable: 0, lastMs: 0, lastDiffs: [] });
};
/** The last model the idle verify found settled, and the last model a "Links settled" step made. */
let verifiedModel: SceneModel | null = null;
let settledBy: SceneModel | null = null;

/**
 * The committed model: the store's model, or, while a gesture preview is on
 * the canvas, the model the gesture started from. Save, the unsaved-changes
 * check and anything that must never persist a preview read this.
 */
export const committedModel = (s: Pick<AppState, 'model'>): SceneModel =>
  gesturePreview && gesturePreview.shown === s.model ? gesturePreview.base : s.model;

/** True while a gesture preview is on the canvas. */
export const gesturePreviewActive = (): boolean => gesturePreview !== null && gesturePreview.shown === useStore.getState().model;

/** Where a Freeze, Unfreeze or Bake links command applies (stage 13, decision 3). */
export type LinkCommandScope = 'selection' | 'space' | { defId: Id };

export const useStore = create<AppState>()(withSelectionSync((set, get) => {
  /**
   * Apply a pure model transform, resolve, and record history. An edit that
   * leaves the model as it was (a refused drop, a rename to the same name)
   * records no undo step and keeps the model reference (the attempt is still
   * logged as an action event).
   *
   * `ctx` (incremental scale stage 11) is a gesture's end: the commit starts
   * from the gesture's base model and history instead of the store's current
   * ones (the store shows the preview), may reuse the last preview frame's
   * transform result and passes (`pre`), and keeps the identity of the
   * records the preview already shows where the data is equal.
   * `opts.coalesceKey` merges this commit into the step the previous commit
   * with the same key made (gesture.ts).
   */
  /**
   * The link and glue warnings of a model (stage 12 behaviour fix 6): undo and
   * redo restore a model by pointer and never run the passes, and up to stage
   * 11 they kept the warnings of the last commit, so the list could name
   * links the restored model satisfies, or miss ones it breaks. They now set
   * the warnings of the model they restore (one walk of the links and glues).
   */
  const warningsOf = modelWarnings;

  const commitCore = (
    transform: (m: SceneModel) => SceneModel,
    label?: string,
    opts?: CommitOptions,
    ctx?: CommitFrom,
  ): CommitOutcome => {
    const model = ctx ? ctx.base : get().model;
    const history = ctx ? ctx.history : get().history;
    // Phase timings for the scale baseline (commitProfile.ts): `lap` is a no-op
    // unless a profiler is installed, so a normal commit pays one null check.
    const prof = activeCommitProfile();
    const lap = prof ? prof.lap : (_phase: CommitPhase) => {};
    // Dev builds and tests freeze every model a commit starts from (stops at
    // frozen objects, so it costs what the last step made): a write into a
    // record history shares then throws where it happens.
    freezeModel(model);
    lap('freeze');
    // Commit tap (commitTap.ts, stage 3): the equivalence harness's seam. One
    // null check when absent; with it, the model is copied whole before the
    // draft is made (so a write into the base shows), and the transformed
    // draft is copied before the passes run.
    const tap = activeCommitTap();
    const verify = verifyCommitsEnabled();
    const pristine = tap ? structuredClone(model) : null;
    lap('clone');
    // The transform runs on a copy-on-write draft (incremental scale stage 4,
    // commitDraft.ts): only what it writes is copied, the rest stays the base
    // model's own. The ids it draws are recorded so the tap, the shadow check
    // and the fallback can replay it. A gesture end may hand in the preview
    // frame's run of this same transform from this same base.
    const pre = ctx?.pre ?? null;
    const tapIds: Id[] = pre ? [...pre.ids] : [];
    const transformed = pre ? pre.transformed : runCommitTransform(model, transform, tapIds, label);
    lap('transform');
    const tapped = tap ? structuredClone(transformed) : null;
    const tapRecord = (r: Pick<CommitTapRecord, 'refusal' | 'unchanged' | 'changes'>): CommitTapRecord => {
      let next = 0;
      const replaySource = (prefix: string): Id => {
        if (next >= tapIds.length) throw new Error(`commit tap: the replayed transform asked for more ids than the commit drew (${prefix})`);
        return tapIds[next++];
      };
      return {
        label,
        before: model,
        pristine: pristine!,
        transformed: tapped!,
        replay: () => withIdSource(replaySource, () => transform(structuredClone(pristine!))),
        unhosted: opts?.unhosted,
        historyless: opts?.history === false,
        passes: opts?.history !== false || opts?.passes === true,
        after: get().model,
        linkWarnings: get().linkWarnings,
        glueWarnings: get().glueWarnings,
        historyBefore: history,
        historyAfter: get().history,
        ...r,
      };
    };
    // Stage 17: what the transform wrote (the draft's patches). Its fresh
    // tables are this commit's own: the passes' writer takes them without a
    // second copy and the finish compare checks only the written ids. The
    // writer then writes into them, so the shadow check reads copies of them
    // made before the passes.
    const passesRun = !(opts?.history === false) || opts?.passes === true;
    const report = !pre && passesRun ? transformReportOf(transformed) : null;
    let verifyInput = transformed;
    if (verify && report && report.written.size) {
      const copy = { ...(transformed as unknown as Record<string, unknown>) };
      for (const k of report.written.keys()) copy[k] = copyTable(copy[k] as Record<string, unknown>);
      verifyInput = copy as unknown as SceneModel;
    }
    const shadow = (refusal: string | null, unchanged: boolean, result: SceneModel, changes: ChangeSet | null) => {
      if (!verify) return;
      const diffs = verifyCommit({ before: model, transformed: verifyInput, unhosted: opts?.unhosted, refusal, unchanged, result, changes });
      if (!diffs.length) return;
      const msg = `verifyCommits: commit "${label ?? 'unlabeled'}" differs from the full-clone commit: ${diffs.join('; ')}`;
      if (import.meta.env.MODE === 'test') throw new Error(msg);
      console.error(msg);
    };
    // A gesture end that does not land shows the base again.
    const showBase = () => {
      if (ctx && get().model !== model) set({ model });
    };
    // The passes (core/commitPipeline.ts, same order as always): calculated
    // parameters, stair fit, tag prune, member variables, glue, the link
    // solver, member reposition, wall hosts, opening reprojection. They write
    // through a ModelWriter (private copies), never into `transformed`. An
    // edit that leaves an opening without room is refused whole, with a notice.
    // A history-less commit (incremental scale stage 4) is an out-of-band
    // write: it skips the passes, records no undo step and leaves the link
    // warnings alone, exactly like the direct model write it replaces, but it
    // runs on the draft and emits its ChangeSet like any commit. With
    // `passes: true` (stage 12, the parameter resolve on a Space switch) it
    // runs the passes and sets the warnings, still with no undo step.
    const historyless = opts?.history === false;
    const passes = !historyless || opts?.passes === true;
    const ran = !passes
      ? { next: transformed, refusal: null, privateTables: undefined, writtenOnly: undefined, edgeIds: null }
      : pre
        ? { next: pre.next, refusal: pre.refusal, privateTables: undefined, writtenOnly: undefined, edgeIds: null }
        : runCommitPasses(model, transformed, { unhosted: opts?.unhosted, lap, scoped: true, transformReport: report });
    const { next, refusal } = ran;
    if (refusal) {
      get().setNotice(refusal);
      showBase();
      prof?.end({ label, refused: true, unchanged: false, before: model, after: model });
      shadow(refusal, true, model, null);
      tap?.(tapRecord({ refusal, unchanged: true, changes: null }));
      return 'refused';
    }
    // A no-op edit keeps the model reference and the history as they are, so
    // one Ctrl+Z always undoes a visible change (the attempt is still logged).
    // The finish compare (shareUnchanged) hands every data-equal record its
    // old identity back and names what changed (the ChangeSet); since stage 4
    // it skips every table the edit left as the same object, so it costs the
    // tables the edit touched. The change log and the action log read it.
    const shared = shareUnchanged(model, next, { privateTables: ran.privateTables, writtenOnly: ran.writtenOnly });
    lap('shareUnchanged');
    const unchanged = shared.same;
    if (passes) shadow(null, unchanged, shared.model, shared.changes);
    // Stage 17: the link solver's memo may compare only the edges this commit
    // wrote on the next commit from the model it leaves (data-equal tables:
    // the committed one, or the base when nothing changed).
    if (ran.edgeIds) followSolvedEdges((unchanged ? model : shared.model).edges, ran.edgeIds);
    if (unchanged) showBase();
    else {
      // A gesture end: the records the preview shows keep their identity
      // where the data is equal, so the views see no change on release.
      let result = shared.model;
      let logFrom = model;
      let logChanges = shared.changes;
      if (ctx && ctx.shown !== model) {
        const kept = shareUnchanged(ctx.shown, shared.model);
        result = kept.same ? ctx.shown : kept.model;
        logFrom = ctx.shown;
        logChanges = kept.changes;
      }
      freezeModel(result);
      // Consistency check: links the solver could not satisfy (over-determined /
      // conflicting constraints) are surfaced, never silently wrong.
      const violations = passes ? scopedLinkViolations(result, { from: logFrom, changes: logChanges }) : [];
      lap('linkViolations');
      const linkWarnings = violations.length > 0 ? violations : null;
      // Glues the solver left open (stage 12 fix 3): reported, never moved.
      const glued = passes ? scopedGlueViolations(result, { from: logFrom, changes: logChanges }) : [];
      const glueWarnings = glued.length > 0 ? glued : null;
      const conflicts = passes ? sharedDefConflicts(result) : [];
      const sharedDefWarnings = passes ? (conflicts.length ? conflicts : null) : get().sharedDefWarnings;
      // Coalescing (stage 11): the same key, nothing else since, within the window.
      const key = historyless ? undefined : opts?.coalesceKey;
      const c = coalesce;
      const merge =
        key !== undefined &&
        c !== null &&
        c.key === key &&
        c.model === model &&
        c.history === history &&
        history.past.length > 0 &&
        gestureNow() - c.at <= COALESCE_WINDOW_MS;
      if (merge) gestureStats.coalesced++;
      const start = merge ? history.past[history.past.length - 1] : null;
      const back = start ? shareUnchanged(start, result) : null;
      if (start && back?.same) {
        // The merged step lands where it started: drop the step.
        coalesce = null;
        set({ model: start, history: { past: history.past.slice(0, -1), future: [] }, linkWarnings, glueWarnings, sharedDefWarnings });
      } else if (historyless) {
        if (logFrom === get().model) announceCommitChanges(logFrom, result, logChanges, label);
        set(passes ? { model: result, linkWarnings, glueWarnings, sharedDefWarnings } : { model: result });
      } else {
        if (logFrom === get().model) announceCommitChanges(logFrom, result, logChanges, label);
        const nextHistory: History = merge
          ? { past: history.past, future: [] }
          : { past: [...history.past, model].slice(-MAX_HISTORY), future: [] };
        coalesce = key !== undefined ? { key, model: result, history: nextHistory, at: gestureNow() } : null;
        set({ model: result, history: nextHistory, linkWarnings, glueWarnings, sharedDefWarnings });
      }
      lap('set');
    }
    // P1 trajectory log: one ActionEvent per commit — the flywheel's raw data.
    // Gated (off in tests / until App.tsx enables it) and guarded: capture may
    // never break an edit; losing an event row is always the lesser failure.
    if (isActionLogEnabled()) {
      try {
        recordActionEvent({
          label: label ?? 'unlabeled',
          spaceId: get().activeSpaceId ?? null,
          schema: next.version,
          touched: changeSetTouched(shared.changes),
        });
      } catch {
        // Swallow — see above.
      }
      lap('actionLog');
    }
    prof?.end({ label, refused: false, unchanged, before: model, after: unchanged ? model : shared.model, changes: shared.changes });
    tap?.(tapRecord({ refusal: null, unchanged, changes: shared.changes }));
    return unchanged ? 'unchanged' : 'committed';
  };

  // ------------------------------------------------------------ gestures (stage 11)
  // Coalescing: the key, model and history the last keyed commit left.
  let coalesce: { key: string; model: SceneModel; history: History; at: number } | null = null;

  /** The preview still owns the canvas: nothing else replaced the model or the history. */
  const previewLive = (p: GesturePreview): boolean => get().model === p.shown && get().history === p.history;

  /**
   * One preview frame: the newest transform of the gesture from its base,
   * through the whole pipeline, with no history. A refused frame keeps the
   * last accepted one on screen (the notice says why).
   */
  const runPreviewFrame = (frameTime?: number): void => {
    const p = gesturePreview;
    if (!p) return;
    p.cancelFrame = null;
    if (!previewLive(p)) {
      gesturePreview = null;
      return;
    }
    const t = p.pending;
    if (!t) return;
    p.pending = null;
    gestureStats.frames++;
    gestureStats.previewPipelines++;
    noteGesturePipeline(frameTime);
    const ids: Id[] = [];
    const transformed = runCommitTransform(p.base, t, ids, p.label);
    const { next, refusal } = runCommitPasses(p.base, transformed, { unhosted: p.unhosted, scoped: true });
    const run: PreviewRun = { transform: t, transformed, ids, next, refusal };
    p.computed = run;
    if (refusal) {
      if (p.notice !== refusal) {
        p.notice = refusal;
        get().setNotice(refusal);
      }
      return;
    }
    p.lastGood = run;
    const shared = shareUnchanged(p.base, next);
    const target = shared.same ? p.base : shared.model;
    if (target === p.shown) return;
    let shown = target;
    let changes: ChangeSet | null = null;
    if (target !== p.base) {
      if (p.shown === p.base) changes = shared.changes;
      else {
        // Early cutoff against the last frame: records equal to what is shown keep their identity.
        const kept = shareUnchanged(p.shown, target);
        if (kept.same) return;
        shown = kept.model;
        changes = kept.changes;
      }
    }
    freezeModel(shown);
    if (changes) announceCommitChanges(p.shown, shown, changes, p.label);
    p.shown = shown;
    set({ model: shown });
  };

  /** A commit made inside `inGesture`: becomes the gesture's newest transform. */
  const previewTick = (key: string, transform: (m: SceneModel) => SceneModel, label?: string, opts?: CommitOptions): void => {
    gestureStats.ticks++;
    if (gesturePreview && !previewLive(gesturePreview)) {
      gesturePreview.cancelFrame?.();
      gesturePreview = null;
    }
    if (gesturePreview && gesturePreview.key !== key) endPreview(null);
    const tick = gestureTick();
    let p = gesturePreview;
    if (!p) {
      const { model, history } = get();
      freezeModel(model);
      p = {
        key,
        label,
        unhosted: opts?.unhosted,
        base: model,
        history,
        shown: model,
        pending: null,
        latest: transform,
        tick,
        steps: [transform],
        computed: null,
        lastGood: null,
        cancelFrame: null,
        notice: null,
      };
      gesturePreview = p;
    } else if (p.tick === tick) {
      // A second commit in the same tick: compose, in order, into one transform.
      const { steps } = p;
      const count = steps.push(transform);
      transform = (m) => {
        for (let i = 0; i < count; i++) m = steps[i](m);
        return m;
      };
    } else p.steps = [transform];
    p.latest = transform;
    p.pending = transform;
    p.tick = tick;
    p.label = label ?? p.label;
    p.unhosted = opts?.unhosted ?? p.unhosted;
    if (!p.cancelFrame) p.cancelFrame = schedulePreviewFrame(runPreviewFrame);
  };

  /** Commit the gesture's newest transform from its base as one ordinary commit. */
  const finishPreview = (p: GesturePreview): void => {
    gestureStats.ends++;
    const ctx = (run: PreviewRun | null): CommitFrom => ({ base: p.base, history: p.history, shown: p.shown, pre: run });
    const reuse = p.computed && p.computed.transform === p.latest ? p.computed : null;
    if (reuse) gestureStats.endReused++;
    else {
      gestureStats.endPipelines++;
      noteGesturePipeline();
    }
    const opts: CommitOptions = { unhosted: p.unhosted, coalesceKey: p.key };
    const out = commitCore(p.latest, p.label, opts, ctx(reuse));
    // Refused at the end: keep the last value the pipeline accepted, as the
    // per-tick commits did (each refused tick kept the one before).
    if (out === 'refused' && p.lastGood && p.lastGood.transform !== p.latest) commitCore(p.lastGood.transform, p.label, opts, ctx(p.lastGood));
  };

  const endPreview = (key: string | null, opts?: GestureEndOptions): void => {
    const p = gesturePreview;
    if (p && (key === null || p.key === key)) {
      gesturePreview = null;
      p.cancelFrame?.();
      p.cancelFrame = null;
      if (previewLive(p)) {
        if (opts?.cancel) {
          gestureStats.cancels++;
          if (get().model !== p.base) set({ model: p.base });
        } else finishPreview(p);
      }
    }
    if (opts?.close && coalesce && (key === null || coalesce.key === key)) coalesce = null;
  };
  installGestureEnd(endPreview);

  /**
   * The store's commit: inside a gesture tick it previews (stage 11); any
   * other commit first ends a running preview, so the preview lands as its
   * own undo step before this edit.
   */
  const commit = (transform: (m: SceneModel) => SceneModel, label?: string, opts?: CommitOptions): void => {
    const key = gestureScope();
    if (key !== null && opts?.history !== false) {
      previewTick(key, transform, label, opts);
      return;
    }
    if (gesturePreview) endPreview(null);
    commitCore(transform, label, opts);
  };

  /**
   * Reapply a loaded file's session snapshot (v44): the whole window
   * arrangement (viewport layout + split, Properties panel, open Resources
   * windows — the Viewspace tuple, v45), the applied views (which
   * re-materialize their bundles), then the LIVE display context — which wins
   * over what the views applied, because it is what was actually on screen at
   * save time (a user can tweak layers/filter after activating a view). Stale
   * ids are validated and dropped. Cameras park in `pendingCamera*` until
   * CameraSync / CameraSync3D mount.
   */
  const applySession = (session: SessionSnapshot) => {
    // Layout + split + panel go through their setters so their localStorage
    // persistence stays consistent with a manual change.
    const classicLayout =
      session.layout === '2d' || session.layout === '3d' || session.layout === 'split-h' || session.layout === 'split-v';
    if (classicLayout) get().setViewportLayout(session.layout as ViewportLayout);
    if (typeof session.splitFraction?.h === 'number') get().setSplitFraction('h', session.splitFraction.h);
    if (typeof session.splitFraction?.v === 'number') get().setSplitFraction('v', session.splitFraction.v);
    if (typeof session.showSettingsPanel === 'boolean' && get().showSettingsPanel !== session.showSettingsPanel)
      get().toggleSettingsPanel();
    if (session.resourceWindows) {
      // Merge only the window ids this build knows; foreign keys are ignored.
      const next = { ...get().resourceWindows };
      for (const key of Object.keys(next) as (keyof typeof next)[]) {
        if (typeof session.resourceWindows[key] === 'boolean') next[key] = session.resourceWindows[key];
      }
      set({ resourceWindows: next });
    }
    const model = get().model;
    // The model's own views (a 2D drawing's view comes back with its drawing, below).
    const modelView = (id: Id | null | undefined) => !!id && !!model.views[id] && !model.views[id].itemId;
    if (modelView(session.viewId)) get().setActiveView(session.viewId!);
    if (modelView(session.view3dId)) get().setActiveView3d(session.view3dId!);
    set({
      ...(session.levelId && model.levels[session.levelId] ? { activeLevelId: session.levelId } : {}),
      hiddenLayerIds: Object.fromEntries(
        (session.hiddenLayers ?? []).filter((id) => model.layers[id]).map((id) => [id, true]),
      ),
      activeRenovationFilterId:
        session.renovationFilterId && model.renovationFilters[session.renovationFilterId]
          ? session.renovationFilterId
          : null,
      activeStyle3dId: session.style3dId && model.styles3d[session.style3dId] ? session.style3dId : null,
      // The working copy's link, layer preset and scale (S7); older files
      // keep what opening their views set.
      ...(modelView(session.settingsViewId) ? { settingsViewId: session.settingsViewId } : {}),
      ...('layerPresetId' in session
        ? {
            workingLayerPresetId:
              session.layerPresetId && model.layerPresets[session.layerPresetId] ? session.layerPresetId : null,
          }
        : {}),
      ...(typeof session.scale === 'number' && session.scale > 0
        ? { workingScale: session.scale }
        : 'scale' in session
          ? { workingScale: null }
          : {}),
      ...('trace' in session
        ? { workingTrace: session.trace && validTrace(session.trace, get().spaces, get().activeSpaceId) ? session.trace : null }
        : {}),
      itemTraces: Object.fromEntries(
        Object.entries(session.itemTraces ?? {}).filter(([sid, t]) => validTrace(t, get().spaces, sid)),
      ),
      pendingCamera2d: session.camera ?? null,
      pendingCamera3d: session.camera3d ?? null,
    });
    // The view tiles (S5) last, over what the views routed: the saved tree,
    // items and focus, each tile with its own camera (then the shared session
    // cameras stand down). Items the file no longer has fall back to the plan.
    if (session.tiles && get().applyTileLayout(session.tiles.layout, session.tiles.cameras ?? {})) {
      if (Object.keys(get().pendingTileCameras).length) set({ pendingCamera2d: null, pendingCamera3d: null });
    } else if (classicLayout) {
      // A session saved before the tiles: the views above were routed to the
      // focused tile like any open, so put the classic arrangement back.
      get().setViewportLayout(session.layout as ViewportLayout);
    }
    // The Navigator tab (S10); setNavTab ignores a tab this build does not know.
    if (typeof session.navTab === 'string') useDisplayPrefs.getState().setNavTab(session.navTab as NavTab);
  };

  /**
   * Reopen the item that was open at save time (S10), over the model's context
   * `applySession` just put back. Opening it parks the model's working copy,
   * whose cameras were read from canvases that never showed this file, so the
   * saved ones replace them; the item then takes its own saved tiles. A stale
   * id (the item is gone) leaves the file on the model.
   */
  const reopenItem = (session: SessionSnapshot) => {
    const item = session.openItem;
    const hostId = hostSpaceIdOf(get());
    if (!item || typeof item.id !== 'string' || item.id === hostId || !get().spaces[item.id]) return;
    if (!get().openItem({ id: item.id })) return;
    const wc = get().workingCopies[hostId];
    if (wc) {
      const tileCameras: Record<string, TileCameras> = {};
      for (const [id, c] of Object.entries(session.tiles?.cameras ?? {})) if (wc.tiles.tiles[id] && c) tileCameras[id] = c;
      set({
        workingCopies: {
          ...get().workingCopies,
          [hostId]: { ...wc, camera2d: session.camera ?? null, camera3d: session.camera3d ?? null, tileCameras },
        },
      });
    }
    // The view the item showed (the drawing's, in the model's list since v115): its 2D tiles name it,
    // and the shared view must too, or the tiles fall back to the plain drawing. Read before the tiles apply.
    const saved = item.tiles ? validLayout(item.tiles.layout) : null;
    const views = Object.fromEntries(viewsOfDrawing(hostModelOf(get()), get().activeSpaceId).map((v) => [v.id, v]));
    const f = saved?.tiles[saved.focusedTileId];
    const viewTile =
      f && f.item.kind === 'drawing2d' ? f : saved ? Object.values(saved.tiles).find((t) => t.item.kind === 'drawing2d') : undefined;
    const viewId = viewTile?.item.refId && views[viewTile.item.refId] ? viewTile.item.refId : null;
    if (viewId) get().setActiveView(viewId, { keepSettings: true });
    if (item.tiles && get().applyTileLayout(item.tiles.layout, item.tiles.cameras ?? {})) {
      if (Object.keys(get().pendingTileCameras).length) set({ pendingCamera2d: null, pendingCamera3d: null });
    }
  };

  /**
   * The Navigator's remembered open/closed rows (per browser) forget the rows
   * the loaded project does not have, so the map never grows with the ids of
   * other projects and deleted records.
   */
  const pruneNavOpenFor = (s: AppState) => {
    const host = hostModelOf(s);
    const spaceIds = new Set(Object.keys(s.spaces));
    useDisplayPrefs.getState().pruneNavOpen((key) => navKeyLive(key, host, spaceIds));
  };

  return {
    model: sampleModel(),
    history: { past: [], future: [] },
    modelEpoch: 0,
    linkWarnings: null,
    glueWarnings: null,
    sharedDefWarnings: null,

    // --- transient-command slices (P0-T4) ---
    // Each owns its command family's state + actions; they share this `set`/`get`
    // (typed against the whole AppState) and the `commit` helper above, so
    // cross-slice `get().otherAction()` calls keep working unchanged.
    ...createMeasureSlice(set, get, commit),
    ...createJogSlice(set, get, commit),
    ...createMoveDimSlice(set, get, commit),
    ...createPushPullSlice(set, get, commit),
    ...createSplitSlice(set, get, commit),
    ...createMoveSlice(set, get, commit),
    ...createDrawSlice(set, get, commit),
    ...createWallsSlice(set, get, commit),
    ...createOpeningsSlice(set, get, commit),
    ...createOpeningTypesSlice(set, get, commit),
    ...createOpeningLibrarySlice(set, get, commit),
    ...createOpeningCatalogSlice(set, get, commit),
    ...createObjectCatalogSlice(set, get, commit),
    ...createStairsSlice(set, get, commit),
    ...createRoofsSlice(set, get, commit),
    ...createStructuralSlice(set, get, commit),
    ...createSiteSlice(set, get, commit),
    ...createRoomsSlice(set, get, commit), ...createRailingsSlice(set, get, commit),
    ...createFreeformSlice(set, get, commit), ...createPlantingSlice(set, get, commit), ...createLampSlice(set, get, commit),
    ...createStairEditSlice(set, get, commit),
    ...createToolDefaultsSlice(set, get, commit),
    ...createRevolvesSlice(set, get, commit),
    ...createImportedModelsSlice(set, get, commit),
    ...createPlanDisplaySlice(set, get, commit),
    ...createSolidOpsSlice(set, get, commit),
    ...createOffsetCombineSlice(set, get, commit),
    ...createTerrainSlice(set, get, commit),
    ...createCropSlice(set, get, commit),
    ...createUnderlayEditSlice(set, get, commit),
    ...createPlanRegionsSlice(set, get, commit),
    ...createSetOriginSlice(set, get, commit),
    ...createRotateRefSlice(set, get, commit),
    ...createRotateSlice(set, get, commit),
    ...createMirrorSlice(set, get, commit),
    ...createObjectTiltSlice(set, get, commit),
    ...createCopyArraySlice(set, get, commit),
    ...createSpacesSlice(set, get, commit),
    ...createRevolveSpaceSlice(set, get, commit),
    ...createObjectSpaceSlice(set, get, commit),
    ...createReferencesSlice(set, get, commit),
    ...createLayersSlice(set, get, commit),
    ...createElementHidesSlice(set, get, commit),
    ...createLevelsSlice(set, get, commit),
    ...createRenovationSlice(set, get, commit),
    ...createStyles3dSlice(set, get, commit),
    ...createAppearanceSlice(set, get, commit),
    ...createSectionProfilesSlice(set, get, commit),
    ...createProfileSpaceSlice(set, get, commit),
    ...createWallTypesSlice(set, get, commit),
    ...createSlabsSlice(set, get, commit),
    ...createPartsSlice(set, get, commit),
    ...createSelectionBulkSlice(set, get, commit),
    ...createSheetsSlice(set, get, commit),
    ...createDocSlice(set, get, commit),
    ...createIssuesSlice(set, get, commit),
    ...createAnnoKitSlice(set, get, commit),
    ...createReviewSlice(set, get, commit),
    ...createAnnotationsSlice(set, get, commit),
    ...createLevelAnnotationsSlice(set, get, commit),
    ...createSectionsSlice(set, get, commit),
    ...createSolarSlice(set, get, commit),
    ...createViewspacesSlice(set, get, commit),
    ...createProjectInfoSlice(set, get, commit),
    ...createClipboardSlice(set, get, commit),
    ...createParametersSlice(set, get, commit),
    ...createVariablesSlice(set, get, commit),
    ...createUiTogglesSlice(set, get, commit),
    ...createTilesSlice(set, get, commit),
    ...createAgentSlice(set, get, commit),
    ...createAuthSlice(set, get, commit),
    ...createGroupsSlice(set, get, commit),
    ...createPaletteLinkSlice(set, get, commit),
    ...createSelectionSlice(set, get, commit),
    ...createHoverSlice(set, get, commit),

    // hoveredViewport / setHoveredViewport / pointerWorld / hover / updateHoverAt /
    // cycleHover / setHoverIndex / clearHover / commitPick → hover slice (createHoverSlice).
    // selectEdge / selectEdges / selectEntities / toggleInSelection / clearSelection /
    // selectLink / currentSelectionRefs / deleteEdge / deleteExtrusion /
    // setFilledRegionFill / setFilledRegionLevel / renameFilledRegion / deleteSelection /
    // selectAnnotation → selection slice (createSelectionSlice).
    // enterTerrain / exitTerrain → terrain slice (createTerrainSlice).
    // createParallelLink / createRigidLink / flipLinkSide / setLinkDimOffset /
    // breakLink / assignLinkParameter → paletteLink slice (createPaletteLinkSlice).

    undo: () => {
      // Undo during a slider or scrub gesture drops the preview (stage 11):
      // one Ctrl+Z takes away what the gesture showed, and nothing more.
      if (gesturePreview) {
        const live = previewLive(gesturePreview);
        endPreview(null, { cancel: true, close: true });
        if (live) return;
      }
      const { history, model } = get();
      if (history.past.length === 0) return;
      // Text styles are project-wide: only undoing a style edit takes the table back.
      const previous = withCurrentTextStyles(history.past[history.past.length - 1], model, textStyleSteps.has(model));
      const gone = goneShown && goneShown.after === model ? goneShown : null;
      // A preset / folder / mode edit undone re-applies the active views' settings.
      withLiveSync(get, set, () =>
        set({
          model: previous,
          history: {
            past: history.past.slice(0, -1),
            future: [model, ...history.future].slice(0, MAX_HISTORY),
          },
          // A waiting folder preset choice was counted on the model just left; so was a pull's reference.
          pendingFolderPreset: null,
          pushpull: withoutStaleRef(get().pushpull),
          // The warnings follow the restored model (stage 12 fix 6).
          ...warningsOf(previous),
        }),
      );
      // The undone edit removed the views the tiles showed: show them again
      // (only where nothing else has been opened since).
      if (gone) {
        const s = get();
        const back: Partial<AppState> = {};
        const v2 = gone.viewId ? previous.views[gone.viewId] : undefined;
        if (v2 && !s.activeViewId) {
          back.activeViewId = v2.id;
          if (v2.kind === 'plan' && v2.levelId && previous.levels[v2.levelId]) back.activeLevelId = v2.levelId;
        }
        if (gone.view3dId && previous.views[gone.view3dId] && !s.activeView3dId) back.activeView3dId = gone.view3dId;
        if (gone.settingsViewId && previous.views[gone.settingsViewId] && !s.settingsViewId)
          back.settingsViewId = gone.settingsViewId;
        if (Object.keys(back).length) set(back);
      }
    },

    redo: () => {
      // A gesture preview lands first (and clears the redo list, as any commit does).
      if (gesturePreview) endPreview(null, { close: true });
      const { history, model } = get();
      if (history.future.length === 0) return;
      const next = withCurrentTextStyles(history.future[0], model, textStyleSteps.has(history.future[0]));
      withLiveSync(get, set, () =>
        set({
          model: next,
          history: {
            past: [...history.past, model].slice(-MAX_HISTORY),
            future: history.future.slice(1),
          },
          pendingFolderPreset: null,
          pushpull: withoutStaleRef(get().pushpull),
          ...warningsOf(next),
        }),
      );
    },

    // Persist the *whole* workspace: every Space's metadata + its own model, so
    // reference placement / crop and all parked Spaces survive a reload (not just
    // the active model). DXF bytes live out-of-band in IndexedDB, so only metadata
    // is written here.
    settleLinks: () => {
      const m = get().model;
      if (verifiedModel === m || gesturePreviewActive()) return;
      idleVerifyStats.runs++;
      const r = verifyPassesOn(m);
      idleVerifyStats.lastMs = r.ms;
      const lw = fullLinkViolations(m);
      const gw = fullGlueViolations(m);
      if (!sameModelData(get().linkWarnings ?? [], lw) || !sameModelData(get().glueWarnings ?? [], gw)) {
        idleVerifyStats.warningFixes++;
        if (import.meta.env.DEV) console.error('idle verify: the warnings on screen differ from a full measure; replaced', { links: lw.length, glues: gw.length });
        set({ linkWarnings: lw.length ? lw : null, glueWarnings: gw.length ? gw : null });
      }
      if (r.diffs.length === 0) {
        verifiedModel = m;
        return;
      }
      idleVerifyStats.diffs += r.diffs.length;
      idleVerifyStats.lastDiffs = r.diffs.slice(0, 50);
      if (import.meta.env.DEV) console.error(`idle verify: the scoped passes and the full passes disagree on ${r.diffs.length} record(s) (a missed dependency): ${r.diffs.slice(0, 20).join(', ')}`);
      // One "Links settled" step per model: a model that step made is not settled again (degrade ladder step 2: logged, left as it is).
      if (settledBy === m || !r.full || !r.changes) {
        idleVerifyStats.unstable++;
        verifiedModel = m;
        return;
      }
      const full = r.full;
      const changes = r.changes;
      const outcome = commitCore((d) => applyVerified(d, full, changes), 'Links settled');
      if (outcome === 'committed') {
        idleVerifyStats.settled++;
        settledBy = get().model;
      }
      verifiedModel = get().model;
    },

    // Without line breaks and indents: they made the text more than twice as long, and a save has a size limit.
    exportJson: () => JSON.stringify(get().exportSaveObject()),

    exportSaveObject: () => {
      const s = get();
      const { activeSpaceId, spaceOrder, spaces, inactiveSpaceData } = s;
      // A slider or scrub preview is never saved: the gesture's base is (stage 11).
      const model = committedModel(s);
      const models: Record<Id, SceneModel> = {};
      for (const sid of Object.keys(spaces)) {
        const m = sid === activeSpaceId ? model : inactiveSpaceData[sid]?.model ?? emptyModel();
        // Parameters are project-global (v58): a parked Space's cached
        // `.parameters` is only refreshed when IT becomes active (switchSpace),
        // so it can be stale relative to edits made while some OTHER Space was
        // active. Always export the ACTIVE model's current copy (the freshest
        // one — commit() only ever mutates it) so the saved file is internally
        // consistent regardless of navigation history.
        // Text styles are project-wide as well (Dev Note 2bba999f).
        models[sid] = sid === activeSpaceId ? m : { ...m, parameters: model.parameters, textStyles: model.textStyles };
      }
      // Live workspace snapshot (v44): both cameras (absent when that pane
      // isn't mounted), the work-area layout, and the active display context —
      // so loading the file reopens exactly what was on screen.
      // One-model lens: the file's display context is always the model's. With
      // an item open, the model's parked working copy is what is saved, and the
      // item itself (with its own tiles) rides along in `openItem` (S10).
      const hostId = hostSpaceIdOf(s);
      const wc = hostId === activeSpaceId ? null : s.workingCopies[hostId];
      const view = wc
        ? {
            camera: wc.camera2d,
            camera3d: wc.camera3d,
            layout: wc.viewportLayout,
            levelId: wc.activeLevelId,
            viewId: wc.activeViewId,
            view3dId: wc.activeView3dId,
            hidden: wc.hiddenLayerIds,
            filterId: wc.activeRenovationFilterId,
            styleId: wc.activeStyle3dId,
            settingsViewId: wc.settingsViewId,
            layerPresetId: wc.workingLayerPresetId,
            scale: wc.workingScale,
            trace: wc.workingTrace,
            tiles: wc.tiles,
            tileCameras: wc.tileCameras,
          }
        : hostId === activeSpaceId
          ? {
              camera: captureSessionCameras(s).camera2d,
              camera3d: captureSessionCameras(s).camera3d,
              layout: s.viewportLayout,
              levelId: s.activeLevelId,
              viewId: s.activeViewId,
              view3dId: s.activeView3dId,
              hidden: s.hiddenLayerIds,
              filterId: s.activeRenovationFilterId,
              styleId: s.activeStyle3dId,
              settingsViewId: s.settingsViewId,
              layerPresetId: s.workingLayerPresetId,
              scale: s.workingScale,
              trace: s.workingTrace,
              tiles: s.tiles,
              tileCameras: captureTileCameras(s.tiles, s.pendingTileCameras),
            }
          : null; // the model was never opened this session: it opens on a clean slate
      const session: SessionSnapshot = {
        ...(view?.camera ? { camera: view.camera } : {}),
        ...(view?.camera3d ? { camera3d: view.camera3d } : {}),
        layout: view?.layout ?? s.viewportLayout,
        splitFraction: { ...s.splitFraction },
        showSettingsPanel: s.showSettingsPanel,
        resourceWindows: { ...s.resourceWindows },
        ...(view ? { levelId: view.levelId } : {}),
        ...(view?.viewId ? { viewId: view.viewId } : {}),
        ...(view?.view3dId ? { view3dId: view.view3dId } : {}),
        hiddenLayers: view ? Object.keys(view.hidden).filter((id) => view.hidden[id]) : [],
        ...(view?.filterId ? { renovationFilterId: view.filterId } : {}),
        ...(view?.styleId ? { style3dId: view.styleId } : {}),
        ...(view?.settingsViewId ? { settingsViewId: view.settingsViewId } : {}),
        ...(view ? { layerPresetId: view.layerPresetId ?? null, scale: view.scale ?? null, trace: view.trace ?? null } : {}),
        // The traces of the 2D drawings (they have no views): parked, open, or remembered (v72).
        ...(() => {
          let traces = { ...s.itemTraces };
          for (const [sid, wc] of Object.entries(s.workingCopies)) {
            if (sid !== hostId && spaces[sid]) traces = rememberTrace(traces, sid, wc.workingTrace ?? null);
          }
          if (activeSpaceId !== hostId) traces = rememberTrace(traces, activeSpaceId, s.workingTrace);
          for (const sid of Object.keys(traces)) if (!spaces[sid] || sid === hostId) delete traces[sid];
          return Object.keys(traces).length ? { itemTraces: traces } : {};
        })(),
        ...(view ? { tiles: { layout: view.tiles, cameras: view.tileCameras } } : {}),
        ...(hostId !== activeSpaceId && spaces[activeSpaceId]
          ? { openItem: { id: activeSpaceId, tiles: { layout: s.tiles, cameras: captureTileCameras(s.tiles, s.pendingTileCameras) } } }
          : {}),
        navTab: useDisplayPrefs.getState().navTab,
        // Project-level, so written whatever was open.
        toolValues: { defaults: s.toolDefaults, renovationStatus: s.workingRenovationStatus },
      };
      return projectSaveRoot({ activeSpaceId: hostId, spaceOrder, spaces, models, session });
    },

    // One parse for either format (a large save is many megabytes).
    loadJson: (json) => get().loadSaveObject(JSON.parse(json)),

    loadSaveObject: (raw) => {
      const parsed = deserializeSaveObject(raw);
      if ('project' in parsed) {
        const { project } = parsed;
        // New project format: restore every Space (histories start fresh). Keep
        // the seeded example reference confined to its home Space — a file saved
        // before that was enforced may carry it in others (see projectSanitize).
        const { spaceOrder, spaces } = project;
        // One-model lens: a file opens on the model first (its session is the
        // model's context; an `openItem` then reopens the item, S10). A file saved
        // inside an item before S3 keeps only its window arrangement.
        const savedActiveId = project.activeSpaceId;
        const activeSpaceId = hostSpaceIdOf({ spaces, spaceOrder, activeSpaceId: savedActiveId });
        const session: SessionSnapshot | undefined =
          project.session && savedActiveId !== activeSpaceId
            ? {
                layout: project.session.layout,
                splitFraction: project.session.splitFraction,
                showSettingsPanel: project.session.showSettingsPanel,
                resourceWindows: project.session.resourceWindows,
                // The traces name their Spaces, not the one that was open (v72).
                ...('trace' in project.session ? { trace: project.session.trace } : {}),
                ...(project.session.itemTraces ? { itemTraces: project.session.itemTraces } : {}),
                toolValues: project.session.toolValues,
              }
            : project.session;
        const models = stripStrayReference(project.models, EXAMPLE_REFERENCE_ID, EXAMPLE_SPACE_ID);
        const inactiveSpaceData: Record<Id, { model: SceneModel; history: History }> = {};
        for (const [sid, m] of Object.entries(models)) {
          if (sid === activeSpaceId) continue;
          inactiveSpaceData[sid] = { model: resolveModel(m), history: { past: [], future: [] } };
        }
        // Opening type snapshots are nested models no load migration reaches:
        // rebuild each from its object Space while that Space exists (v81).
        const hostModel = withRefreshedOpeningTypes(
          resolveModel(models[activeSpaceId]),
          spaces,
          (sid) => inactiveSpaceData[sid]?.model,
        );
        set({
          spaces,
          spaceOrder,
          activeSpaceId,
          model: hostModel,
          history: { past: [], future: [] },
          inactiveSpaceData,
          ...clearedTransient(),
          // The loaded model's own warnings (final review: the idle verify replaced cleared lists).
          ...modelWarnings(hostModel),
          // This file's tool values, or the initial ones: never the previous file's.
          // An id of any Space's model stays (the file may reopen inside an item).
          ...toolValuesFromSaved(session?.toolValues, [hostModel, ...Object.values(inactiveSpaceData).map((d) => d.model)]),
          // The previous file's hidden layers, works status and 3D style name
          // its ids: start from the defaults (a saved session reapplies its own).
          ...clearedViewState(),
          // Parked working copies name the previous file's ids: start clean.
          workingCopies: {},
          // The previous file's drawing traces; the session restores this file's.
          itemTraces: {},
          itemTrail: [],
        });
        // A file without saved tiles (older saves, the bundled demo) opens on
        // the default tiles, never on the previous file's tiles and cameras.
        if (!session?.tiles) {
          set({ pendingTileCameras: {}, lastSplitTileId: null });
          get().applyTileLayout(defaultTilesFor(spaces[activeSpaceId], activeSpaceId, FILE_DEFAULT_LAYOUT, get().splitFraction));
        }
        // Reapply the saved session (v44) over the fresh transient state, so
        // the file reopens where it was left. Older files have none — the
        // clearedTransient defaults stand.
        if (session) {
          applySession(session);
          // Then the item that was open (S10): the file reopens inside it.
          if (session.openItem) reopenItem(session);
        }
        pruneNavOpenFor(get());
        return;
      }
      // Legacy single-model save (before the project format): it opens as a
      // project of that one model. The previous file's other items (2D
      // drawings, sheet templates), its parked models, working copies, item
      // trail and tiles are all dropped, as the project path above drops them.
      // The seeded example reference is left out too: an old single-model file
      // never had it (the bundled demo is a project file that carries its own).
      const hostId = hostSpaceIdOf(get());
      const hostSpace = get().spaces[hostId] ?? { id: hostId, name: 'Model', kind: '2d3d' as const };
      const single = stripStrayReferenceFromModel(
        parsed.model,
        hostId,
        EXAMPLE_REFERENCE_ID,
        EXAMPLE_SPACE_ID,
      );
      const singleModel = resolveModel(single);
      set({
        spaces: { [hostId]: hostSpace },
        spaceOrder: [hostId],
        activeSpaceId: hostId,
        model: singleModel,
        history: { past: [], future: [] },
        inactiveSpaceData: {},
        ...clearedTransient(),
        ...modelWarnings(singleModel),
        ...toolValuesFromSaved(undefined, singleModel),
        ...clearedViewState(),
        workingCopies: {},
        itemTraces: {},
        itemTrail: [],
        pendingTileCameras: {},
        lastSplitTileId: null,
      });
      get().applyTileLayout(defaultTilesFor(hostSpace, hostId, FILE_DEFAULT_LAYOUT, get().splitFraction));
      pruneNavOpenFor(get());
    },

    resetToSample: () => {
      const model = sampleModel();
      set({ model, history: { past: [], future: [] }, ...clearedTransient(), ...modelWarnings(model), ...toolValuesFromSaved(undefined, model) });
    },
  };
}));

// Make the built-in example DXF available the moment the store loads: prime its
// parsed underlay and persist its bytes, so switching to the "Reference" Space
// shows it immediately (and reload / delete+undo behave like any import).
seedExampleDxf();

// View tiles (S5): keep the tiles in step with the shared view state, route
// what other code opens (a sheet, a view, a group) to a tile, and point plain
// camera captures at the tiles that speak for the plan and the 3D view.
// `reconcileTiles` converges in one pass, so its own write is a no-op here.
// The camera preference tracks the tiles last seen rather than `prev`: a focus
// move returns a mirror patch, and the nested pass then sees unchanged tiles.
{
  let preferredFor = useStore.getState().tiles;
  setCameraPreference(primaryTile(preferredFor, '2d'), primaryTile(preferredFor, '3d'));
  useStore.subscribe((s, prev) => {
    const patch = reconcileTiles(s, prev);
    if (patch) useStore.setState(patch);
    const tiles = useStore.getState().tiles;
    if (tiles === preferredFor) return;
    preferredFor = tiles;
    setCameraPreference(primaryTile(tiles, '2d'), primaryTile(tiles, '3d'));
  });
}

// The Navigator eye's element hides are temporary (K-30a A): another item
// opening (storey, view, sheet, 2D drawing, group, terrain) drops them.
{
  let openSig = openSignature(useStore.getState());
  useStore.subscribe((s) => {
    const sig = openSignature(s);
    if (sig === openSig) return;
    const opened = opensNew(openSig, sig);
    openSig = sig;
    if (opened && Object.keys(s.hiddenElementIds).length) useStore.setState({ hiddenElementIds: {} });
  });
}

// The shared working copy (S7): the working scale draws the 2D tiles (the
// renderers read it as `planScale`, D9 A); a linked view that is gone (a
// delete, an undo) unlinks; the View settings card closes with its tile.
// The shared axis lock belongs to the command in hand: it ends with it.
useStore.subscribe((s) => {
  if (s.axisLock && !axisLockRunning(s)) useStore.setState({ axisLock: null });
});
// A drawing tool stays armed between elements (drawRepeat.ts): a Move, Rotate or Mirror started
// meanwhile (from a 3D tile, the Edit menu, a paste) takes the cursor, so the tool ends.
useStore.subscribe((s, prev) => {
  if (!s.draw && !s.sectionTool) return;
  if ((s.move && !prev.move) || (s.rotate && !prev.rotate) || (s.mirror && !prev.mirror))
    useStore.setState({ draw: null, sectionTool: null });
});
// Opening or closing a group, a terrain or a free form changes the frame the clicks are read in and the
// tools allowed there: a tool still armed from before ends (one armed by the same step stays).
useStore.subscribe((s, prev) => {
  if (s.activeGroupId === prev.activeGroupId && s.activeTerrainId === prev.activeTerrainId && s.freeformEditId === prev.freeformEditId) return;
  const off: Partial<AppState> = {};
  if (s.draw && s.draw === prev.draw) off.draw = null;
  if (s.sectionTool && s.sectionTool === prev.sectionTool) off.sectionTool = null;
  if (s.stairTool && s.stairTool === prev.stairTool) off.stairTool = null;
  if (s.roofTool && s.roofTool === prev.roofTool) off.roofTool = null;
  if (Object.keys(off).length) useStore.setState(off);
});
// A model swap (an undo, a redo, a delete) ends what Free form holds on geometry that is gone; another storey, a picked floor plane.
useStore.subscribe((s, prev) => {
  if (s.model !== prev.model || s.activeLevelId !== prev.activeLevelId) pruneFreeformTransient(useStore.getState, useStore.setState);
});

// Text styles are project-wide (Dev Note 2bba999f): a change to the table in the Space at
// hand (an edit, an undo, a redo) reaches every parked Space's model at once, so a sheet
// template or 2D drawing draws with it. A change that recorded an undo step (not an undo
// itself) is a style edit: undoing it takes the table back, any other undo keeps it.
useStore.subscribe((s, prev) => {
  if (s.model.textStyles === prev.model.textStyles || s.activeSpaceId !== prev.activeSpaceId) return;
  if (s.history.past !== prev.history.past && s.history.future[0] !== prev.model) textStyleSteps.add(s.model);
  const patch = shareTextStyles(s.inactiveSpaceData, s.model.textStyles);
  if (patch) useStore.setState({ inactiveSpaceData: patch });
});

useDisplayPrefs.getState().setViewScale(useStore.getState().workingScale);
useStore.subscribe((s, prev) => {
  if (s.workingScale !== prev.workingScale) useDisplayPrefs.getState().setViewScale(s.workingScale);
  const patch: Partial<AppState> = {};
  if (s.settingsViewId && !viewOf(s, s.settingsViewId)) patch.settingsViewId = null;
  const card = s.viewSettingsCardTileId;
  if (card && (!s.tiles.tiles[card] || !drawsViews(s.tiles.tiles[card].item.kind))) patch.viewSettingsCardTileId = null;
  if (Object.keys(patch).length) useStore.setState(patch);
});

// A palette on a sheet's drawing (its body, an edge, a corner) closes when the
// Navigator moves to another tab, so it never stays open over the Issues tab
// or under a dialog opened from there. A model element's palette belongs to
// its canvas and stays.
useDisplayPrefs.subscribe((p, prev) => {
  const target = useStore.getState().palette?.target;
  if (p.navTab !== prev.navTab && target && 'sheetId' in target) useStore.getState().closePalette();
});

// Change log (incremental scale stage 2, changeLog.ts): every model step is
// logged once, with the commit's own ChangeSet when the commit announced it,
// otherwise (undo, redo, load, Space switch) diffed by object identity.
// The shared deps index (stage 5, core/deps/depsIndex.ts) hears the same step:
// it seals the published model's tables and derives the relations of each
// replaced table from its predecessor's by the step's ChangeSet.
// Every published model is frozen first (dev builds and tests; freezeModel
// stops at frozen objects, so it costs what is new): a model published by
// load, setState, reset, a Space switch or a `{...model}` history step is
// sealed from this step on, so a write into it must throw here and now, never
// later at the next commit (a write in between would leave the index stale).
freezeModel(useStore.getState().model);
noteModelStep(null, useStore.getState().model, null);
useStore.subscribe((s, prev) => {
  if (s.model === prev.model) return;
  freezeModel(s.model);
  const entry = logModelStep(prev.model, s.model);
  noteModelStep(prev.model, s.model, entry?.changes ?? null);
  // 2D derived runtime (stage 8): cached values freeze with the models; in dev
  // builds one consumer per step is checked against its full recompute.
  derivedConfig.freeze = modelsFrozen();
  // Drop cached entries of elements and storeys the new model no longer has
  // (each cache sweeps only when its keyed table is a new object).
  pruneDerived(s.model);
  if (derivedShadowEnabled()) runDerivedShadow(s.model);
});

// Idle verify (stage 13): after edits settle (1 s with no model change, then
// an idle period) the store checks the scoped passes against the full passes
// on the model on screen. Browsers only, on by default; tests and node probes
// call settleLinks() themselves. `setIdleVerify(false)` switches it off.
let idleVerifyOn = typeof window !== 'undefined' && typeof (window as { requestIdleCallback?: unknown }).requestIdleCallback === 'function';
let idleTimer: ReturnType<typeof setTimeout> | null = null;
export const setIdleVerify = (on: boolean): void => {
  idleVerifyOn = on;
  if (!on && idleTimer) clearTimeout(idleTimer);
};
useStore.subscribe((s, prev) => {
  if (s.model === prev.model || !idleVerifyOn) return;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const run = () => {
      try {
        useStore.getState().settleLinks();
      } catch (e) {
        console.error('idle verify failed', e);
      }
    };
    if (ric) ric(run, { timeout: 5000 });
    else run();
  }, 1000);
});

// Remember the views a model edit removed from under the tiles (see `goneShown`):
// recorded on the commit that removes them, before the follow-up patches
// clear `activeViewId` and friends; any other model change forgets it.
useStore.subscribe((s, prev) => {
  if (s.model === prev.model) return;
  const lost = (id: Id | null) => (id && viewOf(prev, id) && !viewOf(s, id) ? id : null);
  const viewId = lost(prev.activeViewId);
  const view3dId = lost(prev.activeView3dId);
  const settingsViewId = lost(prev.settingsViewId);
  goneShown = viewId || view3dId || settingsViewId ? { after: s.model, viewId, view3dId, settingsViewId } : null;
});

// Dev-only store handle for headless verification (the r3f canvases swallow
// synthetic pointer events, so agent-driven checks read/drive state through
// this instead). Stripped from production bundles by the DEV guard.
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__caddStore = useStore;
  // Commit phase timings for the stress driver (commitProfile.ts).
  (window as unknown as Record<string, unknown>).__caddCommitProfile = { start: startCommitProfile, stop: stopCommitProfile };
  // Slider and scrub gestures (stage 11) for the stress driver.
  (window as unknown as Record<string, unknown>).__caddGesture = { inGesture, endGesture, stats: gestureStats, resetStats: resetGestureStats, active: gesturePreviewActive, recordTimes: recordGesturePipelineTimes, times: gesturePipelineTimes, setEnabled: setGesturesEnabled };
  // UI-106: run a registry command by id with arguments, e.g.
  // `__caddRun('document.addViewFolder', { name: 'Plans' })`; returns what the
  // command returns (a new id, a preview). The registry is filled by the UI's
  // command modules; an unknown id throws so a typo is never a silent no-op.
  (window as unknown as Record<string, unknown>).__caddRun = (id: string, args?: CommandArgs) => {
    const cmd = getCommand(id);
    if (!cmd) throw new Error(`Unknown command: ${id}`);
    return cmd.run(useStore.getState(), args);
  };
}
