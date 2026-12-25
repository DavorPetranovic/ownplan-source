/**
 * What the rest of the 3D scene needs to know about planar mirrors
 * (`GlassMirrors3D.tsx`). No three code here, so any layer can import it.
 *
 * Opting out, or stating what a surface is: `userData.mirror`.
 * - on an object, `'skip'`: the object and everything below it is left out of
 *   mirror images (the grid, selection lines, previews, gizmos);
 * - on a mesh or a material, `'water'`: its level upward faces are still water
 *   (ripples, one mirror plane) whatever its opacity;
 * - on a mesh or a material, `'none'`: a see-through surface that is no mirror.
 *
 * Drawing for another camera: a layer that prepares itself for the camera once
 * per frame (instanced plants with detail levels chosen for the eye) registers
 * a {@link MirrorHook}. The order within one frame is:
 *
 *   useFrame callbacks (plants plan their levels for the eye)
 *   shadow map, once
 *   for each mirror plane in use: beforeMirror(mirror camera), draw, afterMirror(eye camera)
 *   the picture itself, drawn for the eye
 *
 * `beforeMirror` plans for the camera it gets, coarser than for the eye: what a
 * pane shows stands beside or behind the viewer, so the eye's plan says nothing
 * about it. `afterMirror` puts everything back as the eye needs it. The mirror
 * camera's matrices are final: its projection is cut to the panes on screen and
 * its near plane is the glass, so near and far mean nothing; cull with
 * projectionMatrix * matrixWorldInverse. `fov` and `zoom` are the eye's, and the
 * target with its viewport is set, so projectionMatrix[5] times the height of
 * the viewport is the true size on screen. Every plane keeps one camera object
 * until it leaves (`mirrorGone`): plans can be kept by it. Both calls are synchronous, inside the
 * renderer's render call and before it walks the scene; objects of the layer's
 * own may come and go there. Hooks hear every 3D canvas: compare `scene`.
 */
import type { Camera, Object3D } from 'three';

export type MirrorRole = 'skip' | 'water' | 'none';

/** `userData` of an object that mirrors leave out (one shared object, so a re-render changes nothing). */
export const MIRROR_SKIP: { readonly mirror: MirrorRole } = Object.freeze({ mirror: 'skip' });

export interface MirrorHook {
  /** The scene is about to be drawn for `camera`, the eye as seen in one mirror. */
  beforeMirror?: (camera: Camera, scene?: Object3D) => void;
  /** That mirror is drawn; `camera` is the eye again. */
  afterMirror?: (camera: Camera, scene?: Object3D) => void;
  /** Nothing will be drawn for this mirror camera again: plans kept by it can go. */
  mirrorGone?: (camera: Camera, scene?: Object3D) => void;
}

const hooks = new Set<MirrorHook>();

/** Join every mirror draw; returns the call that leaves again. */
export const addMirrorHook = (hook: MirrorHook): (() => void) => {
  hooks.add(hook);
  return () => void hooks.delete(hook);
};

export const beforeMirror = (camera: Camera, scene?: Object3D): void => hooks.forEach((h) => h.beforeMirror?.(camera, scene));
export const afterMirror = (camera: Camera, scene?: Object3D): void => hooks.forEach((h) => h.afterMirror?.(camera, scene));
export const mirrorGone = (camera: Camera, scene?: Object3D): void => hooks.forEach((h) => h.mirrorGone?.(camera, scene));

const mirrored = new WeakSet<object>();

/** States that a material draws its own reflection; returns the call that takes it back. */
export const markMirrored = (material: object): (() => void) => {
  mirrored.add(material);
  return () => void mirrored.delete(material);
};

/** Whether a material holds its reflection already, so the screen-space effect leaves it alone. */
export const isMirrored = (material: object): boolean => mirrored.has(material);
