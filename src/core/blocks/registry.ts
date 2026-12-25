/**
 * Core slots by block id (design section 4.1). The production adapter of each
 * block is the static import in that block's `index.ts`; there is no build
 * flag, no environment switch, and no candidate file under `src/`.
 *
 * Each block's first commit adds its line (`polygon-boolean-2d` first, then
 * `polygon-triangulation-2d`, `terrain-tin-cdt`, `mesh-boolean-3d` and, with
 * roof stage 7, `roof-skeleton-2d`).
 * The render layer adds `hidden-line-projection` in `src/render/blocks/registry.ts`.
 */
import { polygonBoolean2D } from './polygon-boolean-2d';
import { polygonTriangulation2D } from './polygon-triangulation-2d';
import { terrainTinCdt } from './terrain-tin-cdt';
import { meshBoolean3D } from './mesh-boolean-3d';
import { roofSkeleton2D } from './roof-skeleton-2d';

export const coreSlots = {
  'polygon-boolean-2d': polygonBoolean2D,
  'polygon-triangulation-2d': polygonTriangulation2D,
  'terrain-tin-cdt': terrainTinCdt,
  'mesh-boolean-3d': meshBoolean3D,
  'roof-skeleton-2d': roofSkeleton2D,
} as const;
