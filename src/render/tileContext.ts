/**
 * The view tile a canvas or overlay belongs to (S5). r3f v8 does not bridge
 * React context into a `<Canvas>`, so `Viewport2D` / `Viewport3D` provide it
 * again inside their canvas; the DOM side (SheetView, the tile chrome) reads
 * the provider `ViewTiles` puts round each tile. Null outside any tile (tests,
 * a canvas mounted on its own), where every consumer behaves as before tiles.
 *
 * Per-tile viewpoints (S6): the plan renderers read the storey and view of
 * their own tile through `useTileLevelId` / `useTileViewId` / `useTileView`
 * in place of the shared `activeLevelId` / `activeViewId`. The live tile (and
 * a canvas outside any tile) still reads the shared state (`tileViewpoint`).
 */
import { viewOf } from '@core/index';
import { createContext, useContext } from 'react';
import type { Id, View } from '@core/index';
import { useStore } from '@state/store';
import { tileViewpoint } from '@state/slices/tiles';

export const TileIdContext = createContext<string | null>(null);

/** The id of the tile this component renders in, or null. */
export const useTileId = (): string | null => useContext(TileIdContext);

/** The storey this tile's plan shows. */
export const useTileLevelId = (): Id => {
  const tileId = useTileId();
  return useStore((s) => tileViewpoint(s, tileId).levelId);
};

/** The view this tile shows (a saved plan, a section or an elevation), or null for a storey plan. */
export const useTileViewId = (): Id | null => {
  const tileId = useTileId();
  return useStore((s) => tileViewpoint(s, tileId).viewId);
};

/**
 * Whether this tile ghosts hidden elements: the reveal mode belongs to the
 * view in hand, so only the live tile (or a canvas outside any tile) shows it.
 */
export const useTileReveal = (): boolean => {
  const tileId = useTileId();
  return useStore((s) => s.revealHiddenInView && tileViewpoint(s, tileId).live);
};

/** The view record this tile shows, or null. */
export const useTileView = (): View | null => {
  const tileId = useTileId();
  return useStore((s) => {
    const id = tileViewpoint(s, tileId).viewId;
    return id ? viewOf(s, id) ?? null : null;
  });
};
