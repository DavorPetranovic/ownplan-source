/**
 * Dev-note regressions (round 2):
 * 1. Copies made inside an open group must become members of that group
 *    (`cloneAndTransform` with `intoGroupId`), including a zero-delta
 *    duplicate-in-place of a polyline.
 * 2. A link driving an edge that belongs to a polyline (openPath profile) must
 *    heal the corners with its neighbour edges — healing was closed-profile
 *    only, leaving linked polyline corners hanging open.
 */

import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createOpenPathProfile,
  createGroup,
  defMemberIds,
  cloneAndTransform,
  resolveModel,
  translateEdgeShared,
  LEVEL_0_ID,
  type SelectionRefs,
} from '../src/core/index';

const refsWith = (partial: Partial<SelectionRefs>): SelectionRefs => ({
  edgeIds: [],
  extrusionIds: [],
  revolveIds: [],
  wallIds: [],
  terrainIds: [],
  groupIds: [],
  annotationIds: [],
  filledRegionIds: [],
  ...partial,
});

describe('copies made inside an open group join the group', () => {
  it('a zero-delta polyline copy is created and adopted into the def (as its profile)', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'PL');
    const gid = createGroup(m, [pid], 'G');
    const edgeIds = m.profiles[pid].edgeIds;

    const pasted = cloneAndTransform(
      m,
      refsWith({ edgeIds: [...edgeIds] }),
      { kind: 'translate', dx: 0, dy: 0 },
      LEVEL_0_ID,
      gid,
    );

    // The clone exists (2 fresh edges, one fresh profile) at the same coords.
    expect(pasted.edgeIds).toHaveLength(2);
    const clonePid = m.edges[pasted.edgeIds[0]].profileId!;
    expect(clonePid).not.toBe(pid);
    expect(m.profiles[clonePid].type).toBe('openPath');
    expect(m.edges[pasted.edgeIds[0]].start).toEqual([0, 0]);

    // ...and the group def adopted the clone's PROFILE (not bare edges).
    const members = defMemberIds(m, m.groups[gid]);
    expect(members).toContain(pid);
    expect(members).toContain(clonePid);
    for (const id of pasted.edgeIds) expect(members).not.toContain(id);
  });

  it('with no group context the clone stays top-level (def untouched)', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'PL');
    const gid = createGroup(m, [pid], 'G');
    const before = defMemberIds(m, m.groups[gid]).length;

    cloneAndTransform(
      m,
      refsWith({ edgeIds: [...m.profiles[pid].edgeIds] }),
      { kind: 'translate', dx: 500, dy: 0 },
      LEVEL_0_ID,
      null,
    );
    expect(defMemberIds(m, m.groups[gid])).toHaveLength(before);
  });
});

describe('link-driven polyline corner healing', () => {
  it('moving the reference closes the corner between the dependent and its neighbour', () => {
    const m = emptyModel();
    // L-shaped polyline: e0 along y=0, e1 up the right side.
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'PL');
    const [e0, e1] = m.profiles[pid].edgeIds;
    // Loose reference edge below, driving e0 at a parallel offset.
    m.edges['ref'] = { id: 'ref', start: [0, -500], end: [1000, -500] };
    m.links['L'] = {
      id: 'L',
      type: 'parallelOffset',
      referenceEdgeId: 'ref',
      dependentEdgeId: e0,
      distance: 500,
      side: 'left',
    };

    const base = resolveModel(m);
    // Corner intact at the fixed point.
    expect(base.edges[e0].end).toEqual(base.edges[e1].start);

    // Drag the reference down 300: e0 must follow, and the shared corner with
    // e1 must close again (e1's start rides down; its far end stays put).
    const moved = translateEdgeShared(structuredClone(base), 'ref', 0, -300);
    const solved = resolveModel(moved);
    expect(solved.edges[e0].start[1]).toBeCloseTo(-300);
    expect(solved.edges[e0].end[0]).toBeCloseTo(solved.edges[e1].start[0]);
    expect(solved.edges[e0].end[1]).toBeCloseTo(solved.edges[e1].start[1]);
    expect(solved.edges[e1].end).toEqual([1000, 1000]); // free end untouched
  });

  it('an open run leaves its free ends free (no phantom wrap joint)', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'PL'); // single segment
    const [e0] = m.profiles[pid].edgeIds;
    m.edges['ref'] = { id: 'ref', start: [0, -500], end: [1000, -500] };
    m.links['L'] = {
      id: 'L',
      type: 'parallelOffset',
      referenceEdgeId: 'ref',
      dependentEdgeId: e0,
      distance: 500,
      side: 'left',
    };
    const base = resolveModel(m);
    const moved = translateEdgeShared(structuredClone(base), 'ref', 0, -300);
    const solved = resolveModel(moved);
    // The lone segment follows the reference; nothing else to heal, no crash.
    expect(solved.edges[e0].start[1]).toBeCloseTo(-300);
    expect(solved.edges[e0].end[1]).toBeCloseTo(-300);
  });
});
