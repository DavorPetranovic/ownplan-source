/**
 * Active "add spot heights" overlay for the 2D plan. A capture plane places one
 * spot-height point per click (world coords, snapped to origin / DXF / model
 * geometry) on the target terrain at the elevation typed in `SpotControls`; the
 * command stays armed for rapid placement. Shows a live diamond marker + the
 * elevation that the next click will commit.
 *
 * Keyboard (Escape cancels) lives in the `SpotControls` HUD.
 */

import { useRef } from 'react';
import { Html } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { useStore } from '@state/store';
import { type DxfSnapKind } from '@state/dxf/dxfPick';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';
import { usePlanSnap, SnapMarker, OriginMarker } from './planSnap';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const ZP = 1; // capture plane: in front of edges
const ZL = 0.3; // preview marker
const MARKER_PX = 11; // size of the live spot marker (screen px)

type Pt = [number, number];

export const SpotOverlay = () => {
  const spot = useStore((s) => s.spot);
  const addSpotPoint = useStore((s) => s.addSpotPoint);
  const setSpotCursor = useStore((s) => s.setSpotCursor);
  const { zoom, origin, resolve } = usePlanSnap({ modelGeometry: true });
  const { px } = useOverlayScale();
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  if (!spot) return null;

  const { cursor, elevation } = spot;

  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const { active, kind } = resolve([e.point.x, e.point.y]);
    snapKindRef.current = kind;
    setSpotCursor(active);
    return active;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    drive(e);
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    addSpotPoint(drive(e));
  };

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      <ActiveContextGroup>
        <OriginMarker origin={origin} cursor={cursor} zoom={zoom} />
        {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}

        {cursor && (() => {
          const s = px(MARKER_PX);
          return (
            <>
              <mesh position={[cursor[0], cursor[1], ZL]} rotation={[0, 0, Math.PI / 4]}>
                <planeGeometry args={[s, s]} />
                <meshBasicMaterial color={COLORS.contour} />
              </mesh>
              <Html wrapperClass="plan-html" position={[cursor[0] + s, cursor[1] + s, ZL]} center style={{ pointerEvents: 'none' }}>
                <div className="measure-label">{Math.round(elevation)}</div>
              </Html>
            </>
          );
        })()}
      </ActiveContextGroup>
    </>
  );
};
