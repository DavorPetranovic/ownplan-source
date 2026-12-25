import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { useStore } from './state/store';
import { installRenderBlocks } from './render/blocks/install';
import { pictureHost } from './render/picture/pictureFrame';
import { installProjectionSimplifier } from './render/projection/projectionSimplifier';
import './styles/global.css';

// Dev-only store handle for headless verification (agent tooling drives the
// zustand store directly where R3F canvas clicks can't reach). Not in builds.
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__caddStore = useStore;
}

// Kick off the CSG (manifold-3d) WASM load in the background and install it into
// the mesh-boolean-3d slot; the 3D layer picks it up via `onBooleanEngineReady`
// once ready. Non-blocking so the app boots now.
void installRenderBlocks();
// Stage 17: heavy imported models project from their simplified mesh (core importedProjectionMesh).
void installProjectionSimplifier();

const host = document.getElementById('root')!;
const pictures = pictureHost();
if (pictures) {
  // The hidden frame that takes pictures of 3D views for the sheets: no app, one 3D canvas.
  void import('./render/picture/pictureStage')
    .then((m) => m.startPictureStage(host))
    .then(pictures.ready, (e: unknown) => pictures.failed(e instanceof Error ? e.message : String(e)));
} else {
  ReactDOM.createRoot(host).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}
