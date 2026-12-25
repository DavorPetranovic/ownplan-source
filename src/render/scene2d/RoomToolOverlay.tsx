/**
 * Room tool overlay (v85). While the tool is armed a capture plane tracks the
 * cursor and previews the region the walls enclose under it (the same
 * `enclosedRegionAt` the click places); a click places the room there, or the
 * store refuses it with the reason on the status line. The tool stays armed.
 * Escape (globalKeys) ends it.
 */
import { useEffect, useMemo } from 'react';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { enclosedRegionAt, roomWallPhase, LEVEL_0_ID } from '@core/index';
import { useStore } from '@state/store';
import { COLORS } from '../edgeStyle';
import { CapturePlane } from './capturePlane';
import { otherPlanCommandRunning } from './commandActive';
import { RoomFill, ROOM_FILL_COLOR } from './Rooms2D';

const ZP = 1; // capture plane: in front of the plan
const ZL = 0.35; // preview outline

type P3 = [number, number, number];

export const RoomToolOverlay = () => {
  const tool = useStore((s) => s.roomTool);
  const model = useStore((s) => s.model);
  const levelId = useStore((s) => s.activeLevelId) ?? LEVEL_0_ID;
  const phase = useStore((s) => roomWallPhase(s.workingRenovationStatus ?? 'existing'));
  const setCursor = useStore((s) => s.setRoomToolCursor);
  const click = useStore((s) => s.clickRoomTool);
  const cancel = useStore((s) => s.cancelRoomTool);
  // Another command taking the plan (Wall, Move, Measure...) ends this tool.
  const displaced = useStore((s) => !!s.roomTool && otherPlanCommandRunning(s, 'roomTool'));
  useEffect(() => {
    if (displaced) cancel();
  }, [displaced, cancel]);

  const cursor = tool?.cursor ?? null;
  const preview = useMemo(() => {
    if (!cursor) return null;
    const r = enclosedRegionAt(model, levelId, cursor, phase);
    return r.ok ? r : null;
  }, [model, levelId, cursor, phase]);

  if (!tool) return null;
  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => setCursor([e.point.x, e.point.y])}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          click([e.point.x, e.point.y]);
        }}
      />
      {preview && (
        <>
          <RoomFill outer={preview.outer} holes={preview.holes} color={ROOM_FILL_COLOR} opacity={0.3} />
          {[preview.outer, ...preview.holes].map((ring, i) => (
            <Line key={i} points={[...ring, ring[0]].map((p): P3 => [p[0], p[1], ZL])} color={COLORS.preselect} lineWidth={2} />
          ))}
        </>
      )}
    </>
  );
};
