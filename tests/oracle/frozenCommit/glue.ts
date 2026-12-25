/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim copy of src/core/solver/glue.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 */
/**
 * Glue propagation — bidirectional, edit-time-master coupling between two
 * anchors (see {@link GlueLink} and core/anchor.ts).
 *
 * Unlike the one-directional offset `Link` forest (solver/resolve.ts), a glue
 * has no fixed reference/dependent. Direction is decided *per edit* from what
 * the user actually moved: {@link resolveGlue} diffs the pre-edit model against
 * the post-edit one, and for each glue whose two anchors disagree on whether
 * they moved, the moved side becomes the master and the other follows. The
 * just-moved follower then joins the frontier, so chains propagate. A glue whose
 * two sides both moved (or neither) is left alone — finite, and it never fights a
 * deliberate multi-element move.
 *
 * Two glue shapes:
 *  - **line** — keep the follower parallel to the master at the captured `gap`
 *    on the captured side (stable under translation *and* rotation, even past
 *    the follower). "Slab edge sticks to the wall."
 *  - **point** — keep the follower at the captured `offset` from the master
 *    (`[0,0]` = coincident). "Two corners move together."
 *
 * Pure: mutates only the `next` model passed in (a fresh clone from `commit`).
 */

import { type SceneModel, type Id, type Anchor, type GlueLink, type OffsetSide } from '../../../src/core/types';
import {
  anchorKey,
  anchorLine,
  anchorPos,
  anchorIsPoint,
  anchorChanged,
  writeAnchorLine,
  writeAnchorPoint,
} from './anchor';
import { offsetEdge, detectOffset, type Segment } from '../frozenSolver/offset';
import { healCornersForEdge } from '../frozenSolver/cornerHealing';
import { makeId } from '../../../src/core/model';

/** The effective gap for a line glue: its parameter's value, else fixed `gap`. */
const lineGap = (m: SceneModel, g: GlueLink & { type: 'line' }): number => {
  if (g.gapParameterId) {
    const p = m.parameters[g.gapParameterId];
    if (p) return p.value;
  }
  return g.gap;
};

/** Place `follower` parallel to `master` at `gap` on `side` (length preserved). */
const followerSegment = (
  m: SceneModel,
  master: Anchor,
  follower: Anchor,
  gap: number,
  side: OffsetSide,
): Segment | null => {
  const mSeg = anchorLine(m, master);
  const fSeg = anchorLine(m, follower);
  if (!mSeg || !fSeg) return null;
  return offsetEdge(mSeg, fSeg, gap, side);
};

/**
 * Resolve every glue after an edit. `prev` is the model before the user's
 * transform, `next` is after it (and is mutated in place). Returns `next`.
 */
export const resolveGlue = (prev: SceneModel, next: SceneModel): SceneModel => {
  const glues = Object.values(next.glues);
  if (glues.length === 0) return next;

  // Edit-time master: the anchors the user's edit actually moved.
  const moved = new Set<string>();
  for (const g of glues) {
    if (anchorChanged(prev, next, g.a)) moved.add(anchorKey(g.a));
    if (anchorChanged(prev, next, g.b)) moved.add(anchorKey(g.b));
  }
  if (moved.size === 0) return next;

  const touchedEdges = new Set<Id>();

  // Propagate over the moved frontier: a glue with exactly one moved side moves
  // the other onto it; the new follower joins the frontier so chains settle.
  const guard = glues.length + 1;
  for (let pass = 0; pass < guard; pass++) {
    let grew = false;
    for (const g of glues) {
      const aMoved = moved.has(anchorKey(g.a));
      const bMoved = moved.has(anchorKey(g.b));
      if (aMoved === bMoved) continue; // both or neither — not actionable

      const master = aMoved ? g.a : g.b;
      const follower = aMoved ? g.b : g.a;

      if (g.type === 'point') {
        const mPt = anchorPos(next, master);
        if (!mPt) continue;
        // offset is (b - a); a-master → b = a + offset, b-master → a = b - offset.
        const sign = aMoved ? 1 : -1;
        writeAnchorPoint(next, follower, [mPt[0] + sign * g.offset[0], mPt[1] + sign * g.offset[1]]);
      } else {
        const side = aMoved ? g.sideA : g.sideB;
        const seg = followerSegment(next, master, follower, lineGap(next, g), side);
        if (!seg) continue;
        writeAnchorLine(next, follower, seg);
        if (follower.kind === 'edge') touchedEdges.add(follower.edgeId);
      }

      moved.add(anchorKey(follower));
      grew = true;
    }
    if (!grew) break;
  }

  // Keep closed profiles closed: heal corners around any glue-moved edge.
  for (const edgeId of touchedEdges) healCornersForEdge(next, next.edges, edgeId);
  return next;
};

/**
 * Create a glue between two anchors of the **same** shape — line↔line (parallel
 * at the captured gap/side) or point↔point (the captured offset). Mutates `m`;
 * returns the new glue id, or null for a mismatched (line↔point) pair.
 */
export const createGlue = (m: SceneModel, a: Anchor, b: Anchor, glueId?: Id): Id | null => {
  const id = glueId ?? makeId('glue');

  if (anchorIsPoint(a) && anchorIsPoint(b)) {
    const aPt = anchorPos(m, a);
    const bPt = anchorPos(m, b);
    const offset: [number, number] = aPt && bPt ? [bPt[0] - aPt[0], bPt[1] - aPt[1]] : [0, 0];
    m.glues[id] = { id, type: 'point', a, b, offset };
    return id;
  }

  if (!anchorIsPoint(a) && !anchorIsPoint(b)) {
    const aSeg = anchorLine(m, a);
    const bSeg = anchorLine(m, b);
    const ab = aSeg && bSeg ? detectOffset(aSeg, bSeg) : { distance: 0, side: 'left' as OffsetSide };
    const sideB: OffsetSide = aSeg && bSeg ? detectOffset(bSeg, aSeg).side : 'left';
    m.glues[id] = { id, type: 'line', a, b, gap: ab.distance, sideA: ab.side, sideB };
    return id;
  }

  return null; // line ↔ point mismatch
};

/** Whether an anchor references the given edge (as an edge line or a vertex). */
const anchorUsesEdge = (a: Anchor, edgeId: Id): boolean =>
  (a.kind === 'edge' && a.edgeId === edgeId) || (a.kind === 'vertex' && a.edgeId === edgeId);

/** Whether an anchor references the given wall (as a segment or a vertex). */
const anchorUsesWall = (a: Anchor, wallId: Id): boolean =>
  (a.kind === 'wall' && a.wallId === wallId) || (a.kind === 'wallVertex' && a.wallId === wallId);

/** Glues that reference the given edge (for cleanup on delete). */
export const gluesReferencingEdge = (m: SceneModel, edgeId: Id): GlueLink[] =>
  Object.values(m.glues).filter((g) => anchorUsesEdge(g.a, edgeId) || anchorUsesEdge(g.b, edgeId));

/** Glues that reference the given wall (for cleanup on delete). */
export const gluesReferencingWall = (m: SceneModel, wallId: Id): GlueLink[] =>
  Object.values(m.glues).filter((g) => anchorUsesWall(g.a, wallId) || anchorUsesWall(g.b, wallId));
