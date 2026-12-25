/**
 * Active mirror-selection overlay for the 2D plan. A 2-click tool (modelled on the
 * rotate-selection overlay) to reflect the whole selection across an arbitrary axis:
 *   1. start — the first point of the mirror axis,
 *   2. end   — the second point; the selection reflects across the line between them.
 *
 * Points are read in the **active editing-context frame** (`worldToActive`), the
 * same frame the selection geometry lives in, and snap onto nearby model vertices /
 * edges; holding Shift (when not snapped) locks the axis to horizontal / vertical
 * through the first point. The overlay previews the mirror axis (extended, dashed),
 * the reflected selection outline, and the two axis points. Escape / Apply live in
 * the palette `MirrorControls`.
 */

import { useState } from 'react';
import { Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import {
  reflectPoint,
  selectionSegments,
  selectionTextAnchors,
  allSnapCandidates,
  snapPoint,
  snapAmong,
  contextEdgeIds,
  hiddenLayerEdgeIds,
  type SceneModel,
  type SelectionRefs,
} from '@core/index';
import { useStore } from '@state/store';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';
import { CapturePlane } from './capturePlane';
import { useReferenceSnapCandidates, useSnapVisibility } from './planSnap';
import { useOverlayScale } from './useOverlayScale';

const ZP = 1; // capture plane: in front of edges
const ZL = 0.35; // preview lines
const SNAP_MARK_PX = 9; // half-size of the snap indicator (screen px)
const AXIS_EXTEND = 50000; // how far to extend the drawn mirror axis past the clicks (mm)

type Pt = [number, number];
type Seg = [[number, number, number], [number, number, number]];

/** The selection's detailed outline (edges, solid profiles, wall outlines, terrain
 *  boundary + contours, group members), reflected across the `a`→`b` axis. */
const ghostSegments = (model: SceneModel, refs: SelectionRefs, a: Pt, b: Pt): Seg[] =>
  selectionSegments(model, refs).map(([p, q]) => {
    const rp = reflectPoint(p, a, b);
    const rq = reflectPoint(q, a, b);
    return [
      [rp[0], rp[1], ZL],
      [rq[0], rq[1], ZL],
    ];
  });

/** A small "+" marker (two crossed segments) at a reflected text anchor. */
const crossSegments = (p: Pt, half: number): Seg[] => [
  [
    [p[0] - half, p[1], ZL],
    [p[0] + half, p[1], ZL],
  ],
  [
    [p[0], p[1] - half, ZL],
    [p[0], p[1] + half, ZL],
  ],
];

export const MirrorOverlay = () => {
  const mirror = useStore((s) => s.mirror);
  const model = useStore((s) => s.model);
  const snapTolerance = useStore((s) => s.snapTolerance);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const worldToActive = useStore((s) => s.worldToActive);
  const addMirrorPoint = useStore((s) => s.addMirrorPoint);
  const setMirrorCursor = useStore((s) => s.setMirrorCursor);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  const { px } = useOverlayScale();
  const snapVisibility = useSnapVisibility();
  // Trace references, DXF underlays and a sheet template's page, as Move snaps to them.
  const gatherRefs = useReferenceSnapCandidates();
  const [snapMark, setSnapMark] = useState<Pt | null>(null);

  if (!mirror) return null;

  const { start, cursor, stage } = mirror;
  const snapWorld = snapTolerance / zoom;
  const markHalf = px(SNAP_MARK_PX);
  const pointHalf = px(10);
  const hiddenEdges = hiddenLayerEdgeIds(model, hiddenLayerIds);
  const snapIds = contextEdgeIds(model, activeGroupId).filter((id) => !hiddenEdges.has(id));

  // World event → active frame, snapped onto any element (so the axis can land on
  // real geometry — including the selection itself); Shift locks the axis to
  // horizontal / vertical through the first point when nothing snapped (snap wins).
  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    let p = worldToActive([e.point.x, e.point.y]);
    const snapped =
      snapWorld > 0
        ? activeGroupId
          ? snapPoint(model, p, snapWorld, [], snapIds)?.point
          : snapAmong([...allSnapCandidates(model, undefined, snapVisibility()), ...gatherRefs([e.point.x, e.point.y])], p, snapWorld)?.point
        : undefined;
    if (snapped) {
      p = snapped;
      setSnapMark(snapped);
    } else {
      setSnapMark(null);
      if (e.nativeEvent.shiftKey && start) {
        const dx = Math.abs(p[0] - start[0]);
        const dy = Math.abs(p[1] - start[1]);
        p = dx >= dy ? [p[0], start[1]] : [start[0], p[1]];
      }
    }
    setMirrorCursor(p);
    return p;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    drive(e);
  };
  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    addMirrorPoint(drive(e));
  };

  // The mirror axis, extended well past both clicks so it reads as an axis line.
  const axisLine: [[number, number, number], [number, number, number]] | null = (() => {
    if (!start || !cursor) return null;
    const dx = cursor[0] - start[0];
    const dy = cursor[1] - start[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return null;
    const ux = dx / len;
    const uy = dy / len;
    return [
      [start[0] - ux * AXIS_EXTEND, start[1] - uy * AXIS_EXTEND, ZL],
      [cursor[0] + ux * AXIS_EXTEND, cursor[1] + uy * AXIS_EXTEND, ZL],
    ];
  })();

  // Detailed reflected ghost: the real selection outline + text-anchor markers.
  const ghost: Seg[] =
    start && cursor && axisLine
      ? [
          ...ghostSegments(model, mirror.refs, start, cursor),
          ...selectionTextAnchors(model, mirror.refs).flatMap((p) =>
            crossSegments(reflectPoint(p, start, cursor), markHalf),
          ),
        ]
      : [];

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      {/* Previews live in the active context's frame (same as the selection). */}
      <ActiveContextGroup>
        {/* Reflected selection outline (detailed). */}
        {ghost.map((seg, i) => (
          <Line key={`g-${i}`} points={seg} color={COLORS.selected} lineWidth={2} />
        ))}

        {/* The mirror axis, extended + dashed. */}
        {axisLine && (
          <Line points={axisLine} color={COLORS.selected} lineWidth={1} dashed dashSize={150} gapSize={100} />
        )}

        {/* Axis point markers (diamonds at the two clicks / live cursor). */}
        {start && (
          <mesh position={[start[0], start[1], ZL]} rotation={[0, 0, Math.PI / 4]}>
            <planeGeometry args={[pointHalf, pointHalf]} />
            <meshBasicMaterial color={COLORS.selected} />
          </mesh>
        )}
        {stage === 'end' && cursor && (
          <mesh position={[cursor[0], cursor[1], ZL]} rotation={[0, 0, Math.PI / 4]}>
            <planeGeometry args={[pointHalf, pointHalf]} />
            <meshBasicMaterial color={COLORS.selected} />
          </mesh>
        )}

        {/* Snap indicator where the cursor locked onto geometry. */}
        {snapMark && (
          <mesh position={[snapMark[0], snapMark[1], ZL]} rotation={[0, 0, Math.PI / 4]}>
            <planeGeometry args={[markHalf, markHalf]} />
            <meshBasicMaterial color={COLORS.hovered} />
          </mesh>
        )}
      </ActiveContextGroup>
    </>
  );
};
