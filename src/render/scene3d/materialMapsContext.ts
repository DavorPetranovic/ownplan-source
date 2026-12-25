/**
 * The 3D tile's material textures as React context (material textures, v116).
 * No store import, so the batch code and its tests can read the set; the
 * provider that fills it lives in materialMaps.tsx.
 */
import { createContext, useContext, useSyncExternalStore } from 'react';
import { type ResolvedTexture } from '@core/index';
import type { DrawnMaps, MaterialMaps } from './materialMapSet';

export const MaterialMapsContext = createContext<MaterialMaps | null>(null);

const noSubscribe = () => () => {};
const noMap = () => null;
const zero = () => 0;

/** The images drawn for look key `key` now, or null. Re-renders the caller when that changes. */
export const useDrawnMapsByKey = (key: string | null | undefined): DrawnMaps | null => {
  const maps = useContext(MaterialMapsContext);
  return useSyncExternalStore(maps && key ? maps.subscribe : noSubscribe, maps && key ? () => maps.drawn(key) : noMap);
};

/**
 * The images to draw for a look now, or null (no texture, no provider, or no
 * level of its image made yet). Re-renders the caller when that changes.
 */
export const useDrawnMaps = (texture: ResolvedTexture | null | undefined): DrawnMaps | null => useDrawnMapsByKey(texture?.key);

/** The tile's whole set (null outside a provider). Re-renders the caller whenever any texture arrives, changes or leaves. */
export const useMaterialMapSet = (): MaterialMaps | null => {
  const maps = useContext(MaterialMapsContext);
  useSyncExternalStore(maps ? maps.subscribe : noSubscribe, maps ? () => maps.version : zero);
  return maps;
};
