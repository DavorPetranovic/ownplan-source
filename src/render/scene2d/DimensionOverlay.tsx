/**
 * Active dimension-placement overlay (P5-T2): a two-click command (clone of the
 * measure stack). The first click binds the first associative anchor (nearest
 * edge endpoint), the second creates the aligned dimension and re-arms. A rubber
 * band previews from the first anchor to the cursor, with a live length readout
 * tracking the cursor. The cursor snaps to the model's own vertices / edges, the
 * project origin and any DXF underlay — the same snapping the measure tool uses —
 * with the shared snap glyphs. Escape cancels via the HUD.
 */
import { useRef } from 'react';
import { Line, Html } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { anchorPoint, formatLength } from '@core/index';
import { useStore } from '@state/store';
import { type DxfSnapKind } from '@state/dxf/dxfPick';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';
import { usePlanSnap, SnapMarker, OriginMarker } from './planSnap';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const ZP = 1;
const ZL = 0.32;
const ANCHOR_PX = 10; // first-anchor marker size (screen px)

type Pt = [number, number];

export const DimensionOverlay = () => {
  const annoDim = useStore((s) => s.annoDim);
  const model = useStore((s) => s.model);
  const dimensionCursor = useStore((s) => s.dimensionCursor);
  const placeDimensionPoint = useStore((s) => s.placeDimensionPoint);
  // A dimension measures real geometry, so snap to the model's own vertices +
  // edges too (not just the origin / DXF underlay) — like the measure tool.
  const { zoom, origin, resolve } = usePlanSnap({ modelGeometry: true });
  const { px } = useOverlayScale();
  // Kind of snap under the cursor on the last move (drives the snap glyph); a ref
  // so it never triggers a render of its own (read on the cursor re-render).
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  if (!annoDim) return null;
  const a = annoDim.aRef ? anchorPoint(model, annoDim.aRef) : null;
  const cursor = annoDim.cursor;

  // Resolve the raw world cursor to the nearest snap target and push it to the
  // command; returns the snapped point in the active frame (what gets placed).
  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const { active, kind } = resolve([e.point.x, e.point.y]);
    snapKindRef.current = kind;
    dimensionCursor(active);
    return active;
  };

  const rubber: [number, number, number][] =
    a && cursor ? [[a[0], a[1], ZL], [cursor[0], cursor[1], ZL]] : [];
  const dist = a && cursor ? Math.hypot(cursor[0] - a[0], cursor[1] - a[1]) : 0;
  const labelOffset = 16 / zoom; // nudge the length label off the cursor (screen-stable)

  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => drive(e)}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          placeDimensionPoint(drive(e));
        }}
      />
      <ActiveContextGroup>
        {/* Origin (0,0) snap target + snap glyph (square/triangle/✕ per kind). */}
        <OriginMarker origin={origin} cursor={cursor} zoom={zoom} />
        {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}

        {a && (
          <mesh position={[a[0], a[1], ZL]}>
            <planeGeometry args={[px(ANCHOR_PX), px(ANCHOR_PX)]} />
            <meshBasicMaterial color={COLORS.selected} />
          </mesh>
        )}
        {rubber.length === 2 && (
          <Line points={rubber} color={COLORS.selected} lineWidth={1.5} dashed dashSize={150} gapSize={100} />
        )}

        {/* Live length readout, tracking just off the cursor (like the tape measure). */}
        {a && cursor && dist > 0 && (
          <Html wrapperClass="plan-html" position={[cursor[0] + labelOffset, cursor[1] + labelOffset, ZL]} center style={{ pointerEvents: 'none' }}>
            <div className="measure-label">{formatLength(dist)}</div>
          </Html>
        )}
      </ActiveContextGroup>
    </>
  );
};
