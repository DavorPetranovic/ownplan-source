/** Stair builder registry (v78). The test seam `_registerStairBuilderForTests` stays out of this surface. */
export type {
  ResolvedStair,
  StairBuilder,
  StairDiagnostic,
  StairLocal,
  StairLocalMesh,
  StairMetrics,
  StairPart,
  StairPartMesh,
  StairPatch,
  StairPlan,
  StairPlanBreak,
  StairSeed,
  StairSeedRead,
  StairSite,
} from './types';
export {
  basicAutoRisers,
  basicStairBuilder,
  BASIC_MAX_RISER,
  BASIC_MIN_RISER,
  BASIC_TARGET_STEP,
  basicStairEndLimits,
  basicStairLimits,
  basicStairProfile,
  BASIC_BOTTOM_TYPES,
  BASIC_CONNECTION_LABELS,
  BASIC_STAIR_DEFAULTS,
  BASIC_TOP_TYPES,
  type BasicBottomType,
  type BasicProfile,
  type BasicStairEndLimits,
  type BasicStairLimits,
  type BasicStairParams,
  type BasicTopType,
} from './basic';
export {
  stringerCountText,
  stringerRiserLimits,
  stringerStairBuilder,
  stringerStairFlight,
  stringerStairLimits,
  stringerStairProfile,
  STRINGER_COUNTS,
  STRINGER_STAIR_DEFAULTS,
  type StringerProfile,
  type StringerRiserLimits,
  type StringerStairLimits,
  type StringerStairParams,
} from './stringer';
export { stringerStairEditor } from './stringerEditor';
export { DEFAULT_STAIR_BUILDER, stairBuilder, stairBuilders } from './registry';
export { readStairSeed, resolveStair, resolveStairIn, stairRiserHeights, stairSite, stairTopLevel, type StairHeightFields } from './resolve';
export { carryStairSeed, fitStairsToSites, newStairSeed, patchStairSeed, setStairBuilder, setStairParams, stairWithDraft } from './edit';
export { cleanStairMaterials, stairPartsOf, STAIR_PART_LABELS, STAIR_PARTS } from './materials';
export { stairEditor, type StairEditBox, type StairEditDim, type StairEditEnd, type StairEditHandle, type StairEditor, type StairEditScene, type StairEditView } from './editors';
export { basicStairEditor } from './basicEditor';
export {
  halfStairBuilder,
  quarterStairBuilder,
  turnLayoutOf,
  turnStairInfo,
  turnStairSplit,
  winderMeasureOffsets,
  HALF_STAIR_DEFAULTS,
  QUARTER_STAIR_DEFAULTS,
  QUARTER_TURN_TYPES,
  TURN_DIRECTIONS,
  WINDERS_MAX,
  WINDERS_MIN,
  WINDER_2RG_MAX,
  WINDER_2RG_MIN,
  WINDER_GOING_MAX,
  WINDER_GOING_MIN,
  type HalfStairParams,
  type QuarterStairParams,
  type QuarterTurnType,
  type TurnDirection,
  type TurnStairInfo,
  type TurnStairParams,
} from './turn';
export { halfStairEditor, quarterStairEditor } from './turnEditor';
