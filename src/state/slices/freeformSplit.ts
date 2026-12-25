/**
 * Add vertex and Divide on an edge of the free form in edit, in the 3D view.
 *
 * It is the shared split command (slices/split.ts) with a `freeformEdge`
 * target: the same two distance boxes over the edge (Divide: one box, the
 * number of parts), the same keys (Tab moves between the boxes, Enter
 * commits, Escape cancels) and the same guard (the vertex lands inside the
 * edge). `commitSplit` hands the commit to {@link commitFreeformSplit}.
 *
 * The 3D view hands this slice a ray and the snap point near the cursor on
 * screen; the ray is read on the edge as the point of the edge nearest it,
 * and a snap point is laid onto the edge square to it. The edge's start is
 * vertex `a`, so the start box is the distance to `a`.
 */
import {
  closestOnLineToRay,
  freeformDividePoints,
  insertEdgeVertices,
  isFreeformEdge,
  vec3,
  type FreeformGeometry,
  type Ray3,
} from '@core/freeform';
import { divideCountValid, dividePartsFit, splitPointInside, type Id } from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';
import type { AppState } from '../store';
import type { Commit, StoreGet, StoreSet, StoreSlice } from './types';
import { DIVIDE_COUNT_NOTICE, DIVIDE_SHORT_NOTICE, SPLIT_INSIDE_NOTICE, newSplit, type SplitSnap3, type SplitState } from './splitState';

/** A running split on an edge of a free form. */
export type FreeformSplitState = SplitState & { target: { kind: 'freeformEdge'; id: Id; a: number; b: number } };

/** A pointer position in the 3D view, as a running free form edge split reads it. */
export interface FreeformSplitInput {
  ray: Ray3;
  /** A snap point near the cursor on screen: it is laid onto the edge. */
  snapPoint?: { point: Vec3; kind: 'vertex' | 'midpoint' };
}

export interface FreeformSplitSlice {
  /**
   * Arms Add vertex (or, with `parts`, Divide) on an edge of the free form in
   * edit. It stands down the other gestures of the edit mode; the edge's
   * palette, when up, shows the command's verbs.
   */
  startSplitFreeformEdge: (id: Id, a: number, b: number, parts?: number) => void;
  /** The 3D cursor of a running Add vertex on a free form edge. Ignored once a box is typed in, and in Divide. */
  splitCursor3d: (input: FreeformSplitInput) => void;
}

/** The running split on a free form edge, or null. */
export const freeformSplitOf = (s: Pick<AppState, 'split'>): FreeformSplitState | null =>
  s.split?.target.kind === 'freeformEdge' ? (s.split as FreeformSplitState) : null;

/** The two ends of an edge of a free form (start = vertex `a`), or null when it is no edge. */
export const freeformSplitEnds = (ff: FreeformGeometry | undefined, a: number, b: number): [Vec3, Vec3] | null =>
  ff && isFreeformEdge(ff, a, b) ? [ff.vertices[a], ff.vertices[b]] : null;

/** The new vertices a split or divide puts on the edge `p`-`q`, or a notice when the command has none to put. */
export const freeformSplitPoints = (split: SplitState, p: Vec3, q: Vec3): Vec3[] | string => {
  const length = vec3.distance(p, q);
  if (split.parts !== undefined) {
    if (!divideCountValid(split.parts)) return DIVIDE_COUNT_NOTICE;
    return dividePartsFit(length, split.parts) ? freeformDividePoints(p, q, split.parts) : DIVIDE_SHORT_NOTICE;
  }
  if (!splitPointInside(length, split.distance)) return SPLIT_INSIDE_NOTICE;
  const fromStart = split.fromEnd === 'start' ? split.distance : length - split.distance;
  return [vec3.lerp(p, q, fromStart / length)];
};

const sameSnap = (p: SplitSnap3 | null | undefined, q: SplitSnap3 | null): boolean =>
  (p ?? null) === q ||
  (!!p && !!q && p.kind === q.kind && p.point.every((c, i) => c === q.point[i]) && p.onEdge.every((c, i) => c === q.onEdge[i]));

/**
 * The commit of a split on a free form edge (called by `commitSplit`): one
 * undo step, 'Add vertex' or 'Divide edge'. A point outside the edge or a bad
 * number of parts leaves the command armed with a notice; an edge that is gone ends it.
 */
export const commitFreeformSplit = (get: StoreGet, set: StoreSet, commit: Commit): void => {
  const s = get();
  const split = freeformSplitOf(s);
  if (!split) return;
  const { id, a, b } = split.target;
  const ff = s.model.freeforms?.[id];
  const ends = freeformSplitEnds(ff, a, b);
  if (!ff || !ends) {
    set({ split: null, palette: null });
    return;
  }
  const points = freeformSplitPoints(split, ends[0], ends[1]);
  if (typeof points === 'string') {
    s.setNotice(points);
    return; // still armed
  }
  const r = insertEdgeVertices(ff, a, b, points);
  if (!r.ok) {
    s.setNotice(r.reason);
    return;
  }
  commit((m) => {
    const cur = m.freeforms?.[id];
    if (cur) m.freeforms![id] = { ...cur, vertices: r.geometry.vertices, faces: r.geometry.faces };
    return m;
  }, split.parts !== undefined ? 'Divide edge' : 'Add vertex');
  // The edge a-b is no edge any more: its palette closes, as after a split in plan.
  set({ split: null, palette: null });
};

export const createFreeformSplitSlice: StoreSlice<FreeformSplitSlice> = (set, get) => ({
  startSplitFreeformEdge: (id, a0, b0, parts) => {
    const s = get();
    const a = Math.min(a0, b0);
    const b = Math.max(a0, b0);
    const ff = s.freeformEditId === id ? s.model.freeforms?.[id] : undefined;
    if (!freeformSplitEnds(ff, a, b)) return;
    set({
      split: newSplit({ kind: 'freeformEdge', id, a, b }, parts),
      move: null,
      pushpull: null,
      draw: null,
      rotate: null,
      mirror: null,
      linkSourceId: null,
      freeformTool: null,
      freeformEdgeMoveArmed: false,
      freeformPushPullArmed: false,
      freeformHoverEdge: null,
    });
  },

  splitCursor3d: (input) => {
    const s = get();
    const split = freeformSplitOf(s);
    if (!split || split.keyboard || split.parts !== undefined) return;
    const ends = freeformSplitEnds(s.model.freeforms?.[split.target.id], split.target.a, split.target.b);
    if (!ends) return;
    const [p, q] = ends;
    const length = vec3.distance(p, q);
    const dir = vec3.normalize(vec3.sub(q, p));
    let t: number | null;
    let snap3: SplitSnap3 | null = null;
    if (input.snapPoint) {
      t = Math.min(length, Math.max(0, vec3.dot(vec3.sub(input.snapPoint.point, p), dir)));
      snap3 = { point: input.snapPoint.point, kind: input.snapPoint.kind, onEdge: vec3.add(p, vec3.scale(dir, t)) };
    } else {
      t = closestOnLineToRay(p, dir, input.ray);
      // A ray along the edge names no point of it: the last one stays.
      if (t === null || !Number.isFinite(t)) return;
      t = Math.min(length, Math.max(0, t));
    }
    const distance = split.fromEnd === 'start' ? t : length - t;
    if (distance === split.distance && sameSnap(split.snap3, snap3)) return;
    set({ split: { ...split, distance, snap3 } });
  },
});
