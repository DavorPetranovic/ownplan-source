/**
 * Tiny bridge to the live cameras, which live inside the r3f Canvases
 * (OrthographicCamera + MapControls, perspective + OrbitControls), not in the
 * store. Each mounted `CameraSync` / `CameraSync3D` registers a getter under
 * its view tile's id (S5: several tiles, each with its own camera); "Save
 * current view" calls {@link captureCamera} to read the tile that speaks for
 * its canvas. Restoring a saved camera happens the other way, inside the sync
 * components (they watch the applied view).
 */
import { modelPlanBounds, plantBodies, plantBounds, type SceneModel, type ViewCamera, type ViewCamera3D } from '@core/index';

/** The key a canvas registers under when it is not in a tile (tests, one-off canvases). */
const LOOSE = 'default';

const getters2d = new Map<string, () => ViewCamera | null>();
const getters3d = new Map<string, () => ViewCamera3D | null>();
/** The tile whose camera a plain capture reads (the store keeps it on the primary tile). */
let preferred2d: string | null = null;
let preferred3d: string | null = null;

const put = <T>(map: Map<string, T>, key: string, fn: T | null): void => {
  // Re-inserting moves the key to the end, so "last registered" stays meaningful.
  map.delete(key);
  if (fn) map.set(key, fn);
};

/**
 * The getter a plain capture uses: the preferred tile's (else a canvas outside
 * any tile), or the last registered when no tile is preferred. A preferred
 * tile whose canvas has not registered yet (still mounting after a load)
 * reads as null, never as another tile's camera: a plan tile's camera must
 * not be saved as a section's, and the caller then falls back to the camera
 * parked for that tile.
 */
const pick = <T>(map: Map<string, () => T | null>, preferred: string | null, key?: string): T | null => {
  if (key !== undefined) return map.get(key)?.() ?? null;
  const fn = preferred ? map.get(preferred) ?? map.get(LOOSE) : [...map.values()].pop();
  return fn ? fn() : null;
};

/** Registered by `CameraSync` while it is mounted (null on unmount). */
export const registerCameraGetter = (fn: (() => ViewCamera | null) | null, key: string = LOOSE): void =>
  put(getters2d, key, fn);

/** Registered by `CameraSync3D` while the 3D canvas is mounted (null on unmount). */
export const registerCamera3dGetter = (fn: (() => ViewCamera3D | null) | null, key: string = LOOSE): void =>
  put(getters3d, key, fn);

/**
 * A sheet tile's pan and zoom of its paper page (paper-mm viewBox units):
 * the page is drawn translated by (x, y) and scaled by `zoom`.
 */
export interface PaperView {
  x: number;
  y: number;
  zoom: number;
}

const gettersPaper = new Map<string, () => PaperView | null>();

/** Registered by a sheet tile while it is mounted (null on unmount), under its tile id. */
export const registerPaperViewGetter = (fn: (() => PaperView | null) | null, key: string = LOOSE): void =>
  put(gettersPaper, key, fn);

/** The live pan and zoom of a sheet tile's page; null when no sheet is mounted there. */
export const capturePaperView = (tileId: string): PaperView | null => gettersPaper.get(tileId)?.() ?? null;

/** A saved paper view that can be applied (finite numbers, a positive zoom), else null. */
export const validPaperView = (v: unknown): PaperView | null => {
  if (!v || typeof v !== 'object') return null;
  const { x, y, zoom } = v as Record<string, unknown>;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof zoom !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zoom) || zoom <= 0) return null;
  return { x, y, zoom };
};

/** Which tiles a plain capture reads (set by the store as focus and routing move). */
export const setCameraPreference = (tile2d: string | null, tile3d: string | null): void => {
  preferred2d = tile2d;
  preferred3d = tile3d;
};

/**
 * A 2D plan camera (pan target + zoom): the given tile's, else the primary 2D
 * tile's, else the last one registered; null if no plan canvas is live.
 */
export const captureCamera = (tileId?: string): ViewCamera | null => pick(getters2d, preferred2d, tileId);

/**
 * The live camera of a plan tile (see `planTile`), else of a canvas outside
 * any tile; null when neither is registered. Never another tile's camera: a
 * focused cut tile's camera is in section coordinates, not the plan's.
 */
export const capturePlanCamera = (planTileId: string | null): ViewCamera | null =>
  ((planTileId ? getters2d.get(planTileId) : undefined) ?? getters2d.get(LOOSE))?.() ?? null;

/** A 3D orbit camera (eye + target), resolved like {@link captureCamera}. */
export const captureCamera3d = (tileId?: string): ViewCamera3D | null => pick(getters3d, preferred3d, tileId);

const takers3d = new Map<string, (cam: ViewCamera3D) => void>();

/** Registered by `CameraSync3D` while its canvas has controls (null otherwise): how a command sets that tile's camera. */
export const registerCamera3dTaker = (fn: ((cam: ViewCamera3D) => void) | null, key: string = LOOSE): void => put(takers3d, key, fn);

/**
 * Point a 3D tile's camera (a canvas outside any tile without `tileId`) at
 * `cam` through its `CameraSync3D`, so the pose is the one that canvas keeps.
 * False when no such canvas is live.
 */
export const takeCamera3d = (cam: ViewCamera3D, tileId?: string): boolean => {
  const fn = takers3d.get(tileId ?? LOOSE);
  if (!fn) return false;
  fn(cam);
  return true;
};

const takers2d = new Map<string, (cam: ViewCamera) => void>();
/** Registered by `CameraSync`: how a hand outside the canvas (ui/phone/TouchPlane.tsx) sets that tile's camera. */
export const registerCameraTaker = (fn: ((cam: ViewCamera) => void) | null, key: string = LOOSE): void => put(takers2d, key, fn);
export const takeCamera = (cam: ViewCamera, tileId: string): void => takers2d.get(tileId)?.(cam);

/** Moves the page of a sheet: what lay under `from` lies under `to` then, `grow` times as large. Points of the window, px. */
export type PaperMove = (from: readonly [number, number], to: readonly [number, number], grow: number) => void;
const paperMovers = new Map<string, PaperMove>();
export const registerPaperMover = (fn: PaperMove | null, key: string = LOOSE): void => put(paperMovers, key, fn);
export const movePaper = (tileId: string, ...move: Parameters<PaperMove>): void => paperMovers.get(tileId)?.(...move);

const homes = new Map<string, () => void>();
/** Registered by a 2D or 3D canvas: back to what it opened on. */
export const registerHome = (fn: (() => void) | null, key: string = LOOSE): void => put(homes, key, fn);
export const goHome = (tileId: string): void => homes.get(tileId)?.();

/** A camera a 3D tile goes back to: the pose, and the zoom of an orthographic camera. */
export interface RestCamera3D {
  camera: ViewCamera3D;
  zoom: number | null;
}

/**
 * The camera each 3D tile had before a command turned it for its own use (the
 * Free form tool's face-on view), kept here and not in the canvas so it
 * outlives a canvas that unmounts in between. While one is kept, it is the
 * camera a Space or a save records for that tile ({@link parkCamera3d}).
 */
const rest3d = new Map<string, RestCamera3D>();
const takenListeners = new Map<string, Set<() => void>>();

export const setRestCamera3d = (rest: RestCamera3D | null, tileId?: string): void => {
  if (rest) rest3d.set(tileId ?? LOOSE, rest);
  else rest3d.delete(tileId ?? LOOSE);
};
export const restCamera3d = (tileId?: string): RestCamera3D | null => rest3d.get(tileId ?? LOOSE) ?? null;
/** A model swapped in from outside: no tile has a camera to go back to. */
export const clearRestCameras3d = (): void => rest3d.clear();

/** Calls `fn` when the tile's canvas takes a camera for its own reasons (see {@link noteCamera3dTaken}). */
export const onCamera3dTaken = (fn: () => void, tileId?: string): (() => void) => {
  const key = tileId ?? LOOSE;
  let set = takenListeners.get(key);
  if (!set) takenListeners.set(key, (set = new Set()));
  set.add(fn);
  return () => void takenListeners.get(key)?.delete(fn);
};

/**
 * `CameraSync3D` took a saved view's camera for this tile: that is the tile's
 * camera now, so there is none to go back to and a move in flight ends.
 */
export const noteCamera3dTaken = (tileId?: string): void => {
  const key = tileId ?? LOOSE;
  rest3d.delete(key);
  for (const fn of [...(takenListeners.get(key) ?? [])]) fn();
};

/**
 * The 3D camera to record for a tile (a save's session camera, a Space's
 * working copy): the one it goes back to while a command holds it turned,
 * else its live one, resolved like {@link captureCamera3d}.
 */
export const parkCamera3d = (tileId?: string): ViewCamera3D | null => {
  const key = tileId ?? (preferred3d ? (getters3d.has(preferred3d) ? preferred3d : LOOSE) : [...getters3d.keys()].pop());
  return (key !== undefined ? rest3d.get(key)?.camera : undefined) ?? captureCamera3d(tileId);
};

/**
 * Plan canvases that took a known camera while showing a section (a parked
 * or session camera, or the section view's own), so the section's auto-fit
 * stands down once instead of replacing it. Keyed by the canvas's camera.
 */
const sectionCameraHanded = new WeakSet<object>();

/** Mark (or unmark) a canvas as having been handed its section camera. */
export const markSectionCameraHanded = (camera: object, handed: boolean): void => {
  if (handed) sectionCameraHanded.add(camera);
  else sectionCameraHanded.delete(camera);
};

/** Whether the canvas was handed its section camera; the mark is used up. */
export const takeSectionCameraHanded = (camera: object): boolean => sectionCameraHanded.delete(camera);

/** Share of the canvas a fitted drawing fills (as ZoomExtents2D). */
const FIT_MARGIN = 0.9;

/**
 * The 2D camera that frames a plan's bounds in a canvas of the given size
 * (the same fit as Ctrl+'), or null when there is nothing to frame or the
 * canvas has no size yet.
 */
export const planFitCamera = (
  b: { minX: number; minY: number; maxX: number; maxY: number } | null,
  size: { width: number; height: number },
): ViewCamera | null => {
  if (!b || size.width <= 0 || size.height <= 0) return null;
  const w = Math.max(b.maxX - b.minX, 1e-6);
  const h = Math.max(b.maxY - b.minY, 1e-6);
  const zoom = Math.min(Math.max(Math.min((size.width * FIT_MARGIN) / w, (size.height * FIT_MARGIN) / h), 1e-4), 100);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, zoom };
};

/**
 * The plan MapControls settings: top-down, screen-space pan, and the wheel
 * zooms about the cursor (the point under it stays put). With screen-space
 * panning the pan target follows the camera across a cursor zoom, so a plan
 * camera keeps its x, y, zoom form for saving, parking and fitting.
 */
export const PLAN_CONTROLS = {
  enableRotate: false,
  screenSpacePanning: true,
  zoomToCursor: true,
  // drei turns damping on by default: the plan kept gliding after a pan ended (Dev Note).
  enableDamping: false,
} as const;

/** What the camera sync needs of drei's MapControls / OrbitControls. */
export interface PanControls {
  target: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => unknown };
  update: () => void;
}

/** Point a plan camera and its controls at a saved 2D camera (pan target + zoom). */
export const applyPlanCamera = (
  camera: {
    position: { z: number; set: (x: number, y: number, z: number) => unknown };
    zoom: number;
    updateProjectionMatrix: () => void;
  },
  controls: PanControls,
  cam: ViewCamera,
): void => {
  camera.position.set(cam.x, cam.y, camera.position.z);
  controls.target.set(cam.x, cam.y, 0);
  camera.zoom = cam.zoom;
  camera.updateProjectionMatrix();
  controls.update();
};

/**
 * The camera each plan canvas last framed (keyed by its camera object), from
 * whichever component framed it: the camera sync (a view's, a parked one, the
 * first-open fit) or a fit (Ctrl+', a middle double-click, the re-fit once a
 * DXF is read). The sync re-applies it when the controls arrive, so a fit
 * that landed before them is never undone by an older camera.
 */
const lastPlanCameras = new WeakMap<object, ViewCamera>();
export const notePlanCamera = (camera: object, cam: ViewCamera): void => {
  lastPlanCameras.set(camera, cam);
};
export const notedPlanCamera = (camera: object): ViewCamera | null => lastPlanCameras.get(camera) ?? null;

/**
 * Plan canvases (by camera object) whose last fit ran while a drawn DXF was
 * still being read: `ZoomExtents2D` fits them again once it is ready, unless
 * the view was moved or given another camera in between.
 */
const awaitingUnderlay = new WeakSet<object>();
export const setUnderlayRefit = (camera: object, on: boolean): void => {
  if (on) awaitingUnderlay.add(camera);
  else awaitingUnderlay.delete(camera);
};
export const underlayRefitArmed = (camera: object): boolean => awaitingUnderlay.has(camera);

/** An axis-aligned box in world mm. */
export interface Box3Like {
  min: [number, number, number];
  max: [number, number, number];
}

/** Share of the frame a fitted 3D model leaves free (as ZoomExtents3D). */
const ORBIT_MARGIN = 1.15;

/**
 * The 3D orbit camera that frames a box from the given view direction (eye
 * minus target) in a canvas of the given aspect, with the same distance rule
 * as ZoomExtents3D; null when there is no box.
 */
export const orbitFitCamera = (
  box: Box3Like | null,
  dir: [number, number, number],
  fovDeg: number,
  aspect: number,
): ViewCamera3D | null => {
  if (!box) return null;
  const c: [number, number, number] = [0, 1, 2].map((i) => (box.min[i] + box.max[i]) / 2) as [number, number, number];
  const r = Math.max(Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) / 2, 1);
  const vFov = (fovDeg * Math.PI) / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * (aspect > 0 ? aspect : 1));
  const dist = (r / Math.sin(Math.min(vFov, hFov) / 2)) * ORBIT_MARGIN;
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  const d: [number, number, number] = len > 1e-9 ? [dir[0] / len, dir[1] / len, dir[2] / len] : [1 / Math.sqrt(3), -1 / Math.sqrt(3), 1 / Math.sqrt(3)];
  return {
    position: [c[0] + d[0] * dist, c[1] + d[1] * dist, c[2] + d[2] * dist],
    target: c,
  };
};

/** A storey with no height of its own counts this tall in a fitted box (mm). */
const STOREY_FALLBACK_HEIGHT = 3000;

/**
 * The model's world box for a first 3D fit: its plan bounds, spanning the
 * storeys (base to top) and the terrain heights; null when the plan holds
 * nothing. Rough on purpose: it frames what the solids will fill before
 * their meshes exist (Ctrl+' then fits the meshes exactly).
 */
export const modelBox3 = (m: SceneModel): Box3Like | null => {
  const b = modelPlanBounds(m);
  if (!b) return null;
  let zMin = Infinity;
  let zMax = -Infinity;
  const levels = Object.values(m.levels).sort((a, b2) => a.elevation - b2.elevation);
  levels.forEach((l, i) => {
    const top = l.elevation + (l.height ?? (levels[i + 1] ? levels[i + 1].elevation - l.elevation : STOREY_FALLBACK_HEIGHT));
    zMin = Math.min(zMin, l.elevation);
    zMax = Math.max(zMax, top);
  });
  for (const t of Object.values(m.terrains)) {
    for (const p of t.boundary) {
      zMin = Math.min(zMin, p[2] ?? 0);
      zMax = Math.max(zMax, p[2] ?? 0);
    }
    for (const p of Object.values(t.points)) {
      zMin = Math.min(zMin, p.position[2]);
      zMax = Math.max(zMax, p.position[2]);
    }
  }
  // Free forms (v119) hold world heights.
  for (const ff of Object.values(m.freeforms ?? {})) {
    for (const v of ff.vertices) {
      zMin = Math.min(zMin, v[2]);
      zMax = Math.max(zMax, v[2]);
    }
  }
  for (const { plant, z } of plantBodies(m)) {
    const box = plantBounds(plant, z);
    zMin = Math.min(zMin, box.min[2]);
    zMax = Math.max(zMax, box.max[2]);
  }
  if (!Number.isFinite(zMin)) {
    zMin = 0;
    zMax = STOREY_FALLBACK_HEIGHT;
  }
  return { min: [b.minX, b.minY, zMin], max: [b.maxX, b.maxY, zMax] };
};
