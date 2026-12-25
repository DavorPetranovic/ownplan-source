/**
 * Bridges the live 2D plan camera (OrthographicCamera + MapControls) to the
 * store's saved Views. It registers a getter so "Save current view" can read the
 * current pan + zoom, and, when the active view changes to one with a saved
 * `camera`, drives the camera + controls to restore exactly what was displayed.
 * Mounted inside the 2D `<Canvas>`, so `useThree` resolves to the plan camera.
 *
 * View tiles (S5, S6): each tile keeps its own camera and viewpoint. The
 * getter registers under the tile's id; a view's saved camera applies when
 * the tile's OWN view changes (the view was routed to it, or picked in its
 * menu), never when focus moves between tiles (LEG-29: a tile's zoom and pan
 * stay its own); a loaded file's shared session camera goes to the plan tile
 * that speaks for the plans only (never a cut); a tile's own parked camera (`pendingTileCameras`) goes to it and
 * leaves the store once applied.
 * A canvas that mounts with none of these (a plan tile taking over from a
 * sheet, the tiles of a freshly loaded file) frames the model once, as
 * Ctrl+' would, so it never opens on an empty patch of the plane.
 *
 * Coordinate spaces: a plan and each section cut draw in their own
 * coordinates on the same canvas. When the tile moves from one to another,
 * the outgoing camera is kept for that space; coming back to the plan takes
 * the plan camera this canvas last showed, else frames the model (a tile that
 * opened on a section never keeps the section's camera for a plan). A section
 * is framed by `SectionView2D`, which stands down once when this canvas was
 * handed a known camera for the section it opened on.
 *
 * First frame: `Viewport2D` builds its orthographic camera and the controls'
 * target at {@link initialPlanCamera} (the camera this sync would take), and
 * this sync applies that camera's zoom in a layout effect on mount, so the
 * first frame the canvas draws already shows the model. Before, the canvas
 * started on r3f's default perspective camera and took its plan camera only
 * once the controls existed, a few frames (and on a busy page, seconds) later.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { type SectionLine, type SketchPlane, type ViewCamera, viewOf } from '@core/index';
import { useStore, type AppState } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { PHONE } from '@state/phone';
import { planTile } from '@state/tileLayout';
import { tileSketchPlane, tileViewpoint } from '@state/slices/tiles';
import {
  applyPlanCamera,
  markSectionCameraHanded,
  notePlanCamera,
  notedPlanCamera,
  planFitCamera,
  setUnderlayRefit,
  registerCameraGetter,
  registerCameraTaker,
  registerHome,
  type PanControls,
} from '../cameraBridge';
import { tileSectionLine } from './SectionView2D';
import { fitAwaitsUnderlay, fitBoundsOf, type FitState } from './ZoomExtents2D';
import { useTileId, useTileViewId } from '../tileContext';
import { onSmallScreen } from '../phoneCamera';

/** Where a plan canvas starts: a known camera, or a model centre still to be zoomed to fit (`zoom: null`). */
export interface InitialPlanCamera {
  x: number;
  y: number;
  zoom: number | null;
}

/** The plan camera with no model to frame (the old drei camera's start). */
export const START_PLAN_CAMERA: ViewCamera = { x: 4000, y: 3000, zoom: 0.07 };

/**
 * The camera a plan canvas mounting now in `tileId` takes first, in the order
 * the sync below applies them: the tile's parked camera, the shared session
 * camera (the plan tile that speaks for the plans only), the shown view's saved camera, else the
 * centre of the model with the zoom left to the fit (it needs the canvas size).
 */
/**
 * What a first-open fit frames, the same as Ctrl+' (`fitBoundsOf`): the model,
 * the paper page on a sheet template, and on a plan (never a cut) the drawn
 * reference underlays, so a 2D drawing whose content is a DXF opens on the
 * whole file.
 */
const openFitBounds = (s: FitState, cut: SectionLine | null, plane?: SketchPlane) =>
  fitBoundsOf(s, useDxfDrawings.getState().entries, cut, plane);

export const initialPlanCamera = (
  s: Pick<AppState, 'tiles' | 'model' | 'activeLevelId' | 'activeViewId' | 'pendingTileCameras' | 'pendingCamera2d'> &
    FitState,
  tileId: string | null,
): InitialPlanCamera => {
  const primary = !tileId || planTile(s.tiles) === tileId;
  const own = tileId ? s.pendingTileCameras[tileId]?.camera ?? null : null;
  const viewId = tileViewpoint(s, tileId).viewId;
  const cam = own ?? (primary ? s.pendingCamera2d : null) ?? (viewId ? viewOf(s, viewId)?.camera ?? null : null);
  if (cam) return { x: cam.x, y: cam.y, zoom: cam.zoom };
  const b = openFitBounds(s, tileSectionLine(s, tileId), tileSketchPlane(s, tileId));
  if (b) return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, zoom: null };
  // Nothing to frame yet (an empty drawing, or one whose DXF is still being
  // read): start where the plan always started, still to be fitted.
  return { x: START_PLAN_CAMERA.x, y: START_PLAN_CAMERA.y, zoom: null };
};

export const CameraSync = ({ initial = null }: { initial?: InitialPlanCamera | null } = {}) => {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as PanControls | null;
  const invalidate = useThree((s) => s.invalidate);
  const size = useThree((s) => s.size);
  const tileId = useTileId();
  // The shared session camera is a plan camera: only the plan tile that speaks
  // for the plans takes it, never a cut or 2D drawing tile in focus.
  const primary = useStore((s) => !tileId || planTile(s.tiles) === tileId);
  const viewId = useTileViewId();
  const shared = useStore((s) => s.pendingCamera2d);
  const own = useStore((s) => (tileId ? s.pendingTileCameras[tileId]?.camera ?? null : null));
  const pending = own ?? (primary ? shared : null);
  // The section line the tile shows (its coordinate space), null for the plan.
  const section = useStore((s) => tileSectionLine(s, tileId)?.id ?? null);
  // An object editor's Front or Side tile draws in elevation coordinates: a
  // coordinate space of its own too (null on Top, the plan).
  const elevation = useStore((s) => {
    const p = tileSketchPlane(s, tileId);
    return p === 'top' ? null : `elevation:${p}`;
  });
  const space = section;
  const coordSpace = section ?? elevation;

  // Register the live-camera getter (pan target + ortho zoom) for capture.
  useEffect(() => {
    const key = tileId ?? undefined;
    registerCameraGetter(() => {
      const ortho = camera as THREE.OrthographicCamera;
      const t = controls?.target;
      return { x: t ? t.x : camera.position.x, y: t ? t.y : camera.position.y, zoom: ortho.zoom };
    }, key);
    return () => registerCameraGetter(null, key);
  }, [camera, controls, tileId]);

  // The camera this canvas last took (a view's, a parked one, the fit). drei
  // builds MapControls for the default camera of the first render, then
  // builds them again once the OrthographicCamera takes over (makeDefault):
  // the new controls start from the `target` prop, so a pan written into the
  // first ones is lost and the plan looks at an empty patch of the plane.
  // Every camera goes through `take`, and a new camera or controls instance
  // gets the last one again.
  const last = useRef<ViewCamera | null>(null);
  const take = (cam: ViewCamera) => {
    last.current = cam;
    notePlanCamera(camera, cam);
    // A known camera wins over a re-fit still waiting for a DXF.
    setUnderlayRefit(camera, false);
    if (controls) applyPlanCamera(camera as THREE.OrthographicCamera, controls, cam);
    invalidate();
  };
  // A saved camera as this canvas takes it: a phone shows what a larger screen showed with it.
  const framed = (cam: ViewCamera): ViewCamera => {
    if (!PHONE) return cam;
    const st = useStore.getState();
    return onSmallScreen(cam, size, planFitCamera(openFitBounds(st, tileSectionLine(st, tileId), tileSketchPlane(st, tileId)), size));
  };
  // The fit a canvas takes when no camera is known for what it shows (the
  // same as Ctrl+'). While a drawn DXF is still being read it frames what is
  // known and arms the re-fit `ZoomExtents2D` runs once the DXF is ready
  // (a hand move or a known camera disarms it).
  const openFit = (): void => {
    const st = useStore.getState();
    const cut = tileSectionLine(st, tileId);
    const plane = tileSketchPlane(st, tileId);
    const cam = planFitCamera(openFitBounds(st, cut, plane), size);
    if (cam) take(cam);
    setUnderlayRefit(camera, fitAwaitsUnderlay(st, useDxfDrawings.getState().entries, cut, plane));
  };
  useEffect(() => {
    if (!PHONE || !tileId) return;
    registerCameraTaker(take, tileId);
    registerHome(() => {
      const cam = viewId ? viewOf(useStore.getState(), viewId)?.camera : undefined;
      if (cam) take(framed(cam));
      else openFit();
    }, tileId);
    return () => {
      registerCameraTaker(null, tileId);
      registerHome(null, tileId);
    };
  });
  // The first frame: the camera and the controls' target already stand at
  // `initial` (Viewport2D built them there); give the camera its zoom before
  // anything draws, fitting the model to the canvas when no camera is known.
  useLayoutEffect(() => {
    if (!initial || last.current || size.width === 0 || size.height === 0) return;
    const st = useStore.getState();
    const cut = tileSectionLine(st, tileId);
    const plane = tileSketchPlane(st, tileId);
    const cam =
      initial.zoom !== null
        ? framed({ x: initial.x, y: initial.y, zoom: initial.zoom })
        : planFitCamera(openFitBounds(st, cut, plane), size) ?? { x: initial.x, y: initial.y, zoom: START_PLAN_CAMERA.zoom };
    last.current = cam;
    notePlanCamera(camera, cam);
    if (initial.zoom === null) setUnderlayRefit(camera, fitAwaitsUnderlay(st, useDxfDrawings.getState().entries, cut, plane));
    // Opening on a section with a known camera: the section fit stands down.
    if (initial.zoom !== null && space !== null) markSectionCameraHanded(camera, true);
    const ortho = camera as THREE.OrthographicCamera;
    ortho.position.set(cam.x, cam.y, ortho.position.z);
    ortho.zoom = cam.zoom;
    ortho.updateProjectionMatrix();
    if (controls) {
      controls.target.set(cam.x, cam.y, 0);
      controls.update();
    }
    invalidate();
    // Mount only: later cameras arrive through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.width > 0 && size.height > 0]);

  // The camera this canvas framed last, by whichever component (a fit may
  // have landed before the controls existed).
  useEffect(() => {
    const cam = notedPlanCamera(camera) ?? last.current;
    if (!controls || !cam) return;
    applyPlanCamera(camera as THREE.OrthographicCamera, controls, cam);
    invalidate();
  }, [camera, controls, invalidate]);

  // Another coordinate space (plan to section, section to plan, one section
  // to another): keep the outgoing camera for its space; back on the plan,
  // take the plan camera this canvas last showed, else frame the model.
  // Declared before the view-restore effect, so a view's own camera wins.
  // An object editor's tile turning from Top to Front or Side (or back) is
  // such a change too: each plane keeps its own camera, else frames anew.
  const shownSpace = useRef<string | null>(coordSpace);
  const spaceCams = useRef(new Map<string, ViewCamera>());
  useEffect(() => {
    if (shownSpace.current === coordSpace) return;
    const from = shownSpace.current ?? 'plan';
    shownSpace.current = coordSpace;
    markSectionCameraHanded(camera, false);
    // A re-fit still waiting for a DXF belongs to the space it was armed in:
    // it must never frame the plan's extent in a cut (a plan re-arms below).
    setUnderlayRefit(camera, false);
    const t = controls?.target ?? camera.position;
    spaceCams.current.set(from, { x: t.x, y: t.y, zoom: (camera as THREE.OrthographicCamera).zoom });
    if (space !== null) return;
    // Back on a plan (or on to an elevation) with no camera kept for it: frame
    // it as Ctrl+' does, with the underlays it shows.
    const back = spaceCams.current.get(coordSpace ?? 'plan');
    if (back) take(back);
    else openFit();
  }, [coordSpace]);

  // Restore the saved camera whenever this tile's view changes to one that
  // has it.
  // A new camera or controls instance alone never re-takes the view's camera:
  // `last` already holds what this canvas shows (a session camera applied
  // over the view's must stay).
  const shownView = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!controls || shownView.current === viewId) return;
    shownView.current = viewId;
    if (!viewId) return;
    const cam = viewOf(useStore.getState(), viewId)?.camera;
    if (cam) take(framed(cam));
  }, [viewId, camera, controls, invalidate]);

  // Apply a loaded file's session camera (v44), or this tile's parked one.
  // Declared AFTER the view-restore effect so that when a load sets both in
  // one batch, the session camera (what was actually on screen at save time)
  // wins. Parks in the store until this canvas has a real size (a flex box
  // not laid out yet reports 0x0, a degenerate frustum), then applies and
  // leaves the store at once; a later controls instance gets it from `last`.
  useEffect(() => {
    if (!pending || !controls || size.width === 0 || size.height === 0) return;
    take(framed(pending));
    if (space !== null) markSectionCameraHanded(camera, true);
    if (own) useStore.getState().clearTileCamera(tileId!, 'camera');
    else useStore.setState({ pendingCamera2d: null });
  }, [pending, own, tileId, camera, controls, invalidate, size]);

  // Frame the model once on mount when no camera is coming for this canvas
  // (no parked one, no shared session one, no saved view camera). Decided on
  // the first run with a laid-out canvas; later cameras still apply over it.
  const settled = useRef(false);
  useEffect(() => {
    if (settled.current || !controls || size.width === 0 || size.height === 0) return;
    settled.current = true;
    if (pending || last.current) return;
    const st = useStore.getState();
    if (viewId && viewOf(st, viewId)?.camera) return;
    openFit();
  }, [pending, viewId, camera, controls, invalidate, size]);

  return null;
};
