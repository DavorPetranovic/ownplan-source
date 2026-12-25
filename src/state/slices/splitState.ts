/**
 * The state of Add vertex and Divide (the split command): types and pure
 * helpers, in their own module so the underlay slice can build a split
 * without importing the split slice (which imports it). `split.ts`
 * re-exports everything here.
 */
import type { AlignSnap, Id } from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';

/** An end of the edge: the distance boxes measure to one each. */
export type SplitEnd = 'start' | 'end';
/** A box on the canvas: the distance to an end, or Divide's number of parts. */
export type SplitBox = SplitEnd | 'parts';

/**
 * The edge a split or divide runs on: a model edge (active frame), an edge of
 * an underlay's boundary, or an edge of the free form in edit (vertex indices,
 * `a` < `b`; its start is vertex `a`), split in the 3D view.
 */
export type SplitTarget =
  | { kind: 'edge'; edgeId: Id }
  | { kind: 'referenceEdge'; id: Id; ring: number; edge: number }
  | { kind: 'freeformEdge'; id: Id; a: number; b: number };

/** What the 3D cursor of a free form edge split locked onto: a snap point, and where it lands on the edge. */
export interface SplitSnap3 {
  point: Vec3;
  kind: 'vertex' | 'midpoint';
  onEdge: Vec3;
}

/**
 * In-progress Add vertex or Divide. The new vertex lies on the target edge,
 * `distance` mm from `fromEnd` (the end of the box last typed in). The cursor
 * drives the distance (projected onto the edge) until a box is focused or
 * typed, which sets `keyboard` and freezes cursor tracking.
 */
export interface SplitState {
  target: SplitTarget;
  distance: number;
  fromEnd: SplitEnd;
  keyboard: boolean;
  /** The box that holds keyboard focus, or null. */
  focus: SplitBox | null;
  /** Present for Divide: the typed number of equal parts (valid from 2 to 100). */
  parts?: number;
  snap: AlignSnap | null; // the geometry the on-edge point locked onto, or null
  /** A free form edge split in 3D: the snap point the cursor locked onto, or null. */
  snap3?: SplitSnap3 | null;
}

/** The notice when the vertex would land on an end of the edge. */
export const SPLIT_INSIDE_NOTICE = 'Place the new vertex inside the edge.';
/** The notice when Divide has no valid number of parts. */
export const DIVIDE_COUNT_NOTICE = 'Type a whole number of parts from 2 to 100.';
/** The notice when the parts of a Divide would be too short to keep. */
export const DIVIDE_SHORT_NOTICE = 'Divide this edge into fewer parts.';

/** A fresh split state on `target`; `parts` makes it a Divide. */
export const newSplit = (target: SplitTarget, parts?: number): SplitState => ({
  target,
  distance: 0,
  fromEnd: 'start',
  keyboard: false,
  focus: null,
  ...(parts !== undefined ? { parts } : {}),
  snap: null,
});

/** The two box values of a split: the distance to the edge's start and to its end (mm). */
export const splitBoxValues = (split: Pick<SplitState, 'distance' | 'fromEnd'>, length: number): Record<SplitEnd, number> => {
  const start = split.fromEnd === 'start' ? split.distance : length - split.distance;
  return { start, end: length - start };
};
