/**
 * The species a 3D canvas draws with their picture now. The plant engine says
 * so once they stand (Planting3D.tsx), and the simple bodies of those plants
 * step back (Plants3D.tsx). One answer per canvas, named by its scene.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { useThree } from '@react-three/fiber';

export type Pictured = ReadonlySet<string>;
/** What the plant engine has standing in a canvas. */
export interface Standing {
  /** The species that draw with their picture. */
  drawn: Pictured;
  /** Those whose picture is still on its way. One that is in neither has none. */
  awaited: Pictured;
}
const NONE: Pictured = new Set();
/** The pictures are on their way: pale shapes stand in for every plant (Planting3D.tsx). */
const COMING: Pictured = new Set();

/** Canvases that show less than all of their planting: pictures are on their way, or areas are being built. A picture for a sheet waits for them. */
export const plantingUnderway = new Set<object>();

/** Why the page that takes pictures for sheets cannot show all plants; null while nothing is wrong. It takes no more pictures then. */
export const plantingFault: { why: string | null } = { why: null };

const byScene = new WeakMap<object, Pictured>();
const listeners = new Set<() => void>();

/** `species` draw with their picture in the canvas of `scene`; null = none do, 'coming' = none yet. */
export const setPictured = (scene: object, species: Pictured | 'coming' | null): void => {
  const next = species === 'coming' ? COMING : species ?? NONE;
  if ((byScene.get(scene) ?? NONE) === next) return;
  byScene.set(scene, next);
  for (const l of listeners) l();
};

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const usePictured = (): Pictured => {
  const scene = useThree((s) => s.scene);
  return useSyncExternalStore(subscribe, useCallback(() => byScene.get(scene) ?? NONE, [scene]));
};

/** Whether someone else than the simple body draws a plant of that species in this canvas. */
export const useDrawnElsewhere = (): ((speciesId: string) => boolean) => {
  const now = usePictured();
  return useCallback((id) => now === COMING || now.has(id), [now]);
};

/** Whether the plant engine draws in this canvas, be it a lawn alone. */
export const usePlantsStand = (): boolean => {
  const now = usePictured();
  return now !== NONE && now !== COMING;
};
