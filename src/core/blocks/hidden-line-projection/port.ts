/**
 * Port `hidden-line-projection@1` (design section 3.6): visible-edge
 * projection of solid meshes onto the plan, in model millimetres. Types only
 * and three-free: the production adapter needs three, so the slot lives in
 * the render layer (src/render/blocks/hidden-line-projection, D18).
 *
 * @1 is the incumbent's observable behaviour (the vendored
 * three-edge-projection ProjectionGenerator, 59a0a45), quirks included:
 * - plan mode projects along -Z onto XY; output is float32 segments
 *   [x0, y0, x1, y1, ...] (stride 4); fully hidden edges are dropped;
 * - the ORDER of segments is unspecified (the vendored generator orders edges
 *   by random mesh uuids); `deterministic` means the same
 *   segment SET for the same input, which is what hlrCache relies on.
 */
import type { AdapterMeta, CommonReason, Result } from '../port';
import type { MeshData } from '../../mesh/extrude';

export const PORT = 'hidden-line-projection@1' as const;

/**
 * plan: stride-4 plan segments, seen from above. plan3d: seen from above, each
 * visible segment with its true height (stride 6; the plan cut's below-cut
 * projection). plan3d-below: the same seen from below (the overhead outline).
 */
export type HlrMode = 'plan' | 'plan3d' | 'plan3d-below';

export interface HiddenLineCaps {
  modes: readonly HlrMode[];
  hiddenEdges: boolean; // fills HlrOutput.hidden when HlrRequest.hidden is set
  intersectionEdges: boolean; // emits triangle-triangle intersection segments (vendor default true)
  creaseAngleDeg: number; // an interior edge is a feature edge above this dihedral angle (vendor default 50)
  cooperative: boolean; // the task yields about every sliceMs of work
  domFree: boolean; // runs headless under Node
  deterministic: boolean; // same input -> same segment set (hlrCache keys on content)
}

export interface HlrRequest {
  meshes: readonly MeshData[];
  mode: HlrMode;
  /** ms of work per yield of the task (Infinity = never yields). */
  sliceMs: number;
  /** Also return hidden segments (only when caps.hiddenEdges). */
  hidden?: boolean;
}

export interface HlrOutput {
  /** 4 = plan segments [x0, y0, x1, y1]; 6 = segments with heights (plan3d modes). */
  stride: 4 | 6;
  visible: Float32Array;
  hidden?: Float32Array;
}

export interface HiddenLineProjection extends AdapterMeta<typeof PORT, HiddenLineCaps> {
  /**
   * A cooperative task: step it with `.next()` until done. In: closed or open triangle meshes in one world
   * frame (Z up, mm), never mutated. Out: visible segments of the feature edges (boundary, crease above
   * creaseAngleDeg, silhouette, and intersection edges when claimed), with zero-length segments dropped.
   * Never throws: a library throw becomes { ok: false, reason: 'engine-error' }.
   */
  task(req: HlrRequest): Generator<void, Result<HlrOutput, CommonReason>>;
}

/** Run a cooperative task to the end, synchronously. */
export const runToEnd = <T>(g: Generator<void, T>): T => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};
