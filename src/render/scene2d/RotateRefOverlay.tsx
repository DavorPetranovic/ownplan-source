/**
 * Active rotate-reference overlay for the 2D plan. A 3-click tool to rotate a
 * placed underlay about an arbitrary pivot:
 *   1. base — the pivot the drawing turns about,
 *   2. start — defines the reference (start) line out of the pivot,
 *   3. end — the drawing rotates by the angle swept from the start line to here.
 *
 * The cursor snaps like the measure tool (origin / DXF points); holding Shift
 * locks the live line to a world axis through the pivot. The underlay itself
 * previews the rotation live (see References2D) — this overlay draws the pivot,
 * the two lines and the live angle. Escape (cancel) lives in `RotateRefControls`.
 */

import { useRef } from 'react';
import { Line, Html } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { rotationDegrees } from '@core/index';
import { useStore } from '@state/store';
import { type DxfSnapKind } from '@state/dxf/dxfPick';
import { COLORS } from '../edgeStyle';
import { usePlanSnap, SnapMarker, OriginMarker } from './planSnap';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const ZP = 1; // capture plane: in front of edges
const ZL = 0.35; // preview lines
const MARKER_PX = 11; // pivot marker size (screen px)

type Pt = [number, number];

export const RotateRefOverlay = () => {
  const rotateRef = useStore((s) => s.rotateRef);
  const reference = useStore((s) => (s.rotateRef ? s.model.references[s.rotateRef.referenceId] : undefined));
  const addRotateRefPoint = useStore((s) => s.addRotateRefPoint);
  const setRotateRefCursor = useStore((s) => s.setRotateRefCursor);
  const { zoom, origin, resolve } = usePlanSnap();
  const { px } = useOverlayScale();
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  if (!rotateRef || !reference) return null;

  const { base, start, cursor, stage } = rotateRef;

  // Resolve the world cursor to the nearest snap target (origin / DXF). With Shift
  // held (and not snapped), lock the line from the pivot to the nearest world
  // axis — snapping wins over the lock, matching the draw tool.
  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const { active, kind, snapped } = resolve([e.point.x, e.point.y]);
    snapKindRef.current = snapped ? kind : null;
    let p = active;
    if (!snapped && e.nativeEvent.shiftKey && base) {
      const dx = Math.abs(p[0] - base[0]);
      const dy = Math.abs(p[1] - base[1]);
      p = dx >= dy ? [p[0], base[1]] : [base[0], p[1]];
    }
    setRotateRefCursor(p);
    return p;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    drive(e);
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    addRotateRefPoint(drive(e));
  };

  const at = (p: Pt): [number, number, number] => [p[0], p[1], ZL];

  // The start line (pivot → start) once placed, and the live line (pivot → cursor).
  const startLine: [number, number, number][] | null = base && start ? [at(base), at(start)] : null;
  const liveLine: [number, number, number][] | null = base && cursor ? [at(base), at(cursor)] : null;
  const angle = stage === 'rotate' && base && start && cursor ? rotationDegrees(base, start, cursor) : null;

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      {/* Snap indicators (origin diamond + DXF snap glyph), in world. */}
      <OriginMarker origin={origin} cursor={cursor} zoom={zoom} />
      {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}

      {/* Start (reference) line, solid; live line to the cursor, dashed. */}
      {startLine && <Line points={startLine} color={COLORS.selected} lineWidth={2} />}
      {liveLine && (
        <Line points={liveLine} color={COLORS.selected} lineWidth={2} dashed dashSize={150} gapSize={100} />
      )}

      {/* Pivot marker (a small diamond at the base point). */}
      {base && (
        <mesh position={[base[0], base[1], ZL]} rotation={[0, 0, Math.PI / 4]}>
          <planeGeometry args={[px(MARKER_PX), px(MARKER_PX)]} />
          <meshBasicMaterial color={COLORS.selected} />
        </mesh>
      )}

      {/* Live angle readout at the pivot. */}
      {angle !== null && base && (
        <Html wrapperClass="plan-html" position={[base[0], base[1], ZL]} center style={{ pointerEvents: 'none' }}>
          <div className="measure-label">{angle.toFixed(1)}°</div>
        </Html>
      )}
    </>
  );
};
