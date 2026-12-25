/**
 * The box round what a 3D scene shows: the solids and the ground they stand on.
 * Objects marked `userData.noExtents` (plants, lawns, click bodies) count only
 * in a scene that holds nothing else.
 */
import * as THREE from 'three';

/** World-space union of every visible mesh's bounding box (grid, lights, gizmo and the sky excluded). */
export const sceneMeshBox = (scene: THREE.Object3D): THREE.Box3 => {
  const solid = new THREE.Box3();
  const planted = new THREE.Box3();
  const tmp = new THREE.Box3();
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.visible || m.userData.notModel) return;
    // The plant engine: the vertices of its instances stand at the origin, and one mesh states the place of all.
    if (m.userData.vegetation) {
      const box = m.userData.shadowBox as THREE.Box3 | undefined;
      if (box && !box.isEmpty()) planted.union(box);
      return;
    }
    tmp.setFromObject(m);
    if (!tmp.isEmpty()) (m.userData.noExtents ? planted : solid).union(tmp);
  });
  return solid.isEmpty() ? planted : solid;
};
