/**
 * Production adapter of `polygon-triangulation-2d@1`: earcut, wrapped with no
 * behaviour change (design section 3.6). The ONLY earcut importer once the
 * mesh and plan call sites are routed (commits 5 and 6): it calls exactly
 * `earcut(flat, holeStarts, 2)` and hands earcut's number[] back untouched.
 */
import earcut from 'earcut';
import { guard } from '../port';
import { PORT, type PolygonTriangulation2D } from './port';

/** Must equal node_modules/earcut/package.json (and the exact root spec, already exact): blocks.guard.test.ts. */
export const EARCUT_VERSION = '3.0.1';

export const earcutAdapter: PolygonTriangulation2D = {
  port: PORT,
  id: `earcut@${EARCUT_VERSION}`,
  licence: 'ISC',
  loading: 'bundled',
  layer: 'core',
  // Claims from measurement, never from belief:
  // earcut emits counterclockwise (+Z) triangles for either input orientation (the design draft said
  // 'follows-input'; a CW and a CCW square both give CCW triangles), and holes touching the outer give
  // wrong areas once the wall is rotated (the catalog's door fixture), hence holesTouchingOuter: false.
  caps: { supportsHoles: true, steinerFree: true, holesTouchingOuter: false, winding: 'ccw', deterministic: true },
  triangulate: (coords, holeStarts) => guard(() => earcut(coords, holeStarts, 2)),
};
