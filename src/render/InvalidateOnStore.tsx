/**
 * On-demand render trigger (P1-T4). With `frameloop="demand"` r3f renders only
 * when something asks it to. r3f invalidates when its reconciler adds, removes
 * or re-props a three object, and drei controls invalidate on pan/zoom/orbit;
 * this helper additionally invalidates on **any** store change so model edits,
 * selection and hover always repaint. When the stores are idle (no change, no
 * camera move) nothing renders, so an idle canvas draws 0 fps.
 *
 * Two invalidates per change, because one is not enough:
 * - at once, from the store subscription, so a change nothing re-renders for
 *   (a camera or style read imperatively in `useFrame`) still repaints;
 * - again after React has committed the re-render the change caused (a layout
 *   effect of this component, which re-renders on every change of the stores
 *   it watches). Each canvas is its own React root and flushes its updates in a
 *   scheduler task, which can run after the frame the first invalidate asked
 *   for. Many renderers write three objects outside the reconciler (drei
 *   `Line` sets its points in a layout effect, batched edges rewrite buffers,
 *   `Html` labels place themselves in `useFrame`), so that frame showed the old
 *   scene and nothing asked for another: a section marker placed in a tile
 *   stayed invisible there until the next camera move.
 *
 * It watches the main store, the **DXF underlay** store (`useDxfDrawings`,
 * parsed underlays + per-reference layer visibility, e.g. restoring a saved
 * view's `hiddenDxfLayers`), the display prefs (3D styles, line weight mode)
 * and, in a plan canvas, the canvas's own zoom store (pen widths follow zoom).
 *
 * A canvas may pass `ignoreKeys`: main-store changes that touch only those
 * keys then neither repaint nor re-render it. The 3D canvas ignores the plan's
 * per-mouse-move keys ({@link PLAN_TRANSIENT_KEYS}), which nothing in it draws;
 * on a large model each plan mouse move had redrawn the whole 3D view.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import { useStore as useZustand } from 'zustand';
import { useStore } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { useDisplayPrefs } from '@state/displayPrefs';
import { PlanZoomContext, createPlanZoomStore } from './scene2d/usePlanZoom';

// Stands in for the zoom store outside a plan canvas (the 3D canvas): it
// never changes, so a 3D tile does not repaint when a plan zooms.
const NO_PLAN_ZOOM = createPlanZoomStore();

// Selecting the whole state re-renders this component on every change of the
// store; it renders nothing, so the re-render costs only the effect below.
const all = <T,>(s: T): T => s;

/**
 * Asks for a frame whenever the browser has dropped what the canvas showed:
 * - `webglcontextrestored`: Chrome loses a WebGL context (too many live
 *   contexts while tiles remount, GPU reset, memory pressure); three rebuilds
 *   its state on restore, but r3f does not invalidate, so a demand canvas
 *   stayed blank until the mouse moved over it (a hover is a store change);
 * - the page becoming visible again: Chrome may discard the drawing buffer of
 *   a hidden page (no preserveDrawingBuffer), and nothing redraws it.
 * Returns the cleanup.
 */
export const watchDroppedPixels = (canvas: HTMLCanvasElement, invalidate: () => void): (() => void) => {
  const onRestored = () => invalidate();
  const onVisible = () => {
    if (canvas.ownerDocument.visibilityState === 'visible') invalidate();
  };
  canvas.addEventListener('webglcontextrestored', onRestored);
  canvas.ownerDocument.addEventListener('visibilitychange', onVisible);
  return () => {
    canvas.removeEventListener('webglcontextrestored', onRestored);
    canvas.ownerDocument.removeEventListener('visibilitychange', onVisible);
  };
};

/**
 * Main-store keys that only the plan canvases draw: the live plan cursor, the
 * hover candidates and which tile or viewport the pointer is over. They change
 * on every mouse move over a plan, so a 3D canvas that repainted for them redrew
 * the whole model per plan mouse move. Nothing under the 3D canvas reads them;
 * a future 3D overlay that shows one must take its key out of this set.
 */
export const PLAN_TRANSIENT_KEYS: readonly string[] = ['pointerWorld', 'hover', 'hoveredTileId', 'hoveredViewport'];

/**
 * True when some top-level key that differs between `prev` and `next` is not
 * in `ignore` (keys compared by identity, as zustand's own updates are). With
 * no ignored keys any new state counts as a change.
 */
export const changedOutside = (prev: object, next: object, ignore: ReadonlySet<string>): boolean => {
  if (prev === next) return false;
  if (ignore.size === 0) return true;
  const a = prev as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  for (const k in b) if (a[k] !== b[k] && !ignore.has(k)) return true;
  for (const k in a) if (!(k in b) && !ignore.has(k)) return true;
  return false;
};

const NO_KEYS: ReadonlySet<string> = new Set();

export const InvalidateOnStore = ({ ignoreKeys }: { ignoreKeys?: readonly string[] } = {}) => {
  const invalidate = useThree((s) => s.invalidate);
  // Optional: unit tests mock useThree without a renderer.
  const canvas = useThree((s) => (s.gl as { domElement?: HTMLCanvasElement } | undefined)?.domElement ?? null);
  const zoomApi = useContext(PlanZoomContext) ?? NO_PLAN_ZOOM;
  // Main-store changes that touch only ignored keys neither re-render this
  // component (so the layout effect below stays quiet) nor invalidate.
  const ignoreSig = (ignoreKeys ?? []).join('|');
  const ignore = useMemo<ReadonlySet<string>>(() => (ignoreSig ? new Set(ignoreSig.split('|')) : NO_KEYS), [ignoreSig]);
  const ignoreRef = useRef(ignore);
  ignoreRef.current = ignore;
  // The last main state counted as a change. It moves only on a counted
  // change, so a run of ignored changes returns the same snapshot and React
  // does not re-render.
  const seenRef = useRef<object | null>(null);
  useStore((s) => {
    if (seenRef.current === null || changedOutside(seenRef.current, s, ignoreRef.current)) seenRef.current = s;
    return seenRef.current;
  });
  useDxfDrawings(all);
  useDisplayPrefs(all);
  useZustand(zoomApi, all);

  // After the commit of every re-render a watched change caused.
  useLayoutEffect(() => {
    invalidate();
  });

  // At once on every change, before React re-renders anything.
  useEffect(() => {
    const unsubs = [
      useStore.subscribe((next, prev) => {
        if (changedOutside(prev, next, ignoreRef.current)) invalidate();
      }),
      useDxfDrawings.subscribe(() => invalidate()),
      useDisplayPrefs.subscribe(() => invalidate()),
      zoomApi.subscribe(() => invalidate()),
    ];
    return () => unsubs.forEach((u) => u());
  }, [invalidate, zoomApi]);

  // When the browser throws the canvas's pixels away, no store change follows.
  useEffect(() => (canvas ? watchDroppedPixels(canvas, invalidate) : undefined), [canvas, invalidate]);
  return null;
};
