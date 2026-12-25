/**
 * "Zoom extents" for the 2D plan: a middle-button double-click (or the
 * `view.fit` command, Ctrl+', via `useFitRequest`) frames the whole drawing. It
 * reads the model's plan bounds (`modelPlanBounds`) and drives the
 * orthographic camera + MapControls so those bounds fill the viewport with a
 * small margin. Lives inside the plan `<Canvas>` so `useThree` resolves to the
 * plan camera / controls, mirroring `CameraSync`'s pattern.
 *
 * Bounds come from the model (not a scene traversal) on purpose: the plan scene
 * carries camera-riding capture planes (pick / marquee) and a fixed reference
 * grid, none of which should count toward the drawing's extent. The plan's
 * reference underlays (DXF, image) count when they are drawn: a 2D drawing
 * whose content is a DXF frames the whole file. A DXF still being read when
 * the fit lands is framed once it is ready.
 */
import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import {
  buildElevationScene,
  drawsAsVector,
  datumViewOf,
  buildSectionScene,
  planFitBounds,
  type Id,
  type SceneModel,
  type SectionLine,
  type SketchPlane,
} from '@core/index';
import { underlayPlanBounds } from '@core/view/extents';
import type { Bounds } from '@core/spatial/grid';
import { useStore, type AppState } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { useMiddleDoubleClick } from '../useMiddleDoubleClick';
import { useFitRequest } from '../fitRequest';
import { useActiveSectionLine } from './SectionView2D';
import { useTileId } from '../tileContext';
import { tileSketchPlane } from '@state/slices/tiles';
import { notePlanCamera, setUnderlayRefit, underlayRefitArmed } from '../cameraBridge';

// MapControls (drei) exposes only `.target` + `.update` of what we need here.
interface OrbitLike {
  target: THREE.Vector3;
  update: () => void;
}

const MARGIN = 0.9; // content fills 90% of the viewport (≈5% padding each side)

type DxfEntries = ReturnType<typeof useDxfDrawings.getState>['entries'];

/** The plan's drawn underlays' extent (References2D draws them unless hidden). */
export const shownUnderlayBounds = (s: Pick<AppState, 'model'> & Partial<Pick<AppState, 'hiddenElementIds'>>, entries: DxfEntries): Bounds | null =>
  underlayPlanBounds(
    s.model,
    (id) => {
      const e = entries[id];
      const b = e?.status === 'ready' ? e.prepared?.bounds : null;
      return b ? { min: b.min, max: b.max } : null;
    },
    s.hiddenElementIds,
  );

/** Whether a drawn DXF underlay of the plan is still being read (its extent is not known yet). */
export const underlayLoading = (s: Pick<AppState, 'model'> & Partial<Pick<AppState, 'hiddenElementIds'>>, entries: DxfEntries): boolean =>
  Object.values(s.model.references ?? {}).some(
    (r) => drawsAsVector(r) && !s.hiddenElementIds?.[r.id] && (!entries[r.id] || entries[r.id].status === 'loading'),
  );

/**
 * A section's drawn extent in its own 2D coordinates (h across, v up), the
 * bounds `SectionView2D` frames when it first opens. `null` for an empty cut.
 */
export const sectionFitBounds = (model: SceneModel, line: SectionLine, hiddenLayerIds: Record<Id, boolean> = {}): Bounds | null => {
  const b = buildSectionScene(model, line, hiddenLayerIds).bounds;
  return b ? { minX: b.hMin, minY: b.vMin, maxX: b.hMax, maxY: b.vMax } : null;
};

/**
 * What a 2D fit frames in a canvas: the section's own extent when the canvas
 * shows a cut (`cut` is its section line), else the plan with its underlays
 * (none for an elevation).
 */
export type FitState = Pick<AppState, 'model'> &
  Partial<Pick<AppState, 'hiddenElementIds' | 'hiddenLayerIds' | 'spaces' | 'activeSpaceId' | 'objectSketchPlane'>>;
export const fitBoundsOf = (
  s: FitState,
  entries: DxfEntries,
  cut: SectionLine | null,
  /** The canvas's object-editor sketch plane (its tile's own); the shared one when not given. */
  plane?: SketchPlane,
): Bounds | null => {
  if (cut) return sectionFitBounds(s.model, cut, s.hiddenLayerIds);
  const space = s.activeSpaceId ? s.spaces?.[s.activeSpaceId] : undefined;
  const p = plane ?? s.objectSketchPlane ?? 'top';
  const elevation = !!space?.object && p !== 'top';
  if (elevation) {
    // A Front or Side tile frames the object as that elevation draws it.
    const b = buildElevationScene(s.model, p).bounds;
    if (b) return { minX: b.hMin, minY: b.zMin, maxX: b.hMax, maxY: b.zMax };
  }
  const underlays = elevation ? null : shownUnderlayBounds(s, entries);
  // A sheet template frames its paper page too (empty or not).
  const plan = elevation ? null : planFitBounds(s.model, space?.master, underlays);
  if (plan || !space?.object) return plan;
  // An empty object editor frames the box around its origin (where its datum
  // quads are cut from), so the origin is on screen from the first click.
  const r = datumViewOf(s.model, p).rect;
  return { minX: r.hMin, minY: r.vMin, maxX: r.hMax, maxY: r.vMax };
};

/** Whether a fit of this canvas must run again once a drawn DXF is read (never for a cut or an elevation). */
export const fitAwaitsUnderlay = (s: FitState, entries: DxfEntries, cut: SectionLine | null, plane?: SketchPlane): boolean => {
  const space = s.activeSpaceId ? s.spaces?.[s.activeSpaceId] : undefined;
  const elevation = !!space?.object && (plane ?? s.objectSketchPlane ?? 'top') !== 'top';
  return !cut && !elevation && underlayLoading(s, entries);
};

export const ZoomExtents2D = () => {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera) as THREE.OrthographicCamera;
  const controls = useThree((s) => s.controls) as OrbitLike | null;
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);
  const cut = useActiveSectionLine();
  const tileId = useTileId();
  // A fit that runs while a drawn DXF is still being read runs again once it
  // is (the flag lives on the camera, so the camera sync's first-open fit can
  // arm it too).
  const fit = () => {
    const s = useStore.getState();
    const entries = useDxfDrawings.getState().entries;
    const plane = tileSketchPlane(s, tileId);
    setUnderlayRefit(camera, fitAwaitsUnderlay(s, entries, cut, plane));
    const b = fitBoundsOf(s, entries, cut, plane);
    if (!b) return;
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const w = Math.max(b.maxX - b.minX, 1e-6);
    const h = Math.max(b.maxY - b.minY, 1e-6);
    // drei's ortho frustum spans the canvas in px, so 1 world unit → `zoom` px
    // (see usePlanZoom). Fit the larger relative dimension, clamped to sane
    // values so a near-degenerate (point / single line) model can't blow up.
    const zoom = Math.min(Math.max(Math.min((size.width * MARGIN) / w, (size.height * MARGIN) / h), 1e-4), 100);
    notePlanCamera(camera, { x: cx, y: cy, zoom });
    camera.position.set(cx, cy, camera.position.z);
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
    if (controls) {
      controls.target.set(cx, cy, 0);
      controls.update();
    }
    invalidate();
  };
  useMiddleDoubleClick(gl.domElement, fit);
  useFitRequest('2d', fit);
  const fitRef = useRef(fit);
  fitRef.current = fit;
  useEffect(
    () =>
      useDxfDrawings.subscribe((d, prev) => {
        if (!underlayRefitArmed(camera) || d.entries === prev.entries) return;
        if (!underlayLoading(useStore.getState(), d.entries)) fitRef.current();
      }),
    [camera],
  );
  // Moving the view by hand drops a pending fit.
  useEffect(() => {
    const c = controls as unknown as THREE.EventDispatcher<{ start: object }> | null;
    if (!c?.addEventListener) return;
    const stop = () => setUnderlayRefit(camera, false);
    c.addEventListener('start', stop);
    return () => c.removeEventListener('start', stop);
  }, [controls, camera]);

  return null;
};
