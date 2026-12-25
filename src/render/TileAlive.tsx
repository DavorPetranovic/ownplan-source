/**
 * Gate for a canvas scene whose tile has left the layout.
 *
 * Each canvas is its own React root (r3f), subscribed to the store on its own.
 * When a store write both replaces the tiles and changes the model (a file
 * load, a Space switch), the old canvases are about to be unmounted by the page
 * root, but their own roots still receive the store update first. Without this
 * gate they would build and commit the whole new model only to throw it away a
 * moment later (seconds on a large model). The gate renders nothing once its
 * tile is gone, so the stale root drops its scene instead of rebuilding it.
 * A canvas outside the tiles (no tile id) always renders.
 */
import type { ReactNode } from 'react';
import { useStore, type AppState } from '@state/store';

/** Whether a canvas for `tileId` still has a tile in the layout (no tile id: always). */
export const tileIsAlive = (s: Pick<AppState, 'tiles'>, tileId: string | null): boolean =>
  tileId === null || !!s.tiles.tiles[tileId];

export const TileAlive = ({ tileId, children }: { tileId: string | null; children: ReactNode }) => {
  const alive = useStore((s) => tileIsAlive(s, tileId));
  return alive ? <>{children}</> : null;
};
