/**
 * Plan region selection + outline editing (v73 plan regions, Dev Notes
 * a56e7cd0). A plan region is picked in the plan (its outline, else its
 * interior when nothing else is under the cursor, see core/pick.ts), selected
 * into `selectedPlanRegionId`, and its outline is edited in place with the
 * same ring-handle gestures as a reference's clip boundary
 * (render/scene2d/RingEditHandles.tsx): drag a vertex, drag an edge midpoint
 * to insert one, double-click a vertex to delete it. Every completed gesture
 * writes the outline through `updatePlanRegion`, so each is one undo step.
 *
 * The region's values (name, cut height, view top / depth) edit through
 * `updatePlanRegion` as well; Delete goes through `deleteSelection`.
 */
import { insertBoundaryVertex, removeBoundaryVertex, type Id } from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';

type PlanRegionsSlice = Pick<
  AppState,
  | 'selectPlanRegion'
  | 'movePlanRegionVertex'
  | 'insertPlanRegionVertex'
  | 'deletePlanRegionVertex'
  | 'startMovePlanRegionVertex'
  | 'startPushPullPlanRegion'
>;

/**
 * Outline with edge `segIndex` pushed `distance` along its left normal: its
 * two corners slide along their neighbouring edges (a parallel neighbour falls
 * back to the plain perpendicular offset), like a terrain boundary segment.
 */
export const pushedOutlineEdge = (outline: Vec2[], segIndex: number, distance: number): Vec2[] | null => {
  const n = outline.length;
  if (n < 3 || segIndex < 0 || segIndex >= n) return null;
  const i = segIndex;
  const j = (i + 1) % n;
  const a = outline[i];
  const b = outline[j];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len === 0) return null;
  const nx = (-(b[1] - a[1]) / len) * distance;
  const ny = ((b[0] - a[0]) / len) * distance;
  const offA: Vec2 = [a[0] + nx, a[1] + ny];
  const offB: Vec2 = [b[0] + nx, b[1] + ny];
  /** Where the offset line meets the line p -> q, or null when parallel. */
  const meet = (p: Vec2, q: Vec2): Vec2 | null => {
    const dx = offB[0] - offA[0];
    const dy = offB[1] - offA[1];
    const ex = q[0] - p[0];
    const ey = q[1] - p[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) return null;
    const t = ((p[0] - offA[0]) * ey - (p[1] - offA[1]) * ex) / den;
    return [offA[0] + dx * t, offA[1] + dy * t];
  };
  const newA = meet(outline[(i - 1 + n) % n], a) ?? offA;
  const newB = meet(b, outline[(j + 1) % n]) ?? offB;
  return outline.map((p, k): Vec2 => (k === i ? newA : k === j ? newB : [p[0], p[1]]));
};

/** Outline with vertex `index` moved to `p` (a copy), or null when out of range. */
export const movedOutlineVertex = (outline: Vec2[], index: number, p: Vec2): Vec2[] | null =>
  index < 0 || index >= outline.length ? null : outline.map((q, i) => (i === index ? [p[0], p[1]] : [q[0], q[1]]));

/**
 * Outline with a vertex inserted on edge `edgeIndex` (edgeIndex -> edgeIndex+1,
 * wrapping): at `at` when given, else at the edge's midpoint. The new vertex
 * is `edgeIndex + 1`.
 */
export const insertedOutlineVertex = (outline: Vec2[], edgeIndex: number, at?: Vec2): Vec2[] | null => {
  if (edgeIndex < 0 || edgeIndex >= outline.length) return null;
  if (!at) return insertBoundaryVertex(outline, edgeIndex);
  return [...outline.slice(0, edgeIndex + 1), [at[0], at[1]], ...outline.slice(edgeIndex + 1)];
};

export const createPlanRegionsSlice: StoreSlice<PlanRegionsSlice> = (set, get) => ({
  selectPlanRegion: (id) =>
    set(
      id && get().model.planRegions?.[id]
        ? { ...clearedSelection(), selectedPlanRegionId: id }
        : { ...clearedSelection(), palette: null },
    ),

  movePlanRegionVertex: (id: Id, index: number, p: Vec2) => {
    const r = get().model.planRegions?.[id];
    if (!r) return;
    const outline = movedOutlineVertex(r.outline, index, p);
    if (outline) get().updatePlanRegion(id, { outline });
  },

  insertPlanRegionVertex: (id: Id, edgeIndex: number, at?: Vec2) => {
    const r = get().model.planRegions?.[id];
    if (!r) return null;
    const outline = insertedOutlineVertex(r.outline, edgeIndex, at);
    if (!outline) return null;
    get().updatePlanRegion(id, { outline });
    return edgeIndex + 1;
  },

  deletePlanRegionVertex: (id: Id, index: number) => {
    const r = get().model.planRegions?.[id];
    if (!r || index < 0 || index >= r.outline.length) return false;
    // A region keeps at least a triangle.
    const outline = removeBoundaryVertex(r.outline, index);
    if (!outline) return false;
    get().updatePlanRegion(id, { outline });
    return true;
  },

  startMovePlanRegionVertex: (id, index) => {
    const v = get().model.planRegions?.[id]?.outline[index];
    if (!v) return;
    set({
      // The node is its own base point: it follows the cursor and snaps there.
      move: { target: { kind: 'planRegionVertex', id, index }, base: [v[0], v[1]], dx: 0, dy: 0, keyboard: false },
      // The palette stays open: it shows the shared Move controls.
      split: null,
      pushpull: null,
      draw: null,
      linkSourceId: null,
    });
  },

  startPushPullPlanRegion: (id, segIndex) => {
    const r = get().model.planRegions?.[id];
    if (!r || segIndex < 0 || segIndex >= r.outline.length) return;
    set({
      pushpull: { target: { kind: 'planRegion', id, segIndex }, distance: 0, keyboard: false, snap: null },
      move: null,
      split: null,
      draw: null,
      linkSourceId: null,
    });
  },
});
