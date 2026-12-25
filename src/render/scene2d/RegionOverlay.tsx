/**
 * Active "draw material region" overlay for the 2D plan. Mirrors the contour
 * overlay: a capture plane collects clicked plan points (world coords, snapped to
 * origin / DXF / model geometry) for a **closed** polygon on the target terrain.
 * Committing writes a `TerrainRegion` carrying the chosen material, which splits
 * the surface into a sub-area (soil / grass / paving). The preview fills in the
 * material's colour so the zone reads while you draw it.
 *
 * Keyboard (Backspace drops the last point, Enter finishes, Escape cancels) lives
 * in the `RegionControls` HUD.
 */

import { useEffect, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { useStore } from '@state/store';
import { type DxfSnapKind } from '@state/dxf/dxfPick';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';
import { usePlanSnap, SnapMarker, OriginMarker } from './planSnap';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const ZP = 1; // capture plane: in front of edges
const ZL = 0.32; // preview lines (just above the contour preview)
const ZF = 0.25; // preview fill (below the lines)
const MARKER_PX = 9; // placed-vertex marker size (screen px)

type Pt = [number, number];

export const RegionOverlay = () => {
  const region = useStore((s) => s.region);
  const addRegionPoint = useStore((s) => s.addRegionPoint);
  const setRegionCursor = useStore((s) => s.setRegionCursor);
  const material = useStore((s) => (region ? s.model.materials[region.materialId] : undefined));
  const { zoom, origin, resolve } = usePlanSnap({ modelGeometry: true });
  const { px } = useOverlayScale();
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  // Translucent fill of the polygon-so-far (placed points + live cursor). Memoised
  // + disposed so a fresh ShapeGeometry isn't leaked on every cursor move.
  const ring: Pt[] = region ? (region.cursor ? [...region.points, region.cursor] : region.points) : [];
  const ringKey = ring.map((p) => `${p[0]},${p[1]}`).join(';');
  const fillGeom = useMemo(
    () => (ring.length >= 3 ? new THREE.ShapeGeometry(new THREE.Shape(ring.map(([x, y]) => new THREE.Vector2(x, y)))) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ringKey],
  );
  useEffect(() => () => fillGeom?.dispose(), [fillGeom]);

  if (!region) return null;

  const { points, cursor } = region;
  const first = points[0];
  const last = points.length >= 1 ? points[points.length - 1] : null;
  const fillColor = material?.color ?? COLORS.region;

  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const { active, kind } = resolve([e.point.x, e.point.y]);
    snapKindRef.current = kind;
    setRegionCursor(active);
    return active;
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    drive(e);
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    addRegionPoint(drive(e));
  };

  const placedLine: [number, number, number][] = points.map((p) => [p[0], p[1], ZL]);
  const rubber: [number, number, number][] =
    last && cursor ? [[last[0], last[1], ZL], [cursor[0], cursor[1], ZL]] : [];
  // A region is always closed: hint the closing edge back to the first vertex.
  const closeHint: [number, number, number][] =
    points.length >= 2 && cursor && first ? [[cursor[0], cursor[1], ZL], [first[0], first[1], ZL]] : [];

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      <ActiveContextGroup>
        <OriginMarker origin={origin} cursor={cursor} zoom={zoom} />
        {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}

        {fillGeom && (
          <mesh geometry={fillGeom} position={[0, 0, ZF]}>
            <meshBasicMaterial color={fillColor} transparent opacity={0.3} depthWrite={false} />
          </mesh>
        )}
        {placedLine.length >= 2 && <Line points={placedLine} color={COLORS.region} lineWidth={2} />}
        {rubber.length === 2 && (
          <Line points={rubber} color={COLORS.region} lineWidth={2} dashed dashSize={150} gapSize={100} />
        )}
        {closeHint.length === 2 && (
          <Line points={closeHint} color={COLORS.region} lineWidth={1} dashed dashSize={120} gapSize={90} />
        )}

        {points.map((p, i) => {
          const s = px(MARKER_PX);
          return (
            <mesh key={i} position={[p[0], p[1], ZL]}>
              <planeGeometry args={[s, s]} />
              <meshBasicMaterial color={COLORS.region} />
            </mesh>
          );
        })}
      </ActiveContextGroup>
    </>
  );
};
