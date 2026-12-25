/**
 * The wheel zoom of a 3D view that goes to the cursor and past it (Dev Note
 * 2026-12-15), a trial beside the zoom to the orbit point: File > Settings,
 * "Wheel zoom" (`zoom3d`). The law is in `wheelZoom.ts`; here it is given the
 * ray through the cursor and the distance to what the scene draws along it.
 *
 * The orbit controls keep their own wheel zoom for the other setting. They
 * hear the wheel on the same element, so this listens in the capture phase
 * and switches their `enableZoom` off for the event it takes: they then
 * return before they move anything. The same flag gates their two-finger
 * zoom, so any pointer going down switches it on again. The event is never
 * stopped: the canvas's other wheel listeners still hear it.
 *
 * The setting is read at each event. An orthographic camera keeps the
 * controls' zoom.
 */
import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useDisplayPrefs } from '@state/displayPrefs';
import { canvasOffset } from '../canvasEvents';
import { AIM_LEAST, wheelNotches, zoomStep, type ZoomCast } from '../wheelZoom';
import { sceneRayDistance } from './freeformScenePick';
import { sceneMeshBox } from './sceneBox';

// What this needs of OrbitControls (drei).
interface OrbitLike {
  target: THREE.Vector3;
  enabled: boolean;
  enableZoom: boolean;
  update: () => void;
  dispatchEvent: (e: { type: 'start' | 'end' }) => void;
}

export const WheelZoom3D = () => {
  const el = useThree((s) => (s.events.connected ?? s.gl.domElement) as HTMLElement);
  const get = useThree((s) => s.get);

  useEffect(() => {
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const forward = new THREE.Vector3();
    const sphere = new THREE.Sphere();
    const controlsNow = () => get().controls as unknown as OrbitLike | null;

    const onWheel = (e: WheelEvent) => {
      const { scene, size } = get();
      const camera = get().camera as THREE.PerspectiveCamera;
      const controls = controlsNow();
      const on = useDisplayPrefs.getState().zoom3d === 'cursor' && !!controls && controls.enabled !== false && camera.isPerspectiveCamera;
      if (controls) controls.enableZoom = !on;
      if (!controls || !on) return;
      // Also for an event that moves nothing: the page must not scroll or zoom.
      e.preventDefault();
      // A middle drag is panning or orbiting.
      if (e.buttons & 4) return;
      const n = wheelNotches(e);
      if (n === 0) return;

      camera.updateMatrixWorld();
      const [x, y] = canvasOffset(e, el);
      pointer.set((x / size.width) * 2 - 1, -(y / size.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const dir = raycaster.ray.direction;
      // A face nearer than the near plane is cut from the picture: the ray starts behind it.
      const skip = camera.near / Math.max(AIM_LEAST, dir.dot(camera.getWorldDirection(forward)));
      const cast: ZoomCast = (eye, d) => {
        const along = new THREE.Vector3(...d);
        const h = sceneRayDistance(scene, new THREE.Ray(new THREE.Vector3(...eye).addScaledVector(along, skip), along));
        return h === null ? null : h + skip;
      };
      const next = zoomStep({ position: camera.position.toArray(), target: controls.target.toArray() }, dir.toArray(), n, cast);
      if (!next) return;

      // Like a move by the controls themselves: `start` ends the first fit and a face-on move in flight.
      controls.dispatchEvent({ type: 'start' });
      camera.position.set(...next.position);
      controls.target.set(...next.target);
      // Zoomed far out, or flown past it over open space, the model must stay inside the far plane.
      const reach = camera.position.distanceTo(controls.target);
      const box = sceneMeshBox(scene);
      const ball = box.isEmpty() ? null : box.getBoundingSphere(sphere);
      const far = Math.max(reach * 3, ball ? (camera.position.distanceTo(ball.center) + ball.radius) * 1.05 : 0);
      if (camera.far < far) {
        camera.far = far;
        camera.updateProjectionMatrix();
      }
      // The controls' `change` repaints.
      controls.update();
      controls.dispatchEvent({ type: 'end' });
    };
    const onDown = () => {
      const controls = controlsNow();
      if (controls) controls.enableZoom = true;
    };

    el.addEventListener('wheel', onWheel, { capture: true, passive: false });
    el.addEventListener('pointerdown', onDown, { capture: true });
    return () => {
      el.removeEventListener('wheel', onWheel, { capture: true });
      el.removeEventListener('pointerdown', onDown, { capture: true });
      onDown();
    };
  }, [el, get]);

  return null;
};
