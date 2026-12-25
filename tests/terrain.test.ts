import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  terrainMesh,
  terrainMeshes,
  terrainSurfaces,
  sampleTerrainElevation,
  pointInPolygon,
  serializeModel,
  deserializeModel,
  type Terrain,
  type TerrainSurface,
  type Vec3,
} from '@core/index';

/** Build a terrain with a square boundary plus optional contours / spots / regions. */
const makeTerrain = (
  boundary: Vec3[],
  opts: {
    contours?: Vec3[][];
    points?: Vec3[];
    regions?: { outline: [number, number][]; materialId: string }[];
  } = {},
): Terrain => {
  const contours: Terrain['contours'] = {};
  (opts.contours ?? []).forEach((pts, i) => {
    contours[`c${i}`] = { id: `c${i}`, points: pts };
  });
  const points: Terrain['points'] = {};
  (opts.points ?? []).forEach((p, i) => {
    points[`p${i}`] = { id: `p${i}`, position: p };
  });
  const regions: Terrain['regions'] = {};
  (opts.regions ?? []).forEach((r, i) => {
    regions[`r${i}`] = { id: `r${i}`, outline: r.outline, materialId: r.materialId };
  });
  return { id: 't1', name: 'T', boundary, points, contours, regions };
};

const SQUARE: Vec3[] = [
  [0, 0, 0],
  [10000, 0, 0],
  [10000, 10000, 0],
  [0, 10000, 0],
];

/** Count how many triangles reference each undirected edge. */
const edgeCounts = (indices: Uint32Array): Map<string, number> => {
  const counts = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]];
    for (let e = 0; e < 3; e++) {
      const a = tri[e];
      const b = tri[(e + 1) % 3];
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
};

describe('terrainMesh', () => {
  it('triangulates a flat boundary into a manifold surface', () => {
    const mesh = terrainMesh(makeTerrain(SQUARE));
    expect(mesh).not.toBeNull();
    const { positions, indices } = mesh!;

    // Indices in range; all elevations flat at 0.
    const vertCount = positions.length / 3;
    for (const idx of indices) expect(idx).toBeLessThan(vertCount);
    for (let i = 2; i < positions.length; i += 3) expect(positions[i]).toBe(0);

    // Manifold: every edge shared by exactly 1 (border) or 2 (interior) triangles.
    const counts = edgeCounts(indices);
    const border = [...counts.values()].filter((c) => c === 1).length;
    for (const c of counts.values()) expect(c === 1 || c === 2).toBe(true);
    // A square has 4 border edges.
    expect(border).toBe(4);
  });

  it('preserves a spot height as a peak shared by several triangles', () => {
    const mesh = terrainMesh(makeTerrain(SQUARE, { points: [[5000, 5000, 3000]] }))!;
    const { positions, indices } = mesh;

    // The peak vertex (z=3000) survives.
    let peak = -1;
    for (let i = 0; i < positions.length; i += 3) {
      if (positions[i] === 5000 && positions[i + 1] === 5000 && positions[i + 2] === 3000) {
        peak = i / 3;
      }
    }
    expect(peak).toBeGreaterThanOrEqual(0);

    // It is shared by at least 3 triangles (a fan around the centre).
    let uses = 0;
    for (let i = 0; i < indices.length; i += 3) {
      if (indices[i] === peak || indices[i + 1] === peak || indices[i + 2] === peak) uses++;
    }
    expect(uses).toBeGreaterThanOrEqual(3);
  });

  it('honours a contour as a break-line (its segment is a triangle edge)', () => {
    const contour: Vec3[] = [
      [2000, 5000, 1000],
      [8000, 5000, 1000],
    ];
    const mesh = terrainMesh(makeTerrain(SQUARE, { contours: [contour] }))!;
    const { positions, indices } = mesh;

    const find = (p: Vec3): number => {
      for (let i = 0; i < positions.length; i += 3) {
        if (positions[i] === p[0] && positions[i + 1] === p[1]) return i / 3;
      }
      return -1;
    };
    const a = find(contour[0]);
    const b = find(contour[1]);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThanOrEqual(0);

    const counts = edgeCounts(indices);
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    expect(counts.has(key)).toBe(true);
  });

  it('lifts a raised boundary vertex into the surface', () => {
    // A boundary corner set above 0 must carry its elevation into the TIN.
    const raised: Vec3[] = [
      [0, 0, 2500],
      [10000, 0, 0],
      [10000, 10000, 0],
      [0, 10000, 0],
    ];
    const { positions } = terrainMesh(makeTerrain(raised))!;
    let found = false;
    for (let i = 0; i < positions.length; i += 3) {
      if (positions[i] === 0 && positions[i + 1] === 0) {
        expect(positions[i + 2]).toBe(2500);
        found = true;
      }
    }
    expect(found).toBe(true);
  });

  it('shares a vertex where a contour meets the boundary (T-junction)', () => {
    // Contour from the centre to a point on the bottom boundary edge ([5000,0]).
    // The boundary edge must be split there so the touch point is one shared
    // vertex — otherwise it is a vertex on a constraint edge and no surface builds.
    const contour: Vec3[] = [
      [5000, 5000, 1000],
      [5000, 0, 1000],
    ];
    const mesh = terrainMesh(makeTerrain(SQUARE, { contours: [contour] }));
    expect(mesh).not.toBeNull();
    const { positions, indices } = mesh!;

    // The touch point survives at the contour's elevation (boundary rises to it).
    let touch = -1;
    for (let i = 0; i < positions.length; i += 3) {
      if (positions[i] === 5000 && positions[i + 1] === 0) {
        expect(positions[i + 2]).toBe(1000);
        touch = i / 3;
      }
    }
    expect(touch).toBeGreaterThanOrEqual(0);

    // It is shared: used by ≥2 triangles, and the surface stays manifold.
    let uses = 0;
    for (let i = 0; i < indices.length; i += 3) {
      if (indices[i] === touch || indices[i + 1] === touch || indices[i + 2] === touch) uses++;
    }
    expect(uses).toBeGreaterThanOrEqual(2);
    for (const c of edgeCounts(indices).values()) expect(c === 1 || c === 2).toBe(true);
  });

  it('clips triangles outside the boundary (exterior:false)', () => {
    // A spot point well outside the square must not produce exterior triangles.
    const mesh = terrainMesh(makeTerrain(SQUARE, { points: [[20000, 20000, 0]] }))!;
    const { positions, indices } = mesh;
    const ring = SQUARE.map((p) => [p[0], p[1]] as [number, number]);
    for (let i = 0; i < indices.length; i += 3) {
      const ia = indices[i] * 3;
      const ib = indices[i + 1] * 3;
      const ic = indices[i + 2] * 3;
      const cx = (positions[ia] + positions[ib] + positions[ic]) / 3;
      const cy = (positions[ia + 1] + positions[ib + 1] + positions[ic + 1]) / 3;
      expect(pointInPolygon([cx, cy], ring)).toBe(true);
    }
  });

  it('interpolates elevation within a triangle (sampleTerrainElevation)', () => {
    const terrain = makeTerrain(SQUARE, { points: [[5000, 5000, 4000]] });
    // Midway from corner (0,0,0) to peak (5000,5000,4000) → ~2000.
    const z = sampleTerrainElevation(terrain, [2500, 2500]);
    expect(z).not.toBeNull();
    expect(z!).toBeCloseTo(2000, 3);
    // Outside the boundary → null.
    expect(sampleTerrainElevation(terrain, [-100, -100])).toBeNull();
  });

  it('returns null for a degenerate boundary', () => {
    expect(terrainMesh(makeTerrain([[0, 0, 0], [1, 0, 0]]))).toBeNull();
  });

  it('terrainMeshes builds one mesh per terrain in the model', () => {
    const m = emptyModel();
    const t = makeTerrain(SQUARE);
    m.terrains[t.id] = t;
    const meshes = terrainMeshes(m);
    expect(Object.keys(meshes)).toEqual([t.id]);
  });
});

/** Centroids (plan XY) of every triangle in a surface. */
const triCentroids = (s: TerrainSurface): [number, number][] => {
  const out: [number, number][] = [];
  for (let i = 0; i < s.indices.length; i += 3) {
    const a = s.indices[i] * 3;
    const b = s.indices[i + 1] * 3;
    const c = s.indices[i + 2] * 3;
    out.push([
      (s.positions[a] + s.positions[b] + s.positions[c]) / 3,
      (s.positions[a + 1] + s.positions[b + 1] + s.positions[c + 1]) / 3,
    ]);
  }
  return out;
};

/** The draped Z of the first vertex at plan (x, y) in a shared position buffer. */
const zAt = (positions: Float32Array, x: number, y: number): number | null => {
  for (let i = 0; i < positions.length; i += 3) {
    if (Math.abs(positions[i] - x) < 1 && Math.abs(positions[i + 1] - y) < 1) return positions[i + 2];
  }
  return null;
};

/** Barycentric elevation of a mesh (indexed or soup) at plan (x, y), or null. */
const sampleMesh = (mesh: { positions: Float32Array; indices: Uint32Array }, x: number, y: number): number | null => {
  const { positions, indices } = mesh;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3;
    const b = indices[i + 1] * 3;
    const c = indices[i + 2] * 3;
    const det = (positions[b + 1] - positions[c + 1]) * (positions[a] - positions[c]) +
      (positions[c] - positions[b]) * (positions[a + 1] - positions[c + 1]);
    if (det === 0) continue;
    const l1 = ((positions[b + 1] - positions[c + 1]) * (x - positions[c]) +
      (positions[c] - positions[b]) * (y - positions[c + 1])) / det;
    const l2 = ((positions[c + 1] - positions[a + 1]) * (x - positions[c]) +
      (positions[a] - positions[c]) * (y - positions[c + 1])) / det;
    const l3 = 1 - l1 - l2;
    if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) {
      return l1 * positions[a + 2] + l2 * positions[b + 2] + l3 * positions[c + 2];
    }
  }
  return null;
};

describe('terrainSurfaces (material regions)', () => {
  const REGION: [number, number][] = [
    [2000, 2000],
    [8000, 2000],
    [8000, 8000],
    [2000, 8000],
  ];

  it('with no regions, returns one base surface covering the whole boundary', () => {
    const surfaces = terrainSurfaces(makeTerrain(SQUARE));
    expect(surfaces).toHaveLength(1);
    expect(surfaces[0].materialId).toBeNull();
    // The base surface is the whole TIN: same triangle count as terrainMesh.
    expect(surfaces[0].indices.length).toBe(terrainMesh(makeTerrain(SQUARE))!.indices.length);
  });

  it('splits the surface along a region outline and assigns its material', () => {
    const t = makeTerrain(SQUARE, { regions: [{ outline: REGION, materialId: 'mat-grass' }] });
    const surfaces = terrainSurfaces(t);
    const mats = surfaces.map((s) => s.materialId);
    expect(mats).toContain('mat-grass');
    expect(mats).toContain(null);

    // Every grass triangle's centroid is inside the region; every base one outside.
    const grass = surfaces.find((s) => s.materialId === 'mat-grass')!;
    const base = surfaces.find((s) => s.materialId === null)!;
    expect(grass.indices.length).toBeGreaterThan(0);
    for (const c of triCentroids(grass)) expect(pointInPolygon(c, REGION)).toBe(true);
    for (const c of triCentroids(base)) expect(pointInPolygon(c, REGION)).toBe(false);

    // The region split adds triangles vs. the plain (no-region) surface.
    const plain = terrainMesh(makeTerrain(SQUARE))!.indices.length / 3;
    const split = (grass.indices.length + base.indices.length) / 3;
    expect(split).toBeGreaterThan(plain);
  });

  it('drapes region outline vertices onto the (sloped) surface, not Z=0', () => {
    // A ramp rising 0→1000 along +Y (the two far corners are at Z=1000).
    const ramp: Vec3[] = [
      [0, 0, 0],
      [10000, 0, 0],
      [10000, 10000, 1000],
      [0, 10000, 1000],
    ];
    const t = makeTerrain(ramp, { regions: [{ outline: REGION, materialId: 'mat-grass' }] });
    const grass = terrainSurfaces(t).find((s) => s.materialId === 'mat-grass')!;
    // The +Y outline edge (y=8000) drapes to ~800mm, matching the surface sampler.
    const expected = sampleTerrainElevation(t, [8000, 8000])!;
    expect(expected).toBeGreaterThan(100);
    expect(zAt(grass.positions, 8000, 8000)).toBeCloseTo(expected, 3);
    // …and the near edge (y=2000) sits lower than the far edge (genuine drape).
    expect(zAt(grass.positions, 2000, 2000)!).toBeLessThan(zAt(grass.positions, 8000, 8000)!);
  });

  it('preserves the base surface elevation when a region is added (cut, not re-triangulated)', () => {
    // A saddle: opposite corners high/low, so the two diagonal triangulations give
    // *different* surfaces. Re-triangulating with the outline (the old bug) could
    // flip the diagonal and move the surface; clipping into the fixed base mesh
    // must not — every sampled elevation has to match the contour/point TIN.
    const saddle: Vec3[] = [
      [0, 0, 0],
      [10000, 0, 1000],
      [10000, 10000, 0],
      [0, 10000, 1000],
    ];
    const plain = terrainMesh(makeTerrain(saddle))!;
    const split = terrainMesh(makeTerrain(saddle, { regions: [{ outline: REGION, materialId: 'mat-grass' }] }))!;
    for (const [x, y] of [[3000, 3000], [5000, 4000], [7000, 6000], [4000, 7000], [6000, 5000]]) {
      const base = sampleMesh(plain, x, y);
      const cut = sampleMesh(split, x, y);
      expect(cut).not.toBeNull();
      expect(cut!).toBeCloseTo(base!, 3);
    }
  });

  it('keeps the plain surface (fail-soft) when a region outline is degenerate', () => {
    const t = makeTerrain(SQUARE, { regions: [{ outline: [[2000, 2000]], materialId: 'mat-grass' }] });
    const surfaces = terrainSurfaces(t);
    // A < 3-vertex outline is ignored: only the base surface remains.
    expect(surfaces.map((s) => s.materialId)).toEqual([null]);
  });

  it('keeps region identity per slice — two same-material regions stay separate', () => {
    // Two disjoint regions sharing one material: the 3D renderer needs the
    // owning region per slice (its own renovation status), so they must NOT
    // merge into one per-material bucket (dev-note fix: a demolition region
    // was neither hidden nor tinted in 3D).
    const t = makeTerrain(SQUARE, {
      regions: [
        { outline: [[1000, 1000], [4000, 1000], [4000, 4000], [1000, 4000]], materialId: 'mat-grass' },
        { outline: [[6000, 6000], [9000, 6000], [9000, 9000], [6000, 9000]], materialId: 'mat-grass' },
      ],
    });
    const surfaces = terrainSurfaces(t);
    const regionIds = surfaces.map((s) => s.regionId).sort();
    expect(regionIds).toEqual([null, 'r0', 'r1']);
    // Each region slice carries its material; the base slice carries none.
    for (const s of surfaces) {
      expect(s.materialId).toBe(s.regionId === null ? null : 'mat-grass');
      expect(s.indices.length).toBeGreaterThan(0);
    }
  });
});

describe('terrain persistence', () => {
  it('round-trips a terrain through serialize/deserialize', () => {
    const m = emptyModel();
    const t = makeTerrain(SQUARE, {
      contours: [[[2000, 5000, 1000], [8000, 5000, 1000]]],
      points: [[5000, 5000, 3000]],
      regions: [{ outline: [[2000, 2000], [8000, 2000], [8000, 8000], [2000, 8000]], materialId: 'mat-default' }],
    });
    m.terrains[t.id] = t;
    const back = deserializeModel(serializeModel(m));
    // v30 migration mints an outline profile of real edges for each region; the
    // profile's edge ring must match the stored outline exactly.
    const backRegion = Object.values(back.terrains[t.id].regions)[0];
    expect(backRegion.outlineProfileId).toBeTruthy();
    const profile = back.profiles[backRegion.outlineProfileId!];
    expect(profile.type).toBe('closedProfile');
    expect(profile.edgeIds.map((id) => back.edges[id].start)).toEqual(backRegion.outline);
    // Everything else round-trips untouched.
    const cleaned = structuredClone(back.terrains);
    for (const ct of Object.values(cleaned))
      for (const r of Object.values(ct.regions)) delete r.outlineProfileId;
    expect(cleaned).toEqual(m.terrains);
  });

  it('defaults terrains to {} for a pre-v5 file', () => {
    const legacy = JSON.stringify({ version: 4, edges: {}, profiles: {} });
    const back = deserializeModel(legacy);
    expect(back.terrains).toEqual({});
  });

  it('backfills regions:{} on a pre-v19 terrain', () => {
    const legacy = JSON.stringify({
      version: 18,
      edges: {},
      profiles: {},
      terrains: { t1: { id: 't1', name: 'T', boundary: SQUARE, points: {}, contours: {} } },
    });
    const back = deserializeModel(legacy);
    expect(back.terrains['t1'].regions).toEqual({});
  });
});
