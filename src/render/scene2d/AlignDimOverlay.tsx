/**
 * Align-dimension reference picker: while `alignDim` is armed ("Align parallel
 * / perpendicular to…"), this overlay owns the plan cursor. The nearest edge —
 * **any** edge, including ones inside closed groups (baked to world through
 * their group's transform), which the generic hover-pick can't reach — lights
 * up under the cursor (the same direct-highlight feel as the DXF underlay
 * hover), and a click aligns the dimension's line to it. Escape cancels (App
 * clears `alignDim`); the dimension stays selected throughout.
 */
import { useMemo, useState } from 'react';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { visibleWorldEdges, type WorldEdge } from '@core/index';
import { useStore } from '@state/store';
import { COLORS } from '../edgeStyle';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';
import { useTextBoxFocus } from './useTextBoxFocus';

const ZP = 1; // pick plane (above everything pickable)
const ZL = 0.6; // highlight line (above normal edges)

type Pt = [number, number];

/** Distance from `p` to the segment a→b (clamped to the ends). */
const distToSegment = (p: Pt, a: Pt, b: Pt): number => {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const denom = abx * abx + aby * aby;
  let t = denom === 0 ? 0 : ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / denom;
  t = Math.max(0, Math.min(1, t));
  const qx = a[0] + abx * t;
  const qy = a[1] + aby * t;
  return Math.hypot(p[0] - qx, p[1] - qy);
};

export const AlignDimOverlay = () => {
  const alignDim = useStore((s) => s.alignDim);
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const setDimensionDirection = useStore((s) => s.setDimensionDirection);
  const cancelAlignDimension = useStore((s) => s.cancelAlignDimension);
  const { px } = useOverlayScale();
  // The edge currently under the cursor (highlighted; a click commits it).
  const [hot, setHot] = useState<WorldEdge | null>(null);
  // Every visible edge in world coordinates — grouped edges baked through their
  // group transform, hidden-layer groups dropped. The dimension lives in model
  // space (top level), so world coordinates are the dimension's own frame.
  // An unframed text box outline (v112) is a reference only while it is drawn (in hand).
  const textBoxFocus = useTextBoxFocus();
  const edges = useMemo(
    () => (alignDim ? visibleWorldEdges(model, hiddenLayerIds, textBoxFocus) : []),
    [alignDim, model, hiddenLayerIds, textBoxFocus],
  );
  if (!alignDim) return null;

  const tol = px(14);
  const nearest = (p: Pt): WorldEdge | null => {
    let best: WorldEdge | null = null;
    let bestD = tol;
    for (const e of edges) {
      const d = distToSegment(p, [e.start[0], e.start[1]], [e.end[0], e.end[1]]);
      if (d <= bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  };

  const commit = (e: WorldEdge) => {
    const angle = Math.atan2(e.end[1] - e.start[1], e.end[0] - e.start[0]);
    setDimensionDirection(
      alignDim.dimId,
      alignDim.mode === 'parallel' ? angle : angle + Math.PI / 2,
    );
    cancelAlignDimension();
    setHot(null);
  };

  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => setHot(nearest([e.point.x, e.point.y]))}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          const pick = nearest([e.point.x, e.point.y]);
          if (pick) commit(pick);
        }}
      />
      {hot && (
        <Line
          points={[
            [hot.start[0], hot.start[1], ZL],
            [hot.end[0], hot.end[1], ZL],
          ]}
          color={COLORS.preselect}
          lineWidth={4}
        />
      )}
    </>
  );
};
