/**
 * Which 3D tiles draw plants in full. Every tile is its own WebGL context with
 * its own copy of each plant, so only the most recently used ones do; the
 * others show the simple bodies.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';

export const MAX_LIVE_TILES = 2;

/** Most recently used first. */
let order: readonly symbol[] = [];
const listeners = new Set<() => void>();
const set = (next: readonly symbol[]): void => {
  order = next;
  for (const l of listeners) l();
};

export const isLiveTile = (key: symbol): boolean => {
  const at = order.indexOf(key);
  return at >= 0 && at < MAX_LIVE_TILES;
};
/** Marks a tile used: it draws plants in full, and the one used longest ago steps back. */
export const touchTile = (key: symbol): void => {
  if (order[0] !== key) set([key, ...order.filter((k) => k !== key)]);
};
export const releaseTile = (key: symbol): void => set(order.filter((k) => k !== key));

/** Whether this canvas draws plants in full. A press or a wheel turn on it makes it so. */
export const useLiveTile = (canvas: HTMLElement): boolean => {
  const key = useMemo(() => Symbol('tile'), []);
  useEffect(() => {
    const touch = (): void => touchTile(key);
    touch();
    canvas.addEventListener('pointerdown', touch);
    canvas.addEventListener('wheel', touch, { passive: true });
    return () => {
      canvas.removeEventListener('pointerdown', touch);
      canvas.removeEventListener('wheel', touch);
      releaseTile(key);
    };
  }, [canvas, key]);
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => isLiveTile(key),
  );
};
