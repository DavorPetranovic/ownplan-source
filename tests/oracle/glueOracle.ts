/**
 * Oracle for stage 12's glue report (behaviour fix 3): an independent
 * measure of how far each glue is off on a committed model, from the frozen
 * anchor readers (tests/oracle/frozenCommit/anchor.ts) and plain arithmetic.
 * The live check is src/core/solver/glueViolations.ts.
 *
 * Line glue: the move glue itself would make. With a as master, resolveGlue
 * puts b on a's line offset by the gap on side A, projecting b's endpoints
 * (offsetEdge, the frozen copy in frozenSolver/offset.ts). The error is how
 * far that move would carry b's midpoint, the point createGlue measured the
 * gap at; a glue that was just made, or that nothing moved since, reads 0
 * however skewed its lines are (stage 12 review). Point glue: the distance of
 * b from a plus the captured offset. Tolerance 0.5 mm, as for links.
 */
import type { GlueLink, Id, SceneModel } from '../../src/core/types';
import { anchorIsPoint, anchorLine, anchorPos } from './frozenCommit/anchor';
import { offsetEdge } from './frozenSolver/offset';

export interface OracleGlueViolation {
  glueId: Id;
  error: number;
}

const midOf = (s: { start: readonly number[]; end: readonly number[] }): [number, number] => [(s.start[0] + s.end[0]) / 2, (s.start[1] + s.end[1]) / 2];

const errorOf = (m: SceneModel, g: GlueLink): number | null => {
  if (g.type === 'point') {
    if (!anchorIsPoint(g.a) || !anchorIsPoint(g.b)) return null;
    const a = anchorPos(m, g.a);
    const b = anchorPos(m, g.b);
    if (!a || !b) return null;
    const tx = a[0] + g.offset[0];
    const ty = a[1] + g.offset[1];
    return Math.sqrt((b[0] - tx) ** 2 + (b[1] - ty) ** 2);
  }
  if (anchorIsPoint(g.a) || anchorIsPoint(g.b)) return null;
  const a = anchorLine(m, g.a);
  const b = anchorLine(m, g.b);
  if (!a || !b) return null;
  if (a.start[0] === a.end[0] && a.start[1] === a.end[1]) return null;
  const gap = g.gapParameterId && m.parameters[g.gapParameterId] ? m.parameters[g.gapParameterId].value : g.gap;
  const moved = offsetEdge({ start: [...a.start] as [number, number], end: [...a.end] as [number, number] }, { start: [...b.start] as [number, number], end: [...b.end] as [number, number] }, gap, g.sideA);
  const from = midOf(b);
  const to = midOf(moved);
  return Math.sqrt((to[0] - from[0]) ** 2 + (to[1] - from[1]) ** 2);
};

/** Every glue of `m` off by more than 0.5 mm, in table order. */
export const oracleGlueViolations = (m: SceneModel): OracleGlueViolation[] => {
  const out: OracleGlueViolation[] = [];
  for (const g of Object.values(m.glues ?? {})) {
    const e = errorOf(m, g);
    if (e !== null && e > 0.5) out.push({ glueId: g.id, error: e });
  }
  return out;
};
