/**
 * Block `mesh-boolean-3d` (design section 3.5): an installed slot. The
 * render layer creates the production engine (`render/blocks/install.ts`)
 * and installs it; until then `current()` is null and boolean targets keep
 * their plain bodies. Callers keep their own failure behaviour on `!r.ok`.
 */
import { createInstalledSlot } from '../slot';
import { PORT, type MeshBoolean3D } from './port';

export const meshBoolean3D = createInstalledSlot<MeshBoolean3D>('mesh-boolean-3d', PORT);

export { manifoldMeshBoolean, manifoldFactory, MANIFOLD_VERSION, type ManifoldModule } from './manifold';
export { PORT as MESH_BOOLEAN_3D_PORT } from './port';
export type { MeshBoolean3D, MeshBoolean3DCaps, MeshBoolean3DFactory, MeshBooleanReason, MeshCombineInput, MeshCombineOutput } from './port';
