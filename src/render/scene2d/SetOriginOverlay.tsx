/**
 * Active set-origin overlay for the 2D plan. While a set-origin command runs this
 * captures pointer input so the user can pick a single point on a placed
 * reference (snapping to the drawing's own DXF points and the project origin).
 * Clicking commits: the reference is translated so the picked point lands on
 * (0,0). A crosshair previews the live cursor and the project-origin diamond
 * shows where the point will end up. Escape (to cancel) lives in `SetOriginControls`.
 */

import { useRef } from 'react';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { useStore } from '@state/store';
import { type DxfSnapKind } from '@state/dxf/dxfPick';
import { COLORS } from '../edgeStyle';
import { usePlanSnap, SnapMarker, OriginMarker } from './planSnap';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const ZP = 1; // capture plane: in front of edges
const ZL = 0.35; // cursor crosshair (above the underlay)
const CROSSHAIR_PX = 16; // crosshair half-size (screen px)

type Pt = [number, number];

export const SetOriginOverlay = () => {
  const setOrigin = useStore((s) => s.setOrigin);
  const reference = useStore((s) => (s.setOrigin ? s.model.references[s.setOrigin.referenceId] : undefined));
  const setOriginCursor = useStore((s) => s.setOriginCursor);
  const commitSetOrigin = useStore((s) => s.commitSetOrigin);
  const { zoom, origin, resolve } = usePlanSnap();
  const { px } = useOverlayScale();
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  if (!setOrigin || !reference) return null;

  const { cursor } = setOrigin;

  // Resolve the world cursor to the nearest snap target (origin / DXF) and push
  // it to the command; returns the snapped world point.
  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const { active, kind } = resolve([e.point.x, e.point.y]);
    snapKindRef.current = kind;
    setOriginCursor(active);
    return active;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    drive(e);
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const p = drive(e);
    commitSetOrigin(p);
  };

  // Crosshair at the live cursor (screen-stable half-size).
  const h = px(CROSSHAIR_PX);
  const crosshair: [[number, number, number][], [number, number, number][]] | null = cursor
    ? [
        [[cursor[0] - h, cursor[1], ZL], [cursor[0] + h, cursor[1], ZL]],
        [[cursor[0], cursor[1] - h, ZL], [cursor[0], cursor[1] + h, ZL]],
      ]
    : null;

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      {/* Snap indicators (origin diamond = the target, + DXF snap glyph). */}
      <OriginMarker origin={origin} cursor={cursor} zoom={zoom} />
      {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}

      {/* Live cursor crosshair. */}
      {crosshair && (
        <>
          <Line points={crosshair[0]} color={COLORS.selected} lineWidth={1.5} />
          <Line points={crosshair[1]} color={COLORS.selected} lineWidth={1.5} />
        </>
      )}
    </>
  );
};
