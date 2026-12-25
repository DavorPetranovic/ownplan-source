/** Plants and planting areas (v124): species, the ground below, the simple body and symbol, and scattered planting. */
export * from './species';
export { groundReader, keptReader, plantZ, plantLevelZ, areaGround, plantingStandsOn, type GroundReader } from './ground';
export { plantTrunk, plantBody, plantBodyParts, plantBounds, plantSymbol, plantSymbolState, type PlantBodyPart, type PlantSymbolState } from './plantBody';
export { plantElevation, plantShape, isMultiStem, crownBase, type PlantElevation, type PlantShape } from './plantElevation';
export { plantCrownRing, plantHit, plantBodies, plantCrownColor, plantName, SMALL_PLANT, type StandingPlant } from './plan';
export { isLandscapeObject, plantFromObject } from './convert';
export { varyPlant, plantSeed, plantTurn, PLANT_VARY, VARY_HEIGHT, type PlantVary } from './vary';
export { CROWN_PLAN_FILL, TRUNK_COLOR, UPPER_TIER, crownTiers, octagon } from './crown';
export { scatterPlants, areaPlants, plantingAreaM2, SCATTER_STRIDE, SCATTER_LIMIT, type ScatterResult } from './scatter';
export {
  PLANTING_KIND_LABEL,
  plantingRecipe,
  withPlantingKind,
  areaRings,
  withAreaRings,
  movedPlantingArea,
  insidePlantingArea,
  plantingAreaHit,
  plantingSkinColor,
  plantCounts,
  plantedShare,
  type PlantingRecipe,
  type PlantingAreaHit,
} from './areas';
export { plantingAreaPlan, MARK_LIMIT, PLANTING_PLAN_FILL, PLANTING_PLAN_INK, PLANTING_PLAN_OPACITY, type PlantingAreaPlan } from './areaPlan';
export { grassDropoff } from './lawn';
export { drawsGround, stackAreas } from './stack';
export { plantingSkin, plantingSkinMesh, SKIN_LIFT } from './areaSkin';
export { normalizePlants, normalizePlantingAreas } from './normalize';
