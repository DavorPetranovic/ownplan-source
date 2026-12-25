/**
 * The one per-element mesh derive of the session (incremental scale stage 7,
 * elementMeshCache.ts), shared by the 3D layers and tiles
 * (render/scene3d/sharedMeshes.ts) and, since stage 15, by the plan cut and
 * the sheet plan print (view/planCutJobs.ts), so a wall or slab body is built
 * once for every view that draws it.
 */
import { ElementMeshCache } from './elementMeshCache';

export const sharedElementMeshes = new ElementMeshCache();
