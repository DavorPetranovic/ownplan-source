/**
 * Render-layer engine creation for the block slots (design section 3.5;
 * replaces `render/manifoldBoot.ts`). The only value importer of manifold-3d:
 * the wasm URL is a bundler concern (Vite `?url`), so the engine is created
 * here and installed into the core `mesh-boolean-3d` slot.
 *
 * Called once at app startup and **non-blocking**: the 3D layer subscribes via
 * `onBooleanEngineReady` and re-derives boolean bodies the moment the async load
 * resolves. If it fails, the app still works: boolean targets render their plain
 * (un-cut) bodies. Skips when a lab boot already installed a candidate (D4).
 */
import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { meshBoolean3D, manifoldFactory } from '@core/blocks';

let started = false;

export const installRenderBlocks = async (): Promise<void> => {
  if (started || meshBoolean3D.current()) return;
  started = true;
  try {
    meshBoolean3D.install(await manifoldFactory(Module).create({ platform: 'browser', locateFile: () => wasmUrl }));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('manifold-3d failed to initialise; boolean cuts disabled.', err);
  }
};
