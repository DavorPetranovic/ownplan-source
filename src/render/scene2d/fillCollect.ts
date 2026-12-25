/**
 * Which plan regions carry a {@link FillRegion} fill. The logic lives in core
 * (`core/appearance/fillRegions.ts`) so the canvas (Fills2D) and the sheet
 * emitters resolve the same regions; this module re-exports it for the render
 * layer's existing imports.
 */
export { type FillRegion, collectFillRegions, collectGroupFillRegions } from '@core/appearance/fillRegions';
