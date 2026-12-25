/**
 * Says that the sun's shadow maps stand where this frame needs them, and which
 * of them will be drawn (`SunShadow3D.tsx`). Who fills a list of casters for a
 * map (the plants) does it then: the order of the frame callbacks follows the
 * order in which things were mounted, and a map drawn with the list of its old
 * place would keep it. No three code here, so any layer can import it.
 */
import type { Object3D } from 'three';

type SunHook = (scene: Object3D) => void;

const hooks = new Set<SunHook>();

/** Hear of every canvas' sun once per frame, before anything is drawn; returns the call that leaves again. */
export const addSunHook = (hook: SunHook): (() => void) => {
  hooks.add(hook);
  return () => void hooks.delete(hook);
};

export const sunPlaced = (scene: Object3D): void => hooks.forEach((h) => h(scene));
