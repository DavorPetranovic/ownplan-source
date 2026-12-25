/**
 * P7-T5 — view generation (TOE-free clean case): the orthographic elevation
 * projection of a known box yields the expected segment count + extent.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  projectExtrusionElevation,
  projectModelElevation,
  type SceneModel,
  type Id,
} from '../src/core/index';

/** A 4000(x)×3000(y) box, height 2700, optionally on a raised level. */
const box = (levelId?: Id, levelElevation?: number): { m: SceneModel; exId: Id } => {
  const m = emptyModel();
  if (levelId) m.levels[levelId] = { id: levelId, name: 'L', elevation: levelElevation ?? 0 };
  const pid = createPolygonProfile(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = {
    id: exId,
    name: 'S',
    type: 'extrudeRegion',
    outerProfileId: pid,
    holeProfileIds: [],
    height: 2700,
    levelId,
  };
  return { m, exId };
};

const vExtent = (segs: [[number, number], [number, number]][]): [number, number] => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const [a, b] of segs) {
    lo = Math.min(lo, a[1], b[1]);
    hi = Math.max(hi, a[1], b[1]);
  }
  return [lo, hi];
};

describe('elevation projection (P7-T3 clean case)', () => {
  it('a 4-sided box projects to 12 segments (bottom + top ring + 4 verticals)', () => {
    const { m, exId } = box();
    expect(projectExtrusionElevation(m, exId, 'x')).toHaveLength(12);
  });

  it('the vertical extent equals base..base+height', () => {
    const { m, exId } = box();
    expect(vExtent(projectExtrusionElevation(m, exId, 'x'))).toEqual([0, 2700]);
  });

  it("a solid on a raised level projects from its level's elevation", () => {
    const { m, exId } = box('L1', 3000);
    expect(vExtent(projectExtrusionElevation(m, exId, 'x'))).toEqual([3000, 5700]);
  });

  it('front (x) vs side (y) use different horizontal extents', () => {
    const { m } = box();
    const front = projectModelElevation(m, 'x');
    const side = projectModelElevation(m, 'y');
    const hExtent = (segs: [[number, number], [number, number]][]) => {
      let hi = -Infinity;
      for (const [a, b] of segs) hi = Math.max(hi, a[0], b[0]);
      return hi;
    };
    expect(hExtent(front)).toBe(4000); // box width
    expect(hExtent(side)).toBe(3000); // box depth
  });
});
