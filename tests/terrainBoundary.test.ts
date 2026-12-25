/**
 * Dev-note regressions: terrain boundary editing inside the terrain context.
 * The boundary outline is pickable as `boundaryEdge` segments (so its pen /
 * line type can be reached from the plan), its vertices stay the higher-ranked
 * point picks, and empty clicks produce no candidates (the click must NOT be
 * an implicit exit — that is MarqueeOverlay behaviour, core just returns []).
 */

import { describe, it, expect } from 'vitest';
import { emptyModel, pickCandidatesAt, type SceneModel } from '../src/core/index';

const withTerrain = (): SceneModel => {
  const m = emptyModel();
  m.terrains['ter'] = {
    id: 'ter',
    name: 'Site',
    boundary: [
      [0, 0, 0],
      [1000, 0, 100],
      [1000, 1000, 0],
      [0, 1000, 0],
    ],
    points: {},
    contours: {},
    regions: {},
  };
  return m;
};

describe('terrain boundary picking (inside the terrain context)', () => {
  it('a point near a boundary segment yields a boundaryEdge candidate', () => {
    const m = withTerrain();
    // Near the middle of the bottom segment (index 0: [0,0] -> [1000,0]).
    const ranked = pickCandidatesAt(m, [500, 30], 60, null, 'ter');
    const edge = ranked.find((r) => r.candidate.kind === 'boundaryEdge');
    expect(edge?.candidate).toEqual({ kind: 'boundaryEdge', terrainId: 'ter', index: 0 });
  });

  it('a boundary vertex out-ranks the segment at a corner', () => {
    const m = withTerrain();
    const ranked = pickCandidatesAt(m, [10, 10], 60, null, 'ter');
    expect(ranked[0]?.candidate).toEqual({ kind: 'boundaryPoint', terrainId: 'ter', index: 0 });
    // The segment is still reachable via Tab (later in the list).
    expect(ranked.some((r) => r.candidate.kind === 'boundaryEdge')).toBe(true);
  });

  it('empty surface area yields no candidates (no implicit exit from core)', () => {
    const m = withTerrain();
    const ranked = pickCandidatesAt(m, [500, 500], 60, null, 'ter');
    expect(ranked).toEqual([]);
  });
});
