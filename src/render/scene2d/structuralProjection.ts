/**
 * Which beams and columns get an HLR plan line beside their plan symbol (v82).
 * The rule lives in core (`core/view/planProjection.ts`) so the canvas and the
 * sheet emitters share it through `planProjectionJobs`; re-exported here so
 * node tests can ask without loading the store.
 */
export { structuralNeedsProjection } from '@core/index';
