/**
 * Live preview for the post-copy array (SketchUp `*n` / `/n`). While the count is
 * being typed ({@link CopyArrayState.input}), this draws ghost outlines of the
 * **additional** copies the array will add — at each offset from
 * {@link arrayAdditionalOps} — over the already-placed single copy. Render-only: no
 * geometry is committed until Enter, so the whole array is one undo step.
 *
 * Ghosts are drawn in the active editing-context frame (like the move/rotate ghosts),
 * which is the frame the copy's `op` and `refs` live in.
 */
import { Line } from '@react-three/drei';
import {
  selectionSegments,
  arrayAdditionalOps,
  type SceneModel,
  type TransformOp,
} from '@core/index';
import { useStore } from '@state/store';
import { copyArrayCount } from '@state/slices/copyArray';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';

const ZL = 0.34;
type Pt = [number, number];
type Seg = [[number, number, number], [number, number, number]];

/** Map a point through a translate/rotate array op (mirror never arms an array). */
const applyOp = (op: TransformOp, p: Pt): Pt => {
  if (op.kind === 'translate') return [p[0] + op.dx, p[1] + op.dy];
  if (op.kind === 'rotate') {
    const a = (op.deg * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const dx = p[0] - op.pivot[0];
    const dy = p[1] - op.pivot[1];
    return [op.pivot[0] + c * dx - s * dy, op.pivot[1] + s * dx + c * dy];
  }
  return p;
};

const ghostFor = (model: SceneModel, refs: Parameters<typeof selectionSegments>[1], ops: TransformOp[]): Seg[] => {
  const base = selectionSegments(model, refs);
  const out: Seg[] = [];
  for (const op of ops) {
    for (const [a, b] of base) {
      const pa = applyOp(op, a);
      const pb = applyOp(op, b);
      out.push([
        [pa[0], pa[1], ZL],
        [pb[0], pb[1], ZL],
      ]);
    }
  }
  return out;
};

export const CopyArrayOverlay = () => {
  const copyArray = useStore((s) => s.copyArray);
  const model = useStore((s) => s.model);

  // While committed the array is real geometry — no ghost. Preview only while typing.
  if (!copyArray || !copyArray.input || copyArray.committed) return null;
  const n = copyArrayCount(copyArray.input.value);
  if (n < 2) return null;

  const ops = arrayAdditionalOps(copyArray.op, copyArray.input.mode, n);
  const ghost = ghostFor(model, copyArray.refs, ops);
  if (ghost.length === 0) return null;

  return (
    <ActiveContextGroup>
      {ghost.map((seg, i) => (
        <Line key={i} points={seg} color={COLORS.selected} lineWidth={1} dashed dashSize={120} gapSize={80} />
      ))}
    </ActiveContextGroup>
  );
};
