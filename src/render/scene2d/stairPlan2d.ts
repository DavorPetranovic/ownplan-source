/**
 * The stair record the plan draws, without React (tested in node): the stored
 * record, with the parameters of a running handle drag in the stair editor when
 * the draft is for this stair, at the offset of a running Move.
 *
 * With neither, the stored record itself comes back (same object), so a memo
 * keyed on it holds.
 *
 * Also here: the small pure rules both plan renderers of a stair share (when
 * the symbol draws its body, how a stroke is dashed, which style stroke each
 * part of the plan cut's flight takes).
 */
import {
  dashSegmentsAlong,
  stairStoreyRole,
  stairWithDraft,
  type Id,
  type ResolvedStair,
  type SceneModel,
  type Stair,
  type StairLine,
  type StairParams,
  type StairSideLines,
  type StairStoreyRole,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

/**
 * The storey role a plan draws a stair in; null = not drawn. On the open model
 * (`topLevel`) that is `stairStoreyRole`. Inside an open group or terrain
 * context the stairs are a dimmed backdrop: the role is still the storey's own
 * (a stair shown on the storey it arrives at keeps its above-storey look, the
 * one the plan cut leaves to the symbol), and a stair of another storey stays
 * drawn, as walls do, in its home look. No plan level: home.
 */
export const stairPlanRole = (
  model: Pick<SceneModel, 'levels' | 'stairStyles'>,
  stair: Stair,
  levelId: Id | null | undefined,
  topLevel: boolean,
): StairStoreyRole | null => {
  if (!levelId) return 'home';
  const role = stairStoreyRole(model, stair, levelId);
  return role ?? (topLevel ? null : 'home');
};

/**
 * Whether the plan cut of `levelId` draws a stair as a flight of that storey
 * (projected whole, split at the break). `shown` is the answer the plan cut
 * has for any element (`isElementOnStorey`). A stair that names a storey is
 * asked through its role instead, so a stair whose storey is gone is a flight
 * on the ground level, where the symbol, the pick and print have it.
 */
export const stairCutOnStorey = (
  model: Pick<SceneModel, 'levels' | 'stairStyles'>,
  stair: Stair,
  levelId: Id,
  shown: boolean,
): boolean => (stair.levelId ? stairStoreyRole(model, stair, levelId) === 'home' : shown);

/**
 * Whether the plan draws a stair's symbol (its outline and tread lines). With
 * the plan cut on, the cut and the projection draw the real flight, so the
 * symbol shows only while the stair is in hand (selected, pre-highlighted or
 * under a drag in the stair editor), and for a stair with no body for the cut
 * to draw: every part switched off, a degenerate flight, or a seed this build
 * cannot draw. On the storey above the plan cut leaves the stair to the symbol,
 * so it always shows there. The body is built only when the answer depends on it.
 */
export const stairSymbolShown = (
  planCut: boolean,
  inHand: boolean,
  resolved: Pick<ResolvedStair, 'meshes'>,
  role: StairStoreyRole = 'home',
): boolean => role === 'above' || !planCut || inHand || resolved.meshes().length === 0;

/**
 * Segments cut into the dashes of a model-mm `pattern` (`[dash, gap, ...]`),
 * each segment starting its own rhythm. A solid pattern (fewer than two
 * entries) returns the input as it is.
 */
export const dashedStairSegments = (segments: [Vec2, Vec2][], pattern: number[]): [Vec2, Vec2][] => {
  if (pattern.length < 2) return segments;
  const out: [Vec2, Vec2][] = [];
  for (const [a, b] of segments) for (const d of dashSegmentsAlong(a, b, pattern)) out.push(d);
  return out;
};

/** The style strokes of a stair's flight in the plan cut; null = that part is not drawn. */
export interface StairCutParts {
  /** The projected lines on the foot side of the break (the whole flight when there is no break). */
  below: StairLine | null;
  /** The projected lines beyond the break (the whole flight when it lies above the cut). */
  over: StairLine | null;
  /** The break line. */
  brk: StairLine | null;
}

/**
 * Which stroke of the style each part of the plan cut's flight takes. With a
 * break: the style's lower side, upper side and break line. Without one (the
 * style has the break off, or the cut misses the flight): the whole-flight
 * stroke, on the overhead set too when the flight lies above the cut.
 */
export const stairCutParts = (sides: StairSideLines, hasBreak: boolean, flightOver: boolean): StairCutParts =>
  hasBreak
    ? { below: sides.lower, over: sides.upper, brk: sides.breakLine }
    : { below: sides.whole, over: flightOver ? sides.whole : null, brk: null };

export const planStair = (
  stair: Stair,
  draft: { id: Id; params: StairParams } | null,
  dx = 0,
  dy = 0,
): Stair => {
  const drawn = stairWithDraft(stair, draft);
  return dx || dy ? { ...drawn, position: [drawn.position[0] + dx, drawn.position[1] + dy] } : drawn;
};
