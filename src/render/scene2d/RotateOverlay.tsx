/**
 * Active rotate-selection overlay for the 2D plan. A 3-click tool (modelled on the
 * rotate-reference overlay) to rotate the whole selection about an arbitrary pivot:
 *   1. base — the pivot the selection turns about,
 *   2. start — defines the reference (start) line out of the pivot,
 *   3. end — the selection rotates by the angle swept from the start line to here.
 *
 * Points are read in the **active editing-context frame** (`worldToActive`), the
 * same frame the selection geometry lives in, and snap onto nearby model vertices /
 * edges; holding Shift (when not snapped) locks the live line to an axis through the
 * pivot. The overlay previews the rotated selection bounding box + pivot, the two
 * lines, and the live angle. Escape / Apply live in the palette `RotateControls`.
 */

import { useState } from 'react';
import { Line, Html } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import {
  rotationDegrees,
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

type Pt = [number, number];

/** Rotate a point about `pivot` by `deg` (CCW). */
const rotatePt = (p: Pt, pivot: Pt, deg: number): Pt => {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const dx = p[0] - pivot[0];
  const dy = p[1] - pivot[1];
  return [pivot[0] + c * dx - s * dy, pivot[1] + s * dx + c * dy];
};

type Seg = [[number, number, number], [number, number, number]];

/**
 * The selection's detailed outline (edges, solid profiles, wall outlines, terrain
 * boundary + contours, group members), rotated about `pivot` by `deg`.
 */
const ghostSegments = (model: SceneModel, refs: SelectionRefs, pivot: Pt, deg: number): Seg[] =>
  selectionSegments(model, refs).map(([a, b]) => {
    const ra = rotatePt(a, pivot, deg);
    const rb = rotatePt(b, pivot, deg);
    return [
      [ra[0], ra[1], ZL],
      [rb[0], rb[1], ZL],
    ];
  });

/** A small "+" marker (two crossed segments) at a rotated text anchor. */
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

export const RotateOverlay = () => {
  const rotate = useStore((s) => s.rotate);
  const model = useStore((s) => s.model);
  const snapTolerance = useStore((s) => s.snapTolerance);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const worldToActive = useStore((s) => s.worldToActive);
  const addRotatePoint = useStore((s) => s.addRotatePoint);
  const setRotateCursor = useStore((s) => s.setRotateCursor);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  const { px } = useOverlayScale();
  const snapVisibility = useSnapVisibility();
  // Trace references, DXF underlays and a sheet template's page, as Move snaps to them.
  const gatherRefs = useReferenceSnapCandidates();
  const [snapMark, setSnapMark] = useState<Pt | null>(null);

  if (!rotate) return null;

  const { base, start, cursor, stage, keyboard, angle: typedAngle } = rotate;
  const snapWorld = snapTolerance / zoom;
  const markHalf = px(SNAP_MARK_PX);
  const pivotHalf = px(12);
  const hiddenEdges = hiddenLayerEdgeIds(model, hiddenLayerIds);
  const snapIds = contextEdgeIds(model, activeGroupId).filter((id) => !hiddenEdges.has(id));

  // World event → active frame, snapped onto any element (so the pivot / start can
  // land on real geometry — including the selection itself); Shift axis-locks the
  // line to the pivot when nothing snapped (snap wins over the lock). Inside a group
  // context, snap to that frame's edges instead of the world candidate set.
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
      if (e.nativeEvent.shiftKey && base) {
        const dx = Math.abs(p[0] - base[0]);
        const dy = Math.abs(p[1] - base[1]);
        p = dx >= dy ? [p[0], base[1]] : [base[0], p[1]];
      }
    }
    setRotateCursor(p);
    return p;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    if (!keyboard) drive(e);
  };
  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    addRotatePoint(drive(e));
  };

  const at = (p: Pt): [number, number, number] => [p[0], p[1], ZL];
  const liveAngle = keyboard
    ? typedAngle
    : stage === 'rotate' && base && start && cursor
      ? rotationDegrees(base, start, cursor)
      : null;
  const startLine = base && start ? [at(base), at(start)] : null;
  const liveLine = base && cursor ? [at(base), at(cursor)] : null;
  // Detailed rotated ghost: the real selection outline + text-anchor markers.
  const ghost: Seg[] =
    base && liveAngle !== null
      ? [
          ...ghostSegments(model, rotate.refs, base, liveAngle),
          ...selectionTextAnchors(model, rotate.refs).flatMap((p) =>
            crossSegments(rotatePt(p, base, liveAngle), markHalf),
          ),
        ]
      : [];

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      {/* Previews live in the active context's frame (same as the selection). */}
      <ActiveContextGroup>
        {/* Rotated selection outline (detailed). */}
        {ghost.map((seg, i) => (
          <Line key={`g-${i}`} points={seg} color={COLORS.selected} lineWidth={2} />
        ))}

        {/* Start (reference) line, solid; live line to the cursor, dashed. */}
        {startLine && <Line points={startLine} color={COLORS.gridMajor} lineWidth={1} />}
        {liveLine && (
          <Line points={liveLine} color={COLORS.selected} lineWidth={1} dashed dashSize={150} gapSize={100} />
        )}

        {/* Pivot marker (diamond at the base point). */}
        {base && (
          <mesh position={[base[0], base[1], ZL]} rotation={[0, 0, Math.PI / 4]}>
            <planeGeometry args={[pivotHalf, pivotHalf]} />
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

        {/* Live angle readout at the pivot. */}
        {liveAngle !== null && base && (
          <Html wrapperClass="plan-html" position={[base[0], base[1], ZL]} center style={{ pointerEvents: 'none' }}>
            <div className="measure-label">{liveAngle.toFixed(1)}°</div>
          </Html>
        )}
      </ActiveContextGroup>
    </>
  );
};
