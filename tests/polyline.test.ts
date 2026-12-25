/**
 * Open paths (standalone 2D polylines). Unlike a region, an open path is just a
 * profile of edges with no wrap and no extrusion. It carries its own `levelId`
 * so the per-level plan filter (`edgeIdsOnLevel`) shows it on the right storey,
 * and it round-trips through persistence. An `allLevels` open path shows on every
 * storey instead of just its home level.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createOpenPathProfile,
  pickCandidatesAt,
  edgeIdsOnLevel,
  edgeLevelId,
  serializeModel,
  deserializeModel,
  LEVEL_0_ID,
  SCHEMA_VERSION,
} from '../src/core/index';

describe('open paths (polylines)', () => {
  it('builds n-1 edges with no wrap back to the start', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'PL');
    const prof = m.profiles[pid];
    expect(prof.type).toBe('openPath');
    expect(prof.edgeIds).toHaveLength(2); // 3 points → 2 segments (a closed loop would be 3)
    expect(m.edges[prof.edgeIds[0]].start).toEqual([0, 0]);
    expect(m.edges[prof.edgeIds[1]].end).toEqual([1000, 1000]); // ends at the last point
  });

  it('the plan level filter scopes an open path to its storey', () => {
    const m = emptyModel();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    const ground = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'G', LEVEL_0_ID);
    const upper = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'U', 'L1');
    const gEdge = m.profiles[ground].edgeIds[0];
    const uEdge = m.profiles[upper].edgeIds[0];

    const onGround = edgeIdsOnLevel(m, LEVEL_0_ID);
    const onUpper = edgeIdsOnLevel(m, 'L1');
    expect(onGround.has(gEdge)).toBe(true);
    expect(onGround.has(uEdge)).toBe(false);
    expect(onUpper.has(uEdge)).toBe(true);
    expect(onUpper.has(gEdge)).toBe(false);
    expect(edgeLevelId(m, uEdge)).toBe('L1');
  });

  it('an `allLevels` open path shows on every storey, not just its home', () => {
    const m = emptyModel();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'Grid', 'L1');
    m.profiles[pid].allLevels = true;
    const e = m.profiles[pid].edgeIds[0];
    expect(edgeIdsOnLevel(m, 'L1').has(e)).toBe(true); // its home
    expect(edgeIdsOnLevel(m, LEVEL_0_ID).has(e)).toBe(true); // and every other storey
  });

  it('a level-less open path is treated as ground (level-0)', () => {
    const m = emptyModel();
    const e = m.profiles[createOpenPathProfile(m, [[0, 0], [1000, 0]], 'PL')].edgeIds[0];
    expect(edgeIdsOnLevel(m, LEVEL_0_ID).has(e)).toBe(true);
    expect(edgeLevelId(m, e)).toBe(LEVEL_0_ID);
  });

  it('a click on a segment picks the whole polyline (its edges stay Tab-reachable)', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'PL');
    // Hover just off the first segment (0,0)→(1000,0).
    const ranked = pickCandidatesAt(m, [500, 5], 50, null);
    // The whole path is the no-Tab default (the most-specific pick away from a corner).
    expect(ranked[0]?.candidate).toEqual({ kind: 'openPath', id: pid });
    // The individual segment is still in the list (Tab drills into it).
    const segEdge = m.profiles[pid].edgeIds[0];
    expect(ranked.some((r) => r.candidate.kind === 'edge' && r.candidate.id === segEdge)).toBe(true);
  });

  it('a shared corner (vertex) still out-ranks the whole polyline', () => {
    const m = emptyModel();
    createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'PL');
    // Hover the elbow vertex at (1000,0) where two segments meet.
    const ranked = pickCandidatesAt(m, [1000, 0], 50, null);
    expect(ranked[0]?.candidate.kind).toBe('vertex');
    expect(ranked.some((r) => r.candidate.kind === 'openPath')).toBe(true);
  });

  it('round-trips: type + levelId + allLevels survive serialize', () => {
    const m = emptyModel();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'PL', 'L1');
    m.profiles[pid].allLevels = true;
    const back = deserializeModel(serializeModel(m));
    expect(back.profiles[pid].type).toBe('openPath');
    expect(back.profiles[pid].levelId).toBe('L1');
    expect(back.profiles[pid].allLevels).toBe(true);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
  });
});
