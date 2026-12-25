/**
 * Tile-effective display filters for the **3D** renderers. Every tile draws
 * through the one shared working copy of the view settings (S7, M9 B: opening
 * a 3D view puts its settings there, and the View settings card edits it), so
 * a 3D tile showing the applied 3D view reads the shared state like the plan.
 *
 * Per-tile viewpoints (S6): a 3D tile may show another 3D view than the
 * applied one (its camera is its own), yet it still draws through the shared
 * working copy: one set of view settings for every tile (K-20; tiles with
 * settings of their own are later). `useTilePane3d` is where they would plug
 * in; `tileOwn3dView` names the view such a tile shows.
 */
import { useMemo } from 'react';
import { type Id, type RenoContext, type View, withElementHides } from '@core/index';
import { useStore, type AppState } from '@state/store';
import type { Pane3D } from '@state/slices/sheets';

/** The 3D view a tile shows when it is not the applied one (S6); undefined otherwise. */
export const tileOwn3dView = (s: Pick<AppState, 'tiles' | 'activeView3dId' | 'model'>, tileId: string | null): View | undefined => {
  const ref = tileId ? s.tiles.tiles[tileId]?.item.refId ?? null : null;
  return ref && ref !== s.activeView3dId ? s.model.views[ref] : undefined;
};

/**
 * The bundle a 3D tile draws through; null = the shared working copy, which
 * every tile uses (K-20, see the header).
 */
export const useTilePane3d = (): Pane3D | null => null;

/** The 3D tile's hidden-layer set (the shared working copy's). */
export const useHiddenLayerIds3d = (): Record<Id, boolean> => {
  const pane3d = useTilePane3d();
  const shared = useStore((s) => s.hiddenLayerIds);
  return pane3d ? pane3d.hiddenLayerIds : shared;
};

/**
 * The 3D pane's renovation context (the `useRenoContext` twin). The 3D preview
 * never suspends the filter (it is a whole-model preview, not an editing
 * context), so there is no `suspend` argument.
 */
export const useRenoContext3d = (): RenoContext | null => {
  const pane3d = useTilePane3d();
  const sharedId = useStore((s) => s.activeRenovationFilterId);
  const id = pane3d ? pane3d.renovationFilterId : sharedId;
  const filter = useStore((s) => (id ? s.model.renovationFilters[id] : undefined));
  const styles = useStore((s) => s.model.renovationStyles);
  // The Navigator eye hides elements in every pane (K-30b A), the 3D one too.
  const hidden = useStore((s) => s.hiddenElementIds);
  return useMemo(
    () => withElementHides(filter ? { filter, styles } : null, styles, hidden),
    [filter, styles, hidden],
  );
};
