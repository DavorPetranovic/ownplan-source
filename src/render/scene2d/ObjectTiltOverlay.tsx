/**
 * Active tilt-gesture overlay for the Object Editor's Front/Left/Right elevation
 * (v59). A
 * 2-click flow modelled on `RotateOverlay`'s pattern:
 *   1. pivot — click sets the hinge point (snaps to the member's own corners
 *      and to datum lines via `snapElevationPoint`).
 *   2. angle — drag away from the pivot; the live silhouette previews the
 *      lean via `elevationTiltSpec` + `projectMemberElevation` (the exact
 *      same functions the commit and the resting elevation display use, so
 *      the drag ghost is never out of sync with what gets written).
 * Coordinates here are elevation `[h, z]` directly (the ortho camera's XY),
 * not the plan's active-context frame — the Object Editor has no group
 * nesting concept in its elevation views.
 */

import { useMemo, useState } from 'react';
import { Line, Html } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { useThree } from '@react-three/fiber';
import {
  buildElevationScene,
  snapElevationPoint,
  elevationTiltSpec,
  projectMemberElevation,
  type ElevationPlane,
  type SceneModel,
  type Id,
} from '@core/index';
import { useStore } from '@state/store';
import { tileSketchPlane } from '@state/slices/tiles';
import { useTileId } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { CapturePlane } from './capturePlane';
import { useOverlayScale } from './useOverlayScale';

const ZP = 1; // capture plane: in front of everything
const ZL = 0.35; // preview lines (matches RotateOverlay's ghost depth)
const SNAP_MARK_PX = 9;

type Pt = [number, number];

/** The member's projected wireframe under a candidate tilt — reuses the exact
 *  function the resting display + the final commit both go through, so this
 *  preview can never drift from what gets written. */
const previewSegments = (
  model: SceneModel,
  exId: Id,
  plane: ElevationPlane,
  pivot: Pt,
  angleRad: number,
): [Pt, Pt][] => {
  const spec = elevationTiltSpec(model, exId, plane, pivot, angleRad);
  if (!spec) return [];
  const ex = model.extrusions[exId];
  if (!ex) return [];
  const patched: SceneModel = { ...model, extrusions: { ...model.extrusions, [exId]: { ...ex, tilt: spec } } };
  return projectMemberElevation(patched, exId, plane);
};

export const ObjectTiltOverlay = () => {
  const objectTilt = useStore((s) => s.objectTilt);
  const model = useStore((s) => s.model);
  const snapTolerance = useStore((s) => s.snapTolerance);
  const addObjectTiltPoint = useStore((s) => s.addObjectTiltPoint);
  const setObjectTiltCursor = useStore((s) => s.setObjectTiltCursor);
  const zoom = useThree((st) => st.camera.zoom) || 1;
  const { px } = useOverlayScale();
  const [snapMark, setSnapMark] = useState<Pt | null>(null);
  // The gesture belongs to the elevation it started in: only a tile looking
  // along that plane draws it and takes its clicks.
  const tileId = useTileId();
  const onPlane = useStore((s) => !s.objectTilt || tileSketchPlane(s, tileId) === s.objectTilt.plane);

  const scene = useMemo(
    () => (objectTilt ? buildElevationScene(model, objectTilt.plane) : null),
    [objectTilt, model],
  );

  if (!objectTilt || !scene || !onPlane) return null;

  const { extrusionId, plane, stage, pivot, cursor, keyboard, angleDeg } = objectTilt;
  const snapWorld = snapTolerance / zoom;
  const markHalf = px(SNAP_MARK_PX);
  const pivotHalf = px(12);

  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    let p: Pt = [e.point.x, e.point.y];
    if (stage === 'pivot' && snapWorld > 0) {
      const snapped = snapElevationPoint(scene, extrusionId, p, snapWorld);
      if (snapped[0] !== p[0] || snapped[1] !== p[1]) {
        p = snapped;
        setSnapMark(snapped);
      } else {
        setSnapMark(null);
      }
    } else {
      setSnapMark(null);
    }
    setObjectTiltCursor(p);
    return p;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    if (!keyboard) drive(e);
  };
  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    addObjectTiltPoint(drive(e));
  };

  const at = (p: Pt): [number, number, number] => [p[0], p[1], ZL];
  const liveAngleDeg = keyboard
    ? angleDeg
    : stage === 'angle' && pivot && cursor
      ? (Math.atan2(cursor[0] - pivot[0], cursor[1] - pivot[1]) * 180) / Math.PI
      : 0;
  const liveAngleRad = (liveAngleDeg * Math.PI) / 180;

  const refLine = pivot ? [at(pivot), at([pivot[0], pivot[1] + (scene.bounds ? (scene.bounds.zMax - scene.bounds.zMin) * 0.3 + 200 : 500)])] : null;
  const liveLine = pivot && cursor && stage === 'angle' ? [at(pivot), at(cursor)] : null;
  const ghost: [Pt, Pt][] = pivot && stage === 'angle' ? previewSegments(model, extrusionId, plane, pivot, liveAngleRad) : [];

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      {/* Tilted preview silhouette. */}
      {ghost.map(([a, b], i) => (
        <Line key={`g-${i}`} points={[at(a), at(b)]} color={COLORS.selected} lineWidth={2} />
      ))}

      {/* "Straight up" reference line (dashed) + live drag line (solid) out of the pivot. */}
      {refLine && stage === 'angle' && (
        <Line points={refLine} color={COLORS.gridMajor} lineWidth={1} dashed dashSize={80} gapSize={60} />
      )}
      {liveLine && <Line points={liveLine} color={COLORS.selected} lineWidth={1} />}

      {/* Pivot marker. */}
      {pivot && (
        <mesh position={[pivot[0], pivot[1], ZL]} rotation={[0, 0, Math.PI / 4]}>
          <planeGeometry args={[pivotHalf, pivotHalf]} />
          <meshBasicMaterial color={COLORS.selected} />
        </mesh>
      )}

      {/* Snap indicator during pivot placement. */}
      {snapMark && stage === 'pivot' && (
        <mesh position={[snapMark[0], snapMark[1], ZL]} rotation={[0, 0, Math.PI / 4]}>
          <planeGeometry args={[markHalf, markHalf]} />
          <meshBasicMaterial color={COLORS.hovered} />
        </mesh>
      )}

      {/* Live angle readout at the pivot. */}
      {stage === 'angle' && pivot && (
        <Html wrapperClass="plan-html" position={[pivot[0], pivot[1], ZL]} center style={{ pointerEvents: 'none' }}>
          <div className="measure-label">{liveAngleDeg.toFixed(1)}°</div>
        </Html>
      )}
    </>
  );
};
