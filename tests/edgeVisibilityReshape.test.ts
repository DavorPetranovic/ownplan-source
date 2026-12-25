/**
 * Dev-note bug: "editing a fill region outline resets custom edge visibility".
 * The Add / Subtract-area boolean rebuilds the outline profile with fresh edge
 * ids, orphaning the per-view `hidden` flags keyed by the old ids. The boolean
 * now snapshots hidden edges by *geometry* and re-applies them to any unchanged
 * outline edge afterward (and prunes the orphaned old entries).
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createFilledRegion,
  applyRegionBoolean,
  captureHiddenEdges,
  restoreHiddenEdges,
  type SceneModel,
  type Id,
  type Ring,
} from '@core/index';

type Pt = [number, number];
const rect = (x: number, y: number, w: number, h: number): Pt[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** Add a plan view with `edgeId` hidden in it. */
const viewHiding = (m: SceneModel, edgeId: Id): void => {
  m.views['v1'] = { id: 'v1', name: 'V', kind: 'plan', scale: 100, overrides: { byEntity: { [edgeId]: { hidden: true } } } };
};

const outerEdgeIds = (m: SceneModel, id: Id): Id[] => m.profiles[m.filledRegions[id].outerProfileId].edgeIds;
/** The bottom outline edge (both endpoints on y≈0). */
const bottomEdge = (m: SceneModel, id: Id): Id | undefined =>
  outerEdgeIds(m, id).find((eid) => {
    const e = m.edges[eid];
    return !!e && Math.abs(e.start[1]) < 1e-6 && Math.abs(e.end[1]) < 1e-6;
  });

describe('capture / restore hidden edges by geometry', () => {
  it('re-hides an unchanged edge after its id is regenerated', () => {
    const m = emptyModel();
    const eid = 'e1';
    m.edges[eid] = { id: eid, start: [0, 0], end: [100, 0] };
    viewHiding(m, eid);

    const snap = captureHiddenEdges(m, [eid]);
    // Regenerate: the old edge is gone, a new id carries the same geometry.
    delete m.edges[eid];
    const nid = 'e2';
    m.edges[nid] = { id: nid, start: [0, 0], end: [100, 0] };
    restoreHiddenEdges(m, snap, [nid]);

    expect(m.views['v1'].overrides!.byEntity![nid]?.hidden).toBe(true);
  });

  it('does not re-hide an edge whose geometry changed', () => {
    const m = emptyModel();
    m.edges['e1'] = { id: 'e1', start: [0, 0], end: [100, 0] };
    viewHiding(m, 'e1');
    const snap = captureHiddenEdges(m, ['e1']);
    m.edges['e2'] = { id: 'e2', start: [0, 0], end: [200, 0] }; // longer → different segment
    restoreHiddenEdges(m, snap, ['e2']);
    expect(m.views['v1'].overrides!.byEntity!['e2']).toBeUndefined();
  });
});

describe('fill-region Subtract keeps a hidden unchanged outline edge', () => {
  it('carries the hidden flag to the reshaped bottom edge (new id) and drops the old one', () => {
    const m = emptyModel();
    const id = createFilledRegion(m, rect(0, 0, 100, 100), 'Fill', {});
    const oldBottom = bottomEdge(m, id)!;
    viewHiding(m, oldBottom);

    // Carve a notch out of the TOP edge — the bottom edge (0,0)-(100,0) is untouched.
    const res = applyRegionBoolean(m, { kind: 'filledRegion', id }, 'subtract', rect(40, 90, 20, 40) as Ring);
    expect(res.ok).toBe(true);

    const byEntity = m.views['v1'].overrides!.byEntity!;
    // The old edge id is gone from the model AND pruned from the view overrides.
    expect(m.edges[oldBottom]).toBeUndefined();
    expect(byEntity[oldBottom]).toBeUndefined();
    // The reshaped bottom edge (same geometry, fresh id) is hidden again.
    const newBottom = bottomEdge(m, id)!;
    expect(newBottom).not.toBe(oldBottom);
    expect(byEntity[newBottom]?.hidden).toBe(true);
    // Only the one edge is hidden (the new top geometry stays visible).
    const hiddenCount = Object.values(byEntity).filter((d) => d.hidden).length;
    expect(hiddenCount).toBe(1);
  });

  it('a boolean with no hidden edges leaves views untouched', () => {
    const m = emptyModel();
    const id = createFilledRegion(m, rect(0, 0, 100, 100), 'Fill', {});
    const res = applyRegionBoolean(m, { kind: 'filledRegion', id }, 'subtract', rect(40, 90, 20, 40) as Ring);
    expect(res.ok).toBe(true);
    expect(Object.keys(m.views)).toHaveLength(0); // emptyModel seeds no views
  });
});
