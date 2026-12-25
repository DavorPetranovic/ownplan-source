/**
 * P1-T6 — incremental resolve. Re-solving only the dirty cone must produce the
 * **same** geometry as the full solve when the model was already at a fixed
 * point before the edit (the precondition `commit()` guarantees).
 */
import { describe, it, expect } from 'vitest';
import {
  resolveModel,
  sampleModel,
  translateEdgeShared,
  type SceneModel,
  type Id,
} from '../src/core/index';

const edgeSnapshot = (m: SceneModel) =>
  Object.fromEntries(Object.values(m.edges).map((e) => [e.id, [e.start, e.end]] as const));

/** Ids of edges whose geometry differs between `a` and `b` (the dirty set). */
const changedEdges = (a: SceneModel, b: SceneModel): Id[] =>
  Object.values(b.edges)
    .filter((e) => {
      const o = a.edges[e.id];
      return !o || o.start[0] !== e.start[0] || o.start[1] !== e.start[1] || o.end[0] !== e.end[0] || o.end[1] !== e.end[1];
    })
    .map((e) => e.id);

describe('incremental resolveModel (P1-T6)', () => {
  it('dirty re-solve matches the full solve after a single-edge move', () => {
    const base = resolveModel(sampleModel()); // already at a fixed point
    const refId: Id = Object.values(base.links)[0].referenceEdgeId;

    // The move shifts the reference and every shared-vertex neighbour, so the
    // dirty set is *every* edge that actually changed (what commit() would diff).
    const moved = translateEdgeShared(structuredClone(base), refId, 250, 0);
    const dirty = changedEdges(base, moved);

    const fullResolved = resolveModel(structuredClone(moved));
    const incResolved = resolveModel(structuredClone(moved), { dirty });

    expect(edgeSnapshot(incResolved)).toEqual(edgeSnapshot(fullResolved));
  });

  it('an empty dirty set re-solves nothing (no link evaluated), unlike full', () => {
    const base = resolveModel(sampleModel());
    // Move a reference edge but tell the solver nothing is dirty: the dependent
    // is NOT pulled back into place (proving the cone really scopes the work).
    const refId: Id = Object.values(base.links)[0].referenceEdgeId;
    const moved = translateEdgeShared(structuredClone(base), refId, 1000, 0);
    const noop = resolveModel(moved, { dirty: [] });
    // The reference kept its moved position; with no full solve the dependent
    // was left where it was (so the two differ from the full-solve result).
    const full = resolveModel(moved);
    expect(edgeSnapshot(noop)).not.toEqual(edgeSnapshot(full));
  });
});
