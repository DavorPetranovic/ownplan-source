/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim extract of the vertex and wall node writers the glue anchors call: coincidentEndpoints and translateVertexShared from src/core/model.ts, moveWallNode and setWallNode from src/core/wall/segments.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. wallNodeDragSet (which ends move together) stays live: it reads walls and writes nothing. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 */
import type { Id, SceneModel } from '../../../src/core/types';
import { type Vec2, equals } from '../../../src/core/geometry/vec2';
import { wallNodeDragSet } from '../../../src/core/wall/segments';

export interface EndpointRef {
  edgeId: Id;
  field: 'start' | 'end';
}

/**
 * Every edge endpoint coincident with point `p`. Endpoints at the same
 * location are treated as one shared vertex, so moving the vertex moves all of
 * them together.
 */
export const coincidentEndpoints = (m: SceneModel, p: Vec2, eps = 1e-6): EndpointRef[] => {
  const out: EndpointRef[] = [];
  for (const e of Object.values(m.edges)) {
    if (equals(e.start, p, eps)) out.push({ edgeId: e.id, field: 'start' });
    if (equals(e.end, p, eps)) out.push({ edgeId: e.id, field: 'end' });
  }
  return out;
};

/**
 * Translate a single shared vertex (every edge endpoint coincident with
 * `point`) by (dx, dy). Edges keep their other endpoint and are reshaped, so
 * all geometry meeting at that corner follows. Mutates and returns the model.
 */
export const translateVertexShared = (
  m: SceneModel,
  point: Vec2,
  dx: number,
  dy: number,
): SceneModel => {
  for (const ref of coincidentEndpoints(m, point)) {
    const target = m.edges[ref.edgeId];
    const pt = target[ref.field];
    target[ref.field] = [pt[0] + dx, pt[1] + dy];
  }
  return m;
};

/**
 * Move a wall node by (dx, dy): the vertex and every other wall end that sits
 * on it (within the tolerance), so joined walls stay joined; `only` limits them
 * to those walls (see {@link wallNodeDragSet}). `detach` moves only this wall's
 * vertex (the modifier drag). Every moved end lands on the same point. Mutates `m`.
 */
export const moveWallNode = (
  m: SceneModel,
  wallId: Id,
  index: number,
  dx: number,
  dy: number,
  detach = false,
  only?: readonly Id[],
): void => {
  const p = m.walls[wallId]?.baseline[index];
  if (!p) return;
  const to: Vec2 = [p[0] + dx, p[1] + dy];
  for (const e of wallNodeDragSet(m, wallId, index, detach, only)) {
    const w = m.walls[e.wallId];
    if (w) w.baseline[e.index] = [to[0], to[1]];
  }
};

/**
 * Set the node at wall `wallId` vertex `index` to `to`, carrying every
 * coincident wall end along (the glue solver's point anchor writer).
 */
export const setWallNode = (m: SceneModel, wallId: Id, index: number, to: Vec2): void => {
  const p = m.walls[wallId]?.baseline[index];
  if (!p) return;
  moveWallNode(m, wallId, index, to[0] - p[0], to[1] - p[1]);
};
