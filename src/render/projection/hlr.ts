/**
 * Hidden-line-removal **plan projection** of solid meshes — the robust projection
 * method for bodies whose plan cannot be derived symbolically (revolves, sweeps,
 * lofts, and eventually imported meshes).
 *
 * A facade over the `hidden-line-projection` block (design sections 3.6 and 9,
 * commit 9): the engine is the slot's active adapter, by default the vendored
 * three-edge-projection `ProjectionGenerator`
 * (src/render/blocks/hidden-line-projection/threeEdgeProjection.ts, which owns
 * the axis mapping and the heightOffset override). Signatures and `hlrKey` are
 * unchanged; an engine error propagates out of the task as before.
 *
 * Pure module — no React. Caching/scheduling lives in `hlrCache.ts`; this file
 * is directly unit-testable in node.
 */

import { type MeshData, meshKey } from '@core/index';
import type { HlrMode as PortHlrMode } from '@core/blocks/hidden-line-projection/port';
import { hiddenLineProjection, runToEnd } from '../blocks/hidden-line-projection';

/** Flat plan segments: [x0, y0, x1, y1, ...] — one visible edge per 4 floats. */
export type PlanSegments = Float32Array;

/**
 * FNV-1a content hash over every mesh's positions + indices. This is the cache
 * key: any geometry change (a moved vertex, a different sweep tessellation)
 * changes it; unrelated model commits don't. Hashing is O(n) over the floats,
 * microseconds against the HLR compute it guards (tens to hundreds of ms).
 * The mixer lives in core (`meshKey`, src/core/hash.ts) since the boolean
 * result cache keys operands with it too; the output is unchanged.
 */
export const hlrKey = (meshes: MeshData[]): string => {
  // Stage 17: a frozen mesh (the simplified projection mesh of an imported
  // model, shared by every placement of its def) never changes, so its key is
  // computed once.
  if (meshes.length === 1 && Object.isFrozen(meshes[0])) {
    let k = frozenKeys.get(meshes[0]);
    if (k === undefined) frozenKeys.set(meshes[0], (k = meshKey(meshes)));
    return k;
  }
  return meshKey(meshes);
};
const frozenKeys = new WeakMap<MeshData, string>();

/**
 * What an HLR run returns:
 * - `plan`: flat plan segments `[x0,y0,x1,y1, ...]` seen from above (the
 *   original contract; Projections2D, SectionView2D).
 * - `h3`: seen from above, each visible segment with its true height:
 *   `[x0,y0,h0,x1,y1,h1, ...]` (the plan cut's below-cut projection, whose
 *   heights feed the GPU depth pass).
 * - `h3below`: the same, seen from BELOW (looking up from the cut: the
 *   overhead outline).
 * The port names them plan / plan3d / plan3d-below.
 */
export type HlrMode = 'plan' | 'h3' | 'h3below';

const PORT_MODE: Record<HlrMode, PortHlrMode> = { plan: 'plan', h3: 'plan3d', h3below: 'plan3d-below' };

/** The port's name for an HLR mode (the worker pool speaks the port's names). */
export const portHlrMode = (mode: HlrMode): PortHlrMode => PORT_MODE[mode];

/**
 * The HLR task as a cooperative generator: step it with `.next()`; it yields
 * roughly every `sliceMs` of work so a scheduler can spread the compute across
 * frames, and finally returns the plan segments. Empty input short-circuits.
 */
export function* hlrPlanTask(meshes: MeshData[], sliceMs = 12, mode: HlrMode = 'plan'): Generator<void, PlanSegments> {
  const r = yield* hiddenLineProjection.get().task({ meshes, mode: PORT_MODE[mode], sliceMs });
  if (r.ok) return r.value.visible;
  hiddenLineProjection.report(r);
  throw new Error(r.detail ?? r.reason); // errors propagated before; they still do
}

/** Run the whole HLR synchronously (tests; small meshes). */
export const hlrPlanSegments = (meshes: MeshData[], mode: HlrMode = 'plan'): PlanSegments =>
  runToEnd(hlrPlanTask(meshes, Infinity, mode));
