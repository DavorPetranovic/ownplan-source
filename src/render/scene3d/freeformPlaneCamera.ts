/**
 * The camera of the Free form tool's picked plane: after a pick in this
 * canvas the orbit camera turns to look square at the plane, and when the
 * plane is released (the face is finished, Escape, the tool ends) it goes
 * back to where it was before the pick.
 *
 * The poses are core math (`squarePose`, `blendPose`); each one goes to the
 * tile's camera through `takeCamera3d`, the same path a saved view's camera
 * takes (CameraSync3D), so the tile keeps it. The projection type is not
 * changed. A hand orbit, pan or zoom ends a move in flight and is otherwise
 * free; the way back is still the camera remembered at the pick.
 *
 * The camera to go back to is kept per tile in the camera bridge
 * (`restCamera3d`), so it outlives a canvas that unmounts with a plane picked
 * and is what a save or a Space records meanwhile. It is forgotten, with no
 * move back, when the tile's camera becomes another one for its own reasons:
 * a saved 3D view is shown in the tile, or the model is swapped (a file load,
 * a Space switch).
 */
import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import { blendPose, planeFacing, squarePose, type OrbitPose, type Plane3, type PoseLens } from '@core/freeform';
import type { Vec3 } from '@core/geometry/vec3';
import { useStore } from '@state/store';
import { clearRestCameras3d, onCamera3dTaken, restCamera3d, setRestCamera3d, takeCamera3d, type RestCamera3D } from '../cameraBridge';
import { useTileId } from '../tileContext';

/** How long the camera takes to turn (ms). */
export const PLANE_CAMERA_MS = 250;

/** Eases in and out (cubic), 0 to 1. */
export const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

type OrbitTarget = { target: { x: number; y: number; z: number } };
type Listenable = { addEventListener?: (type: string, fn: () => void) => void; removeEventListener?: (type: string, fn: () => void) => void };

export interface FreeformPlaneCamera {
  /**
   * Turn this canvas's camera square to `plane`, from the side the eye is on,
   * with `fit` centred in the frame. With `distance` the eye keeps that far
   * from the centre instead of fitting (a pick on empty floor).
   */
  squareTo: (plane: Plane3, fit: readonly Vec3[], distance?: number) => void;
}

/** What the camera moves read and write of one canvas. */
export interface PlaneCameraEnv {
  /** The tile the canvas is in (absent outside any tile). */
  tileId?: string;
  /** The live eye and orbit target; null while the canvas has no controls. */
  pose: () => OrbitPose | null;
  lens: () => PoseLens;
  /** The orthographic camera's zoom and the half height (mm) it shows at zoom 1; null for a perspective camera. */
  ortho: () => { zoom: number; halfHeight: number } | null;
  setZoom: (zoom: number) => void;
  /** Hands a pose to the tile's camera; false when no canvas took it. */
  take: (pose: OrbitPose) => boolean;
  reducedMotion: () => boolean;
  now: () => number;
  requestFrame: (fn: () => void) => number;
  cancelFrame: (id: number) => void;
}

/** The camera moves of one canvas, without React (tested headless). */
export const planeCameraDriver = (env: PlaneCameraEnv) => {
  const key = env.tileId;
  let frame = 0;
  /** Ends the move in flight on its last pose. */
  let finish: (() => void) | null = null;
  /** The move in flight is the way back: a pick during it keeps the camera it is going back to. */
  let restoring = false;

  const halt = () => {
    if (frame) env.cancelFrame(frame);
    frame = 0;
    finish = null;
  };
  const move = (to: RestCamera3D, done?: () => void): void => {
    halt();
    const from = env.pose();
    if (!from) {
      done?.();
      return;
    }
    const zoom0 = env.ortho()?.zoom ?? null;
    const apply = (t: number) => {
      if (to.zoom !== null && zoom0 !== null) env.setZoom(zoom0 + (to.zoom - zoom0) * t);
      // The taker updates the projection, the controls and asks for a frame (the canvas renders on demand).
      env.take(blendPose(from, to.camera, t));
    };
    const end = () => {
      frame = 0;
      finish = null;
      apply(1);
      done?.();
    };
    if (env.reducedMotion()) {
      end();
      return;
    }
    const t0 = env.now();
    const step = () => {
      const t = Math.min(1, (env.now() - t0) / PLANE_CAMERA_MS);
      if (t >= 1) {
        end();
        return;
      }
      apply(easeInOut(t));
      frame = env.requestFrame(step);
    };
    finish = end;
    frame = env.requestFrame(step);
  };

  return {
    squareTo: ((plane, fit, distance) => {
      const here = env.pose();
      if (!here) return;
      const ortho = env.ortho();
      // The camera to go back to: the one a way back in flight was heading for, else the one of now.
      if (!(restoring && restCamera3d(key))) setRestCamera3d({ camera: here, zoom: ortho ? ortho.zoom : null }, key);
      restoring = false;
      const pose = squarePose(planeFacing(plane, here.position), fit, env.lens(), here, distance !== undefined ? { distance } : {});
      const zoom = ortho && pose.halfHeight ? ortho.halfHeight / pose.halfHeight : null;
      move({ camera: { position: pose.position, target: pose.target }, zoom });
    }) as FreeformPlaneCamera['squareTo'],
    /** The plane was released: back to the camera of before the pick, if this tile has one. */
    restore: (): void => {
      const back = restCamera3d(key);
      if (!back) return;
      restoring = true;
      move(back, () => {
        restoring = false;
        setRestCamera3d(null, key);
      });
    },
    /** A hand orbit, pan or zoom takes over: a way back in flight is given up, a turn to the plane just ends. */
    handTookOver: (): void => {
      halt();
      if (restoring) setRestCamera3d(null, key);
      restoring = false;
    },
    /** The tile's camera became another one (a saved view, a model swap): no move goes on, nothing to go back to. */
    superseded: (): void => {
      halt();
      restoring = false;
    },
    /** The canvas goes away: a move in flight ends on its last pose. */
    dispose: (): void => {
      const end = finish;
      if (frame) env.cancelFrame(frame);
      frame = 0;
      finish = null;
      end?.();
      restoring = false;
    },
    moving: (): boolean => frame !== 0,
  };
};

/**
 * What a store change means for the picked plane's camera: 'forget' when the
 * model was swapped from outside (the camera that comes with it stands, and
 * the old model's is no camera to go back to), 'restore' when the plane was
 * released, else nothing.
 */
export const planeCameraChange = (
  s: { modelEpoch: number; freeformTool: { plane: unknown } | null },
  prev: { modelEpoch: number; freeformTool: { plane: unknown } | null },
): 'forget' | 'restore' | null =>
  s.modelEpoch !== prev.modelEpoch ? 'forget' : prev.freeformTool?.plane && !s.freeformTool?.plane ? 'restore' : null;

// A model swap leaves no tile a camera to go back to, also a tile whose canvas is not mounted.
useStore.subscribe((s, prev) => {
  if (s.modelEpoch !== prev.modelEpoch) clearRestCameras3d();
});

export const useFreeformPlaneCamera = (): FreeformPlaneCamera => {
  const get = useThree((s) => s.get);
  const controls = useThree((s) => s.controls) as Listenable | null;
  const tileId = useTileId();

  const api = useMemo(() => {
    const key = tileId ?? undefined;
    const ortho = () => {
      const cam = get().camera as THREE.OrthographicCamera;
      return cam.isOrthographicCamera ? cam : null;
    };
    return planeCameraDriver({
      tileId: key,
      pose: () => {
        const { camera, controls: c } = get();
        const t = (c as OrbitTarget | null)?.target;
        if (!t) return null;
        return { position: [camera.position.x, camera.position.y, camera.position.z], target: [t.x, t.y, t.z] };
      },
      lens: () => {
        const { camera, size } = get();
        const aspect = size.width / Math.max(1, size.height);
        return ortho() ? { kind: 'orthographic', aspect } : { kind: 'perspective', fovDeg: (camera as THREE.PerspectiveCamera).fov ?? 45, aspect };
      },
      ortho: () => {
        const cam = ortho();
        return cam ? { zoom: cam.zoom, halfHeight: (cam.top - cam.bottom) / 2 } : null;
      },
      setZoom: (zoom) => {
        const cam = ortho();
        if (cam) cam.zoom = zoom;
      },
      take: (pose) => takeCamera3d(pose, key),
      reducedMotion,
      now: () => performance.now(),
      requestFrame: (fn) => requestAnimationFrame(fn),
      cancelFrame: (id) => cancelAnimationFrame(id),
    });
  }, [get, tileId]);

  // The plane is released: back to the camera of before the pick. A model swap ends a move instead.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        const change = planeCameraChange(s, prev);
        if (change === 'forget') api.superseded();
        else if (change === 'restore') api.restore();
      }),
    [api],
  );
  // The tile shows a saved view's camera now.
  useEffect(() => onCamera3dTaken(api.superseded, tileId ?? undefined), [api, tileId]);
  // A hand orbit, pan or zoom takes over from a move in flight.
  useEffect(() => {
    if (!controls?.addEventListener) return;
    controls.addEventListener('start', api.handTookOver);
    return () => controls.removeEventListener?.('start', api.handTookOver);
  }, [controls, api]);
  useEffect(() => api.dispose, [api]);

  return api;
};
