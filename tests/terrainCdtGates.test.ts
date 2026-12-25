/**
 * The two caller-side steps of src/core/terrain/triangulate.ts that the CDT
 * engine's caps gate (design section 3.6, D19; block terrain-tin-cdt): the
 * hole-centroid filter (`!caps.dropsHoleInteriors`) and conformEdges on the
 * per-triangle region pass (`caps.requiresConformedEdges`). Neither the local
 * golden nor the other terrain tests reach them: cdt2d drops a simple hole by
 * itself, and the region pass needs a vertex on another outline's edge whose
 * neighbours make the unconformed sub-edge non-Delaunay. These cases pin
 * today's behaviour.
 */

import { describe, it, expect } from 'vitest';
import { terrainMesh, terrainSurfaces, sampleTerrainElevation, type Terrain } from '../src/core/index';

const area = (pos: Float32Array, idx: Uint32Array): number => {
  let s = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    s += ((pos[b] - pos[a]) * (pos[c + 1] - pos[a + 1]) - (pos[c] - pos[a]) * (pos[b + 1] - pos[a + 1])) / 2;
  }
  return s;
};

describe('terrain: the CDT caller-side steps', () => {
  it('a hole sharing an edge with the boundary stays void (the hole-centroid filter)', () => {
    // cdt2d exterior:false keeps this hole's inside (one constraint crossing from the outside), so only the
    // centroid filter removes it.
    const t: Terrain = {
      id: 't',
      name: 'Site',
      boundary: [[0, 0, 0], [10_000, 0, 0], [10_000, 10_000, 1000], [0, 10_000, 1000]],
      holes: [[[0, 0, 0], [10_000, 0, 0], [5000, 3000, 300]]],
      points: {},
      contours: {},
      regions: {},
    };
    const mesh = terrainMesh(t);
    expect(mesh).not.toBeNull();
    expect(area(mesh!.positions, mesh!.indices)).toBeCloseTo(100e6 - 15e6, 0);
    expect(sampleTerrainElevation(t, [5000, 1000])).toBeNull();
    expect(sampleTerrainElevation(t, [5000, 6000])).toBeCloseTo(600, 6);
  });

  it('the region pass follows an outline whose corner lies on another outline (conformEdges)', () => {
    // rc's corner (600, 300) lies on ra's bottom edge; rd's corner just below it and rc's just above make the
    // unconformed sub-edge (500, 300)-(600, 300) non-Delaunay, so without conformEdges the cut leaves ra's outline.
    const t: Terrain = {
      id: 'flip',
      name: 'Site',
      boundary: [[0, 0, 0], [2000, 0, 100], [1000, 1500, 200]],
      points: {},
      contours: {},
      regions: {
        ra: { id: 'ra', outline: [[500, 300], [700, 300], [700, 400], [500, 400]], materialId: 'ma' },
        rc: { id: 'rc', outline: [[600, 300], [550, 301], [550, 350]], materialId: 'mc' },
        rd: { id: 'rd', outline: [[550, 299], [540, 250], [560, 250]], materialId: 'md' },
      },
      materialId: 'base',
    };
    const byRegion = new Map(terrainSurfaces(t).map((s) => [s.regionId, area(s.positions, s.indices)]));
    // ra is 200 x 100 mm; rc (later) paints over its 1,225 mm2 inside ra.
    expect(byRegion.get('ra')).toBeCloseTo(20_000 - 1225, 0);
    expect(byRegion.get('rc')).toBeCloseTo(1225, 0);
    expect(byRegion.get('rd')).toBeCloseTo(490, 0);
  });
});
