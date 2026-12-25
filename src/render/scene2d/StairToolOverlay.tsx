/**
 * Stair tool overlay for the 2D plan (Dev Note 9c5a7b97: "Stair should not just
 * drop at origin... placed with first click to pick a base point then second
 * click to rotate around the base point"). While the tool is armed a capture
 * plane tracks the cursor, snapping like the plan's line tools. Before the
 * first click the flight previews at the cursor, climbing along +X; after it
 * the base is fixed and the flight turns to face the cursor
 * (`stairRotationAt`). The second click places it. Its shape comes from the
 * tool's seed (builder + params, edited in Properties), resolved like a placed
 * stair. Escape drops the base point, then ends the tool.
 */
import { useEffect, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { resolveStair, stairRotationAt, type Stair } from '@core/index';
import type { DxfSnapKind } from '@state/dxf/dxfPick';
import { useStore } from '@state/store';
import { COLORS } from '../edgeStyle';
import { CapturePlane } from './capturePlane';
import { otherPlanCommandRunning } from './commandActive';
import { usePlanSnap, SnapMarker } from './planSnap';

const ZP = 1; // capture plane: in front of the plan
const ZL = 0.35; // preview linework

type Pt = [number, number];
type P3 = [number, number, number];

export const StairToolOverlay = () => {
  const tool = useStore((s) => s.stairTool);
  const seed = useStore((s) => s.toolDefaults.stair);
  const levels = useStore((s) => s.model.levels);
  const levelId = useStore((s) => s.activeLevelId);
  const setCursor = useStore((s) => s.setStairToolCursor);
  const click = useStore((s) => s.clickStairTool);
  const cancel = useStore((s) => s.cancelStairTool);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  // Another command taking the plan (Wall, Move, Measure...) ends this tool.
  const displaced = useStore((s) => !!s.stairTool && otherPlanCommandRunning(s, 'stairTool'));
  useEffect(() => {
    if (displaced) cancel();
  }, [displaced, cancel]);

  const planSnap = usePlanSnap({ modelGeometry: true });
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  const base = tool?.base ?? null;
  const cursor = tool?.cursor ?? null;
  const preview = useMemo(() => {
    const at = base ?? cursor;
    if (!at) return null;
    // The stair the second click will place: the tool's seed (builder + params)
    // on the active storey, drawn by the same resolver as a placed stair.
    const ghost: Stair = {
      id: 'stair-preview',
      name: '',
      position: at,
      rotation: base && cursor ? stairRotationAt(base, cursor) : 0,
      builder: seed.builder,
      params: seed.params,
      ...(levelId ? { levelId } : {}),
    };
    const g = resolveStair({ levels }, ghost).plan;
    const outlines: P3[][] = g.outlines
      .filter((ring) => ring.length >= 2)
      .map((ring) => [...ring, ring[0]].map((p) => [p[0], p[1], ZL]));
    const lines: P3[] = [...g.treads, ...g.arrow].flatMap(([a, b]) => [
      [a[0], a[1], ZL] as P3,
      [b[0], b[1], ZL] as P3,
    ]);
    return { outlines, lines };
  }, [base, cursor, seed, levels, levelId]);

  if (!tool) return null;
  const resolve = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const r = planSnap.resolve([e.point.x, e.point.y]);
    // Only the base point lands on geometry; the second click is a direction.
    snapKindRef.current = base ? null : r.kind;
    return base ? [e.point.x, e.point.y] : r.active;
  };

  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => setCursor(resolve(e))}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          // The second click of a double-click: the stair is placed, it starts no other.
          if (e.nativeEvent.detail >= 2) return;
          click(resolve(e));
        }}
      />
      {preview && (
        <>
          {preview.outlines.map((ring, i) => (
            <Line key={i} points={ring} color={COLORS.preselect} lineWidth={2} />
          ))}
          {preview.lines.length >= 2 && <Line points={preview.lines} segments color={COLORS.preselect} lineWidth={1} />}
        </>
      )}
      {!base && cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}
    </>
  );
};
