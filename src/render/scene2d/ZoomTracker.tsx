/**
 * Mirrors the live plan camera's zoom into `usePlanZoom` so pen-weight sizing
 * tracks it. Mounted inside the 2D <Canvas>. Runs in `useFrame` — which, under
 * frameloop="demand", fires only on rendered frames (i.e. during pan/zoom, not
 * when idle) — pushing the zoom whenever it changes and requesting one repaint so
 * the updated line widths land. Panning leaves zoom unchanged, so it's a no-op.
 *
 * It writes this canvas's own zoom store (one per view tile, S5), and the
 * module store as the last reported zoom; only the canvas's own store drives
 * its renderers, so two tiles at different zooms never fight over one value.
 */
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { usePlanZoom, usePlanZoomApi } from './usePlanZoom';

export const ZoomTracker = () => {
  const api = usePlanZoomApi();
  useFrame(({ camera, invalidate }) => {
    const zoom = (camera as THREE.OrthographicCamera).zoom;
    if (api.getState().zoom !== zoom) {
      api.getState().setZoom(zoom);
      usePlanZoom.getState().setZoom(zoom);
      invalidate(); // repaint so re-rendered line widths show this frame
    }
  });
  return null;
};
