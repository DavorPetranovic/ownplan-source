/**
 * Bridges the live 3D orbit camera (perspective camera + OrbitControls) to the
 * store's saved Views, the 3D twin of the 2D `CameraSync`. It registers a
 * getter so "Save current 3D view" can read the eye + orbit target, and, when
 * the view applied to the 3D pane changes to one with a saved `camera3d`,
 * drives the camera + controls to restore exactly the captured perspective.
 * Mounted inside the 3D `<Canvas>`, so `useThree` resolves to the orbit camera.
 *
 * View tiles (S5, S6): each 3D tile keeps its own camera, registered under its
 * id, and its own 3D view; a view's saved camera applies when the tile's own
 * view changes, the shared session camera goes to the primary 3D tile, a
 * tile's own parked camera to that tile (and leaves the store once applied).
 * A canvas that mounts with none of these (the tiles of a freshly loaded
 * file) frames the model once from the default direction, so it never opens
 * on the bare grid.
 */
import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { DEFAULT_FOV_3D, normalizeLens, type ViewCamera3D } from '@core/index';
import { useStore } from '@state/store';
import { primaryTile, sameItem, type TileLayout } from '@state/tileLayout';
import { PHONE } from '@state/phone';
import { modelBox3, noteCamera3dTaken, orbitFitCamera, registerCamera3dGetter, registerCamera3dTaker, registerHome, type PanControls } from '../cameraBridge';
import { requestFit } from '../fitRequest';
import { uprightFov } from '../phoneCamera';
import { useTileId } from '../tileContext';
import { sceneMeshBox } from './sceneBox';

/**
 * The tiles whose parked 3D camera no longer belongs to what they show: a
 * camera parks for the item the tile showed when it was captured (a split
 * copies the source tile's camera), so a tile that switches to another item
 * before its canvas mounts (a saved 3D view picked in a fresh split) opens on
 * that item's own camera, not the parked one. A load parks its session
 * cameras after the tiles are laid out, so those still apply.
 */
export const staleParked3d = (
  prev: TileLayout,
  next: TileLayout,
  parked: Record<string, { camera3d?: ViewCamera3D }>,
): string[] =>
  Object.keys(parked).filter((id) => {
    const was = prev.tiles[id];
    const now = next.tiles[id];
    return !!parked[id].camera3d && !!was && !!now && !sameItem(was.item, now.item);
  });

useStore.subscribe((s, prev) => {
  if (s.tiles === prev.tiles) return;
  for (const id of staleParked3d(prev.tiles, s.tiles, s.pendingTileCameras)) {
    useStore.getState().clearTileCamera(id, 'camera3d');
  }
});

/**
 * Put a lens on the camera: field of view and vertical shift. The shift is a
 * view offset in shares of the picture, so it holds at any canvas size.
 */
export const setLens = (camera: THREE.Camera, lens: Pick<ViewCamera3D, 'fov' | 'shift'>): void => {
  const c = camera as THREE.PerspectiveCamera;
  if (!c.isPerspectiveCamera) return;
  c.fov = PHONE ? uprightFov(lens.fov ?? DEFAULT_FOV_3D, c.aspect) : (lens.fov ?? DEFAULT_FOV_3D);
  const shift = lens.shift ?? 0;
  c.view = shift ? { enabled: true, fullWidth: 1, fullHeight: 1, offsetX: 0, offsetY: -shift, width: 1, height: 1 } : null;
  c.updateProjectionMatrix();
};

/** The lens on the camera, only where it differs from the standard one. */
const lensOf = (camera: THREE.Camera): Pick<ViewCamera3D, 'fov' | 'shift'> => {
  const c = camera as THREE.PerspectiveCamera;
  if (!c.isPerspectiveCamera) return {};
  const { fov, shift } = normalizeLens({ position: [0, 0, 0], target: [0, 0, 0], fov: c.fov, shift: c.view?.enabled ? -c.view.offsetY : 0 });
  return { ...(fov !== undefined ? { fov } : {}), ...(shift !== undefined ? { shift } : {}) };
};

/** How often, and how many times, the first fit looks for the solids' meshes (ms; about 6 s). */
const REFINE_MS = 300;
const REFINE_TRIES = 20;

export const CameraSync3D = () => {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as PanControls | null;
  const invalidate = useThree((s) => s.invalidate);
  const size = useThree((s) => s.size);
  const scene = useThree((s) => s.scene);
  const tileId = useTileId();
  const primary = useStore((s) => !tileId || primaryTile(s.tiles, '3d') === tileId);
  // This tile's own 3D view (S6); the shared applied one outside any tile.
  const view3dId = useStore((s) => {
    const t = tileId ? s.tiles.tiles[tileId] : undefined;
    return t && t.item.kind === '3d' ? t.item.refId : s.activeView3dId;
  });
  const shared = useStore((s) => s.pendingCamera3d);
  const own = useStore((s) => (tileId ? s.pendingTileCameras[tileId]?.camera3d ?? null : null));
  const pending = own ?? (primary ? shared : null);

  // Register the live-camera getter (eye position + orbit target) for capture.
  useEffect(() => {
    const key = tileId ?? undefined;
    registerCamera3dGetter(() => {
      const p = camera.position;
      const t = controls?.target;
      return {
        position: [p.x, p.y, p.z],
        target: t ? [t.x, t.y, t.z] : [0, 0, 0],
        ...lensOf(camera),
      };
    }, key);
    return () => registerCamera3dGetter(null, key);
  }, [camera, controls, tileId]);

  // The camera this canvas last took; a new camera or controls instance gets
  // it again (see the 2D CameraSync: drei rebuilds its controls when the
  // default camera changes, and new controls start from the `target` prop).
  const last = useRef<ViewCamera3D | null>(null);
  const put = (cam: ViewCamera3D) => {
    if (!controls) return;
    camera.position.set(...cam.position);
    controls.target.set(...cam.target);
    // A fitted or restored eye can sit beyond the default far plane.
    const persp = camera as THREE.PerspectiveCamera;
    const reach = Math.hypot(
      cam.position[0] - cam.target[0],
      cam.position[1] - cam.target[1],
      cam.position[2] - cam.target[2],
    );
    if (persp.isPerspectiveCamera && persp.far < reach * 3) persp.far = reach * 3;
    persp.updateProjectionMatrix();
    controls.update();
    invalidate();
  };
  // A saved camera brings its lens; a pose a command hands in keeps the one that is on.
  const takeSaved = (cam: ViewCamera3D) => {
    setLens(camera, cam);
    take(cam);
  };
  const take = (cam: ViewCamera3D) => {
    last.current = cam;
    put(cam);
  };
  useEffect(() => {
    if (controls && last.current) put(last.current);
  }, [camera, controls, invalidate]);
  // A command that moves this tile's camera itself (the Free form tool's
  // face-on view) hands each pose in here, so it counts as the camera this
  // canvas took, like a view's or a parked one.
  useEffect(() => {
    const key = tileId ?? undefined;
    registerCamera3dTaker(controls ? take : null, key);
    return () => registerCamera3dTaker(null, key);
  }, [camera, controls, invalidate, tileId]);

  // A phone that is turned has another lens, and its drawer takes a view back to how it was saved.
  useEffect(() => {
    if (!PHONE || !size.width) return;
    setLens(camera, (view3dId && useStore.getState().model.views[view3dId]?.camera3d) || {});
    invalidate();
  }, [size, view3dId, camera, invalidate]);
  useEffect(() => {
    if (!PHONE || !tileId) return;
    registerHome(() => {
      const cam = view3dId ? useStore.getState().model.views[view3dId]?.camera3d : undefined;
      if (cam) takeSaved(cam);
      else requestFit('3d', tileId);
    }, tileId);
    return () => registerHome(null, tileId);
  }, [view3dId, camera, controls, invalidate, tileId]);

  // Restore the saved camera whenever this tile's 3D view changes to one
  // that has it (never on a mere focus move: the tile's camera is its own).
  // A new camera or controls instance alone never re-takes it (see 2D).
  const shownView = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!controls || shownView.current === view3dId) return;
    shownView.current = view3dId;
    const cam = view3dId ? useStore.getState().model.views[view3dId]?.camera3d : undefined;
    if (!cam) {
      // The lens belonged to the view that was shown: the pose stays, the lens does not.
      setLens(camera, {});
      invalidate();
      return;
    }
    takeSaved(cam);
    // The view's camera is this tile's now: a command that had turned it has none to go back to.
    noteCamera3dTaken(tileId ?? undefined);
  }, [view3dId, camera, controls, invalidate]);

  // The shown view's lens, edited in its options, applies at once.
  const fov = useStore((s) => (view3dId ? s.model.views[view3dId]?.camera3d?.fov : undefined));
  const shift = useStore((s) => (view3dId ? s.model.views[view3dId]?.camera3d?.shift : undefined));
  const lensSeen = useRef<string | null>(null);
  useEffect(() => {
    const key = `${view3dId}`;
    const before = lensSeen.current;
    lensSeen.current = key;
    if (before !== key) return;
    setLens(camera, { fov, shift });
    invalidate();
  }, [view3dId, fov, shift, camera, invalidate]);

  // Apply a loaded file's session camera (v44), or this tile's parked one,
  // after the view-restore effect so the session camera (what was on screen
  // at save time) wins when a load sets both. Parks in the store until this
  // canvas has a real size, then applies and leaves the store at once.
  useEffect(() => {
    if (!pending || !controls || size.width === 0 || size.height === 0) return;
    takeSaved(pending);
    if (own) useStore.getState().clearTileCamera(tileId!, 'camera3d');
    else useStore.setState({ pendingCamera3d: null });
  }, [pending, own, tileId, camera, controls, invalidate, size]);

  // Frame the model once on mount when no camera is coming for this canvas
  // (no parked one, no shared session one, no saved view camera), looking
  // from the canvas's default direction.
  // The pending refinement step and its timer. The step outlives an unmount
  // that comes back (React's dev double mount), so the timer is armed again.
  const refineTimer = useRef(0);
  const refineStep = useRef<(() => void) | null>(null);
  const scheduleRefine = (step: () => void) => {
    refineStep.current = step;
    window.clearTimeout(refineTimer.current);
    refineTimer.current = window.setTimeout(() => {
      refineTimer.current = 0;
      refineStep.current?.();
    }, REFINE_MS);
  };
  const stopRefine = () => {
    window.clearTimeout(refineTimer.current);
    refineTimer.current = 0;
    refineStep.current = null;
  };
  const settled = useRef(false);
  useEffect(() => {
    if (settled.current || !controls || size.width === 0 || size.height === 0) return;
    settled.current = true;
    // The effects above have put the view's camera by now: the first picture waits for it (earlyPicture.ts).
    camera.userData.placed = true;
    if (pending || last.current) return;
    const st = useStore.getState();
    if (view3dId && st.model.views[view3dId]?.camera3d) return;
    const p = camera.position;
    const t = controls.target;
    const persp = camera as THREE.PerspectiveCamera;
    const dir: [number, number, number] = [p.x - t.x, p.y - t.y, p.z - t.z];
    const fov = persp.isPerspectiveCamera ? persp.fov : 45;
    const aspect = size.width / size.height;
    const cam = orbitFitCamera(modelBox3(st.model), dir, fov, aspect);
    if (!cam) return;
    take(cam);
    // The box above is rough (storeys span their full height). Once the
    // solids have meshes and they stop changing, fit those instead, unless a
    // camera or the user moved the view in the meantime.
    let prev = '';
    let tries = 0;
    let refined: ViewCamera3D | null = null;
    const step = () => {
      refineStep.current = null;
      if (last.current !== cam && last.current !== refined) return;
      const box = sceneMeshBox(scene);
      const key = box.isEmpty() ? '' : [...box.min.toArray(), ...box.max.toArray()].map(Math.round).join(',');
      if (key && key === prev) {
        const fitted = orbitFitCamera({ min: box.min.toArray(), max: box.max.toArray() }, dir, fov, aspect);
        if (fitted) {
          refined = fitted;
          take(fitted);
        }
        return;
      }
      prev = key;
      if (++tries < REFINE_TRIES) scheduleRefine(step);
    };
    scheduleRefine(step);
  }, [pending, view3dId, camera, controls, invalidate, size]);
  useEffect(() => {
    if (refineStep.current && !refineTimer.current) scheduleRefine(refineStep.current);
    return () => {
      window.clearTimeout(refineTimer.current);
      refineTimer.current = 0;
    };
  }, []);
  // Any user orbit, pan or zoom ends the refinement.
  useEffect(() => {
    const c = controls as unknown as THREE.EventDispatcher<{ start: object }> | null;
    if (!c?.addEventListener) return;
    c.addEventListener('start', stopRefine);
    return () => c.removeEventListener('start', stopRefine);
  }, [controls]);

  return null;
};
