/**
 * Active "move dimension" overlay for the 2D plan. While a move-dimension
 * command runs this renders an invisible full-plane capture surface that drives
 * the link's dimension-marker lateral offset from the cursor (`moveDimCursor`)
 * and commits on click. The offset can also be typed in the palette. The live
 * marker is drawn by `LinkMarkers2D` (it reads the active `moveDim`), so no
 * extra preview is needed here.
 */

import type { ThreeEvent } from '@react-three/fiber';
import { useStore } from '@state/store';
import { CapturePlane } from './capturePlane';

const ZP = 1; // in front of edges (camera looks down +Z)

export const MoveDimOverlay = () => {
  const moveDim = useStore((s) => s.moveDim);
  const moveDimCursor = useStore((s) => s.moveDimCursor);
  const commitMoveDim = useStore((s) => s.commitMoveDim);
  const worldToActive = useStore((s) => s.worldToActive);

  if (!moveDim) return null;

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    commitMoveDim();
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    moveDimCursor(worldToActive([e.point.x, e.point.y]));
  };

  return (
    <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />
  );
};
