/**
 * Active measure overlay for the 2D plan. A transient tape measure that mirrors
 * the polygon-draw experience (same capture plane, snapping, vertex markers and
 * rubber band) but creates no geometry: it reports the running distance along the
 * clicked path (a label tracks the cursor) and the enclosed area once the path
 * closes a loop. The live cursor counts as a provisional next vertex, so both
 * update as it moves.
 *
 * Keyboard (Backspace to drop the last point, Escape to cancel) is handled by
 * the `MeasureControls` HUD; this component captures pointer input + previews.
 */

import { useRef } from 'react';
import { Line, Html } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { polygonArea, polygonCentroid, pathLength, formatArea, formatLength } from '@core/index';
import { useStore } from '@state/store';
import { type DxfSnapKind } from '@state/dxf/dxfPick';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';
import { usePlanSnap, SnapMarker, OriginMarker } from './planSnap';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const ZP = 1; // capture plane: in front of edges
const ZL = 0.3; // preview lines
const ZF = 0.2; // area fill (behind the preview lines)
const MARKER_PX = 9; // vertex marker size (screen px; first node ×1.8)

type Pt = [number, number];

/** Filled face of the measured loop (≥ 3 points), a faint translucent fill. */
const AreaFill = ({ ring }: { ring: Pt[] }) => {
  if (ring.length < 3) return null;
  const shape = new THREE.Shape();
  shape.moveTo(ring[0][0], ring[0][1]);
  for (let i = 1; i < ring.length; i++) shape.lineTo(ring[i][0], ring[i][1]);
  shape.closePath();
  return (
    <mesh position={[0, 0, ZF]}>
      <shapeGeometry args={[shape]} />
      <meshBasicMaterial color={COLORS.selected} transparent opacity={0.12} depthWrite={false} />
    </mesh>
  );
};

export const MeasureOverlay = () => {
  const measure = useStore((s) => s.measure);
  const addMeasurePoint = useStore((s) => s.addMeasurePoint);
  const setMeasureCursor = useStore((s) => s.setMeasureCursor);
  // Measuring an area means measuring existing geometry, so snap to the model's
  // own vertices + edges too (not just the origin / DXF underlay).
  const { zoom, origin, resolve } = usePlanSnap({ modelGeometry: true });
  const { px } = useOverlayScale();
  // Kind of DXF snap under the cursor on the last move (drives the snap glyph);
  // a ref so it never triggers a render of its own (read on the cursor re-render).
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  if (!measure) return null;

  const { points, cursor } = measure;
  const first = points[0];
  const last = points.length >= 1 ? points[points.length - 1] : null;

  // Resolve the world cursor to the nearest snap target (origin / DXF) and push
  // it to the command; returns the snapped point in the active frame.
  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const { active, kind } = resolve([e.point.x, e.point.y]);
    snapKindRef.current = kind;
    setMeasureCursor(active);
    return active;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    drive(e);
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    addMeasurePoint(drive(e));
  };

  // The live path includes the cursor as a provisional next vertex, so the
  // distance, area, and previews update as it moves.
  const ring: Pt[] = cursor ? [...points, cursor] : points;
  const total = pathLength(ring); // running distance along the open path
  const area = polygonArea(ring);
  const labelAt = polygonCentroid(ring);
  const distOffset = 16 / zoom; // nudge the distance label off the cursor (screen-stable)

  // Polygon previews (mirrors the draw overlay): solid placed polyline, dashed
  // rubber band to the cursor, dashed close hint back to the first point.
  const placedLine: [number, number, number][] = points.map((p) => [p[0], p[1], ZL]);
  const rubber: [number, number, number][] =
    last && cursor ? [[last[0], last[1], ZL], [cursor[0], cursor[1], ZL]] : [];
  const closeHint: [number, number, number][] =
    points.length >= 2 && cursor && first ? [[cursor[0], cursor[1], ZL], [first[0], first[1], ZL]] : [];

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      {/* Previews are in the active context's local frame (the points are local). */}
      <ActiveContextGroup>
        {/* Origin (0,0) snap target + DXF snap glyph (square/triangle/✕ per kind). */}
        <OriginMarker origin={origin} cursor={cursor} zoom={zoom} />
        {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}

        <AreaFill ring={ring} />

        {placedLine.length >= 2 && <Line points={placedLine} color={COLORS.selected} lineWidth={2} />}
        {rubber.length === 2 && (
          <Line points={rubber} color={COLORS.selected} lineWidth={2} dashed dashSize={150} gapSize={100} />
        )}
        {closeHint.length === 2 && (
          <Line points={closeHint} color={COLORS.selected} lineWidth={1} dashed dashSize={120} gapSize={90} />
        )}

        {/* Placed vertex markers (first vertex enlarged, like the draw overlay). */}
        {points.map((p, i) => {
          const s = px(MARKER_PX) * (i === 0 ? 1.8 : 1);
          return (
            <mesh key={i} position={[p[0], p[1], ZL]}>
              <planeGeometry args={[s, s]} />
              <meshBasicMaterial color={COLORS.selected} />
            </mesh>
          );
        })}

        {/* Running distance readout, tracking just off the live cursor. */}
        {cursor && ring.length >= 2 && (
          <Html wrapperClass="plan-html" position={[cursor[0] + distOffset, cursor[1] + distOffset, ZL]} center style={{ pointerEvents: 'none' }}>
            <div className="measure-label">{formatLength(total)}</div>
          </Html>
        )}

        {/* Enclosed-area readout at the loop centroid, once it closes a loop. */}
        {ring.length >= 3 && (
          <Html wrapperClass="plan-html" position={[labelAt[0], labelAt[1], ZL]} center style={{ pointerEvents: 'none' }}>
            <div className="measure-label">{formatArea(area)}</div>
          </Html>
        )}
      </ActiveContextGroup>
    </>
  );
};
