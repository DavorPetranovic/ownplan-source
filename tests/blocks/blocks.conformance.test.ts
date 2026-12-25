/**
 * Strict conformance of the production adapters (design section 5.9): in
 * process, tiers s + m, no golden hashes, at most +3 s on the suite. A block's
 * line lands in the commit that brings its fixtures; the lab runs the same
 * specs over every candidate in measure mode.
 */
import { runConformance } from './kit/runConformance';
import { inProcess, inProcessSource } from './kit/port-spec';
import { cdt2DSpec, meshBoolean3DSpec, polygonBoolean2DSpec, triangulation2DSpec } from './kit/specs';
import { polygonClipping } from '@core/blocks/polygon-boolean-2d/polygonClipping';
import { earcutAdapter } from '@core/blocks/polygon-triangulation-2d/earcut';
import { cdt2dAdapter } from '@core/blocks/terrain-tin-cdt/cdt2d';
import Module from 'manifold-3d';
import { manifoldFactory, MANIFOLD_VERSION } from '@core/blocks/mesh-boolean-3d';
import { hiddenLineSpec } from './kit/specs/hiddenLine';
import { roofSkeleton2DSpec } from './kit/specs/roofSkeleton2D';
import { weightedWavefront } from '@core/blocks/roof-skeleton-2d/wavefront';
import { threeEdgeProjectionVendored } from '@render/blocks/hidden-line-projection/threeEdgeProjection';

runConformance(polygonBoolean2DSpec, inProcessSource(polygonBoolean2DSpec, [polygonClipping]), 'strict');
runConformance(triangulation2DSpec, inProcessSource(triangulation2DSpec, [earcutAdapter]), 'strict');
runConformance(cdt2DSpec, inProcessSource(cdt2DSpec, [cdt2dAdapter]), 'strict');
// Async creation (the WASM compiles): the runner id is known at collection, the adapter is made in beforeAll.
runConformance(meshBoolean3DSpec, { ids: [`manifold-3d@${MANIFOLD_VERSION}`], create: async () => [inProcess(meshBoolean3DSpec, await manifoldFactory(Module).create({ platform: 'node' }))] }, 'strict');
// hidden-line-projection: the vendored generator (the render slot's default), plan mode.
runConformance(hiddenLineSpec, inProcessSource(hiddenLineSpec, [threeEdgeProjectionVendored]), 'strict');
// roof-skeleton-2d: the in-house weighted wavefront (roof stage 7).
runConformance(roofSkeleton2DSpec, inProcessSource(roofSkeleton2DSpec, [weightedWavefront]), 'strict');
