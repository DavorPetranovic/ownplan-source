/**
 * Pure 3D-style resolution (no store imports — unit-testable headless; the
 * store-connected hook lives in `useStyle3d.ts`). A view's saved `style3d`
 * overlays the global display prefs field by field: per-view styles are
 * strictly opt-in and an absent field falls back to the global value.
 */
import { type Style3D, type StyleLight3D, type FaceStyle3D } from '@core/index';

export interface ResolvedStyle3D {
  faceStyle: FaceStyle3D;
  edges: boolean;
  edgeWidth: number;
  smoothAngle: number;
  shadows: boolean;
  /** Realistic light (v123). A style's own block counts whole, never mixed with the browser's. */
  light?: StyleLight3D;
}

/** Per-field overlay: the view style wins where present. */
export const resolveStyle3d = (style: Style3D | undefined, prefs: ResolvedStyle3D): ResolvedStyle3D => ({
  faceStyle: style?.faceStyle ?? prefs.faceStyle,
  edges: style?.edges ?? prefs.edges,
  edgeWidth: style?.edgeWidth ?? prefs.edgeWidth,
  smoothAngle: style?.smoothAngle ?? prefs.smoothAngle,
  shadows: style?.shadows ?? prefs.shadows,
  ...(style?.light ?? prefs.light ? { light: style?.light ?? prefs.light } : {}),
});
