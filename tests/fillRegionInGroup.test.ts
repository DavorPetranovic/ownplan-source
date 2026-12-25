/**
 * Filled regions as group members (dev note: "fill region drawn inside of a group
 * is created outside of the group"). A region drawn while a group is open becomes
 * a member: its geometry lives in the group's local frame, moves with the group,
 * bakes back on ungroup, and deep-copies on Make Unique.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createFilledRegion,
  createGroup,
  duplicateAsInstance,
  makeUnique,
  ungroup,
  addMemberToDef,
  defMemberIds,
  groupOfMember,
  groupOfEdge,
  memberEdgeIds,
  groupFilledRegionIds,
  filledRegionEdgeIds,
  makeId,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { createDrawSlice } from '@state/slices/draw';

/** Add a square solid, returning its id. */
const addSolid = (m: SceneModel, ox = 0): Id => {
  const pid = createPolygonProfile(m, [[ox, 0], [ox + 1000, 0], [ox + 1000, 1000], [ox, 1000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = { id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000 };
  return exId;
};

const SQUARE: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]];

describe('filled region as a group member (core)', () => {
  it('memberEdgeIds / groupOfMember / groupOfEdge recognise a region member', () => {
    const m = emptyModel();
    const exId = addSolid(m, 0);
    const gid = createGroup(m, [exId], 'G');
    const frId = createFilledRegion(m, SQUARE, 'FR', {});
    addMemberToDef(m, m.groups[gid], frId);

    expect(groupFilledRegionIds(m, m.groups[gid])).toContain(frId);
    expect(defMemberIds(m, m.groups[gid])).toContain(frId);
    expect(groupOfMember(m, frId)?.id).toBe(gid);

    const frEdges = filledRegionEdgeIds(m, frId);
    expect(memberEdgeIds(m, frId)).toEqual(frEdges);
    // A region member's edge routes back to the owning group.
    expect(groupOfEdge(m, frEdges[0])?.id).toBe(gid);
  });

  it('ungroup bakes a region member back to world by the group transform', () => {
    const m = emptyModel();
    const exId = addSolid(m, 0);
    // Group at a non-zero origin so the bake is observable.
    const gid = createGroup(m, [exId], 'G');
    const frId = createFilledRegion(m, [[10, 20], [1010, 20], [1010, 1020], [10, 1020]], 'FR', {});
    addMemberToDef(m, m.groups[gid], frId);
    const [ox, oy] = m.groups[gid].transform.position;
    const edge0 = filledRegionEdgeIds(m, frId)[0];
    const before = m.edges[edge0].start.slice() as [number, number];

    ungroup(m, gid);
    // The region survives ungroup and its edge is shifted by the group origin.
    expect(m.filledRegions[frId]).toBeTruthy();
    expect(m.edges[edge0].start[0]).toBeCloseTo(before[0] + ox);
    expect(m.edges[edge0].start[1]).toBeCloseTo(before[1] + oy);
  });

  it('makeUnique deep-copies a region member into fresh ids', () => {
    const m = emptyModel();
    const exId = addSolid(m, 0);
    const gid = createGroup(m, [exId], 'G');
    const frId = createFilledRegion(m, SQUARE, 'FR', {});
    addMemberToDef(m, m.groups[gid], frId);
    // A linked instance shares the def; making one unique must clone the region.
    const gid2 = duplicateAsInstance(m, gid);
    makeUnique(m, gid2);

    const members2 = defMemberIds(m, m.groups[gid2]);
    const frMembers2 = members2.filter((id) => m.filledRegions[id]);
    expect(frMembers2).toHaveLength(1);
    expect(frMembers2[0]).not.toBe(frId); // a fresh region id
    expect(m.filledRegions[frMembers2[0]]).toBeTruthy();
    // The clone owns its own profiles (not shared with the original).
    expect(m.filledRegions[frMembers2[0]].outerProfileId).not.toBe(m.filledRegions[frId].outerProfileId);
  });
});

describe('drawing a filled region inside an open group (store)', () => {
  const harness = (model: SceneModel) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = { model, activeGroupId: null, activeLevelId: 'level-0', workingRenovationStatus: 'existing', draw: null };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const set = (patch: any) => (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
    const get = () => state;
    const commit = (fn: (m: SceneModel) => SceneModel) => { state.model = fn(structuredClone(state.model)); };
    Object.assign(state, createDrawSlice(set, get, commit));
    return { get, set, state: () => state };
  };

  it('adds the new region to the open group (not top level)', () => {
    const m = emptyModel();
    const exId = addSolid(m, 0);
    const gid = createGroup(m, [exId], 'G');
    const h = harness(m);
    h.set({ activeGroupId: gid });

    h.get().startDrawFilledRegion();
    h.get().addDrawPoint([0, 0]);
    h.get().addDrawPoint([1000, 0]);
    h.get().addDrawPoint([1000, 1000]);
    h.get().closeDraw();

    const model = h.state().model;
    const frIds = Object.keys(model.filledRegions);
    expect(frIds).toHaveLength(1);
    const frId = frIds[0];
    // It landed inside the group, and carries no own level (the group governs it).
    expect(defMemberIds(model, model.groups[gid])).toContain(frId);
    expect(model.filledRegions[frId].levelId).toBeUndefined();
  });

  it('at top level the region is NOT a group member', () => {
    const m = emptyModel();
    const exId = addSolid(m, 0);
    const gid = createGroup(m, [exId], 'G');
    const h = harness(m); // activeGroupId stays null

    h.get().startDrawFilledRegion();
    h.get().addDrawPoint([0, 0]);
    h.get().addDrawPoint([1000, 0]);
    h.get().addDrawPoint([1000, 1000]);
    h.get().closeDraw();

    const model = h.state().model;
    const frId = Object.keys(model.filledRegions)[0];
    expect(defMemberIds(model, model.groups[gid])).not.toContain(frId);
    expect(model.filledRegions[frId].levelId).toBe('level-0'); // pinned to the active storey
  });
});
