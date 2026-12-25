/**
 * Terrain parity audit regressions:
 * - transformSelection moves EVERY terrain sub-part: material region outlines
 *   and mesh-hole rims travelled with the terrain (they were left behind).
 * - terrainSnapCandidates includes hole rims.
 */

import { describe, it, expect } from 'vitest';
import { emptyModel, transformSelection, terrainSnapCandidates, clearTerrainTinCache, type SceneModel } from '../src/core/index';
import { parityFixtures, tinHash } from './terrainTinGolden.parity';

const site = (): SceneModel => {
  const m = emptyModel();
  m.terrains['t'] = {
    id: 't',
    name: 'Site',
    boundary: [
      [0, 0, 0],
      [10000, 0, 0],
      [10000, 10000, 0],
      [0, 10000, 0],
    ],
    points: {},
    contours: {},
    regions: {
      r1: { id: 'r1', materialId: 'mat', outline: [[1000, 1000], [2000, 1000], [2000, 2000]] },
    },
    holes: [
      [
        [4000, 4000, 0],
        [6000, 4000, 0],
        [6000, 6000, 0],
      ],
    ],
  };
  return m;
};

const refs = {
  edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: ['t'], groupIds: [], annotationIds: [], filledRegionIds: [],
};

describe('terrain parity: transforms move every sub-part', () => {
  it('translate carries regions and holes with the terrain', () => {
    const m = site();
    transformSelection(m, refs, { kind: 'translate', dx: 500, dy: -250 });
    const t = m.terrains['t'];
    expect(t.boundary[0]).toEqual([500, -250, 0]);
    expect(t.regions['r1'].outline[0]).toEqual([1500, 750]);
    expect(t.holes![0][0]).toEqual([4500, 3750, 0]);
  });

  it('rotate carries them too (90deg about the origin)', () => {
    const m = site();
    transformSelection(m, refs, { kind: 'rotate', pivot: [0, 0], deg: 90 });
    const t = m.terrains['t'];
    expect(t.holes![0][0][0]).toBeCloseTo(-4000, 6);
    expect(t.holes![0][0][1]).toBeCloseTo(4000, 6);
    expect(t.regions['r1'].outline[0][0]).toBeCloseTo(-1000, 6);
    expect(t.regions['r1'].outline[0][1]).toBeCloseTo(1000, 6);
  });
});

describe('terrain parity: snapping', () => {
  it('hole rims are snap candidates', () => {
    const withHole = terrainSnapCandidates(site());
    const noHole = site();
    delete noHole.terrains['t'].holes;
    expect(withHole.length).toBe(terrainSnapCandidates(noHole).length + 3); // 3 rim segments
  });
});

describe('terrain TIN: byte-identical after the clip-loop extraction (terrain solid ops)', () => {
  // Captured from buildTerrainTin BEFORE clipTrianglesToRegions / terrainBaseMesh
  // were extracted and the TIN cache was added (2026-11-11).
  const PINNED: Record<string, string> = { plain: '7d0e5467', regions: '8f51eb04', holes: '9dd6a2eb' };

  it('terrainMesh + terrainSurfaces hash to the pre-refactor output', () => {
    clearTerrainTinCache();
    const f = parityFixtures();
    for (const [name, t] of Object.entries(f)) expect([name, tinHash(t)]).toEqual([name, PINNED[name]]);
  });

  it('a cached second build returns the same bytes', () => {
    const f = parityFixtures();
    for (const [name, t] of Object.entries(f)) expect([name, tinHash(t)]).toEqual([name, PINNED[name]]);
  });
});
