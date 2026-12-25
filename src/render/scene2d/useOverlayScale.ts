/**
 * Pixel-stable sizing for 2D-plan overlay glyphs (selection handles, snap/draw
 * markers, pivots, …). World-unit (mm) glyphs scale with zoom — tiny when zoomed
 * out, huge when zoomed in. Routing a glyph's size through `px(basePx)` instead
 * keeps it a constant on-screen size at any zoom, and applies the user's
 * `overlayScale` multiplier (Settings ▸ Overlay size).
 *
 * Reads the **reactive** plan zoom (`usePlanZoom`, pushed each frame by
 * `ZoomTracker`) so persistent handles resize live while zooming — not only when
 * something else happens to re-render them.
 *
 * `px(basePx)` returns a **world (model-mm)** length: `basePx * overlayScale /
 * zoom`. At the current zoom (px per model-mm) that renders to exactly
 * `basePx * overlayScale` screen pixels.
 */
import { useDisplayPrefs } from '@state/displayPrefs';
import { usePlanZoom } from './usePlanZoom';

export interface OverlayScale {
  /** Live plan zoom (px per model-mm). */
  zoom: number;
  /** The user's overlay-size multiplier (1 = nominal). */
  scale: number;
  /** World length for a glyph sized `basePx` screen pixels (× the user multiplier). */
  px: (basePx: number) => number;
}

export const useOverlayScale = (): OverlayScale => {
  const zoom = usePlanZoom((s) => s.zoom);
  const scale = useDisplayPrefs((s) => s.overlayScale);
  return { zoom, scale, px: (basePx) => (basePx * scale) / zoom };
};
