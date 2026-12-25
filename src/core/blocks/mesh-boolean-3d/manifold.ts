/**
 * Production adapter of `mesh-boolean-3d@1`: manifold-3d, wrapped with no
 * behaviour change (design section 3.5). The boolean evaluation moved here
 * from `core/boolean/evaluate.ts`; core keeps only a type import of
 * manifold-3d (erased at build), and the render layer creates the engine
 * (`render/blocks/install.ts`, the only value importer of manifold-3d).
 */
import type { ManifoldToplevel } from 'manifold-3d';
import { fail, ok, type Result } from '../port';
import { PORT, type MeshBoolean3D, type MeshBoolean3DFactory, type MeshBooleanReason, type MeshCombineOutput } from './port';
import { fromManifoldMesh, weldForCsg } from './weld';
import type { MeshData } from '../../mesh/extrude';

/** Must equal node_modules/manifold-3d/package.json (and, from commit 11, the exact root spec): blocks.guard.test.ts. */
export const MANIFOLD_VERSION = '3.5.1';

/** The manifold-3d default export's real shape (manifold.d.ts:1520): locateFile is required when config is given. */
export type ManifoldModule = (config?: { locateFile: () => string }) => Promise<ManifoldToplevel>;

export const manifoldMeshBoolean = (wasm: ManifoldToplevel): MeshBoolean3D => {
  const { Manifold, Mesh } = wasm;
  const toManifold = (md: MeshData) => {
    const { vertProperties, triVerts } = weldForCsg(md); // 1e-4 mm grid, string-keyed, as before
    return Manifold.ofMesh(new Mesh({ numProp: 3, vertProperties, triVerts }));
  };
  const adapter: MeshBoolean3D = {
    port: PORT,
    id: `manifold-3d@${MANIFOLD_VERSION}`,
    licence: 'Apache-2.0',
    loading: 'separate-wasm',
    layer: 'core',
    caps: { welds: true, requiresManifoldInput: true, manifoldOutput: true, provenance: false, deterministic: true, float64Internal: false },
    combine({ target, ops }): Result<MeshCombineOutput, MeshBooleanReason> {
      const garbage: { delete(): void }[] = [];
      try {
        let result = toManifold(target);
        garbage.push(result);
        for (const { op, mesh } of ops) {
          const m = toManifold(mesh);
          garbage.push(m);
          result = op === 'union' ? result.add(m) : op === 'intersect' ? result.intersect(m) : result.subtract(m);
          garbage.push(result);
        }
        return ok({ mesh: fromManifoldMesh(result.getMesh()) });
      } catch (err) {
        // Mapped to 'non-manifold-input' only once a robust fixture pins the engine message on the pinned version.
        return fail('engine-error', err);
      } finally {
        for (const g of garbage) g.delete(); // WASM handles are not garbage-collected
      }
    },
  };
  return adapter;
};

export const manifoldFactory = (load: ManifoldModule): MeshBoolean3DFactory => ({
  id: `manifold-3d@${MANIFOLD_VERSION}`,
  async create(env) {
    const locate = env.locateFile;
    const wasm = await (locate ? load({ locateFile: () => locate('manifold.wasm') }) : load());
    wasm.setup();
    return manifoldMeshBoolean(wasm);
  },
});
