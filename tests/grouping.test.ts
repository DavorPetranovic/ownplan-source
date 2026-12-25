/**
 * Grouping any geometry — not just solids. A Group's members can now be a mix of
 * extrusions (solids) and standalone open paths (polylines); membership, the
 * local-frame bake/unbake, and reverse lookups all work across both kinds.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createOpenPathProfile,
  createRevolve,
  createGroup,
  ungroup,
  duplicateAsInstance,
  copyInstanceToLevel,
  solidPlacements,
  revolvePlacements,
  revolveFootprint,
  makeUnique,
  instancesOfDef,
  instanceCount,
  worldEdges,
  groupEdgeIds,
  defMemberIds,
  groupEdgeIdsOnLevel,
  groupShowsOnLevel,
  groupOfMember,
  groupOfEdge,
  groupExtrusionIds,
  groupRevolveIds,
  resolveSelectionTargets,
  groupableMemberIds,
  serializeModel,
  deserializeModel,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { applyTransform } from '../src/core/geometry/transform';
import { type Vec2 } from '../src/core/geometry/vec2';

/** A model with one solid (triangle region) + one open path, both offset from origin. */
const seed = (): { m: SceneModel; exId: Id; plId: Id; exEdges: Id[]; plEdge: Id } => {
  const m = emptyModel();
  const exProfile = createPolygonProfile(m, [[500, 500], [1500, 500], [1500, 1500]], 'R');
  const exId = 'ex1';
  m.extrusions[exId] = {
    id: exId,
    name: 'Solid',
    type: 'extrudeRegion',
    outerProfileId: exProfile,
    holeProfileIds: [],
    height: 3000,
  };
  const plId = createOpenPathProfile(m, [[2000, 500], [3000, 500]], 'PL');
  return { m, exId, plId, exEdges: m.profiles[exProfile].edgeIds, plEdge: m.profiles[plId].edgeIds[0] };
};

describe('resolveSelectionTargets', () => {
  it('maps selected edges to their owning solid or open path', () => {
    const { m, exId, plId, exEdges, plEdge } = seed();
    expect(resolveSelectionTargets(m, { edgeIds: exEdges }).extrusionIds).toEqual([exId]);
    expect(resolveSelectionTargets(m, { edgeIds: [plEdge] }).openPathIds).toEqual([plId]);
    const mixed = resolveSelectionTargets(m, { edgeIds: [...exEdges, plEdge] });
    expect(mixed.extrusionIds).toEqual([exId]);
    expect(mixed.openPathIds).toEqual([plId]);
    expect(groupableMemberIds(m, { edgeIds: [...exEdges, plEdge] })).toEqual([exId, plId]);
  });
});

describe('grouping any geometry', () => {
  it('a group can hold a solid and an open path together', () => {
    const { m, exId, plId, exEdges, plEdge } = seed();
    createGroup(m, [exId, plId], 'G', 'g1');
    expect(defMemberIds(m, m.groups.g1)).toEqual([exId, plId]);
    // groupEdgeIds spans both members (3 triangle edges + 1 polyline segment).
    expect(new Set(groupEdgeIds(m, 'g1'))).toEqual(new Set([...exEdges, plEdge]));
    expect(groupExtrusionIds(m, m.groups.g1)).toEqual([exId]); // only the solid has faces
  });

  it('reverse lookups find the group from an open-path member or its edge', () => {
    const { m, plId, plEdge } = seed();
    createGroup(m, [plId], 'G', 'g1'); // group a single polyline
    expect(groupOfMember(m, plId)?.id).toBe('g1');
    expect(groupOfEdge(m, plEdge)?.id).toBe('g1');
  });

  it('a group spans storeys for a multi-storey member, showing only it there', () => {
    const { m, exId, plId, exEdges, plEdge } = seed();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    m.profiles[plId].allLevels = true; // the polyline shows on every storey
    createGroup(m, [exId, plId], 'G', 'g1'); // group home defaults to level-0
    const g = m.groups.g1;

    // Home storey (level-0): the whole group is visible.
    expect(groupShowsOnLevel(m, g, LEVEL_0_ID)).toBe(true);
    expect(new Set(groupEdgeIdsOnLevel(m, 'g1', LEVEL_0_ID))).toEqual(new Set([...exEdges, plEdge]));

    // Another storey (L1): the group still shows, but only the multi-storey
    // polyline — the solid (home-only) is filtered out.
    expect(groupShowsOnLevel(m, g, 'L1')).toBe(true);
    expect(groupEdgeIdsOnLevel(m, 'g1', 'L1')).toEqual([plEdge]);
  });

  it('a single-storey group does not span: it shows only on its home storey', () => {
    const { m, exId, plId } = seed(); // plId is home-scope (default)
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    createGroup(m, [exId, plId], 'G', 'g1');
    expect(groupShowsOnLevel(m, m.groups.g1, LEVEL_0_ID)).toBe(true);
    expect(groupShowsOnLevel(m, m.groups.g1, 'L1')).toBe(false);
    expect(groupEdgeIdsOnLevel(m, 'g1', 'L1')).toEqual([]);
  });

  it("a new group inherits its members' shared home storey (not always level-0)", () => {
    const { m, plId, plEdge } = seed();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    m.profiles[plId].levelId = 'L1'; // the polyline lives on L1
    createGroup(m, [plId], 'G', 'g1');
    // Home is L1, so it shows on L1 (where it was drawn) — not the ground storey.
    expect(m.groups.g1.levelId).toBe('L1');
    expect(groupEdgeIdsOnLevel(m, 'g1', 'L1')).toEqual([plEdge]);
    expect(groupEdgeIdsOnLevel(m, 'g1', LEVEL_0_ID)).toEqual([]);
  });

  it('a group of mixed-storey members falls back to the ground storey', () => {
    const { m, exId, plId } = seed(); // solid on level-0
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    m.profiles[plId].levelId = 'L1'; // polyline on L1 → no single shared home
    createGroup(m, [exId, plId], 'G', 'g1');
    expect(m.groups.g1.levelId).toBeUndefined(); // implicit level-0
  });

  it('bakes open-path geometry to the group frame and restores it on ungroup', () => {
    const { m, exId, plId, plEdge } = seed();
    createGroup(m, [exId, plId], 'G', 'g1');
    // Origin is the min corner of all member geometry → [500, 500].
    expect(m.groups.g1.transform.position).toEqual([500, 500]);
    expect(m.edges[plEdge].start).toEqual([1500, 0]); // 2000-500, 500-500 (now local)
    ungroup(m, 'g1');
    expect(m.edges[plEdge].start).toEqual([2000, 500]); // back to world
    expect(m.groups.g1).toBeUndefined();
  });
});

describe('component definitions (Phase 2a)', () => {
  it('createGroup makes a def holding the members, placed by one instance', () => {
    const { m, exId, plId } = seed();
    createGroup(m, [exId, plId], 'G', 'g1');
    const inst = m.groups.g1;
    // The instance references a def; the members live on the def, not the instance.
    expect(inst.defId).toBeDefined();
    expect(m.componentDefs[inst.defId].memberIds).toEqual([exId, plId]);
    expect((inst as { memberIds?: Id[] }).memberIds).toBeUndefined();
    expect(defMemberIds(m, inst)).toEqual([exId, plId]);
  });

  it('ungroup of the sole instance drops its definition', () => {
    const { m, exId, plId } = seed();
    createGroup(m, [exId, plId], 'G', 'g1');
    const defId = m.groups.g1.defId;
    ungroup(m, 'g1');
    expect(m.componentDefs[defId]).toBeUndefined();
  });

  it('migrates a v25 group (inline memberIds) to a def + defId', () => {
    const { m, exId, plId } = seed();
    createGroup(m, [exId, plId], 'G', 'g1');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw = JSON.parse(serializeModel(m)) as any;
    raw.version = 25;
    // Recreate the pre-v26 shape: members inline on the group, no def.
    raw.groups.g1.memberIds = [exId, plId];
    delete raw.groups.g1.defId;
    raw.componentDefs = {};

    const back = deserializeModel(JSON.stringify(raw));
    const defId = back.groups.g1.defId;
    expect(defId).toBeDefined();
    expect(back.componentDefs[defId].memberIds).toEqual([exId, plId]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((back.groups.g1 as any).memberIds).toBeUndefined();
    expect(defMemberIds(back, back.groups.g1)).toEqual([exId, plId]);
  });
});

describe('component instances — clones (Phase 2b)', () => {
  it('duplicateAsInstance is a linked copy sharing the same definition', () => {
    const { m, exId, plId } = seed();
    createGroup(m, [exId, plId], 'G', 'g1');
    const g2id = duplicateAsInstance(m, 'g1');
    const g1 = m.groups.g1;
    const g2 = m.groups[g2id];

    expect(g2.defId).toBe(g1.defId); // one shared definition, two placements
    expect(defMemberIds(m, g2)).toEqual(defMemberIds(m, g1));
    expect(instanceCount(m, g1)).toBe(2);
    expect(instancesOfDef(m, g1.defId).map((g) => g.id).sort()).toEqual(['g1', g2id].sort());
    // The copy lands beside the original (offset), not stacked on top of it.
    expect(g2.transform.position).not.toEqual(g1.transform.position);
  });

  it('editing a shared member updates every instance (live propagation)', () => {
    const { m, exId, plId, plEdge } = seed();
    createGroup(m, [exId, plId], 'G', 'g1');
    const g2id = duplicateAsInstance(m, 'g1', [10000, 0]); // explicit world offset

    // Move the shared open-path member edge in the definition's local frame.
    const s = m.edges[plEdge].start;
    m.edges[plEdge].start = [s[0] + 250, s[1]];

    // Both instances render the *same* member id, each under its own transform —
    // so the one edit shows in two world places, still one offset apart.
    const we = worldEdges(m).filter((e) => e.id === plEdge);
    expect(we).toHaveLength(2);
    const xs = we.map((e) => e.start[0]).sort((a, b) => a - b);
    expect(xs[1] - xs[0]).toBe(10000);
    void g2id;
  });

  it('makeUnique detaches an instance into a private definition', () => {
    const { m, exId, plId } = seed();
    createGroup(m, [exId, plId], 'G', 'g1');
    const g2id = duplicateAsInstance(m, 'g1');
    const sharedDef = m.groups.g1.defId;

    makeUnique(m, g2id);
    const g2 = m.groups[g2id];
    expect(g2.defId).not.toBe(sharedDef); // now its own definition
    expect(instancesOfDef(m, sharedDef).map((g) => g.id)).toEqual(['g1']); // original alone
    // Fresh geometry: g2's member ids and edges are disjoint from the original's.
    const m1 = defMemberIds(m, m.groups.g1);
    const m2 = defMemberIds(m, g2);
    expect(m2.some((id) => m1.includes(id))).toBe(false);
    const e1 = new Set(groupEdgeIds(m, 'g1'));
    expect(groupEdgeIds(m, g2id).some((id) => e1.has(id))).toBe(false);
    // Same member shape, independently stored (so it can now diverge).
    expect(m2).toHaveLength(m1.length);
  });

  it('ungroup of one instance leaves its linked siblings intact', () => {
    const { m, exId, plId, plEdge } = seed();
    createGroup(m, [exId, plId], 'G', 'g1');
    const g2id = duplicateAsInstance(m, 'g1');
    const def = m.groups.g1.defId;
    const localStart = m.edges[plEdge].start; // g1's member, in local frame

    ungroup(m, g2id); // dissolve only the copy
    expect(m.groups[g2id]).toBeUndefined(); // the copy is gone
    expect(m.groups.g1).toBeTruthy(); // the original instance remains
    expect(m.componentDefs[def]).toBeTruthy(); // its shared def survives
    expect(defMemberIds(m, m.groups.g1)).toEqual([exId, plId]); // members untouched
    // The original's member geometry was never baked to world (siblings safe).
    expect(m.edges[plEdge].start).toEqual(localStart);
  });
});

describe('component instances — copy to storey (Phase 2c)', () => {
  it('copies an instance onto another storey as a same-XY linked clone', () => {
    const { m, exId, plId } = seed();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    createGroup(m, [exId, plId], 'G', 'g1'); // home = ground (members' shared level)
    const g1 = m.groups.g1;

    const cid = copyInstanceToLevel(m, 'g1', 'L1');
    const copy = m.groups[cid];
    expect(copy.defId).toBe(g1.defId); // same shared definition (edit-linked)
    expect(copy.levelId).toBe('L1'); // its home is the target storey
    expect(copy.transform.position).toEqual(g1.transform.position); // same plan XY

    // Each instance shows only on its own storey's plan.
    expect(groupShowsOnLevel(m, g1, LEVEL_0_ID)).toBe(true);
    expect(groupShowsOnLevel(m, g1, 'L1')).toBe(false);
    expect(groupShowsOnLevel(m, copy, 'L1')).toBe(true);
    expect(groupShowsOnLevel(m, copy, LEVEL_0_ID)).toBe(false);
  });

  it('a cross-storey copy renders the same shared geometry (edit-linked)', () => {
    const { m, exId, plId } = seed();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    createGroup(m, [exId, plId], 'G', 'g1');
    const cid = copyInstanceToLevel(m, 'g1', 'L1');
    // The copy resolves the very same member ids through one shared def, so an edit
    // to the def shows on both storeys with no replay.
    expect(m.groups[cid].defId).toBe(m.groups.g1.defId);
    expect(defMemberIds(m, m.groups[cid])).toEqual([exId, plId]);
    expect(groupEdgeIds(m, cid)).toEqual(groupEdgeIds(m, 'g1'));
  });

  it('a copy back to the ground storey leaves the home implicit', () => {
    const { m, exId, plId } = seed();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    m.extrusions[exId].levelId = 'L1';
    m.profiles[plId].levelId = 'L1';
    createGroup(m, [exId, plId], 'G', 'g1'); // home = L1 (shared member level)
    expect(m.groups.g1.levelId).toBe('L1');

    const cid = copyInstanceToLevel(m, 'g1', LEVEL_0_ID);
    expect(m.groups[cid].levelId).toBeUndefined(); // ground storey = implicit
    expect(groupShowsOnLevel(m, m.groups[cid], LEVEL_0_ID)).toBe(true);
  });
});

describe('component instances — 3D placement (solidPlacements)', () => {
  it('an ungrouped solid is placed once at identity', () => {
    const { m, exId } = seed(); // exId is a top-level solid; plId is a (bodiless) path
    const places = solidPlacements(m);
    expect(places).toEqual([{ extrusionId: exId, groupId: null, position: [0, 0, 0], rotation: 0 }]);
  });

  it("a grouped member is placed under its instance's transform (no Z shift at home)", () => {
    const { m, exId, plId } = seed();
    createGroup(m, [exId, plId], 'G', 'g1'); // origin = min corner [500,500], home = ground
    const places = solidPlacements(m);
    // Only the solid member has a body; the open path contributes none.
    expect(places).toEqual([
      { extrusionId: exId, groupId: 'g1', position: [500, 500, 0], rotation: 0 },
    ]);
  });

  it('a cross-storey copy is lifted to its target storey height', () => {
    const { m, exId, plId } = seed();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    createGroup(m, [exId, plId], 'G', 'g1'); // home = ground (elev 0)
    const cid = copyInstanceToLevel(m, 'g1', 'L1');

    const places = solidPlacements(m);
    const home = places.find((p) => p.groupId === 'g1')!;
    const copy = places.find((p) => p.groupId === cid)!;
    expect(home.position[2]).toBe(0); // original stays on the ground storey
    expect(copy.position[2]).toBe(3000); // copy lifted to L1's elevation
    expect(copy.position.slice(0, 2)).toEqual(home.position.slice(0, 2)); // same plan XY
  });

  it('a linked clone yields a second placement of the same shared member', () => {
    const { m, exId, plId } = seed();
    createGroup(m, [exId, plId], 'G', 'g1');
    const g2 = duplicateAsInstance(m, 'g1', [10000, 0]);

    const places = solidPlacements(m).filter((p) => p.extrusionId === exId);
    expect(places).toHaveLength(2); // one body per instance, same geometry id
    const byGroup = Object.fromEntries(places.map((p) => [p.groupId, p.position]));
    expect(byGroup['g1'][2]).toBe(0);
    expect(byGroup[g2][2]).toBe(0); // same storey → same height
    expect(byGroup[g2][0] - byGroup['g1'][0]).toBe(10000); // offset in plan only
  });
});

// A RevolveSolid as a group member. Its section edges are radius/height
// cross-sections (kept out of the plan-edge machinery), and its axisOrigin is not
// an edge, so grouping must rebase both into the def-local frame and the instance
// transform must carry them back — verified through the footprint's world position.
describe('grouping a revolve', () => {
  const centroid = (ring: Vec2[]): Vec2 => [
    ring.reduce((s, p) => s + p[0], 0) / ring.length,
    ring.reduce((s, p) => s + p[1], 0) / ring.length,
  ];
  const revolveSeed = () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[600, 600], [800, 600], [800, 800], [600, 800]], 'sec');
    const id = createRevolve(m, [{ profileId: pid }], { axisOrigin: [500, 500], axisDir: [0, 1], upright: true });
    return { m, id };
  };

  it('adopts a revolve and preserves its world footprint (axis rebased to local)', () => {
    const { m, id } = revolveSeed();
    const worldBefore = centroid(revolveFootprint(m, m.revolves[id]));
    createGroup(m, [id], 'G', 'g1');
    expect(defMemberIds(m, m.groups.g1)).toEqual([id]);
    expect(groupRevolveIds(m, m.groups.g1)).toEqual([id]);
    // The stored geometry is now def-local; the instance transform carries it back.
    const local = centroid(revolveFootprint(m, m.revolves[id]));
    const world = applyTransform(m.groups.g1.transform, local);
    expect(world[0]).toBeCloseTo(worldBefore[0], 3); // mm-scale; hull re-derivation adds ~1e-5 noise
    expect(world[1]).toBeCloseTo(worldBefore[1], 3);
  });

  it('revolvePlacements: ungrouped at identity, grouped under the instance transform', () => {
    const { m, id } = revolveSeed();
    const top = revolvePlacements(m);
    expect(top).toHaveLength(1);
    expect(top[0]).toMatchObject({ revolveId: id, groupId: null, position: [0, 0, 0], rotation: 0 });
    createGroup(m, [id], 'G', 'g1');
    const placed = revolvePlacements(m);
    expect(placed).toHaveLength(1);
    expect(placed[0].groupId).toBe('g1');
    expect(placed[0].position.slice(0, 2)).toEqual([...m.groups.g1.transform.position]);
  });

  it('ungroup restores the revolve to its original world position', () => {
    const { m, id } = revolveSeed();
    const worldBefore = centroid(revolveFootprint(m, m.revolves[id]));
    createGroup(m, [id], 'G', 'g1');
    ungroup(m, 'g1');
    const worldAfter = centroid(revolveFootprint(m, m.revolves[id]));
    expect(worldAfter[0]).toBeCloseTo(worldBefore[0], 3);
    expect(worldAfter[1]).toBeCloseTo(worldBefore[1], 3);
  });

  it('makeUnique deep-copies a revolve member so linked copies diverge', () => {
    const { m, id } = revolveSeed();
    createGroup(m, [id], 'G', 'g1');
    duplicateAsInstance(m, 'g1', [10000, 0]); // linked: shares the def + revolve id
    makeUnique(m, 'g1');
    const g1Members = defMemberIds(m, m.groups.g1);
    // g1 now owns its own cloned revolve (a different id), and both revolves exist.
    expect(g1Members).toHaveLength(1);
    expect(g1Members[0]).not.toBe(id);
    expect(m.revolves[g1Members[0]]).toBeDefined();
    expect(m.revolves[id]).toBeDefined();
    expect(Object.keys(m.revolves)).toHaveLength(2);
  });

  it('groupableMemberIds / resolveSelectionTargets include a selected revolve', () => {
    const { m, id } = revolveSeed();
    expect(resolveSelectionTargets(m, { edgeIds: [], revolveId: id }).revolveIds).toEqual([id]);
    expect(groupableMemberIds(m, { edgeIds: [], revolveId: id })).toEqual([id]);
  });
});
