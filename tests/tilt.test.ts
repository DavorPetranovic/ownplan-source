/**
 * Tilted extrusions (v59, hinge + lean): `Extrusion.tilt`
 * leans a solid about a horizontal hinge line, baked into `buildExtrusionMesh`
 * output (§6 of the design doc) so every downstream consumer (render, HLR,
 * shadows, booleans, picking) sees a plain world-space mesh with no special
 * casing.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  buildExtrusionMesh,
  extrudeOutline,
  tiltMeshInPlace,
  transformSelection,
  serializeModel,
  deserializeModel,
  type SceneModel,
  type SelectionRefs,
  type Id,
  type MeshData,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';
import { createParametersSlice } from '@state/slices/parameters';
import { hlrPlanSegments } from '../src/render/projection/hlr';
import { projectExtrusionElevation } from '@core/index';

const SQUARE: Vec2[] = [
  [0, 0],
  [1000, 0],
  [1000, 1000],
  [0, 1000],
];

const EMPTY_REFS: SelectionRefs = {
  edgeIds: [],
  extrusionIds: [],
  revolveIds: [],
  wallIds: [],
  terrainIds: [],
  groupIds: [],
  annotationIds: [],
  filledRegionIds: [],
};

/** Every mesh vertex as [x, y, z] triples. */
const points = (mesh: MeshData): [number, number, number][] => {
  const out: [number, number, number][] = [];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    out.push([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]);
  }
  return out;
};

/**
 * True if every edge is referenced exactly twice, once per winding — the
 * closed-solid invariant from the GDL solid-body memory (signed edge refs).
 * Keyed by **rounded vertex position**, not raw index: `extrudeOutline`'s cap
 * and wall pieces are separate triangle soups that meet at coincident
 * positions but never share an index buffer slot, so an index-keyed check
 * would see every seam as two orphaned half-edges instead of one closed one.
 */
const isWatertight = (mesh: MeshData): boolean => {
  const posKey = (i: number): string =>
    `${mesh.positions[i].toFixed(3)},${mesh.positions[i + 1].toFixed(3)},${mesh.positions[i + 2].toFixed(3)}`;
  const counts = new Map<string, number>();
  const edgeKey = (p: string, q: string) => `${p}|${q}`;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const keys = [mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]].map((idx) => posKey(idx * 3));
    for (const [p, q] of [[keys[0], keys[1]], [keys[1], keys[2]], [keys[2], keys[0]]]) {
      counts.set(edgeKey(p, q), (counts.get(edgeKey(p, q)) ?? 0) + 1);
    }
  }
  for (const [k, forwardCount] of counts) {
    if (forwardCount !== 1) return false; // non-manifold or duplicate winding
    const [p, q] = k.split('|');
    if ((counts.get(edgeKey(q, p)) ?? 0) !== 1) return false; // orphan or open border
  }
  return true;
};

const fixture = (): { m: SceneModel; exId: Id } => {
  const m = emptyModel();
  const outer = createPolygonProfile(m, SQUARE, 'Region');
  const exId = 'ex';
  m.extrusions[exId] = {
    id: exId,
    name: 'Solid',
    type: 'extrudeRegion',
    outerProfileId: outer,
    holeProfileIds: [],
    height: 500,
  };
  return { m, exId };
};

describe('tiltMeshInPlace', () => {
  it('is a no-op at angle 0', () => {
    const mesh = extrudeOutline(SQUARE, [], 0, 500)!;
    const before = [...mesh.positions];
    tiltMeshInPlace(mesh, { pivot: [500, 500], pivotZ: 0, axisDir: [1, 0], angle: 0 }, 0);
    expect([...mesh.positions]).toEqual(before);
  });

  it('is a no-op for a degenerate (zero-length) axis', () => {
    const mesh = extrudeOutline(SQUARE, [], 0, 500)!;
    const before = [...mesh.positions];
    tiltMeshInPlace(mesh, { pivot: [500, 500], pivotZ: 0, axisDir: [0, 0], angle: Math.PI / 4 }, 0);
    expect([...mesh.positions]).toEqual(before);
  });

  it('leaves points on the hinge line fixed', () => {
    const mesh = extrudeOutline(SQUARE, [], 0, 500)!;
    // Hinge = the world X axis at z=0 (pivot (500,0), axis along X): every
    // point with y=0, z=0 is fixed, including the square's (0,0) and (1000,0)
    // bottom-ring corners — not just the pivot itself.
    const tilt = { pivot: [500, 0] as Vec2, pivotZ: 0, axisDir: [1, 0] as Vec2, angle: Math.PI / 6 };
    tiltMeshInPlace(mesh, tilt, 0);
    const pts = points(mesh);
    expect(pts.some(([x, y, z]) => Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6 && Math.abs(z) < 1e-6)).toBe(true);
    expect(pts.some(([x, y, z]) => Math.abs(x - 1000) < 1e-6 && Math.abs(y) < 1e-6 && Math.abs(z) < 1e-6)).toBe(true);
  });

  it('rotates a known point by the expected angle (90° about the X axis through the origin)', () => {
    // A single top-cap point at (0, 0, 500) should land at (0, -500, 0) under
    // a +90° rotation about world +X through the origin (right-hand rule:
    // +Y rotates toward +Z, so the inverse — Z toward −Y — is a +90° turn
    // about +X here since u=(1,0), angle=+90°: y' = y·c - z·s, z' = y·s + z·c
    // → at (y=0,z=500): y' = -500, z' = 0).
    const mesh: MeshData = { positions: new Float32Array([0, 0, 500]), indices: new Uint32Array([]) };
    tiltMeshInPlace(mesh, { pivot: [0, 0], pivotZ: 0, axisDir: [1, 0], angle: Math.PI / 2 }, 0);
    expect(mesh.positions[0]).toBeCloseTo(0, 6);
    expect(mesh.positions[1]).toBeCloseTo(-500, 6);
    expect(mesh.positions[2]).toBeCloseTo(0, 6);
  });

  it('offsets the hinge plane by baseZ + pivotZ', () => {
    // Same 90° rotation, but the hinge sits at baseZ(1000) + pivotZ(500) = 1500.
    // A point at world z=2000 is 500 above the hinge → after rotation it is
    // 500 out along -Y from the hinge, i.e. y = -500, z = 1500.
    const mesh: MeshData = { positions: new Float32Array([0, 0, 2000]), indices: new Uint32Array([]) };
    tiltMeshInPlace(mesh, { pivot: [0, 0], pivotZ: 500, axisDir: [1, 0], angle: Math.PI / 2 }, 1000);
    expect(mesh.positions[1]).toBeCloseTo(-500, 6);
    expect(mesh.positions[2]).toBeCloseTo(1500, 6);
  });

  it('preserves vertex/index counts and watertightness', () => {
    const mesh = extrudeOutline(SQUARE, [[[400, 400], [600, 400], [600, 600], [400, 600]]], 0, 500)!;
    expect(isWatertight(mesh)).toBe(true);
    const beforeVerts = mesh.positions.length;
    const beforeIdx = mesh.indices.length;
    tiltMeshInPlace(mesh, { pivot: [500, 500], pivotZ: 100, axisDir: [1, 1], angle: 0.4 }, 0);
    expect(mesh.positions.length).toBe(beforeVerts);
    expect(mesh.indices.length).toBe(beforeIdx);
    expect(isWatertight(mesh)).toBe(true);
  });
});

describe('buildExtrusionMesh — Extrusion.tilt', () => {
  it('reproduces the plumb prism exactly when tilt is absent', () => {
    const { m, exId } = fixture();
    const prism = extrudeOutline(SQUARE, [], 0, 500)!;
    const built = buildExtrusionMesh(m, m.extrusions[exId])!;
    expect([...built.positions]).toEqual([...prism.positions]);
    expect([...built.indices]).toEqual([...prism.indices]);
  });

  it('bakes the tilt into the returned mesh (world-space, no renderer-side transform needed)', () => {
    const { m, exId } = fixture();
    m.extrusions[exId].tilt = { pivot: [500, 0], pivotZ: 0, axisDir: [1, 0], angle: Math.PI / 2 };
    const built = buildExtrusionMesh(m, m.extrusions[exId])!;
    const plumb = extrudeOutline(SQUARE, [], 0, 500)!;
    expect([...built.positions]).not.toEqual([...plumb.positions]);
    expect(isWatertight(built)).toBe(true);
  });

  it('composes with a nonzero baseZ (storey elevation) — hinge is relative to the base plane', () => {
    const m1 = emptyModel();
    const outer1 = createPolygonProfile(m1, SQUARE, 'Region');
    m1.extrusions['a'] = {
      id: 'a', name: 'A', type: 'extrudeRegion', outerProfileId: outer1, holeProfileIds: [], height: 500,
      baseOffset: 1000,
      tilt: { pivot: [0, 0], pivotZ: 0, axisDir: [1, 0], angle: Math.PI / 2 },
    };
    const built = buildExtrusionMesh(m1, m1.extrusions['a'])!;
    // The bottom-ring corner at (0,0, baseZ=1000) sits exactly on the hinge → fixed.
    const pts = points(built);
    expect(pts.some(([x, y, z]) => Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6 && Math.abs(z - 1000) < 1e-6)).toBe(true);
  });
});

describe('transformSelection — tilt co-transform', () => {
  const withTilt = (): { m: SceneModel; refs: SelectionRefs; exId: Id } => {
    const { m, exId } = fixture();
    m.extrusions[exId].tilt = { pivot: [500, 500], pivotZ: 100, axisDir: [1, 0], angle: 0.3 };
    return { m, refs: { ...EMPTY_REFS, extrusionIds: [exId] }, exId };
  };

  it('translate moves the pivot and leaves axisDir/angle unchanged', () => {
    const { m, refs, exId } = withTilt();
    transformSelection(m, refs, { kind: 'translate', dx: 100, dy: -50 });
    const tilt = m.extrusions[exId].tilt!;
    expect(tilt.pivot).toEqual([600, 450]);
    expect(tilt.axisDir).toEqual([1, 0]);
    expect(tilt.angle).toBeCloseTo(0.3, 9);
  });

  it('rotate about the pivot itself leaves the pivot fixed and spins axisDir', () => {
    const { m, refs, exId } = withTilt();
    transformSelection(m, refs, { kind: 'rotate', pivot: [500, 500], deg: 90 });
    const tilt = m.extrusions[exId].tilt!;
    expect(tilt.pivot[0]).toBeCloseTo(500, 6);
    expect(tilt.pivot[1]).toBeCloseTo(500, 6);
    // axisDir (1,0) rotated 90° CCW → (0,1).
    expect(tilt.axisDir[0]).toBeCloseTo(0, 6);
    expect(tilt.axisDir[1]).toBeCloseTo(1, 6);
  });

  it('mirror reflects the pivot/axis and negates the lean angle', () => {
    const { m, refs, exId } = withTilt();
    // Mirror across the vertical line x=500 (a=[500,0], b=[500,1000]).
    transformSelection(m, refs, { kind: 'mirror', a: [500, 0], b: [500, 1000] });
    const tilt = m.extrusions[exId].tilt!;
    expect(tilt.pivot[0]).toBeCloseTo(500, 6); // pivot was already on the mirror line
    expect(tilt.pivot[1]).toBeCloseTo(500, 6);
    expect(tilt.angle).toBeCloseTo(-0.3, 9);
  });

  it('is a no-op on extrusions with no tilt', () => {
    const { m, exId } = fixture();
    expect(() =>
      transformSelection(m, { ...EMPTY_REFS, extrusionIds: [exId] }, { kind: 'translate', dx: 1, dy: 1 }),
    ).not.toThrow();
    expect(m.extrusions[exId].tilt).toBeUndefined();
  });
});

describe('persistence — Extrusion.tilt', () => {
  it('round-trips a tilt through save/load', () => {
    const { m, exId } = fixture();
    m.extrusions[exId].tilt = { pivot: [250, 750], pivotZ: 120, axisDir: [2, 1], angle: 0.42 };
    const loaded = deserializeModel(serializeModel(m));
    expect(loaded.extrusions[exId].tilt).toEqual(m.extrusions[exId].tilt);
  });

  it('a pre-tilt save loads with tilt absent (additive field, no migration needed)', () => {
    const { m, exId } = fixture();
    const loaded = deserializeModel(serializeModel(m));
    expect('tilt' in loaded.extrusions[exId]).toBe(false);
  });
});

describe('setExtrusionTilt / setExtrusionTiltAngle / setExtrusionTiltPivotZ', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const harness = (model: SceneModel) => {
    let state: any = { model };
    const set = (patch: any) =>
      (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
    const get = () => state;
    const commit = (fn: (m: SceneModel) => SceneModel) => {
      state.model = fn(structuredClone(state.model));
    };
    Object.assign(state, createParametersSlice(set, get, commit));
    return () => state;
  };

  it('setExtrusionTiltAngle(0) clears an existing tilt back to plumb', () => {
    const { m, exId } = fixture();
    m.extrusions[exId].tilt = { pivot: [500, 500], pivotZ: 0, axisDir: [1, 0], angle: 0.5 };
    const s = harness(m);
    s().setExtrusionTiltAngle(exId, 0);
    expect(s().model.extrusions[exId].tilt).toBeUndefined();
  });

  it('setExtrusionTiltAngle defaults a hinge from the profile when none exists (centroid pivot, longest-edge axis)', () => {
    const { m, exId } = fixture();
    const s = harness(m);
    s().setExtrusionTiltAngle(exId, 0.3);
    const tilt = s().model.extrusions[exId].tilt;
    expect(tilt).toBeDefined();
    expect(tilt.pivot).toEqual([500, 500]); // SQUARE centroid
    expect(tilt.pivotZ).toBe(0);
    expect(tilt.angle).toBeCloseTo(0.3, 9);
    // Every SQUARE edge has the same length (1000): the first-found longest
    // edge wins, which is (0,0)->(1000,0) → axisDir (1000, 0).
    expect(tilt.axisDir).toEqual([1000, 0]);
  });

  it('setExtrusionTiltAngle on an existing tilt only changes the angle (hinge untouched)', () => {
    const { m, exId } = fixture();
    m.extrusions[exId].tilt = { pivot: [10, 20], pivotZ: 30, axisDir: [1, 1], angle: 0.1 };
    const s = harness(m);
    s().setExtrusionTiltAngle(exId, 0.9);
    const tilt = s().model.extrusions[exId].tilt;
    expect(tilt.pivot).toEqual([10, 20]);
    expect(tilt.pivotZ).toBe(30);
    expect(tilt.axisDir).toEqual([1, 1]);
    expect(tilt.angle).toBeCloseTo(0.9, 9);
  });

  it('setExtrusionTiltPivotZ is a no-op when no tilt exists yet', () => {
    const { m, exId } = fixture();
    const s = harness(m);
    s().setExtrusionTiltPivotZ(exId, 200);
    expect(s().model.extrusions[exId].tilt).toBeUndefined();
  });

  it('setExtrusionTilt replaces the whole hinge wholesale, and null clears it', () => {
    const { m, exId } = fixture();
    const s = harness(m);
    s().setExtrusionTilt(exId, { pivot: [1, 2], pivotZ: 3, axisDir: [1, 0], angle: 0.7 });
    expect(s().model.extrusions[exId].tilt).toEqual({ pivot: [1, 2], pivotZ: 3, axisDir: [1, 0], angle: 0.7 });
    s().setExtrusionTilt(exId, null);
    expect(s().model.extrusions[exId].tilt).toBeUndefined();
  });
});

describe('HLR plan projection of a tilted extrusion (Stage 2, §7)', () => {
  /** Bounding box over plan segments [x0,y0,x1,y1,...]. */
  const segBounds = (segs: Float32Array) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < segs.length; i += 2) {
      if (segs[i] < minX) minX = segs[i];
      if (segs[i] > maxX) maxX = segs[i];
      if (segs[i + 1] < minY) minY = segs[i + 1];
      if (segs[i + 1] > maxY) maxY = segs[i + 1];
    }
    return { minX, minY, maxX, maxY };
  };

  it('a plumb box projects to its own XY footprint (baseline, matches hlrProjection.test.ts)', () => {
    const { m, exId } = fixture(); // 1000x1000 square, height 500, no tilt
    const mesh = buildExtrusionMesh(m, m.extrusions[exId])!;
    const b = segBounds(hlrPlanSegments([mesh]));
    expect(b.minX).toBeCloseTo(0, 3);
    expect(b.maxX).toBeCloseTo(1000, 3);
    expect(b.minY).toBeCloseTo(0, 3);
    expect(b.maxY).toBeCloseTo(1000, 3);
  });

  it('a 90°-tilted box projects to a footprint that now reflects its HEIGHT, not its original plan depth', () => {
    // Box: X∈[0,1000], Y∈[0,1000], Z∈[0,500]. Hinge along world X through the
    // origin (pivot [0,0], axisDir [1,0], pivotZ 0): a 90° lean maps world
    // (x,y,z) → (x, -z, y) (Rodrigues about a horizontal X-axis — see
    // tiltMeshInPlace's own unit tests for the derivation). So the tilted
    // box's plan Y-extent becomes its former HEIGHT span, not its former
    // Y-depth — a real behavioural change an exact-profile renderer would
    // get wrong (it would keep showing the original 1000x1000 square).
    //
    // Built via extrudeOutline + tiltMeshInPlace directly (not
    // buildExtrusionMesh/Extrusion.tilt) to isolate the HLR-projection math
    // from the resolveTiltAngle/parameter layer, which is covered by its own
    // tests (variables.test.ts).
    const mesh = extrudeOutline(SQUARE, [], 0, 500)!;
    tiltMeshInPlace(mesh, { pivot: [0, 0], pivotZ: 0, axisDir: [1, 0], angle: Math.PI / 2 }, 0);
    const b = segBounds(hlrPlanSegments([mesh]));
    expect(b.minX).toBeCloseTo(0, 3);
    expect(b.maxX).toBeCloseTo(1000, 3);
    expect(b.minY).toBeCloseTo(-500, 3); // was the extrusion's height, not its Y-depth (1000)
    expect(b.maxY).toBeCloseTo(0, 3);
  });
});

describe('projectExtrusionElevation reflects an existing tilt (Stage 3 prerequisite fix)', () => {
  it('a plumb extrusion keeps its exact "clean case" wireframe (unchanged fast path)', () => {
    const { m, exId } = fixture(); // 1000x1000 square, height 500
    const segs = projectExtrusionElevation(m, exId, 'x');
    expect(segs.length).toBeGreaterThan(0);
    for (const [[, z0], [, z1]] of segs) {
      expect(z0 === 0 || z0 === 500).toBe(true);
      expect(z1 === 0 || z1 === 500).toBe(true);
    }
  });

  it('a tilted extrusion\'s Front-elevation silhouette leans instead of showing the untilted box', () => {
    const { m, exId } = fixture();
    // Front view axis convention (§9): axisDir [0,1] (world Y). Hinge at the
    // profile's (0,0) corner, pivotZ 0, 90° lean.
    m.extrusions[exId].tilt = { pivot: [0, 0], pivotZ: 0, axisDir: [0, 1], angle: Math.PI / 2 };
    const segs = projectExtrusionElevation(m, exId, 'x');
    expect(segs.length).toBeGreaterThan(0);
    // Before the fix this always returned baseZ/top-height horizontals (z ∈
    // {0, 500}) regardless of tilt — assert at least one Z now falls outside
    // that set, proving the silhouette actually rotated.
    const zs = segs.flatMap(([a, b]) => [a[1], b[1]]);
    expect(zs.some((z) => Math.abs(z) > 1e-6 && Math.abs(z - 500) > 1e-6)).toBe(true);
  });
});
