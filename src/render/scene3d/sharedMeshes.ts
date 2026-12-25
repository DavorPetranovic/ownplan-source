/**
 * The per-element mesh derive every 3D layer and tile shares (incremental
 * scale stage 7, core/mesh/elementMeshCache.ts; the instance lives in core
 * since stage 15, where the plan cut shares it). When the last 3D layer
 * closes (the body store's last lease), it forgets every element's mesh, so a
 * closed 3D view keeps no meshes of the model alive; reopening derives them
 * again.
 */
import { sharedElementMeshes } from '@core/mesh/sharedElementMeshes';
import { sharedBodyStore } from './bodyStore';

export { sharedElementMeshes };

sharedBodyStore.onAllLeasesClosed(() => sharedElementMeshes.clear());
