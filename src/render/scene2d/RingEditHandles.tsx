/**
 * Ring-edit handles for the 2D plan: closed rings edited like a polyline, used
 * by a selected plan region's outline (PlanRegions2D). Renders the rings with square vertex
 * handles and smaller diamond mid-edge handles:
 *   - press a vertex handle and drag: move that vertex (with plan snapping);
 *   - press a mid-edge diamond and drag: insert a vertex there and pull it out;
 *   - double-click a vertex: delete it.
 * All pointer work happens on the shared CapturePlane with manual screen-radius
 * hit-testing against the handle positions; handle meshes are visuals only.
 * A press that misses every handle is left alone (no stopPropagation), so the
 * elements behind still get it. A press that took a handle also swallows the
 * click that follows, so it never reaches (and re-picks) what lies beneath.
 * The release is heard on the window: a pointer-up over a palette, or one the
 * browser never sends, must not leave the drag and its axis-lock anchor behind.
 */

import { useEffect, useRef } from 'react';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { useStore } from '@state/store';
import { COLORS } from '../edgeStyle';
import { usePlanSnap, OriginMarker } from './planSnap';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const ZP = 1; // capture plane: in front of everything
const ZL = 0.35; // ring outlines
const ZH = 0.4; // handles, above the outlines
const VERTEX_PX = 9; // vertex handle size (screen px)
const MID_PX = 7; // mid-edge handle size (screen px)
const HIT_PX = 12; // grab radius around a handle (screen px)

export type Pt = [number, number];

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** A handle hit: which ring, and either a vertex index or an edge index. */
export type RingHit = { ring: number; kind: 'vertex' | 'mid'; index: number };

/** The nearest handle within `r` world units of `p`: vertices beat mid-edges. */
export const ringHandleAt = (rings: Pt[][], p: Pt, r: number): RingHit | null => {
  let best: { hit: RingHit; d: number } | null = null;
  rings.forEach((ring, ri) => {
    ring.forEach((v, i) => {
      const d = dist(p, v);
      if (d <= r && (!best || d < best.d)) best = { hit: { ring: ri, kind: 'vertex', index: i }, d };
    });
  });
  if (best) return (best as { hit: RingHit }).hit;
  rings.forEach((ring, ri) => {
    ring.forEach((v, i) => {
      const w = ring[(i + 1) % ring.length];
      const mid: Pt = [(v[0] + w[0]) / 2, (v[1] + w[1]) / 2];
      const d = dist(p, mid);
      if (d <= r && (!best || d < best.d)) best = { hit: { ring: ri, kind: 'mid', index: i }, d };
    });
  });
  return best ? (best as { hit: RingHit }).hit : null;
};

export interface RingEditHandlesProps {
  /** The rings to edit, in world coordinates. */
  rings: Pt[][];
  /** The vertex being dragged, or null. */
  drag: { ring: number; index: number } | null;
  /** Live read of "a drag is in progress" (event handlers outlive a render). */
  isDragging: () => boolean;
  /** Outline / mid-handle colour of ring `ri`. */
  ringColor: (ri: number) => string;
  onGrabVertex: (ring: number, index: number) => void;
  /** Insert a vertex after edge `edgeIndex` at `p` and start dragging it. */
  onInsertVertex: (ring: number, edgeIndex: number, p: Pt) => void;
  /** Drive the dragged vertex to `p` (snapped, active frame). */
  onDragTo: (p: Pt) => void;
  onRelease: () => void;
  onDeleteVertex: (ring: number, index: number) => void;
  /** A click on a vertex handle without a drag (client coords), e.g. to open its palette. */
  onClickVertex?: (ring: number, index: number, clientX: number, clientY: number) => void;
}

export const RingEditHandles = ({
  rings,
  drag,
  isDragging,
  ringColor,
  onGrabVertex,
  onInsertVertex,
  onDragTo,
  onRelease,
  onDeleteVertex,
  onClickVertex,
}: RingEditHandlesProps) => {
  const { zoom, resolve, origin } = usePlanSnap();
  const { px } = useOverlayScale();
  const tookPress = useRef(false);
  const setAxisLockAnchor = useStore((s) => s.setAxisLockAnchor);
  // The vertex handle a press landed on, and where, to tell a click from a drag.
  const pressed = useRef<{ ring: number; index: number; x: number; y: number } | null>(null);

  const hitAt = (p: Pt): RingHit | null => ringHandleAt(rings, p, HIT_PX / zoom);

  // Ends the running press: drops its window listeners and the axis-lock anchor.
  const endPress = useRef<(() => void) | null>(null);
  useEffect(() => () => endPress.current?.(), []);
  const release = () => {
    if (!endPress.current) return;
    endPress.current();
    if (isDragging()) onRelease();
  };

  const onPointerDown = (e: ThreeEvent<PointerEvent>) => {
    tookPress.current = false;
    if (e.button !== 0) return; // leave middle/right drags to camera navigation
    const p: Pt = [e.point.x, e.point.y];
    const hit = hitAt(p);
    if (!hit) return;
    e.stopPropagation();
    tookPress.current = true;
    // The grabbed corner is the anchor of the arrow-key axis lock while it is dragged.
    const at = hit.kind === 'vertex' ? rings[hit.ring]?.[hit.index] : p;
    endPress.current?.();
    if (at) setAxisLockAnchor([at[0], at[1]]);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    endPress.current = () => {
      endPress.current = null;
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      setAxisLockAnchor(null);
    };
    pressed.current =
      hit.kind === 'vertex' ? { ring: hit.ring, index: hit.index, x: e.nativeEvent.clientX, y: e.nativeEvent.clientY } : null;
    if (hit.kind === 'vertex') onGrabVertex(hit.ring, hit.index);
    else onInsertVertex(hit.ring, hit.index, p);
  };

  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    if (!isDragging()) return;
    // No button down: the release was lost (let go outside the window).
    if (e.nativeEvent.buttons === 0) {
      release();
      return;
    }
    // Snap the dragged corner like every other plan tool (origin / DXF / model).
    onDragTo(resolve([e.point.x, e.point.y]).active);
  };

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (!tookPress.current) return;
    tookPress.current = false;
    e.stopPropagation();
    const p = pressed.current;
    pressed.current = null;
    if (p && onClickVertex && Math.hypot(e.nativeEvent.clientX - p.x, e.nativeEvent.clientY - p.y) <= 3)
      onClickVertex(p.ring, p.index, e.nativeEvent.clientX, e.nativeEvent.clientY);
  };

  const onDoubleClick = (e: ThreeEvent<MouseEvent>) => {
    const hit = hitAt([e.point.x, e.point.y]);
    if (hit?.kind === 'vertex') {
      e.stopPropagation();
      onDeleteVertex(hit.ring, hit.index);
    }
  };

  const dragWorld: Pt | null = drag ? rings[drag.ring]?.[drag.index] ?? null : null;

  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      />

      {rings.map((ring, ri) => {
        if (ring.length < 2) return null;
        const color = ringColor(ri);
        const loop = [...ring, ring[0]].map(([x, y]) => [x, y, ZL] as [number, number, number]);
        const vs = px(VERTEX_PX);
        const ms = px(MID_PX);
        return (
          <group key={ri}>
            <Line points={loop} color={color} lineWidth={2} />
            {ring.map((v, i) => (
              <mesh key={`v${i}`} position={[v[0], v[1], ZH]}>
                <planeGeometry args={[vs, vs]} />
                <meshBasicMaterial
                  color={drag && drag.ring === ri && drag.index === i ? COLORS.preselect : COLORS.selected}
                />
              </mesh>
            ))}
            {ring.map((v, i) => {
              const w = ring[(i + 1) % ring.length];
              return (
                <mesh key={`m${i}`} position={[(v[0] + w[0]) / 2, (v[1] + w[1]) / 2, ZH]} rotation={[0, 0, Math.PI / 4]}>
                  <planeGeometry args={[ms, ms]} />
                  <meshBasicMaterial color={color} transparent opacity={0.85} />
                </mesh>
              );
            })}
          </group>
        );
      })}

      {/* Snap indicators while a corner is being dragged. */}
      {dragWorld && <OriginMarker origin={origin} cursor={dragWorld} zoom={zoom} />}
    </>
  );
};
