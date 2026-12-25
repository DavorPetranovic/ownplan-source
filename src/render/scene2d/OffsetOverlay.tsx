/**
 * Live preview of a running Offset (G34): the offset path (arcs drawn as arcs,
 * tessellated for display) at the typed distance on the chosen side. It is
 * the same `offsetForTarget` the commit uses, so what is drawn is what Apply
 * adds. Render-only; drawn in the active editing-context frame, the frame the
 * target's geometry lives in.
 */
import { Line } from '@react-three/drei';
import { offsetForTarget, tessellateEdgePoints } from '@core/index';
import { useStore } from '@state/store';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';

const ZL = 0.34;

export const OffsetOverlay = () => {
  const offset = useStore((s) => s.offset);
  const model = useStore((s) => s.model);
  if (!offset) return null;
  const path = offsetForTarget(model, offset.target, offset.distance, offset.flip);
  if (!path) return null;
  const n = path.points.length;
  const segs = path.closed ? n : n - 1;
  const pts: [number, number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const a = path.points[i];
    const b = path.points[(i + 1) % n];
    const run = tessellateEdgePoints({ start: a, end: b, sweep: path.sweeps[i] || undefined });
    for (let k = i === 0 ? 0 : 1; k < run.length; k++) pts.push([run[k][0], run[k][1], ZL]);
  }
  if (pts.length < 2) return null;
  return (
    <ActiveContextGroup>
      <Line points={pts} color={COLORS.selected} lineWidth={1.5} dashed dashSize={120} gapSize={80} />
    </ActiveContextGroup>
  );
};
