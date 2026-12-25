/**
 * The left click on a drawn 3D solid that is not in a batch bucket (a solid
 * drawing its own faces, the terrain, an imported model's LOD instances).
 *
 * The nearest drawn solid always takes the click, selectable or not, as the
 * buckets do (SolidBatchLayer): a visible solid never reads as a miss, so the
 * Canvas's empty-click deselect (emptyClick3d.ts) fires only on empty space.
 * It commits only when the clicked face is the front one (frontFace.ts).
 */
import type * as THREE from 'three';
import { isFrontHit } from './frontFace';

/** The parts of an R3F click event the handler reads. */
export interface SolidClickEvent {
  button: number;
  delta: number;
  ray: THREE.Ray;
  eventObject: THREE.Object3D;
  distance: number;
  stopPropagation: () => void;
  nativeEvent: { shiftKey: boolean; clientX: number; clientY: number };
}

/** Commits the click (`shiftKey`, screen position); absent when the solid selects nothing. */
export type SolidClickCommit = (shiftKey: boolean, clientX: number, clientY: number) => void;

export const solidClick3d = (e: SolidClickEvent, scene: () => THREE.Object3D, commit: SolidClickCommit | undefined): void => {
  // Right and middle clicks, and the release of an orbit drag, are not picks.
  if (e.button !== 0 || e.delta > 4) return;
  e.stopPropagation();
  if (!commit) return;
  // A wall or slab in front hides the click.
  if (!isFrontHit(scene(), e.ray, e.eventObject, e.distance)) return;
  commit(e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
};
