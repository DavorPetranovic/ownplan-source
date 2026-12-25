/**
 * "Zoom extents" for the 3D preview: a middle-button double-click (or the
 * `view.fit` command, Ctrl+', via `useFitRequest`) frames all solid / wall /
 * terrain geometry. It unions the world-space bounding box of
 * every mesh in the scene — the reference grid is a `LineSegments` (not a mesh)
 * and the gizmo renders in its own portal scene, so both are naturally excluded
 * — then dollies the perspective camera along its current view direction until
 * that box's bounding sphere fits the frustum. Lives inside the 3D `<Canvas>`,
 * mirroring `MiddleDragModifier`'s pattern.
 */
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useMiddleDoubleClick } from '../useMiddleDoubleClick';
import { useFitRequest } from '../fitRequest';
import { sceneMeshBox } from './sceneBox';

// OrbitControls (drei) exposes only `.target` + `.update` of what we need here.
interface OrbitLike {
  target: THREE.Vector3;
  update: () => void;
}

const MARGIN = 1.15; // pull back 15% beyond a tight fit so nothing kisses the edge

/**
 * Where a camera looking along its present direction stands so a sphere fills
 * its picture: the eye's distance along the view to the sphere's centre, and
 * how far above the axis that centre is (not 0 under a shifted lens, whose
 * picture lies beside the axis). `shift` in shares of the picture's height.
 */
export const fitSphere = (radius: number, fovDeg: number, aspect: number, shift: number): { ahead: number; above: number } => {
  const half = Math.tan((fovDeg * Math.PI) / 360);
  // The picture's lower and upper edge as angles; the middle between them touches a sphere evenly.
  const lo = Math.atan(half * (2 * shift - 1));
  const hi = Math.atan(half * (2 * shift + 1));
  const mid = (lo + hi) / 2;
  const tall = radius / Math.sin((hi - lo) / 2);
  const wide = radius / (Math.cos(mid) * Math.sin(Math.atan(half * aspect)));
  const d = Math.max(tall, wide) * MARGIN;
  return { ahead: d * Math.cos(mid), above: d * Math.sin(mid) };
};

export const ZoomExtents3D = () => {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const controls = useThree((s) => s.controls) as OrbitLike | null;
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);

  const fit = () => {
    const box = sceneMeshBox(scene);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const center = sphere.center;
    const radius = Math.max(sphere.radius, 1e-3);

    const shift = camera.view?.enabled ? -camera.view.offsetY / camera.view.fullHeight : 0;
    const { ahead: dist, above } = fitSphere(radius, camera.fov, camera.aspect, shift);

    const target = controls ? controls.target : new THREE.Vector3();
    const dir = new THREE.Vector3().subVectors(camera.position, target);
    if (dir.lengthSq() < 1e-9) dir.set(1, -1, 1); // degenerate: fall back to a default angle
    dir.normalize();

    // The orbit turns round the point on the axis; a shifted lens has the model beside it.
    if (above) center.addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion), -above);
    camera.position.copy(center).addScaledVector(dir, dist);
    camera.far = Math.max(camera.far, dist + radius * 2 + 1000); // never clip the framed body
    camera.updateProjectionMatrix();
    if (controls) {
      controls.target.copy(center);
      controls.update();
    }
    invalidate();
  };
  useMiddleDoubleClick(gl.domElement, fit);
  useFitRequest('3d', fit);

  return null;
};
