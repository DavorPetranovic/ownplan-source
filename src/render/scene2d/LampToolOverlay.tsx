/**
 * Lamp tool overlay for the 2D plan (v126), on the Plant tool's model: while
 * the tool is armed a capture plane tracks the cursor, snapping as the plan's
 * line tools do; the symbol previews at the cursor and every click places one
 * lamp with the tool's values. Escape (globalKeys) ends the tool.
 */
import { useEffect, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { lampSymbol } from '@core/index';
import type { DxfSnapKind } from '@state/dxf/dxfPick';
import { lampFromTool } from '@state/slices/lampDefaults';
import { useStore } from '@state/store';
import { COLORS } from '../edgeStyle';
import { CapturePlane } from './capturePlane';
import { otherPlanCommandRunning } from './commandActive';
import { usePlanSnap, SnapMarker } from './planSnap';

const ZP = 1; // capture plane: in front of the plan
const ZL = 0.35; // preview linework

export const LampToolOverlay = () => {
  const tool = useStore((s) => s.lampTool);
  const values = useStore((s) => s.toolDefaults.lamp);
  const setCursor = useStore((s) => s.setLampToolCursor);
  const click = useStore((s) => s.clickLampTool);
  const cancel = useStore((s) => s.cancelLampTool);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  // Another command taking the plan (Wall, Move, Measure...) ends this tool.
  const displaced = useStore((s) => !!s.lampTool && otherPlanCommandRunning(s, 'lampTool'));
  useEffect(() => {
    if (displaced) cancel();
  }, [displaced, cancel]);

  const planSnap = usePlanSnap({ modelGeometry: true });
  const snapKindRef = useRef<DxfSnapKind | null>(null);
  const cursor = tool?.cursor ?? null;
  const strokes = useMemo(() => (cursor ? lampSymbol(lampFromTool(values, 'lamp-preview', cursor)).strokes : null), [cursor, values]);

  if (!tool) return null;
  const resolve = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): [number, number] => {
    const r = planSnap.resolve([e.point.x, e.point.y]);
    snapKindRef.current = r.kind;
    return r.active;
  };
  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => setCursor(resolve(e))}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          click(resolve(e));
        }}
      />
      {strokes?.map((s, i) => (
        <Line key={i} points={s.points.map((p): [number, number, number] => [p[0], p[1], ZL])} color={COLORS.preselect} lineWidth={2} />
      ))}
      {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}
    </>
  );
};
