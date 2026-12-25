/**
 * Draw overlay for the 2D plan: an invisible full-plane capture surface (in
 * front of edges) plus, while a draw command is running, a live preview of the
 * shape being drawn:
 *   - **polygon** — click each vertex; click near the first vertex to close.
 *   - **rectangle** — click two opposite corners (axis-aligned; Shift = square).
 *   - **rotated rectangle** — click a base edge (2 clicks), then the height.
 *
 * The cursor snaps to the **project origin (0,0)** within the snap radius (a
 * diamond marks it). Keyboard entry (Tab to X/Y, Enter, Esc, Backspace) is
 * handled by the `DrawControls` HUD; this component captures pointer input +
 * previews. Points are stored in the active context's local frame so geometry
 * drawn inside an open group is placed correctly.
 *
 * The capture plane stays mounted while no draw is armed (its handlers do
 * nothing then), as in SectionOverlay: r3f only fires a click on an object that
 * was under the pointer at pointerdown, and a plane mounted when the tool arms
 * can miss a click that comes before React commits the armed tool, or with no
 * pointer move before it.
 */

import { useRef } from 'react';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import {
  axisRectCorners,
  rotatedRectCorners,
  polylineTrailingTangent,
  tangentArcSweep,
  tessellateArc,
  isArc,
} from '@core/index';
import { useStore, type DrawState } from '@state/store';
import { type DxfSnapKind } from '@state/dxf/dxfPick';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';
import { usePlanSnap, SnapMarker, OriginMarker } from './planSnap';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const ZP = 1; // capture plane: in front of edges
const ZL = 0.3; // preview lines
const MARKER_PX = 9; // vertex marker size (screen px; first node ×1.8)
const CLOSE_PX = 14; // snap-to-close radius in screen pixels
const REPEAT_PX = 4; // a click this close (screen px) to the last point repeats it

type Pt = [number, number];

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * Whether a draw click places a new point. The second click of a double-click
 * (event detail 2 or more) never does: the first click already placed it, and
 * hand jitter or a self-vertex snap would otherwise add a stub point. A click
 * within REPEAT_PX screen pixels of the last placed point is that same point,
 * unless the segment carries a typed value (`typed`: an axis locked from the
 * HUD), which places however short it is on screen.
 * There is no double-click finish: Enter / Finish ends the path.
 */
export const drawClickPlacesPoint = (
  detail: number,
  placed: Pt,
  last: Pt | null,
  zoom: number,
  typed = false,
): boolean => {
  if (detail >= 2) return false;
  if (!typed && last && zoom > 0 && dist(placed, last) * zoom <= REPEAT_PX) return false;
  return true;
};

/**
 * Whether Enter places the pending point (last + dx/dy) instead of finishing.
 * It does when the segment carries a typed value (an axis locked from the HUD),
 * however short, or when the live cursor sits beyond REPEAT_PX screen pixels
 * from the last point. A cursor resting within that tolerance (the jitter of a
 * double-click's second click, which drawClickPlacesPoint already ignored) is
 * the last point itself, so Enter finishes. Without a known zoom (the mouse has
 * not moved over a canvas yet) any non-zero delta places a point.
 */
export const drawEnterPlacesPoint = (d: {
  points: readonly unknown[];
  dx: number;
  dy: number;
  lockX: boolean;
  lockY: boolean;
  cursorZoom?: number;
}): boolean => {
  if (d.points.length < 1 || (d.dx === 0 && d.dy === 0)) return false;
  if (d.lockX || d.lockY) return true;
  const zoom = d.cursorZoom ?? 0;
  if (zoom <= 0) return true;
  return Math.hypot(d.dx, d.dy) * zoom > REPEAT_PX;
};

/** A closed outline (loop back to the first point) at the preview z. */
const loopPoints = (loop: Pt[]): [number, number, number][] =>
  [...loop, loop[0]].map((p) => [p[0], p[1], ZL]);

/** How long after a draw click its double-click still belongs to the draw. */
export const DRAW_DBLCLICK_MS = 600;

/**
 * Whether a dblclick on the plan belongs to the draw (and so never reaches the
 * element under the path): while a draw is armed, or right after a draw click
 * that ended it (a polygon closed on its first point).
 */
export const drawOwnsDoubleClick = (armed: boolean, at: number, lastDrawClickAt: number): boolean =>
  armed || (lastDrawClickAt > 0 && at - lastDrawClickAt < DRAW_DBLCLICK_MS);

/**
 * Where a running draw takes its clicks: a drawing's crop area is drawn on its
 * sheet, every other draw in the plan. Each surface takes input and mounts its
 * HUD only for the draws it owns (no second Enter / Esc, no plan click landing
 * in a sheet's draw).
 */
export const drawHost = (d: Pick<DrawState, 'regionTarget'> | null): 'plan' | 'sheet' =>
  d?.regionTarget?.kind === 'drawingCrop' ? 'sheet' : 'plan';

/**
 * One placing click of the running draw command, after the cursor was driven
 * to `snapped` (`setDrawCursor`): the step grammar of every draw surface (the
 * plan overlay, and a sheet drawing a drawing's crop area). `zoom` is screen
 * px per drawing unit, `detail` the click count of the event.
 */
export const drawClick = (snapped: Pt, detail: number, zoom: number): void => {
  const s = useStore.getState();
  const d = s.draw;
  if (!d) return;
  const n = d.points.length;
  const lastP = n >= 1 ? d.points[n - 1] : null;
  // The placed node is the constrained endpoint (last + delta), or the snapped
  // cursor for the very first node.
  const placed: Pt = lastP ? [lastP[0] + d.dx, lastP[1] + d.dy] : snapped;
  if (!drawClickPlacesPoint(detail, placed, lastP, zoom, d.lockX || d.lockY)) return;

  if (d.shape === 'rectangle') {
    if (n === 0) s.addDrawPoint(placed);
    else s.commitDrawShape(); // second corner completes the rectangle
    return;
  }
  if (d.shape === 'rotatedRectangle') {
    if (n < 2) s.addDrawPoint(placed); // base edge: start, then end
    else s.commitDrawShape(); // third click sets the height + completes
    return;
  }
  // Clicking near the first vertex (3 or more points) closes the loop. A region /
  // terrain / hole closes its profile; a polyline closes into a **filled loop**
  // (a closed openPath); a wall never closes here (it finishes via Enter / Finish).
  if (d.mode !== 'wall' && d.mode !== 'railing' && n >= 3 && d.points[0] && dist(placed, d.points[0]) <= CLOSE_PX / zoom) {
    s.closeDraw(undefined, d.mode === 'polyline');
    return;
  }
  s.addDrawPoint(placed);
};

/**
 * The live preview of the running draw (drawing units): a rectangle loop, a
 * rotated rectangle's base line, or the placed path, its rubber band and the
 * dashed close hint. Shared by the plan overlay and the sheet.
 */
export const drawPreview = (draw: DrawState) => {
  const { points, cursor, shape } = draw;
  const first = points[0];
  // Pending endpoint: last + (dx, dy); mouse drives unlocked axes, so it stays
  // live even while a value is typed. Before the first cursor move, fall back to
  // the raw cursor.
  const last = points.length >= 1 ? points[points.length - 1] : null;
  const endpoint: Pt | null = last ? [last[0] + draw.dx, last[1] + draw.dy] : cursor;

  let rectLoop: Pt[] | null = null; // closed rectangle preview
  let baseLine: Pt[] | null = null; // rotated-rect base edge preview
  const placed: Pt[] = []; // polygon placed polyline
  const rubber: Pt[] = []; // polygon rubber-band
  const close: Pt[] = []; // polygon close hint

  if (shape === 'rectangle') {
    if (points.length === 1 && endpoint) rectLoop = axisRectCorners(points[0], endpoint);
  } else if (shape === 'rotatedRectangle') {
    if (points.length === 1 && endpoint) baseLine = [points[0], endpoint];
    else if (points.length === 2 && endpoint) rectLoop = rotatedRectCorners(points[0], points[1], endpoint);
  } else {
    // Placed path: tessellate each segment that carries a sweep so earlier arcs
    // preview curved, not as chords.
    const sweeps = draw.sweeps ?? [];
    if (points.length === 1) placed.push(points[0]);
    for (let i = 0; i + 1 < points.length; i++) {
      const seg = isArc(sweeps[i]) ? tessellateArc(points[i], points[i + 1], sweeps[i], 10) : [points[i], points[i + 1]];
      for (let j = i === 0 ? 0 : 1; j < seg.length; j++) placed.push([seg[j][0], seg[j][1]]);
    }
    // Pending segment: a tangent arc while arc mode is armed (and a trailing
    // tangent exists), otherwise a straight rubber band.
    if (last && endpoint) {
      const tangent = draw.arcMode && shape === 'polygon' ? polylineTrailingTangent(points, sweeps) : null;
      const pendingSweep = tangent ? tangentArcSweep(tangent, last, endpoint) : 0;
      const seg = isArc(pendingSweep) ? tessellateArc(last, endpoint, pendingSweep, 10) : [last, endpoint];
      for (const p of seg) rubber.push([p[0], p[1]]);
    }
    // The dashed "back to start" hint shows for a closing polygon or polyline (both
    // can close into a loop), but not a wall (it finishes open via Enter / Finish).
    if (draw.mode !== 'wall' && draw.mode !== 'railing' && points.length >= 2 && endpoint && first) close.push(endpoint, first);
  }
  // Tint the boolean-edit previews so Add (merge, green) and Subtract (carve, red)
  // read at a glance; every other tool keeps the neutral preview colours.
  const boolTint = draw.mode === 'regionAdd' ? '#3caf5a' : draw.mode === 'regionSubtract' ? '#d1495b' : null;
  return { rectLoop, baseLine, placed, rubber, close, boolTint };
};

export const DrawOverlay = () => {
  const draw = useStore((s) => (drawHost(s.draw) === 'plan' ? s.draw : null));
  const setDrawCursor = useStore((s) => s.setDrawCursor);
  // Every draw tool snaps to existing geometry now (model edges + walls at top
  // level, the open group's own edges inside a context — so a polygon snaps in
  // the group too). The snap radius is small, so free placement away from targets
  // is unaffected. Plus the in-progress path's own points (all but the last, which
  // would make a zero-length segment) so a polyline/polygon can close on its start.
  const selfVertices: [number, number][] =
    draw && draw.points.length >= 2 ? draw.points.slice(0, -1) : [];
  const { zoom, origin, resolve } = usePlanSnap({ modelGeometry: true, activeVertices: selfVertices });
  const { px } = useOverlayScale();
  // The kind of DXF snap under the cursor on the last move (drives the snap glyph).
  // A ref, not state: it is set in the pointer handler and read on the re-render
  // that `setDrawCursor` triggers, so it never causes an extra render of its own.
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  // The handlers read the draw command at event time, never from this render:
  // the plane stays mounted while no draw is armed, so the first click after
  // arming lands even before React commits the armed render (see the header).
  const armedDraw = () => {
    const d = useStore.getState().draw;
    return drawHost(d) === 'plan' ? d : null;
  };

  // Resolve the cursor to the nearest snap target in the active frame (origin /
  // DXF), then push it to the command (Shift axis-lock is suppressed while snapped,
  // and in the rotated-rectangle height stage, a free perpendicular pick).
  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const d = armedDraw();
    const { active, kind, snapped } = resolve([e.point.x, e.point.y]);
    snapKindRef.current = kind;
    const noShift = snapped || (d?.shape === 'rotatedRectangle' && d.points.length === 2);
    setDrawCursor(active, noShift ? false : e.nativeEvent.shiftKey, zoom);
    return active;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    if (armedDraw()) drive(e);
  };

  // When the last draw click landed: a click that ends the draw (closing a
  // polygon) still owns the dblclick that follows it.
  const lastDrawClickAt = useRef(0);

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    if (!armedDraw()) return;
    e.stopPropagation();
    lastDrawClickAt.current = e.nativeEvent.timeStamp;
    const snapped = drive(e);
    drawClick(snapped, e.nativeEvent.detail ?? 0, zoom);
  };

  // The plane is the first child in both returns, so arming a draw keeps the
  // same mesh mounted rather than replacing it.
  // A double-click while drawing is two placing clicks (the second ignored, see
  // drawClickPlacesPoint); its dblclick must not reach the element under the
  // path either, or a terrain / group / face behind it opens for editing.
  const handleDoubleClick = (e: ThreeEvent<MouseEvent>) => {
    if (drawOwnsDoubleClick(!!armedDraw(), e.nativeEvent.timeStamp, lastDrawClickAt.current)) e.stopPropagation();
  };
  const plane = (
    <CapturePlane
      key="capture"
      z={ZP}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onPointerMove={handlePointerMove}
    />
  );
  if (!draw) return <>{plane}{null}</>;

  const { points, cursor } = draw;
  const pv = drawPreview(draw);
  const { rectLoop, baseLine } = pv;
  const lift = (pts: Pt[]): [number, number, number][] => pts.map((p) => [p[0], p[1], ZL]);
  const placedLine = lift(pv.placed);
  const rubber = lift(pv.rubber);
  const closePreview = lift(pv.close);
  const placedColor = pv.boolTint ?? COLORS.plain;
  const shapeColor = pv.boolTint ?? COLORS.reference;

  return (
    <>
      {plane}

      {/* Previews are in the active context's local frame (the points are local). */}
      <ActiveContextGroup>
        {/* Origin (0,0) snap target + DXF snap glyph (square/triangle/✕ per kind). */}
        <OriginMarker origin={origin} cursor={cursor} zoom={zoom} />
        {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}

        {/* Polygon previews. */}
        {placedLine.length >= 2 && <Line points={placedLine} color={placedColor} lineWidth={2} />}
        {rubber.length >= 2 && (
          <Line points={rubber} color={COLORS.reference} lineWidth={2} dashed dashSize={150} gapSize={100} />
        )}
        {closePreview.length === 2 && (
          <Line points={closePreview} color={COLORS.gridMajor} lineWidth={1} dashed dashSize={120} gapSize={90} />
        )}

        {/* Rectangle / rotated-rectangle previews. */}
        {baseLine && (
          <Line
            points={[
              [baseLine[0][0], baseLine[0][1], ZL],
              [baseLine[1][0], baseLine[1][1], ZL],
            ]}
            color={COLORS.reference}
            lineWidth={2}
            dashed
            dashSize={150}
            gapSize={100}
          />
        )}
        {rectLoop && <Line points={loopPoints(rectLoop)} color={shapeColor} lineWidth={2} />}

        {/* Placed vertex markers. */}
        {points.map((p, i) => {
          const s = px(MARKER_PX) * (i === 0 ? 1.8 : 1);
          return (
            <mesh key={i} position={[p[0], p[1], ZL]}>
              <planeGeometry args={[s, s]} />
              <meshBasicMaterial color={i === 0 ? COLORS.selected : COLORS.plain} />
            </mesh>
          );
        })}
      </ActiveContextGroup>
    </>
  );
};
