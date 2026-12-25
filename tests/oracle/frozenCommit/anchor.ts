/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim copy of src/core/anchor.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. The vertex and wall node writers come from ./writers. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 */
/**
 * Anchors — the element feature a glue binds to (see {@link Anchor}).
 *
 * Two shapes, read/written generically here so the glue solver stays small:
 *
 *  - **Line** (`edge`, `wall`): read as a directed {@link Segment}; written by
 *    setting the edge endpoints, or a wall baseline segment's two points.
 *  - **Point** (`vertex`, `wallVertex`): read as a {@link Vec2}; written by
 *    moving the shared model vertex (every coincident edge endpoint follows) or
 *    the wall baseline vertex.
 *
 * Walls — "store inputs, derive geometry" objects with no loose edges —
 * participate because their baseline segments/vertices are addressable here.
 * Pure data + pure functions; the glue solver is the only writer.
 */

import { type SceneModel, type Anchor } from '../../../src/core/types';
import { type Vec2 } from '../../../src/core/geometry/vec2';
import { type Segment } from '../frozenSolver/offset';
import { translateVertexShared } from './writers';
import { setWallNode } from './writers';

/** Whether an anchor is a point (vertex/wallVertex) vs a line (edge/wall). */
export const anchorIsPoint = (a: Anchor): boolean =>
  a.kind === 'vertex' || a.kind === 'wallVertex';

/** Stable string key for an anchor (dedupes the "moved" frontier). */
export const anchorKey = (a: Anchor): string => {
  switch (a.kind) {
    case 'edge':
      return `e:${a.edgeId}`;
    case 'wall':
      return `w:${a.wallId}:${a.segIndex}`;
    case 'vertex':
      return `v:${a.edgeId}:${a.field}`;
    case 'wallVertex':
      return `wv:${a.wallId}:${a.index}`;
  }
};

// --- Line anchors --------------------------------------------------------

/** Read a line anchor as a directed line; null for point anchors or if gone. */
export const anchorLine = (m: SceneModel, a: Anchor): Segment | null => {
  if (a.kind === 'edge') {
    const e = m.edges[a.edgeId];
    return e ? { start: [e.start[0], e.start[1]], end: [e.end[0], e.end[1]] } : null;
  }
  if (a.kind === 'wall') {
    const w = m.walls[a.wallId];
    if (!w) return null;
    const s = w.baseline[a.segIndex];
    const e = w.baseline[a.segIndex + 1];
    if (!s || !e) return null;
    return { start: [s[0], s[1]], end: [e[0], e[1]] };
  }
  return null;
};

/** Midpoint of a line anchor (or null). */
export const anchorMidpoint = (m: SceneModel, a: Anchor): Vec2 | null => {
  const seg = anchorLine(m, a);
  return seg ? [(seg.start[0] + seg.end[0]) / 2, (seg.start[1] + seg.end[1]) / 2] : null;
};

/** Write a line back into a line anchor's element (mutates `m`). */
export const writeAnchorLine = (m: SceneModel, a: Anchor, seg: Segment): void => {
  if (a.kind === 'edge') {
    const e = m.edges[a.edgeId];
    if (!e) return;
    e.start = [seg.start[0], seg.start[1]];
    e.end = [seg.end[0], seg.end[1]];
    return;
  }
  if (a.kind === 'wall') {
    const w = m.walls[a.wallId];
    if (!w || a.segIndex < 0 || a.segIndex + 1 >= w.baseline.length) return;
    w.baseline[a.segIndex] = [seg.start[0], seg.start[1]];
    w.baseline[a.segIndex + 1] = [seg.end[0], seg.end[1]];
  }
};

/** Distance from point `p` to segment a→b (clamped to the segment). */
const distPointSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const d2 = abx * abx + aby * aby;
  let t = d2 === 0 ? 0 : ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / d2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + abx * t), p[1] - (a[1] + aby * t));
};

/**
 * The baseline segment index of `wallId` nearest the reference line `ref` — used
 * to bind a wall glue to the relevant run of a multi-segment wall (the segment
 * closest to its partner edge), rather than always segment 0.
 */
export const nearestWallSegmentIndex = (m: SceneModel, wallId: string, ref: Segment): number => {
  const w = m.walls[wallId];
  if (!w || w.baseline.length < 2) return 0;
  const mid: Vec2 = [(ref.start[0] + ref.end[0]) / 2, (ref.start[1] + ref.end[1]) / 2];
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i + 1 < w.baseline.length; i++) {
    const d = distPointSeg(mid, w.baseline[i], w.baseline[i + 1]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
};

// --- Point anchors -------------------------------------------------------

/** Read a point anchor's position; null for line anchors or if gone. */
export const anchorPos = (m: SceneModel, a: Anchor): Vec2 | null => {
  if (a.kind === 'vertex') {
    const e = m.edges[a.edgeId];
    if (!e) return null;
    const p = e[a.field];
    return [p[0], p[1]];
  }
  if (a.kind === 'wallVertex') {
    const p = m.walls[a.wallId]?.baseline[a.index];
    return p ? [p[0], p[1]] : null;
  }
  return null;
};

/**
 * Move a point anchor to `pt` (mutates `m`). A `vertex` moves the whole shared
 * model vertex — every coincident edge endpoint follows, reshaping connected
 * edges, matching ordinary vertex drags. A `wallVertex` moves that wall node:
 * the baseline point and every other wall end on it.
 */
export const writeAnchorPoint = (m: SceneModel, a: Anchor, pt: Vec2): void => {
  if (a.kind === 'vertex') {
    const cur = anchorPos(m, a);
    if (!cur) return;
    translateVertexShared(m, cur, pt[0] - cur[0], pt[1] - cur[1]);
    return;
  }
  if (a.kind === 'wallVertex') {
    const w = m.walls[a.wallId];
    if (!w || a.index < 0 || a.index >= w.baseline.length) return;
    // A wall end carries every wall end on its node along (v77: a chain's
    // corner is two walls), like a node drag.
    setWallNode(m, a.wallId, a.index, pt);
  }
};

// --- Change detection (edit-time master) ---------------------------------

const EPS = 1e-6;
const closeV = (a: Vec2, b: Vec2): boolean => Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS;
const sameSeg = (a: Segment, b: Segment): boolean => closeV(a.start, b.start) && closeV(a.end, b.end);

/**
 * Whether the anchor's geometry differs between two models — the test that picks,
 * per edit, which side of a glue the user moved. Reads a point for point anchors,
 * a line for line anchors. A missing reading on either side counts as "not moved".
 */
export const anchorChanged = (prev: SceneModel, next: SceneModel, a: Anchor): boolean => {
  if (anchorIsPoint(a)) {
    const p = anchorPos(prev, a);
    const n = anchorPos(next, a);
    return !!p && !!n && !closeV(p, n);
  }
  const p = anchorLine(prev, a);
  const n = anchorLine(next, a);
  return !!p && !!n && !sameSeg(p, n);
};
