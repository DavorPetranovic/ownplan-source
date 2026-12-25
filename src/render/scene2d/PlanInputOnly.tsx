/**
 * Mounts plan-input overlays (draw / place tools, plan-XY transforms) only in
 * a tile that takes plan input. An object editor's Front / Side / Left tile
 * draws the object in elevation, so a plan tool there would preview at plan
 * coordinates and write a plan point from an elevation click. Unmounted, the
 * tool shows nothing in that tile and its clicks fall through to nothing (the
 * idle pick / marquee overlays stand down while a command runs).
 */
import type { ReactNode } from 'react';
import { useStore } from '@state/store';
import { planInputTile } from '@state/slices/tiles';
import { useTileId } from '../tileContext';

export const PlanInputOnly = ({ children }: { children: ReactNode }) => {
  const tileId = useTileId();
  const ok = useStore((s) => planInputTile(s, tileId));
  return ok ? <>{children}</> : null;
};
