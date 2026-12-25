/**
 * The camera that draws what a plane mirrors.
 *
 * The eye is mirrored in the plane and its picture turned round left to right,
 * so triangles keep their winding and lights their sides. A point of the plane
 * at (x, y) in the eye's picture is then at (-x, y) in the mirror's, which is
 * all the glass needs to find its reflection.
 */
import * as THREE from 'three';
import type { ScreenRect } from './mirrorPlanes';

/** Whole pixels of a target, from the bottom left. */
export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The pixels of a `w` by `h` mirror image that a part of the eye's picture
 * needs, `pad` pixels wider (filtering, ripples). Left and right change places.
 */
export const mirrorPixels = (box: ScreenRect, w: number, h: number, pad = 2): PixelRect => {
  const x = Math.max(0, Math.floor((1 - box.x1) * w) - pad);
  const y = Math.max(0, Math.floor(box.y0 * h) - pad);
  const r = Math.min(w, Math.ceil((1 - box.x0) * w) + pad);
  const t = Math.min(h, Math.ceil(box.y1 * h) + pad);
  return { x, y, w: Math.max(1, r - x), h: Math.max(1, t - y) };
};

/**
 * Replaces the near plane of a perspective projection by `plane` (view space,
 * w = constant, positive on the side that is drawn), after E. Lengyel: depth is
 * measured from that plane and the far plane still holds the whole old view.
 */
export const setObliqueNear = (projection: THREE.Matrix4, plane: THREE.Vector4): THREE.Matrix4 => {
  const p = projection.elements;
  const q = new THREE.Vector4((Math.sign(plane.x) + p[8]) / p[0], (Math.sign(plane.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
  const c = plane.clone().multiplyScalar(2 / plane.dot(q));
  [p[2], p[6], p[10], p[14]] = [c.x, c.y, c.z + 1, c.w];
  return projection;
};

/**
 * Narrows a projection to some pixels of its picture: drawn into a viewport of
 * those pixels it gives exactly the picture it gave before, and everything
 * beside them is culled.
 */
export const cropProjection = (projection: THREE.Matrix4, part: PixelRect, w: number, h: number): THREE.Matrix4 => {
  const sx = w / part.w;
  const sy = h / part.h;
  const tx = -(((part.x + part.w / 2) / w) * 2 - 1) * sx;
  const ty = -(((part.y + part.h / 2) / h) * 2 - 1) * sy;
  return projection.premultiply(new THREE.Matrix4().set(sx, 0, 0, tx, 0, sy, 0, ty, 0, 0, 1, 0, 0, 0, 0, 1));
};

const TURN = new THREE.Matrix4().makeScale(-1, 1, 1);

/** The mirror image of space in the plane normal . p = d. */
export const reflection = (n: THREE.Vector3, d: number): THREE.Matrix4 =>
  new THREE.Matrix4().set(
    1 - 2 * n.x * n.x, -2 * n.x * n.y, -2 * n.x * n.z, 2 * d * n.x,
    -2 * n.y * n.x, 1 - 2 * n.y * n.y, -2 * n.y * n.z, 2 * d * n.y,
    -2 * n.z * n.x, -2 * n.z * n.y, 1 - 2 * n.z * n.z, 2 * d * n.z,
    0, 0, 0, 1,
  );

/**
 * Sets `out` behind the plane for the eye `camera`. `skin`: nothing nearer to
 * the plane than this is drawn (the pane's own face, its neighbours in the plane).
 */
export const standBehind = (out: THREE.PerspectiveCamera, camera: THREE.PerspectiveCamera, normal: THREE.Vector3, d: number, skin: number): void => {
  out.matrixAutoUpdate = out.matrixWorldAutoUpdate = false;
  out.fov = camera.fov;
  out.aspect = camera.aspect;
  out.near = camera.near;
  out.far = camera.far;
  out.zoom = camera.zoom;
  out.matrixWorld.multiplyMatrices(reflection(normal, d), camera.matrixWorld).multiply(TURN);
  out.matrixWorld.decompose(out.position, out.quaternion, out.scale);
  out.matrix.copy(out.matrixWorld);
  out.matrixWorldInverse.copy(out.matrixWorld).invert();
  out.projectionMatrix.copy(camera.projectionMatrix);
  // An off-centre picture (a tiled export) turns round with the rest.
  out.projectionMatrix.elements[8] *= -1;
  const near = new THREE.Plane(normal.clone(), -d - skin).applyMatrix4(out.matrixWorldInverse);
  setObliqueNear(out.projectionMatrix, new THREE.Vector4(near.normal.x, near.normal.y, near.normal.z, near.constant));
  out.projectionMatrixInverse.copy(out.projectionMatrix).invert();
};
