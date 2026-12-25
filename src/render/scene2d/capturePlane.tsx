/**
 * Invisible pointer-capture plane for the 2D plan's pointer-driven commands.
 *
 * Pointer overlays (crop, draw, measure, …) need a mesh under the cursor to
 * receive click / move events and report the world point. A fixed-size plane at
 * the world origin only works near (0,0): pan or place a reference more than half
 * the plane's width away and the cursor falls off it, so events stop firing.
 *
 * This plane instead rides the camera every frame and scales to cover the
 * orthographic frustum (plus a margin), so it's always under the view at any pan
 * distance or zoom. Render it at the z the command wants its picks to resolve on.
 */

import { useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * Fit the plane to the camera: centred under it, scaled to cover the
 * orthographic frustum plus a margin. Also refreshes the world matrix, which
 * the raycaster reads, so the plane takes a pick before any frame has drawn.
 */
export const fitCapturePlane = (mesh: THREE.Object3D, camera: THREE.Camera, z: number): void => {
  mesh.position.set(camera.position.x, camera.position.y, z);
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const cam = camera as THREE.OrthographicCamera;
    const w = (cam.right - cam.left) / cam.zoom;
    const h = (cam.top - cam.bottom) / cam.zoom;
    const s = Math.max(w, h) * 1.5; // cover the frustum corners + a pan margin
    mesh.scale.set(s, s, 1);
  }
  mesh.updateMatrixWorld();
};

/**
 * The plane's raycast: refit the plane to the camera the pick is cast from,
 * then test it. A tile draws on demand, so a press into a tile that has not
 * drawn since its camera or viewpoint changed (it just gained focus) would
 * otherwise test a plane still fitted to the old camera and miss.
 *
 * The plane is then centred where the ray crosses its z. The ray comes from
 * the camera's world matrix, which only a frame refreshes, while the fit reads
 * the camera's position, which a camera move sets at once: between the move
 * and the next frame the two disagree, and a plane centred on the position
 * alone can still lie off the ray.
 */
export const captureRaycast = (z: number, fallback: () => THREE.Camera | undefined) =>
  function (this: THREE.Mesh, raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    const cam = (raycaster.camera as THREE.Camera | null | undefined) ?? fallback();
    if (cam) fitCapturePlane(this, cam, z);
    const before = hits.length;
    THREE.Mesh.prototype.raycast.call(this, raycaster, hits);
    const { origin, direction } = raycaster.ray;
    if (hits.length > before || Math.abs(direction.z) < 1e-9) return;
    // Off the plane: move it under the ray, a quarter of its size aside so the
    // ray crosses inside one triangle, never on the shared diagonal (two hits).
    const t = (z - origin.z) / direction.z;
    this.position.set(origin.x + direction.x * t + this.scale.x / 4, origin.y + direction.y * t, z);
    this.updateMatrixWorld();
    THREE.Mesh.prototype.raycast.call(this, raycaster, hits);
  };

interface CapturePlaneProps {
  /** World z of the pick plane (e.g. in front of the edges being picked). */
  z: number;
  onClick?: (e: ThreeEvent<MouseEvent>) => void;
  onDoubleClick?: (e: ThreeEvent<MouseEvent>) => void;
  onPointerMove?: (e: ThreeEvent<PointerEvent>) => void;
  onPointerDown?: (e: ThreeEvent<PointerEvent>) => void;
  onPointerUp?: (e: ThreeEvent<PointerEvent>) => void;
}

export const CapturePlane = ({ z, onClick, onDoubleClick, onPointerMove, onPointerDown, onPointerUp }: CapturePlaneProps) => {
  const ref = useRef<THREE.Mesh>(null);
  const camera = useThree((s) => s.camera);

  // Fit at mount too: the canvas draws on demand, so the first click (a pen or
  // touch tap, with no pointer move before it) can come before the next frame.
  // A plane still at its 1 x 1 mount size at the origin would miss that click.
  // (Guarded: a DOM test render mounts a plain element and no camera.)
  useLayoutEffect(() => {
    if (ref.current?.isObject3D && camera) fitCapturePlane(ref.current, camera, z);
  }, [camera, z]);

  useFrame(({ camera: cam }) => {
    if (ref.current) fitCapturePlane(ref.current, cam, z);
  });

  // Refit at pick time as well, so a press before the next frame still lands.
  const camRef = useRef(camera);
  camRef.current = camera;
  const raycast = useMemo(() => captureRaycast(z, () => camRef.current), [z]);

  return (
    <mesh ref={ref} raycast={raycast} onClick={onClick} onDoubleClick={onDoubleClick} onPointerMove={onPointerMove} onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
      <planeGeometry args={[1, 1]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  );
};
