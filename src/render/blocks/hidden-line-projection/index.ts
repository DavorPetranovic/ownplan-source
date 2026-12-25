/**
 * Block `hidden-line-projection` (design sections 3.6 and 4.1, D18): a render
 * sync slot whose static production default is the vendored
 * three-edge-projection adapter. Headless HLR tests and sectionExport need no
 * boot step; a lab `?blocks=` swap reaches every caller through the
 * `src/render/projection/hlr.ts` facade.
 */
import { createSyncSlot } from '@core/blocks/slot';
import { PORT, type HiddenLineProjection } from '@core/blocks/hidden-line-projection/port';
import { threeEdgeProjectionVendored } from './threeEdgeProjection';

export const hiddenLineProjection = createSyncSlot<HiddenLineProjection>('hidden-line-projection', PORT, threeEdgeProjectionVendored);

export { PORT as HIDDEN_LINE_PROJECTION_PORT, runToEnd } from '@core/blocks/hidden-line-projection/port';
export type { HiddenLineCaps, HiddenLineProjection, HlrMode, HlrOutput, HlrRequest } from '@core/blocks/hidden-line-projection/port';
