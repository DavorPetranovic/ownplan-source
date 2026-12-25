/** The light the plants are drawn in: the sun, its shadow maps, and who looks at them. */
import * as THREE from 'three';
import { useSunLight } from '@state/sunLight';
import type { LightState } from '../vegetation/engine/types';

/** The lights that draw shadow maps: the sun's, and under realistic light a second that covers the whole model. */
const sunsOf = (scene: THREE.Object3D): THREE.DirectionalLight[] =>
  scene.children.filter((o): o is THREE.DirectionalLight => (o as THREE.DirectionalLight).isDirectionalLight === true && o.castShadow);

const sunDir = new THREE.Vector3();

/** `shadows`: the 3D style draws them. Without them, or without sun, nobody looks: the engine asks for no map of its own. */
export const lightOf = (scene: THREE.Object3D, camera: THREE.Camera, gl: THREE.WebGLRenderer, shadows: boolean): LightState => {
  const [sun, sunFar] = sunsOf(scene);
  const { direction, intensity } = useSunLight.getState();
  const eye = shadows && intensity > 0 && (camera as THREE.PerspectiveCamera).isPerspectiveCamera ? (camera as THREE.PerspectiveCamera) : undefined;
  // The whole canvas, also while the moving view draws fewer pixels: the shadows stay when it comes to rest.
  return { sunDir: sunDir.set(...direction), sun, sunFar, eye, eyePx: gl.domElement.height };
};
