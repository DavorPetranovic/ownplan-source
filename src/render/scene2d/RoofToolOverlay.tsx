/**
 * Roof tool and gable-end pick overlays for the 2D plan (v83, stage 3), on the
 * Beam / Column tool's model: a capture plane takes the clicks while armed.
 *
 * RoofToolOverlay, `outline` mode: snaps like the plan's line tools (wall
 * faces included) and to the outline's own points. With one point placed the
 * preview is the rectangle the second click would give (off the axes) or the
 * axis-locked first side. With more, the outline so far plus the locked
 * cursor, and dashed the side or corner that closes it. A click on the first
 * point or a double-click closes it (`finishRoofTool`). `walls` mode: the
 * outer face of the wall loop under the cursor previews dashed.
 *
 * RoofGableOverlay: the selected roof's footprint edges, gable ones drawn
 * heavy; the edge under the cursor pre-highlights and a click toggles it.
 * Escape (globalKeys) ends either.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import {
  LEVEL_0_ID,
  closeRoofOutline,
  isRoofDiagonal,
  nearestRoofEdge,
  roofOrthoPoint,
  roofRectFootprint,
  wallLoopInUnion,
  wallUnionOnLevel,
} from '@core/index';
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

const closed = (ring: Pt[]): P3[] => [...ring, ring[0]].map((p): P3 => [p[0], p[1], ZL]);
const open = (pts: Pt[]): P3[] => pts.map((p): P3 => [p[0], p[1], ZL]);

export const RoofToolOverlay = () => {
  const tool = useStore((s) => s.roofTool);
  const model = useStore((s) => s.model);
  const levelId = useStore((s) => s.activeLevelId) ?? LEVEL_0_ID;
  const setCursor = useStore((s) => s.setRoofToolCursor);
  const click = useStore((s) => s.clickRoofTool);
  const finish = useStore((s) => s.finishRoofTool);
  const cancel = useStore((s) => s.cancelRoofTool);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  // Another command taking the plan (Wall, Move, Measure...) ends this tool.
  const displaced = useStore((s) => !!s.roofTool && otherPlanCommandRunning(s, 'roofTool'));
  useEffect(() => {
    if (displaced) cancel();
  }, [displaced, cancel]);

  const points = useMemo(() => tool?.points ?? [], [tool?.points]);
  const planSnap = usePlanSnap({ modelGeometry: true, activeVertices: points });
  const snapKindRef = useRef<DxfSnapKind | null>(null);
  const mode = tool?.mode ?? null;
  const cursor = tool?.cursor ?? null;

  // One wall union per model and storey for the `walls` preview, not one per pointer move.
  const union = useMemo(() => (mode === 'walls' ? wallUnionOnLevel(model, levelId) : null), [mode, model, levelId]);

  const preview = useMemo((): { solid: P3[][]; dashed: P3[][] } | null => {
    if (!mode || !cursor) return null;
    if (mode === 'walls') {
      const loop = union ? wallLoopInUnion(union, cursor) : null;
      return loop ? { solid: [], dashed: [closed(loop.outer)] } : null;
    }
    if (points.length === 0) return null;
    if (points.length === 1) {
      const a = points[0];
      if (isRoofDiagonal(a, cursor)) {
        const rect = roofRectFootprint(a, cursor);
        return rect ? { solid: [closed(rect)], dashed: [] } : null;
      }
      return { solid: [open([a, roofOrthoPoint(a, cursor)])], dashed: [] };
    }
    const q = roofOrthoPoint(points[points.length - 1], cursor);
    const path = [...points, q];
    const ring = closeRoofOutline(path);
    // The closing side(s): from the cursor round to the first point, as the ring closes them.
    let closing: P3[][] = [];
    if (ring) {
      const at = ring.findIndex((p) => Math.abs(p[0] - q[0]) < 1 && Math.abs(p[1] - q[1]) < 1);
      const tail: Pt[] = [];
      if (at >= 0) for (let i = at; ; i = (i + 1) % ring.length) {
        tail.push(ring[i]);
        if (Math.abs(ring[i][0] - points[0][0]) < 1 && Math.abs(ring[i][1] - points[0][1]) < 1) break;
        if (tail.length > ring.length) break;
      }
      closing = tail.length >= 2 ? [open(tail)] : [];
    }
    return { solid: [open(path)], dashed: closing };
  }, [mode, cursor, points, union]);

  if (!tool) return null;
  const resolve = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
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
          // The second click of a double-click adds no point and places no second roof.
          if (e.nativeEvent.detail >= 2) return;
          click(resolve(e), planSnap.snapR);
        }}
        onDoubleClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          finish();
        }}
      />
      {preview?.solid.map((pts, i) => <Line key={`s${i}`} points={pts} color={COLORS.preselect} lineWidth={2} />)}
      {preview?.dashed.map((pts, i) => (
        <Line key={`d${i}`} points={pts} color={COLORS.preselect} lineWidth={1.5} dashed dashSize={200} gapSize={120} />
      ))}
      {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}
    </>
  );
};

export const RoofGableOverlay = () => {
  const pick = useStore((s) => s.roofGablePick);
  const roof = useStore((s) => (s.roofGablePick ? s.model.roofs?.[s.roofGablePick.roofId] ?? null : null));
  const toggle = useStore((s) => s.toggleRoofGable);
  const addDownpipe = useStore((s) => s.addRoofDownpipe);
  const addSkylight = useStore((s) => s.addRoofSkylight);
  const end = useStore((s) => s.endRoofGablePick);
  const displaced = useStore((s) => !!s.roofGablePick && otherPlanCommandRunning(s, 'roofGablePick'));
  const snapTolerance = useStore((s) => s.snapTolerance);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  const [hot, setHot] = useState(-1);
  useEffect(() => {
    if (displaced || (pick && !roof)) end();
  }, [displaced, pick, roof, end]);
  if (!pick || !roof) return null;
  // v101: the same pick places downpipes or skylights at each click.
  if (pick.mode)
    return (
      <CapturePlane
        z={ZP}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          const at: [number, number] = [e.point.x, e.point.y];
          if (pick.mode === 'downpipe') addDownpipe(roof.id, at);
          else addSkylight(roof.id, at);
        }}
      />
    );
  const radius = (snapTolerance || 10) / zoom;
  const fp = roof.footprint;
  const edgeAt = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): number => nearestRoofEdge(roof, [e.point.x, e.point.y], radius);
  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => setHot(edgeAt(e))}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          const i = edgeAt(e);
          if (i >= 0) toggle(roof.id, i);
        }}
      />
      {fp.map((a, i) => {
        const b = fp[(i + 1) % fp.length];
        const gable = !!roof.edges?.[i]?.gable;
        return (
          <Line
            key={i}
            points={[
              [a[0], a[1], ZL],
              [b[0], b[1], ZL],
            ]}
            color={i === hot ? COLORS.preselect : gable ? COLORS.selected : COLORS.plain}
            lineWidth={gable || i === hot ? 4 : 1.5}
          />
        );
      })}
    </>
  );
};
