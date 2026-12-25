/**
 * The camera a parallel view's picture is taken with (core
 * `parallelPictureCamera`): a lens of a fraction of a degree, kilometres off.
 * What the scene measures from the eye (the near plane, the sun's shadow map)
 * would be spread over the whole way; these say where it belongs.
 */
import * as THREE from 'three';

/** Narrower than any lens a view can have (degrees). */
const FAR_LENS = 2;

export const isFarEye = (camera: THREE.Camera): camera is THREE.PerspectiveCamera =>
  (camera as THREE.PerspectiveCamera).isPerspectiveCamera && (camera as THREE.PerspectiveCamera).fov < FAR_LENS;

/** The near plane of a far eye this far from its target: the depth buffer keeps to the part of the way the model is on. */
export const farEyeNear = (distance: number): number => distance * 0.3;

/** Where an eye with an ordinary lens would stand to see as much round `target`; any other camera's own place. */
export const eyeUpClose = (camera: THREE.Camera, target: THREE.Vector3): THREE.Vector3 =>
  isFarEye(camera)
    ? target.clone().lerp(camera.position, Math.tan((camera.fov * Math.PI) / 360) / Math.tan(Math.PI / 8))
    : camera.position;
