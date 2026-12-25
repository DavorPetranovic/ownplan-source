/**
 * Occlusion test for a 3D click pick (G34): is the clicked face the nearest
 * solid face along the click ray?
 *
 * Only pickable solids take part in R3F's event raycast, so a wall or slab in
 * front of a clicked sweep would not stop the click by itself. This casts the
 * ray against every visible face mesh in the scene. Fat edge lines
 * (`LineSegments2` / `Line2`, drei `<Line>`) are left out: they hide nothing,
 * and their raycast needs a camera the plain `Raycaster` does not carry.
 */
import * as THREE from 'three';

/** A visible face mesh that hides what is behind it (fat edge lines do not). */
export const isSolidFace = (o: THREE.Object3D): boolean => {
  const m = o as THREE.Mesh & { isLineSegments2?: boolean; isLine2?: boolean };
  return !!m.isMesh && !m.isLineSegments2 && !m.isLine2 && m.visible;
};

/** Whether every ancestor of `o` is visible (a hidden group hides its meshes). */
export const shown = (o: THREE.Object3D): boolean => {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
};

/**
 * True when no other solid face lies in front of `hit` (a mesh hit at
 * `distance` along `ray`) by more than `tolerance`.
 */
export const isFrontHit = (
  scene: THREE.Object3D,
  ray: THREE.Ray,
  hit: THREE.Object3D,
  distance: number,
  tolerance = 1,
): boolean => {
  const faces: THREE.Object3D[] = [];
  scene.traverse((o) => {
    if (isSolidFace(o) && shown(o)) faces.push(o);
  });
  const rc = new THREE.Raycaster(ray.origin, ray.direction);
  const front = rc.intersectObjects(faces, false)[0];
  return !front || front.object === hit || front.distance >= distance - tolerance;
};
