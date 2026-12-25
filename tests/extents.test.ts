/**
 * `modelPlanBounds` — the world-mm extent of everything drawn in the plan, used
 * by "zoom extents". Covers the empty case, walls + edges, and that a group's
 * transform is baked into the bounds (grouped geometry is stored local).
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  createPolygonProfile,
  createOpenPathProfile,
  createGroup,
  modelPlanBounds,
} from '../src/core/index';

describe('modelPlanBounds', () => {
  it('is null for a model with nothing to frame', () => {
    expect(modelPlanBounds(emptyModel())).toBeNull();
  });

  it('encloses a wall baseline', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [1000, 500]], 'W', { thickness: 200 });
    expect(modelPlanBounds(m)).toEqual({ minX: 0, minY: 0, maxX: 1000, maxY: 500 });
  });

  it('unions edges and walls', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [1000, 0]], 'W', { thickness: 200 });
    createPolygonProfile(m, [[2000, 2000], [3000, 2000], [3000, 3000], [2000, 3000]], 'P');
    expect(modelPlanBounds(m)).toEqual({ minX: 0, minY: 0, maxX: 3000, maxY: 3000 });
  });

  it('bakes a group transform into the bounds (grouped edges are stored local)', () => {
    const m = emptyModel();
    // Open paths are valid group members (closed profiles need an extrusion).
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'P');
    const gid = createGroup(m, [pid], 'G');
    // Grouping preserves world position, so the extent is unchanged.
    expect(modelPlanBounds(m)).toEqual({ minX: 0, minY: 0, maxX: 1000, maxY: 1000 });
    // Translating the group must move the extent by the same vector.
    m.groups[gid].transform.position[0] += 5000;
    expect(modelPlanBounds(m)).toEqual({ minX: 5000, minY: 0, maxX: 6000, maxY: 1000 });
  });
});
