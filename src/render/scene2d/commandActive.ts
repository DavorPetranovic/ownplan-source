/**
 * Whether a 2D command owns pointer input, so the idle overlays (hover-pick in
 * PickOverlay, the marquee in MarqueeOverlay) stand down. One selector for both
 * overlays: a command missing from one list left the hover candidate list on
 * screen (and a hovered element pickable) while that command ran.
 */
import type { AppState } from '@state/store';
import { planInputTile } from '@state/slices/tiles';

export const isCommandActive2d = (s: AppState): boolean =>
  !!(
    s.move ||
    s.rotate ||
    s.draw ||
    s.split ||
    s.pushpull ||
    s.moveDim ||
    s.contour ||
    s.spot ||
    s.annoDim ||
    s.textTool ||
    s.sectionTool ||
    s.openingTool ||
    s.stairTool ||
    s.structuralTool ||
    s.plantTool ||
    s.lampTool ||
    s.siteTool ||
    s.roomTool ||
    s.roofTool ||
    s.roofGablePick ||
    s.datumTool ||
    s.freeformTool ||
    s.freeformPushPullArmed ||
    s.freeformEdgeMoveArmed ||
    s.reviewTool ||
    s.levelTool
  );

/** The commands that draw, place or transform in a 2D tile, by their state field. */
const PLAN_COMMANDS = [
  'draw', 'contour', 'spot', 'measure', 'crop', 'setOrigin', 'rotateRef', 'move', 'rotate', 'mirror',
  'split', 'pushpull', 'moveDim', 'copyArray', 'annoDim', 'alignDim', 'textTool', 'sectionTool', 'openingTool',
  'stairTool', 'structuralTool', 'plantTool', 'lampTool', 'siteTool', 'roomTool', 'roofTool', 'roofGablePick', 'datumTool', 'reviewTool', 'levelTool',
  'freeformTool', 'freeformPushPullArmed', 'freeformEdgeMoveArmed',
] as const satisfies readonly (keyof AppState)[];

/** Whether a command that draws, places or transforms in plan XY is running. */
export const planCommandRunning = (s: AppState): boolean => PLAN_COMMANDS.some((k) => !!s[k]);

/**
 * {@link planCommandRunning} leaving `own` out: a click-to-place tool (Door /
 * Window, Datum) uses it to stand down as soon as any other command starts.
 */
export const otherPlanCommandRunning = (s: AppState, own: (typeof PLAN_COMMANDS)[number]): boolean =>
  PLAN_COMMANDS.some((k) => k !== own && !!s[k]);

/**
 * Whether the idle overlays of one tile stand down. In a plan tile a running
 * command's capture plane sits in front of them (so the commands outside
 * `isCommandActive2d` still own the clicks); an object editor elevation tile
 * mounts no plan command overlay (PlanInputOnly), so there any plan command
 * must stand them down itself, or a click would pick, clear the selection or
 * box-select while the command is still armed.
 */
export const idleOverlaysStandDown = (s: AppState, tileId: string | null): boolean =>
  isCommandActive2d(s) || (planCommandRunning(s) && !planInputTile(s, tileId));
