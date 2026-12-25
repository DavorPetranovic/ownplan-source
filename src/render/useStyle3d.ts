/**
 * Effective 3D display style: the **active style preset** (picked in the
 * View settings card, or restored from a view's settings when it opens) laid over
 * the global display prefs, field by field (see `style3d.ts` for the pure
 * resolver). No active preset means the global prefs apply unchanged.
 *
 * The shared `activeStyle3dId` is the working copy's 3D style (S7): opening a
 * view sets it and the View settings card edits it, for every 3D tile, a
 * tile showing another 3D view included (K-20: one shared set of settings;
 * `useTilePane3d` is where per-tile settings would plug in later).
 *
 * Stage 17: a 3D canvas resolves the style once (`Style3dProvider`, mounted
 * by Viewport3D) and every solid under it reads it from context. Before, each
 * SolidMesh subscribed to the store and the display prefs itself (eight
 * subscriptions per solid): the larger part of what a 3D tile added to the JS
 * heap (a sampling heap profile on large, build log stage 17). Outside a
 * provider the hook subscribes itself, as before.
 */
import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { useLight3dPrefs } from '@state/realLight';
import { resolveStyle3d, type ResolvedStyle3D } from './style3d';
import { useTilePane3d } from './usePane3dView';

export { resolveStyle3d, type ResolvedStyle3D } from './style3d';

/** The style resolved once for a canvas (null outside a provider). */
const Style3dContext = createContext<ResolvedStyle3D | null>(null);

/** The style from the store and the display prefs, with its own subscriptions. */
export const useStyle3dLive = (): ResolvedStyle3D => {
  const pane3d = useTilePane3d();
  const sharedId = useStore((s) => s.activeStyle3dId);
  const id = pane3d ? pane3d.style3dId : sharedId;
  const preset = useStore((s) => (id ? s.model.styles3d[id] : undefined));
  const faceStyle = useDisplayPrefs((s) => s.faceStyle3d);
  const edges = useDisplayPrefs((s) => s.edges3d);
  const edgeWidth = useDisplayPrefs((s) => s.edgeWidth3d);
  const smoothAngle = useDisplayPrefs((s) => s.smoothAngle3d);
  const shadows = useDisplayPrefs((s) => s.shadows3d);
  // Stage 17: a shadow pass over its frame budget suspends shadows, whatever the style says.
  const autoOff = useDisplayPrefs((s) => s.shadowsAutoOff);
  const light = useLight3dPrefs((s) => s.light);
  const style = resolveStyle3d(preset, { faceStyle, edges, edgeWidth, smoothAngle, shadows, light });
  // A realistic view draws no outlines, and its shadow maps stand still, so they have no frame budget.
  if (style.light?.on) return { ...style, edges: false };
  return autoOff && style.shadows ? { ...style, shadows: false } : style;
};

/** Resolves the style once for everything under it (one 3D canvas). */
export const Style3dProvider = ({ style, children }: { /** In place of the shown one. */ style?: ResolvedStyle3D; children?: ReactNode }) => {
  const live = useStyle3dLive();
  const s = style ?? live;
  // One object per distinct style, so consumers re-render only when a field changes.
  const value = useMemo(
    () => ({ faceStyle: s.faceStyle, edges: s.edges, edgeWidth: s.edgeWidth, smoothAngle: s.smoothAngle, shadows: s.shadows, light: s.light }),
    [s.faceStyle, s.edges, s.edgeWidth, s.smoothAngle, s.shadows, s.light],
  );
  return createElement(Style3dContext.Provider, { value }, children);
};

export const useStyle3d = (): ResolvedStyle3D => {
  const shared = useContext(Style3dContext);
  // A fiber is either under a provider for its whole life or never (the
  // provider sits at the canvas root, and adding or removing it remounts the
  // tree below), so the hooks below run on every render of a fiber or on none.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return shared ?? useStyle3dLive();
};
