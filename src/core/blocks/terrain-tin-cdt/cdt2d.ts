/**
 * Production adapter of `terrain-tin-cdt@1`: cdt2d, wrapped with no behaviour
 * change (design sections 3.6 and 9, commit 7). The ONLY cdt2d importer once
 * src/core/terrain/triangulate.ts is routed; `src/types/cdt2d.d.ts` stays
 * where it is.
 *
 * The options object is exactly what the two call sites passed before:
 * 'drop' -> `{ delaunay, exterior: false }`, 'keep' -> `{ delaunay }`
 * (cdt2d's own default, exterior true). cdt2d reads its inputs and returns a
 * new triangle array, so nothing is copied on the way in or out.
 */
import cdt2d from 'cdt2d';
import { guard } from '../port';
import { PORT, type ConstrainedDelaunay2D } from './port';

/** Must equal node_modules/cdt2d/package.json (and, from commit 11, the exact root spec): blocks.guard.test.ts. */
export const CDT2D_VERSION = '1.0.0';

export const cdt2dAdapter: ConstrainedDelaunay2D = {
  port: PORT,
  id: `cdt2d@${CDT2D_VERSION}`,
  licence: 'MIT',
  loading: 'bundled',
  layer: 'core',
  // Claims corrected from the strict run and its probes, never from belief.
  caps: {
    requiresDedupedPoints: true,
    requiresConformedEdges: true,
    dropsHoleInteriors: false,
    resolvesCrossings: false,
    deterministic: true,
  },
  triangulate: (input) =>
    guard(() => ({
      triangles: cdt2d(
        input.points as [number, number][],
        input.edges as [number, number][],
        input.exterior === 'drop' ? { delaunay: input.delaunay, exterior: false } : { delaunay: input.delaunay },
      ),
    })),
};
