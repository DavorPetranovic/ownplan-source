/**
 * v30 — terrain material region outlines are closed profiles of REAL edges, so
 * they behave like other forms' outlines (dev note): per-edge pens / line types,
 * per-view hidden edges, edge picking + bulk edits. These tests cover the
 * refactor's invariants:
 *  - the boolean reshape keeps geometry-matched hidden edges (capture/restore
 *    sandwich) and mints independent profiles for split-off siblings;
 *  - the `outline` mirror re-derives from the profile after a resolve, so
 *    edge-level moves reshape the region (and a consistent model passes through
 *    untouched — object identity preserved);
 *  - a whole-terrain transform moves the region's edges with it (no drift);
 *  - copy/paste remints region profiles (never shares edges with the source);
 *  - deleting a region cascades its profile, edges, links and view overrides.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  applyRegionBoolean,
  ensureTerrainRegionProfile,
  deleteTerrainRegionProfile,
  terrainRegionEdgeIds,
  syncTerrainRegionOutlines,
  resolveModel,
  transformSelection,
  emptySelectionRefs,
  collectClipboard,
  cloneInto,
  LEVEL_0_ID,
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

/** A terrain with one 100×100 material region at the origin (profile minted). */
const withRegion = (): SceneModel => {
  const m = emptyModel();
  m.terrains['t1'] = {
    id: 't1',
    name: 'Site',
    boundary: [[-50, -50, 0], [250, -50, 0], [250, 250, 0], [-50, 250, 0]],
    points: {},
    contours: {},
    regions: { r1: { id: 'r1', name: 'Grass', outline: rect(0, 0, 100, 100), materialId: 'mat-grass' } },
  };
  ensureTerrainRegionProfile(m, m.terrains.t1.regions.r1);
  return m;
};

const region = (m: SceneModel) => m.terrains.t1.regions.r1;
const regionEdges = (m: SceneModel): Id[] => terrainRegionEdgeIds(m, region(m));
/** The bottom outline edge (both endpoints on y≈0). */
const bottomEdge = (m: SceneModel): Id | undefined =>
  regionEdges(m).find((eid) => {
    const e = m.edges[eid];
    return !!e && Math.abs(e.start[1]) < 1e-6 && Math.abs(e.end[1]) < 1e-6;
  });

describe('terrain region outline profiles (v30)', () => {
  it('ensureTerrainRegionProfile mints a closed profile whose ring matches the outline', () => {
    const m = withRegion();
    const r = region(m);
    expect(r.outlineProfileId).toBeTruthy();
    const p = m.profiles[r.outlineProfileId!];
    expect(p.type).toBe('closedProfile');
    expect(p.edgeIds.map((id) => m.edges[id].start)).toEqual(r.outline);
    // Idempotent: calling again keeps the existing profile.
    const before = r.outlineProfileId;
    ensureTerrainRegionProfile(m, r);
    expect(r.outlineProfileId).toBe(before);
  });

  it('boolean reshape keeps a geometry-matched hidden edge and rebuilds the profile', () => {
    const m = withRegion();
    const hid = bottomEdge(m)!;
    m.views['v1'] = { id: 'v1', name: 'V', kind: 'plan', scale: 100, overrides: { byEntity: { [hid]: { hidden: true } } } };

    // Nibble the top-right corner: the bottom edge's geometry is unchanged.
    const res = applyRegionBoolean(m, { kind: 'terrainRegion', terrainId: 't1', id: 'r1' }, 'subtract', rect(80, 80, 40, 40) as Ring);
    expect(res.ok).toBe(true);

    // Fresh ids: the reshaped profile matches the reshaped outline.
    const p = m.profiles[region(m).outlineProfileId!];
    expect(p.edgeIds.map((id) => m.edges[id].start)).toEqual(region(m).outline);
    // The unchanged bottom edge (new id) is hidden again; the old key is pruned.
    const newBottom = bottomEdge(m)!;
    expect(newBottom).not.toBe(hid);
    expect(m.views['v1'].overrides!.byEntity![newBottom]?.hidden).toBe(true);
    expect(m.views['v1'].overrides!.byEntity![hid]).toBeUndefined();
  });

  it('a cut-through sibling gets its own independent profile', () => {
    const m = withRegion();
    const res = applyRegionBoolean(m, { kind: 'terrainRegion', terrainId: 't1', id: 'r1' }, 'subtract', rect(40, -10, 20, 120) as Ring);
    expect(res.ok).toBe(true);
    expect(res.createdIds).toHaveLength(1);
    const sib = m.terrains.t1.regions[res.createdIds[0]];
    expect(sib.outlineProfileId).toBeTruthy();
    expect(sib.outlineProfileId).not.toBe(region(m).outlineProfileId);
    const sp = m.profiles[sib.outlineProfileId!];
    expect(sp.edgeIds.map((id) => m.edges[id].start)).toEqual(sib.outline);
  });

  it('an edge-level move reshapes the region via the resolve mirror; a consistent model passes through untouched', () => {
    const m = withRegion();
    // Consistent model → same terrains object (no spurious identity churn).
    expect(resolveModel(m).terrains).toBe(m.terrains);

    // Drag every outline edge +10 in X (an edge-level mutation, as the generic
    // move/link machinery would do) — the mirror must re-derive the polygon.
    for (const eid of regionEdges(m)) {
      const e = m.edges[eid];
      e.start = [e.start[0] + 10, e.start[1]];
      e.end = [e.end[0] + 10, e.end[1]];
    }
    const resolved = resolveModel(m);
    expect(region(resolved).outline).toEqual(rect(10, 0, 100, 100));
    // The stale pre-resolve mirror was left alone on the input model.
    expect(region(m).outline).toEqual(rect(0, 0, 100, 100));
  });

  it('a whole-terrain translate moves the outline edges with it (no drift after sync)', () => {
    const m = withRegion();
    transformSelection(m, { ...emptySelectionRefs(), terrainIds: ['t1'] }, { kind: 'translate', dx: 100, dy: 50 });
    expect(region(m).outline).toEqual(rect(100, 50, 100, 100));
    // Profile edges travelled too — the sync finds nothing to repair.
    const synced = syncTerrainRegionOutlines(m);
    expect(synced.terrains).toBe(m.terrains);
  });

  it('copy/paste remints the region profile — the paste never shares edges with the source', () => {
    const m = withRegion();
    const data = collectClipboard(m, { ...emptySelectionRefs(), terrainIds: ['t1'] }, LEVEL_0_ID);
    const pasted = cloneInto(m, data, LEVEL_0_ID);
    expect(pasted.terrainIds).toHaveLength(1);
    const nt = m.terrains[pasted.terrainIds[0]];
    const nr = Object.values(nt.regions)[0];
    expect(nr.outlineProfileId).toBeTruthy();
    expect(nr.outlineProfileId).not.toBe(region(m).outlineProfileId);
    const np = m.profiles[nr.outlineProfileId!];
    // Fresh edges with the source geometry, disjoint from the source's ids.
    const srcEdges = new Set(regionEdges(m));
    for (const eid of np.edgeIds) expect(srcEdges.has(eid)).toBe(false);
    expect(np.edgeIds.map((id) => m.edges[id].start)).toEqual(nr.outline);
  });

  it('deleting the region cascades its profile, edges and per-view overrides', () => {
    const m = withRegion();
    const pid = region(m).outlineProfileId!;
    const eids = regionEdges(m);
    m.views['v1'] = { id: 'v1', name: 'V', kind: 'plan', scale: 100, overrides: { byEntity: { [eids[0]]: { hidden: true } } } };

    deleteTerrainRegionProfile(m, region(m));
    expect(m.profiles[pid]).toBeUndefined();
    for (const eid of eids) expect(m.edges[eid]).toBeUndefined();
    expect(m.views['v1'].overrides!.byEntity![eids[0]]).toBeUndefined();
  });
});
