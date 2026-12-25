/**
 * The running pointer tool and the plan tile it needs. A tool armed from the
 * toolbox or a menu takes its clicks in a plan, cut or 3D tile; a focused
 * sheet or issue tile has no model canvas, so those tools go off there with
 * one reason, and a tool still armed when focus moves to such a tile stands
 * down (review 2026-11-28: the Window tool's Properties and status bar text
 * stayed on screen over a sheet).
 */
import type { AppState } from '@state/store';
import { useStore } from '@state/store';
import { commandRunning, planToolArmed } from '@state/commandRunning';
import { drawsViews, primaryTile } from '@state/tileLayout';
import type { Command } from './registry';

// The list itself lives in the state layer (a slice reads it too); this module stays its UI address.
export { commandRunning, planToolArmed };

/**
 * Stand every running pointer command down (what Escape does, in one call).
 * `keepReview` leaves a review markup running (it works on a sheet too).
 */
export const cancelActiveCommand = (s: AppState, keepReview = false): void => {
  if (s.draw) s.cancelDraw();
  if (s.measure) s.cancelMeasure();
  if (s.crop) s.cancelCrop();
  if (s.setOrigin) s.cancelSetOrigin();
  if (s.rotateRef) s.cancelRotateRef();
  if (s.contour) s.cancelContour();
  if (s.spot) s.cancelSpot();
  if (s.region) s.cancelRegion();
  if (s.move) s.cancelMove();
  if (s.rotate) s.cancelRotate();
  if (s.mirror) s.cancelMirror();
  if (s.split) s.cancelSplit();
  if (s.pushpull) s.cancelPushPull();
  if (s.moveDim) s.cancelMoveDim();
  if (s.reassign) s.cancelReassign();
  if (s.jog) s.cancelJog();
  if (s.annoDim) s.cancelDimension();
  if (s.alignDim) s.cancelAlignDimension();
  if (s.textTool) s.cancelTextTool();
  if (s.sectionTool) s.cancelSectionLine();
  if (s.openingTool) s.cancelOpeningTool();
  if (s.stairTool) s.cancelStairTool();
  if (s.structuralTool) s.cancelStructuralTool();
  if (s.plantTool) s.cancelPlantTool();
  if (s.lampTool) s.cancelLampTool();
  if (s.siteTool) s.cancelSiteTool();
  if (s.roomTool) s.cancelRoomTool();
  if (s.roofTool) s.cancelRoofTool();
  if (s.levelTool) s.cancelLevelTool();
  if (s.roofGablePick) s.endRoofGablePick();
  if (s.datumTool) s.cancelDatumTool();
  if (s.freeformTool) s.cancelFreeformTool();
  if (s.freeformPushPullArmed) s.cancelFreeformPushPull();
  if (s.freeformEdgeMoveArmed) s.cancelFreeformEdgeMove();
  if (s.reviewTool && !keepReview) s.cancelReviewTool();
  // A toggle, so read the live state: a tool's own stand-down may run this twice on one snapshot.
  if (useStore.getState().placePanelOpen) s.togglePlacePanel();
  if (s.linkSourceId) s.cancelLink();
  if (s.solidOpDraft) s.cancelSolidOp();
  if (s.offset) s.cancelOffset();
  if (s.regionCombine) s.cancelRegionCombine();
};

/**
 * The tools that take their points from clicks in a plan or cut tile (or
 * place straight into the model). A focused sheet or issue tile has no model
 * canvas to click in, so these go off there (a 3D tile keeps them: the next
 * click in a plan tile focuses it and draws). tests/planToolsOnSheet.test.tsx
 * holds every toolbox tool and every tool-arming command to this list or
 * {@link PLAN_TOOL_EXEMPT}.
 */
export const PLAN_DRAW_TOOLS = [
  'draw.wall',
  'draw.polygon',
  'draw.fillRegion',
  'draw.terrain',
  'draw.section',
  'draw.elevations',
  'draw.interiorElevation',
  'draw.contour',
  'draw.spot',
  'draw.region',
  'insert.place',
  'model.door',
  'model.window',
  'model.door.free',
  'model.window.free',
  // Stair places in the model (at the origin, no click), so a focused sheet turns it off too.
  'model.stair',
  'model.railing',
  'model.beam',
  'model.column',
  'model.plant',
  'model.plantingArea',
  'model.lamp',
  'model.room',
  'model.roomOutline',
  'model.site',
  'model.grid',
  'model.datum',
  // Free form draws in a 3D tile (VIEW3D_DRAW_TOOLS); a sheet has no model canvas either.
  'model.freeform',
  'model.freeformPushPull',
  'model.freeformPushPullDistance',
  'model.freeformMoveEdge',
  'draw.fence',
  'draw.retainingWall',
  'model.roof',
  'model.roofOverWalls',
  'draw.polyline',
  'draw.referenceLine',
  'draw.dimension',
  'draw.text',
  'draw.textBox',
  'draw.levelMarker',
  'draw.spotLevel',
  'draw.angleDim',
  'draw.levelDim',
  'draw.leader',
  'draw.keynote',
  'draw.revisionCloud',
  'draw.legend',
  'draw.tag',
  'view.measure',
  'view.planRegion',
];

/** Toolbox and toolbar commands that need no plan tile, and why. */
export const PLAN_TOOL_EXEMPT: Record<string, string> = {
  'select.arrow': 'ends the running tool',
  'draw.areaLabel': 'labels the selected solid, no click',
  'solid.revolve': 'acts on the selection',
  'solid.sweep': 'acts on the selection',
  'solid.loft': 'acts on the selection',
  'solid.placeRevolve': 'places the open revolve editor, no click',
};

export const PLAN_DRAW_REASON = 'Focus a plan tile to draw';

/** The gated tools that take their clicks in a 3D view only, and their reason on a sheet. */
export const VIEW3D_DRAW_TOOLS: readonly string[] = ['model.freeform', 'model.freeformPushPull', 'model.freeformPushPullDistance', 'model.freeformMoveEdge'];
export const VIEW3D_DRAW_REASON = 'Focus a 3D view to draw';

/**
 * Focus the 3D tile used last, when one is open and another tile has focus: a
 * tool that draws in 3D only calls it as it arms. It opens no tile.
 */
export const focus3dTile = (s: AppState): void => {
  const id = primaryTile(s.tiles, '3d');
  if (id && id !== s.tiles.focusedTileId) s.focusTile(id);
};

/** Whether the focused tile shows the model (a plan, cut, 2D drawing or 3D view). */
export const focusShowsModel = (s: AppState): boolean => {
  const t = s.tiles.tiles[s.tiles.focusedTileId];
  return !t || drawsViews(t.item.kind);
};

/** Gate the model-drawing tools on a focused model tile (see {@link PLAN_DRAW_TOOLS}). */
export const gatePlanDrawTools = (cmds: Command[]): Command[] =>
  cmds.map((c) => {
    if (!PLAN_DRAW_TOOLS.includes(c.id)) return c;
    const base = c.enabled;
    const baseReason = c.disabledReason;
    return {
      ...c,
      enabled: (s) => focusShowsModel(s) && (base ? base(s) : true),
      disabledReason: (s) => (focusShowsModel(s) ? baseReason?.(s) : VIEW3D_DRAW_TOOLS.includes(c.id) ? VIEW3D_DRAW_REASON : PLAN_DRAW_REASON),
    };
  });

// Focus moving to a sheet or issue tile ends the model tool it cannot serve,
// so Properties and the status bar stop describing it.
useStore.subscribe((s, prev) => {
  if (focusShowsModel(s) || !focusShowsModel(prev) || !planToolArmed(s)) return;
  cancelActiveCommand(s, true);
  if (s.annoTool) s.cancelAnnoTool();
});
