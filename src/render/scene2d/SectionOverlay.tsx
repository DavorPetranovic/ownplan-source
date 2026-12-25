/**
 * Active section-line placement overlay (v64, stage 1): a two-click command
 * (the DimensionOverlay pattern). The first click anchors the line's start,
 * the second commits the marker + its section view. A rubber band previews
 * from the anchor to the cursor with the same model/origin/DXF snapping the
 * dimension tool uses. Escape cancels via the app-level key handler.
 *
 * The capture plane stays mounted while the tool is idle (its handlers do
 * nothing then): r3f only fires a click on an object that was under the
 * pointer at pointerdown, and a plane mounted when the tool arms can miss
 * the pointerdown of a click that comes with no pointer move before it (a
 * pen or touch tap, a click landing before React commits the armed tool).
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

const ZP = 1;
const ZL = 0.32;
const ANCHOR_PX = 10;

type Pt = [number, number];

export const SectionOverlay = () => {
  const sectionTool = useStore((s) => s.sectionTool);
  const sectionCursor = useStore((s) => s.sectionCursor);
  const placeSectionPoint = useStore((s) => s.placeSectionPoint);
  // A section line cuts real geometry — snap to the model's vertices/edges too.
  const { zoom, origin, resolve } = usePlanSnap({ modelGeometry: true });
  const { px } = useOverlayScale();
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  const a = sectionTool?.a ?? null;
  const cursor = sectionTool?.cursor ?? null;
  // Read at event time, so a click right after arming counts.
  const armed = () => !!useStore.getState().sectionTool;

  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const { active, kind } = resolve([e.point.x, e.point.y]);
    snapKindRef.current = kind;
    sectionCursor(active);
    return active;
  };

  const rubber: [number, number, number][] =
    a && cursor ? [[a[0], a[1], ZL], [cursor[0], cursor[1], ZL]] : [];

  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => {
          if (armed()) drive(e);
        }}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          if (!armed()) return;
          e.stopPropagation();
          // The second click of a double-click: the line is placed, it starts no other.
          if (e.nativeEvent.detail >= 2) return;
          placeSectionPoint(drive(e));
        }}
      />
      {sectionTool && <OriginMarker origin={origin} cursor={cursor} zoom={zoom} />}
      {sectionTool && cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}

      {sectionTool && a && (
        <mesh position={[a[0], a[1], ZL]}>
          <planeGeometry args={[px(ANCHOR_PX), px(ANCHOR_PX)]} />
          <meshBasicMaterial color={COLORS.selected} />
        </mesh>
      )}
      {rubber.length === 2 && (
        <Line points={rubber} color={COLORS.selected} lineWidth={1.5} dashed dashSize={150} gapSize={100} />
      )}
    </>
  );
};
