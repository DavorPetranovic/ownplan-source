/**
 * Active reference-crop overlay for the 2D plan. While a crop command runs this
 * captures pointer input to draw a mask polygon over a DXF underlay — the outer
 * ring first, then holes — and previews it. Points are collected in world space
 * (so they snap to the placed drawing via the shared plan snapping) and the
 * store converts each finished ring into the reference's local frame.
 *
 * The already-applied clip (outer + holes) is drawn as a faint dashed outline so
 * the current crop stays visible while more holes are added. Keyboard (Enter to
 * finish the ring, Backspace to drop a point, Esc to end) lives in `CropControls`.
 */

import { useRef } from 'react';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { refWorldFromLocal, DEFAULT_PLACEMENT } from '@core/index';
import { useStore } from '@state/store';
import { type DxfSnapKind } from '@state/dxf/dxfPick';
import { COLORS } from '../edgeStyle';
import { usePlanSnap, SnapMarker, OriginMarker } from './planSnap';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const ZP = 1; // capture plane: in front of edges
const ZL = 0.35; // crop preview (above the underlay + its clipped line work)
const ZC = 0.3; // applied-clip outline
const MARKER_PX = 9; // vertex marker size (screen px; first node ×1.8)
const CLOSE_PX = 14; // snap-to-close radius in screen pixels

type Pt = [number, number];

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export const CropOverlay = () => {
  const crop = useStore((s) => s.crop);
  const reference = useStore((s) => (s.crop ? s.model.references[s.crop.referenceId] : undefined));
  const addCropPoint = useStore((s) => s.addCropPoint);
  const setCropCursor = useStore((s) => s.setCropCursor);
  const finishCropRing = useStore((s) => s.finishCropRing);
  const { zoom, origin, resolve } = usePlanSnap();
  const { px } = useOverlayScale();
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  if (!crop || !reference) return null;

  const { points, cursor } = crop;
  const first = points[0];
  const last = points.length >= 1 ? points[points.length - 1] : null;
  const closeDist = CLOSE_PX / zoom;
  const placement = reference.placement ?? DEFAULT_PLACEMENT;
  const clip = reference.clip;

  // Resolve the world cursor to the nearest snap target (origin / DXF) and push
  // it to the command; returns the snapped world point.
  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const { active, kind } = resolve([e.point.x, e.point.y]);
    snapKindRef.current = kind;
    setCropCursor(active);
    return active;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    drive(e);
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const p = drive(e);
    // Clicking back on the first vertex (≥ 3 placed) closes + commits the ring.
    if (points.length >= 3 && first && dist(p, first) <= closeDist) {
      finishCropRing();
      return;
    }
    addCropPoint(p);
  };

  /** A stored (local) ring → a closed world-space loop at the given z. */
  const worldLoop = (ring: Pt[], z: number): [number, number, number][] =>
    [...ring, ring[0]].map((pt) => {
      const w = refWorldFromLocal(placement, pt);
      return [w[0], w[1], z];
    });

  // In-progress ring previews (world): solid placed polyline, dashed rubber band
  // to the cursor, dashed close hint back to the first point.
  const placedLine: [number, number, number][] = points.map((p) => [p[0], p[1], ZL]);
  const rubber: [number, number, number][] =
    last && cursor ? [[last[0], last[1], ZL], [cursor[0], cursor[1], ZL]] : [];
  const closeHint: [number, number, number][] =
    points.length >= 2 && cursor && first ? [[cursor[0], cursor[1], ZL], [first[0], first[1], ZL]] : [];

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      {/* Already-applied crop: outer (blue) + holes (orange), faint + dashed. */}
      {clip && clip.outer.length >= 3 && (
        <Line points={worldLoop(clip.outer, ZC)} color={COLORS.reference} lineWidth={1.5} dashed dashSize={140} gapSize={90} transparent opacity={0.7} />
      )}
      {clip?.holes.map((h, i) =>
        h.length >= 3 ? (
          <Line key={i} points={worldLoop(h, ZC)} color={COLORS.dependent} lineWidth={1.5} dashed dashSize={140} gapSize={90} transparent opacity={0.7} />
        ) : null,
      )}

      {/* Snap indicators (origin diamond + DXF snap glyph), in world. */}
      <OriginMarker origin={origin} cursor={cursor} zoom={zoom} />
      {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}

      {/* In-progress ring. */}
      {placedLine.length >= 2 && <Line points={placedLine} color={COLORS.selected} lineWidth={2} />}
      {rubber.length === 2 && (
        <Line points={rubber} color={COLORS.selected} lineWidth={2} dashed dashSize={150} gapSize={100} />
      )}
      {closeHint.length === 2 && (
        <Line points={closeHint} color={COLORS.selected} lineWidth={1} dashed dashSize={120} gapSize={90} />
      )}

      {/* Placed vertex markers (first vertex enlarged). */}
      {points.map((p, i) => {
        const s = px(MARKER_PX) * (i === 0 ? 1.8 : 1);
        return (
          <mesh key={i} position={[p[0], p[1], ZL]}>
            <planeGeometry args={[s, s]} />
            <meshBasicMaterial color={COLORS.selected} />
          </mesh>
        );
      })}
    </>
  );
};
