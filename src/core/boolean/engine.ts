/**
 * Boolean (CSG) engine handle: a compatibility shim over the `mesh-boolean-3d`
 * block's installed slot (design section 3.5).
 *
 * The WASM engine (`manifold-3d`) is created by the render layer
 * (`render/blocks/install.ts`), which needs a bundler-specific wasm URL, and
 * installed into the slot. This module stays framework- and bundler-agnostic —
 * only a **type-only** import of manifold-3d (erased at build). The engine
 * arrives asynchronously, so callers either check {@link isBooleanEngineReady}
 * or subscribe via {@link onBooleanEngineReady} to re-derive once it is ready.
 *
 * One listener difference from the pre-block handle: a callback registered
 * after the engine is ready is also called on later installs (the app installs
 * exactly once).
 */
import type { ManifoldToplevel } from 'manifold-3d';
import { meshBoolean3D, manifoldMeshBoolean } from '../blocks/mesh-boolean-3d';

/** Install an initialised manifold-3d toplevel as the slot's engine; notifies ready subscribers. */
export const setBooleanEngine = (api: ManifoldToplevel): void => meshBoolean3D.install(manifoldMeshBoolean(api));

/** Whether the CSG engine is ready (booleans evaluate; else targets stay un-cut). */
export const isBooleanEngineReady = (): boolean => meshBoolean3D.current() !== null;

/**
 * Subscribe to "engine became ready". Fires immediately if it already is. Returns
 * an unsubscribe. Lets the 3D layer re-derive once the async WASM load completes.
 */
export const onBooleanEngineReady = (cb: () => void): (() => void) => meshBoolean3D.onChange(() => cb());
