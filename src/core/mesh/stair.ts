/**
 * Stair body mesh (v67 stairs, section-representation stage; priorities item
 * 13). Since v78 the body comes from the stair's builder through
 * `core/stairs/resolve.ts`; these two are thin wrappers over `resolveStair`,
 * kept for tests. Drawing code reads `resolveStair(...).parts()`.
 *
 * Builder 'basic': a concrete flight with tread and riser plates, climbing
 * FROM the stair's home storey TO the next storey above (by elevation); with
 * no storey above, a 175 mm-per-riser default.
 */
import type { SceneModel, Stair } from '../types';
import type { MeshData } from './extrude';
import { resolveStair } from '../stairs/resolve';

/** Total rise (mm): next storey above the home storey, else the builder's default. */
export const stairRiseMm = (m: SceneModel, stair: Stair): number => resolveStair(m, stair).metrics.rise;

/** World-frame body of a stair, every part merged into one mesh, or null (no body). */
export const buildStairMesh = (m: SceneModel, stair: Stair): MeshData | null => {
  const meshes = resolveStair(m, stair).meshes();
  if (!meshes.length) return null;
  const positions = new Float32Array(meshes.reduce((sum, mesh) => sum + mesh.positions.length, 0));
  const indices = new Uint32Array(meshes.reduce((sum, mesh) => sum + mesh.indices.length, 0));
  let p = 0;
  let t = 0;
  for (const mesh of meshes) {
    const base = p / 3;
    positions.set(mesh.positions, p);
    for (let i = 0; i < mesh.indices.length; i++) indices[t + i] = base + mesh.indices[i];
    p += mesh.positions.length;
    t += mesh.indices.length;
  }
  return { positions, indices };
};
