/**
 * Active "draw contour" overlay for the 2D plan. Mirrors the measure/draw
 * overlays: a capture plane collects clicked plan points (world coords, snapped
 * to origin / DXF / model geometry) for an iso-elevation contour on the target
 * terrain. The whole contour shares one elevation typed in `ContourControls`;
 * this component handles pointer input + the rubber-band preview.
 *
 * Keyboard (Backspace drops the last point, Enter finishes, Escape cancels) lives
 * in the `ContourControls` HUD.
 */

import { useRef } from 'react';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { useStore } from '@state/store';
import { type DxfSnapKind } from '@state/dxf/dxfPick';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';
import { usePlanSnap, SnapMarker, OriginMarker } from './planSnap';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const ZP = 1; // capture plane: in front of edges
const ZL = 0.3; // preview lines
const MARKER_PX = 9; // placed-vertex marker size (screen px)

type Pt = [number, number];

export const ContourOverlay = () => {
  const contour = useStore((s) => s.contour);
  const addContourPoint = useStore((s) => s.addContourPoint);
  const setContourCursor = useStore((s) => s.setContourCursor);
  const { zoom, origin, resolve } = usePlanSnap({ modelGeometry: true });
  const { px } = useOverlayScale();
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  if (!contour) return null;

  const { points, cursor, closed } = contour;
  const first = points[0];
  const last = points.length >= 1 ? points[points.length - 1] : null;

  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const { active, kind } = resolve([e.point.x, e.point.y]);
    snapKindRef.current = kind;
    setContourCursor(active);
    return active;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    drive(e);
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    addContourPoint(drive(e));
  };

  const placedLine: [number, number, number][] = points.map((p) => [p[0], p[1], ZL]);
  const rubber: [number, number, number][] =
    last && cursor ? [[last[0], last[1], ZL], [cursor[0], cursor[1], ZL]] : [];
  const closeHint: [number, number, number][] =
    closed && points.length >= 2 && cursor && first
      ? [[cursor[0], cursor[1], ZL], [first[0], first[1], ZL]]
      : [];

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      <ActiveContextGroup>
        <OriginMarker origin={origin} cursor={cursor} zoom={zoom} />
        {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}

        {placedLine.length >= 2 && <Line points={placedLine} color={COLORS.contour} lineWidth={2} />}
        {rubber.length === 2 && (
          <Line points={rubber} color={COLORS.contour} lineWidth={2} dashed dashSize={150} gapSize={100} />
        )}
        {closeHint.length === 2 && (
          <Line points={closeHint} color={COLORS.contour} lineWidth={1} dashed dashSize={120} gapSize={90} />
        )}

        {points.map((p, i) => {
          const s = px(MARKER_PX);
          return (
            <mesh key={i} position={[p[0], p[1], ZL]}>
              <planeGeometry args={[s, s]} />
              <meshBasicMaterial color={COLORS.contour} />
            </mesh>
          );
        })}
      </ActiveContextGroup>
    </>
  );
};
