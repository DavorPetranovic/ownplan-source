/**
 * Glue behind a link (incremental scale stage 12, behaviour fix 3, report
 * only; design section 3 and decision 1).
 *
 * Glue runs before the link solver in every commit (commitPipeline.ts), so a
 * link-driven move leaves its glue partner behind: a parameter that moves a
 * glued edge 200 mm opens the gap from 100 to 300 with no warning (order case
 * 2). This check measures every glue on the committed model and reports the
 * ones that no longer hold, beside the link warnings. It changes no geometry;
 * a second glue round where links win was decided against (decision 1).
 *
 * - **line glue**: how far b's midpoint sits from the line a prescribes for
 *   it (a's line offset by the gap on side A), the measure createGlue
 *   captured the gap with (detectOffset). A glue between two lines that are
 *   not parallel reads 0 until one side moves (stage 12 review: measuring both
 *   endpoints flagged every skewed glue the moment it was made). A move that
 *   only turns b about its midpoint is not reported;
 * - **point glue**: the distance of b from a plus the captured offset.
 *
 * A glue whose anchor no longer resolves is skipped (the delete paths prune
 * them). The tolerance is the link check's 0.5 mm.
 */
import type { GlueLink, Id, SceneModel } from '../types';
import { anchorIsPoint, anchorLine, anchorPos } from '../anchor';
import { signedOffset } from '../geometry/offset';

/** One glue the committed model does not satisfy. */
export interface GlueViolation {
  glueId: Id;
  /** How far off, in mm. */
  error: number;
}

const lineGap = (m: SceneModel, g: GlueLink & { type: 'line' }): number => {
  if (g.gapParameterId) {
    const p = m.parameters[g.gapParameterId];
    if (p) return p.value;
  }
  return g.gap;
};

/** How far one glue is off (mm), or null when an anchor does not resolve or the shapes disagree. */
export const glueError = (m: SceneModel, g: GlueLink): number | null => {
  if (g.type === 'point') {
    if (!anchorIsPoint(g.a) || !anchorIsPoint(g.b)) return null;
    const a = anchorPos(m, g.a);
    const b = anchorPos(m, g.b);
    if (!a || !b) return null;
    return Math.hypot(b[0] - (a[0] + g.offset[0]), b[1] - (a[1] + g.offset[1]));
  }
  if (anchorIsPoint(g.a) || anchorIsPoint(g.b)) return null;
  const a = anchorLine(m, g.a);
  const b = anchorLine(m, g.b);
  if (!a || !b) return null;
  if (a.start[0] === a.end[0] && a.start[1] === a.end[1]) return null;
  const want = (g.sideA === 'left' ? 1 : -1) * lineGap(m, g);
  const mid: [number, number] = [(b.start[0] + b.end[0]) / 2, (b.start[1] + b.end[1]) / 2];
  return Math.abs(signedOffset(a, mid) - want);
};

/** Every glue of `m` off by more than `tol` (mm), in table order. */
export const glueViolations = (m: SceneModel, tol = 0.5): GlueViolation[] => {
  const out: GlueViolation[] = [];
  for (const g of Object.values(m.glues ?? {})) {
    const error = glueError(m, g);
    if (error !== null && error > tol) out.push({ glueId: g.id, error });
  }
  return out;
};
