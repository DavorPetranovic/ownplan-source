/**
 * Stage 17: installs meshoptimizer's simplifier as the core's projection
 * simplifier (core/mesh/imported.ts `importedProjectionMesh`) once its WASM is
 * ready. From then on an imported model past PROJECTION_MAX_TRIS triangles is
 * projected (plan HLR, plan cut, sections, 3D view drawings) from the same
 * simplified mesh the 3D view draws at its simplified level (a tenth of the
 * triangles at most 2% error, borders locked). Until then the plan skips such
 * a model (Projections2D) rather than start a minutes-long HLR of its full
 * mesh; a failed WASM load leaves the full meshes, as before stage 17.
 *
 * The simplified mesh is frozen: its content key is then computed once
 * (hlr.ts `hlrKey`), not per placement and render.
 */
import { MeshoptSimplifier } from 'meshoptimizer';
import { setProjectionSimplifier, type MeshData } from '@core/index';
import { simplifyPart } from '../scene3d/importedLod';

export const simplifyForProjection = (m: MeshData): MeshData => {
  const s = simplifyPart(m.positions, m.indices, null);
  return Object.freeze({ positions: s.positions, indices: s.indices });
};

let started = false;
/** Start loading the simplifier and install it when ready (idempotent). */
export const installProjectionSimplifier = (): Promise<void> => {
  if (started) return MeshoptSimplifier.ready.then(() => undefined);
  started = true;
  return MeshoptSimplifier.ready.then(
    () => setProjectionSimplifier(simplifyForProjection),
    (e: unknown) => console.warn('projection simplifier unavailable; imported models project at full detail', e),
  );
};
