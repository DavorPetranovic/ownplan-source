/**
 * Moving an edge of a Free form: the moves an edge allows (the faces at its two
 * vertices stay planar), the projection of a cursor vector onto them, and the
 * refusals of a move that would leave invalid geometry.
 */
import { describe, expect, it } from 'vitest';
import { type Vec3 } from '../src/core/geometry/vec3';
import {
  EDGE_MOVE_REASON_BENDS,
  EDGE_MOVE_REASON_CROSSES,
  EDGE_MOVE_REASON_FLATTENS,
  EDGE_MOVE_REASON_GONE,
  EDGE_MOVE_REASON_PASSES,
  EDGE_MOVE_REASON_PINNED,
  addFace,
  constrainEdgeMove,
  distanceToPlane,
  edgeMoveFreedom,
  facePlane,
  faceVertexIndices,
  freeformVolume,
  isClosedSolid,
  isFreeformEdge,
  moveEdge,
  vec3,
  type FreeformEdgeMove,
  type FreeformEdgeMoveResult,
  type FreeformGeometry,
} from '../src/core/freeform';

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
};

const W = 4000;
const D = 3000;
const H = 2500;

/** A box W x D x H on the origin. Edge 4-5 is the top edge of the front (y = 0). */
const box = (): FreeformGeometry =>
  deepFreeze({
    vertices: [
      [0, 0, 0],
      [W, 0, 0],
      [W, D, 0],
      [0, D, 0],
      [0, 0, H],
      [W, 0, H],
      [W, D, H],
      [0, D, H],
    ] as Vec3[],
    faces: [
      { loop: [0, 3, 2, 1] }, // 0 bottom
      { loop: [4, 5, 6, 7] }, // 1 top
      { loop: [0, 1, 5, 4] }, // 2 front
      { loop: [1, 2, 6, 5] }, // 3 right, x = W
      { loop: [2, 3, 7, 6] }, // 4 back
      { loop: [3, 0, 4, 7] }, // 5 left, x = 0
    ],
  });

const RISE = 1000;
/**
 * A house: the pentagon (0,0) (D,0) (D,H) (D/2,H+RISE) (0,H) in (y, z) pushed
 * along x. Vertices 0-4 at x = 0, 5-9 at x = W; 3-8 is the ridge.
 */
const house = (): FreeformGeometry => {
  const section: [number, number][] = [
    [0, 0],
    [D, 0],
    [D, H],
    [D / 2, H + RISE],
    [0, H],
  ];
  const vertices: Vec3[] = [
    ...section.map(([y, z]): Vec3 => [0, y, z]),
    ...section.map(([y, z]): Vec3 => [W, y, z]),
  ];
  const faces = [{ loop: [4, 3, 2, 1, 0] }, { loop: [5, 6, 7, 8, 9] }];
  for (let i = 0; i < 5; i++) {
    const j = (i + 1) % 5;
    faces.push({ loop: [i, j, j + 5, i + 5] });
  }
  return deepFreeze({ vertices, faces });
};

const tetrahedron = (): FreeformGeometry =>
  deepFreeze({
    vertices: [
      [0, 0, 0],
      [1000, 0, 0],
      [0, 1000, 0],
      [0, 0, 1000],
    ] as Vec3[],
    faces: [{ loop: [0, 2, 1] }, { loop: [0, 1, 3] }, { loop: [1, 2, 3] }, { loop: [0, 3, 2] }],
  });

/** One rectangle lying flat. Edge 2-3 is its far side (y = 1000). */
const sheet = (): FreeformGeometry =>
  deepFreeze({
    vertices: [
      [0, 0, 0],
      [1000, 0, 0],
      [1000, 1000, 0],
      [0, 1000, 0],
    ] as Vec3[],
    faces: [{ loop: [0, 1, 2, 3] }],
  });

const moved = (result: FreeformEdgeMoveResult): FreeformEdgeMove => {
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result;
};
const reasonOf = (result: FreeformEdgeMoveResult): string => (result.ok ? 'accepted' : result.reason);

const expectPlanar = (geom: FreeformGeometry): void => {
  geom.faces.forEach((face, f) => {
    const plane = facePlane(geom, f);
    expect(vec3.length(plane.normal)).toBeCloseTo(1, 9);
    for (const v of faceVertexIndices(face)) expect(Math.abs(distanceToPlane(plane, geom.vertices[v]))).toBeLessThan(1e-6);
  });
};

const vertexAt = (geom: FreeformGeometry, p: Vec3): number => {
  const i = geom.vertices.findIndex((v) => vec3.distance(v, p) < 1e-6);
  if (i < 0) throw new Error(`no vertex at ${p.join(', ')}`);
  return i;
};

const expectBasisOrthonormal = (basis: Vec3[]): void => {
  basis.forEach((e, i) => {
    expect(vec3.length(e)).toBeCloseTo(1, 9);
    for (let j = i + 1; j < basis.length; j++) expect(Math.abs(vec3.dot(e, basis[j]))).toBeLessThan(1e-9);
  });
};

describe('edgeMoveFreedom', () => {
  it('fixtures are closed solids that look outward', () => {
    for (const geom of [box(), house(), tetrahedron()]) {
      expect(isClosedSolid(geom)).toBe(true);
      expect(freeformVolume(geom)).toBeGreaterThan(0);
      expectPlanar(geom);
    }
  });

  it('the top edge of a box moves in the two directions across itself', () => {
    const freedom = edgeMoveFreedom(box(), 4, 5);
    expect(freedom.isEdge).toBe(true);
    expect(freedom.dimension).toBe(2);
    expectBasisOrthonormal(freedom.basis);
    // The end faces hold it in their plane; the top and the front tilt.
    expect(freedom.constraints.map((c) => c.face)).toEqual([3, 5]);
    for (const e of freedom.basis) expect(Math.abs(e[0])).toBeLessThan(1e-9);
    expect(freedom.basis).toEqual([
      [0, 1, 0],
      [0, 0, 1],
    ]);
    expect(freedom.pinnedBy).toEqual([]);
    // The same edge named the other way round.
    expect(edgeMoveFreedom(box(), 5, 4).dimension).toBe(2);
  });

  it('an edge of a tetrahedron is free in three dimensions', () => {
    const freedom = edgeMoveFreedom(tetrahedron(), 0, 1);
    expect(freedom.dimension).toBe(3);
    expect(freedom.constraints).toEqual([]);
    expectBasisOrthonormal(freedom.basis);
  });

  it('the ridge of a house stays in the plane of its pentagon gables', () => {
    const freedom = edgeMoveFreedom(house(), 3, 8);
    expect(freedom.dimension).toBe(2);
    expect(freedom.constraints.map((c) => c.face)).toEqual([0, 1]);
    for (const e of freedom.basis) expect(Math.abs(e[0])).toBeLessThan(1e-9);
  });

  it('a sloping gable edge is pinned by the gable, the wall and the far roof plane', () => {
    const freedom = edgeMoveFreedom(house(), 2, 3);
    expect(freedom.dimension).toBe(0);
    expect(freedom.basis).toEqual([]);
    expect(freedom.pinnedBy).toHaveLength(3);
    // The roof plane beside the edge tilts freely; the gable (0), the wall (3) and the far roof plane (5) pin it.
    expect(freedom.pinnedBy).toEqual([0, 3, 5]);
  });

  it('an edge of a lone rectangle is free in three dimensions', () => {
    expect(edgeMoveFreedom(sheet(), 2, 3).dimension).toBe(3);
  });

  it('two vertices that are not an edge have no freedom', () => {
    const geom = box();
    expect(isFreeformEdge(geom, 4, 6)).toBe(false); // a diagonal of the top
    expect(isFreeformEdge(geom, 4, 5)).toBe(true);
    expect(isFreeformEdge(geom, 4, 4)).toBe(false);
    expect(isFreeformEdge(geom, 4, 99)).toBe(false);
    const freedom = edgeMoveFreedom(geom, 4, 6);
    expect(freedom).toEqual({ isEdge: false, dimension: 0, basis: [], constraints: [], pinnedBy: [] });
  });
});

describe('constrainEdgeMove', () => {
  it('projects any vector onto the allowed moves, and moveEdge accepts the projection', () => {
    const geom = box();
    const raw: Vec3 = [750, 400, -300];
    const d = constrainEdgeMove(geom, 4, 5, raw);
    expect(d[0]).toBeCloseTo(0, 9);
    expect(d[1]).toBeCloseTo(400, 9);
    expect(d[2]).toBeCloseTo(-300, 9);
    expect(reasonOf(moveEdge(geom, 4, 5, raw))).toBe(EDGE_MOVE_REASON_BENDS);
    const result = moved(moveEdge(geom, 4, 5, d));
    expect(result.geometry.vertices[4]).toEqual([0, 400, H - 300]);
    expect(result.geometry.vertices[5]).toEqual([W, 400, H - 300]);
    expectPlanar(result.geometry);
  });

  it('keeps the ridge of a house in the gable plane', () => {
    const geom = house();
    const d = constrainEdgeMove(geom, 3, 8, [300, 200, 100]);
    expect(d[0]).toBeCloseTo(0, 9);
    expect(d[1]).toBeCloseTo(200, 9);
    expect(d[2]).toBeCloseTo(100, 9);
    expect(reasonOf(moveEdge(geom, 3, 8, [300, 200, 100]))).toBe(EDGE_MOVE_REASON_BENDS);
    const result = moved(moveEdge(geom, 3, 8, d));
    expect(result.geometry.vertices[3]).toEqual([0, D / 2 + 200, H + RISE + 100]);
    expect(result.geometry.vertices[8]).toEqual([W, D / 2 + 200, H + RISE + 100]);
    expectPlanar(result.geometry);
    expect(isClosedSolid(result.geometry)).toBe(true);
  });

  it('leaves nothing of a vector for a pinned edge or for no edge', () => {
    expect(constrainEdgeMove(house(), 2, 3, [300, 200, 100])).toEqual([0, 0, 0]);
    expect(constrainEdgeMove(box(), 4, 6, [300, 200, 100])).toEqual([0, 0, 0]);
  });
});

describe('moveEdge', () => {
  it('moves the top edge of a box back: the front leans, every face stays planar', () => {
    const geom = box();
    const result = moved(moveEdge(geom, 4, 5, [0, 1000, 0]));
    expect(result.edge).toEqual([4, 5]);
    expect(result.delta).toEqual([0, 1000, 0]);
    expect(result.geometry.vertices[4]).toEqual([0, 1000, H]);
    expect(result.geometry.vertices[5]).toEqual([W, 1000, H]);
    // Every other vertex and every face is reused.
    for (const i of [0, 1, 2, 3, 6, 7]) expect(result.geometry.vertices[i]).toBe(geom.vertices[i]);
    result.geometry.faces.forEach((face, f) => expect(face).toBe(geom.faces[f]));
    expectPlanar(result.geometry);
    expect(isClosedSolid(result.geometry)).toBe(true);
    expect(freeformVolume(result.geometry)).toBeCloseTo((W * H * (D + D - 1000)) / 2, 3);
  });

  it('moves the top edge of a box down: the top becomes a skillion roof', () => {
    const result = moved(moveEdge(box(), 4, 5, [0, 0, -1000]));
    expect(result.geometry.vertices[4]).toEqual([0, 0, H - 1000]);
    expect(result.geometry.vertices[5]).toEqual([W, 0, H - 1000]);
    expectPlanar(result.geometry);
    expect(isClosedSolid(result.geometry)).toBe(true);
    expect(freeformVolume(result.geometry)).toBeCloseTo((W * D * (H + H - 1000)) / 2, 3);
    // Outward moves work as well: up, and out past the front.
    expectPlanar(moved(moveEdge(box(), 4, 5, [0, 0, 800])).geometry);
    expectPlanar(moved(moveEdge(box(), 4, 5, [0, -600, 0])).geometry);
  });

  it('refuses to move the top edge of a box along itself', () => {
    const geom = box();
    expect(reasonOf(moveEdge(geom, 4, 5, [500, 0, 0]))).toBe(EDGE_MOVE_REASON_BENDS);
    expect(reasonOf(moveEdge(geom, 4, 5, [1, 1000, 0]))).toBe(EDGE_MOVE_REASON_BENDS);
    expect(edgeMoveFreedom(geom, 4, 5).dimension).toBe(2);
  });

  it('refuses a pinned edge with the reason that its faces would bend', () => {
    expect(reasonOf(moveEdge(house(), 2, 3, [0, 100, 0]))).toBe(EDGE_MOVE_REASON_PINNED);
    expect(EDGE_MOVE_REASON_PINNED).toBe('That edge cannot move: its faces would bend');
  });

  it('snaps a vector that leaves the allowed moves by less than the weld tolerance', () => {
    const result = moved(moveEdge(box(), 4, 5, [0.005, 1000, 0]));
    expect(result.delta[0]).toBeCloseTo(0, 12);
    expect(result.geometry.vertices[4][0]).toBeCloseTo(0, 12);
    expectPlanar(result.geometry);
  });

  it('moves an edge of a tetrahedron any way that keeps it a solid', () => {
    const result = moved(moveEdge(tetrahedron(), 0, 1, [150, -200, -100]));
    expect(result.geometry.vertices[0]).toEqual([150, -200, -100]);
    expect(result.geometry.vertices[1]).toEqual([1150, -200, -100]);
    expectPlanar(result.geometry);
    expect(isClosedSolid(result.geometry)).toBe(true);
    expect(freeformVolume(result.geometry)).toBeGreaterThan(0);
  });

  it('moves an edge of a lone rectangle in its plane and out of it', () => {
    const geom = sheet();
    const inPlane = moved(moveEdge(geom, 2, 3, [250, 500, 0]));
    expect(inPlane.geometry.vertices[2]).toEqual([1250, 1500, 0]);
    expect(inPlane.geometry.vertices[3]).toEqual([250, 1500, 0]);
    expectPlanar(inPlane.geometry);
    const lifted = moved(moveEdge(geom, 2, 3, [0, 0, 400]));
    expect(lifted.geometry.vertices[2]).toEqual([1000, 1000, 400]);
    expect(lifted.geometry.vertices[3]).toEqual([0, 1000, 400]);
    expectPlanar(lifted.geometry);
    expectPlanar(moved(moveEdge(geom, 2, 3, [300, -200, 100])).geometry);
  });

  it('returns the same geometry for a zero move', () => {
    const geom = box();
    const result = moved(moveEdge(geom, 4, 5, [0, 0, 0]));
    expect(result.geometry).toBe(geom);
    expect(result.delta).toEqual([0, 0, 0]);
  });

  it('refuses two vertices that are not an edge, and a vector that is no position', () => {
    expect(reasonOf(moveEdge(box(), 4, 6, [0, 0, 100]))).toBe(EDGE_MOVE_REASON_GONE);
    expect(reasonOf(moveEdge(box(), 4, 40, [0, 0, 100]))).toBe(EDGE_MOVE_REASON_GONE);
    expect(moveEdge(box(), 4, 5, [0, Number.NaN, 0]).ok).toBe(false);
  });

  it('refuses a move that collapses a face', () => {
    // Down onto the bottom edge: the front has no height left.
    expect(reasonOf(moveEdge(box(), 4, 5, [0, 0, -H]))).toBe(EDGE_MOVE_REASON_FLATTENS);
    // Back onto the back edge: the top has no depth left.
    expect(reasonOf(moveEdge(box(), 4, 5, [0, D, 0]))).toBe(EDGE_MOVE_REASON_FLATTENS);
    // Past it: the top would have turned over on the way.
    expect(reasonOf(moveEdge(box(), 4, 5, [0, D + 500, 0]))).toBe(EDGE_MOVE_REASON_FLATTENS);
    // A sheet: onto its opposite edge, and past it.
    expect(reasonOf(moveEdge(sheet(), 2, 3, [0, -1000, 0]))).toBe(EDGE_MOVE_REASON_FLATTENS);
    expect(reasonOf(moveEdge(sheet(), 2, 3, [0, -2000, 0]))).toBe(EDGE_MOVE_REASON_FLATTENS);
    expect(EDGE_MOVE_REASON_FLATTENS).toBe('That move would flatten a face');
  });

  it('refuses a move that drives the edge through the opposite side of the box', () => {
    // Back past the back face and down: the leaning front cuts through the back.
    expect(reasonOf(moveEdge(box(), 4, 5, [0, D * 1.5, -H / 4]))).toBe(EDGE_MOVE_REASON_PASSES);
    // Down through the bottom.
    expect(reasonOf(moveEdge(box(), 4, 5, [0, D / 3, -H * 1.5]))).toBe(EDGE_MOVE_REASON_PASSES);
    expect(EDGE_MOVE_REASON_PASSES).toBe('That move would pass through the free form');
  });

  it('refuses an edge of a tetrahedron pushed through the opposite edge', () => {
    // Edge 0-1 lies along x at y = z = 0; edge 2-3 runs from (0,1000,0) to (0,0,1000).
    expect(moveEdge(tetrahedron(), 0, 1, [-500, 1000, 1000]).ok).toBe(false);
  });

  describe('a face with a hole next to the edge', () => {
    /** The box with a 1000 x 1000 face drawn on its top: the top has a hole, the new face fills it. */
    const holed = (): FreeformGeometry => {
      const drawn = addFace(
        box(),
        [
          [1000, 1000, H],
          [2000, 1000, H],
          [2000, 2000, H],
          [1000, 2000, H],
        ],
        1,
      );
      if (!drawn.ok) throw new Error(drawn.reason);
      expect(drawn.geometry.faces[1].holes).toHaveLength(1);
      return deepFreeze(drawn.geometry);
    };

    it('the top edge of the box now stays in the plane of the top', () => {
      const geom = holed();
      const freedom = edgeMoveFreedom(geom, 4, 5);
      expect(freedom.dimension).toBe(1);
      expect(Math.abs(freedom.basis[0][1])).toBeCloseTo(1, 9);
      expect(freedom.constraints.map((c) => c.face)).toEqual([1, 3, 5]);
      expect(reasonOf(moveEdge(geom, 4, 5, [0, 0, -500]))).toBe(EDGE_MOVE_REASON_BENDS);

      const out = moved(moveEdge(geom, 4, 5, [0, -500, 0]));
      expectPlanar(out.geometry);
      expect(isClosedSolid(out.geometry)).toBe(true);
      const inwards = moved(moveEdge(geom, 4, 5, [0, 600, 0]));
      expectPlanar(inwards.geometry);
      // Into the opening: refused.
      expect(moveEdge(geom, 4, 5, [0, 1500, 0]).ok).toBe(false);
      expect(moveEdge(geom, 4, 5, [0, 1000, 0]).ok).toBe(false);
    });

    it('an edge of the drawn face slides in the top, and stops at the outline', () => {
      const geom = holed();
      const a = vertexAt(geom, [1000, 1000, H]);
      const b = vertexAt(geom, [2000, 1000, H]);
      const freedom = edgeMoveFreedom(geom, a, b);
      expect(freedom.dimension).toBe(2);
      expect(freedom.constraints.map((c) => c.face)).toEqual([1]);
      for (const e of freedom.basis) expect(Math.abs(e[2])).toBeLessThan(1e-9);
      expect(reasonOf(moveEdge(geom, a, b, [0, 0, 100]))).toBe(EDGE_MOVE_REASON_BENDS);

      const slid = moved(moveEdge(geom, a, b, [200, -300, 0]));
      expect(slid.geometry.vertices[a]).toEqual([1200, 700, H]);
      expect(slid.geometry.vertices[b]).toEqual([2200, 700, H]);
      expectPlanar(slid.geometry);
      expect(isClosedSolid(slid.geometry)).toBe(true);

      // Onto the front edge of the box, past it, and through its own far side.
      expect(moveEdge(geom, a, b, [0, -1000, 0]).ok).toBe(false);
      expect(moveEdge(geom, a, b, [0, -1500, 0]).ok).toBe(false);
      expect(reasonOf(moveEdge(geom, a, b, [0, 1000, 0]))).toBe(EDGE_MOVE_REASON_FLATTENS);
      expect(reasonOf(moveEdge(geom, a, b, [0, 1500, 0]))).toBe(EDGE_MOVE_REASON_FLATTENS);
      // Far enough sideways the opening leaves the top.
      expect([EDGE_MOVE_REASON_CROSSES, EDGE_MOVE_REASON_PASSES]).toContain(reasonOf(moveEdge(geom, a, b, [3500, 0, 0])));
    });
  });

  describe('geometry that is exact only to the weld tolerance', () => {
    /** The box with its back right corner (vertices 2 and 6) `skew` mm further back: every face still exactly planar. */
    const skewed = (skew: number): FreeformGeometry => {
      const geom = box();
      return deepFreeze({
        vertices: geom.vertices.map((v, i): Vec3 => (i === 2 || i === 6 ? [v[0], v[1] + skew, v[2]] : [...v])),
        faces: geom.faces.map((face) => ({ loop: [...face.loop] })),
      });
    };

    it('a top whose far side is parallel to the edge within the tolerance still tilts', () => {
      for (const skew of [0.002, 0.005, 0.008]) {
        const geom = skewed(skew);
        expectPlanar(geom);
        const freedom = edgeMoveFreedom(geom, 4, 5);
        expect(freedom.dimension).toBe(2);
        expect(freedom.constraints.map((c) => c.face)).toEqual([3, 5]);
        expect(constrainEdgeMove(geom, 4, 5, [0, 0, -500])).toEqual([0, 0, -500]);
        for (const d of [[0, 0, -500], [0, 700, -200]] as Vec3[]) {
          const result = moved(moveEdge(geom, 4, 5, d));
          result.geometry.faces.forEach((face, f) => {
            const plane = facePlane(result.geometry, f);
            for (const v of faceVertexIndices(face)) {
              expect(Math.abs(distanceToPlane(plane, result.geometry.vertices[v]))).toBeLessThan(0.01);
            }
          });
        }
      }
    });

    it('a far side that leaves the parallel by more than the tolerance holds the edge in the top', () => {
      const geom = skewed(0.05);
      const freedom = edgeMoveFreedom(geom, 4, 5);
      expect(freedom.dimension).toBe(1);
      expect(freedom.constraints.map((c) => c.face)).toEqual([1, 3, 5]);
      expect(reasonOf(moveEdge(geom, 4, 5, [0, 0, -500]))).toBe(EDGE_MOVE_REASON_BENDS);
    });

    it('two faces in one plane within the tolerance are one restriction, not two', () => {
      // Two quads on either side of edge 0-1; the second is tilted about the edge by 2.5e-6 rad (0.005 mm at its far corner).
      const k = 2.5e-6;
      const geom: FreeformGeometry = deepFreeze({
        vertices: [
          [0, 0, 0],
          [1000, 0, 0],
          [1000, 1000, 0],
          [0, 2000, 0],
          [0, -1000, 1000 * k],
          [1000, -2000, 2000 * k],
        ] as Vec3[],
        faces: [{ loop: [0, 1, 2, 3] }, { loop: [0, 4, 5, 1] }],
      });
      expectPlanar(geom);
      const freedom = edgeMoveFreedom(geom, 0, 1);
      expect(freedom.constraints.map((c) => c.face)).toEqual([0, 1]);
      expect(freedom.dimension).toBe(2);
      for (const e of freedom.basis) expect(Math.abs(e[2])).toBeLessThan(1e-9);
      const result = moved(moveEdge(geom, 0, 1, [0, 300, 0]));
      expect(result.geometry.vertices[0]).toEqual([0, 300, 0]);
      expect(reasonOf(moveEdge(geom, 0, 1, [0, 0, 300]))).toBe(EDGE_MOVE_REASON_BENDS);

      // Tilted for real (1 mm in a metre), the two planes leave the edge its own direction only.
      const bent: FreeformGeometry = deepFreeze({
        vertices: geom.vertices.map((v, i): Vec3 => (i >= 4 ? [v[0], v[1], -v[1] * 1e-3] : [...v])),
        faces: geom.faces.map((face) => ({ loop: [...face.loop] })),
      });
      const held = edgeMoveFreedom(bent, 0, 1);
      expect(held.dimension).toBe(1);
      expect(Math.abs(held.basis[0][0])).toBeCloseTo(1, 9);
    });
  });

  describe('faces in one plane', () => {
    /** Two flat rectangles apart in z = 0: face 0 is 3000 x 1000, face 1 is 1000 x 500 beyond its far edge 2-3. */
    const twoSheets = (): FreeformGeometry =>
      deepFreeze({
        vertices: [
          [0, 0, 0],
          [3000, 0, 0],
          [3000, 1000, 0],
          [0, 1000, 0],
          [1000, 2000, 0],
          [2000, 2000, 0],
          [2000, 2500, 0],
          [1000, 2500, 0],
        ] as Vec3[],
        faces: [{ loop: [0, 1, 2, 3] }, { loop: [4, 5, 6, 7] }],
      });

    /** A floor 1000 x 1000 and a wall 2000 high standing on its front edge (top edge 4-5). */
    const floorAndWall = (): FreeformGeometry =>
      deepFreeze({
        vertices: [
          [0, 0, 0],
          [1000, 0, 0],
          [1000, 1000, 0],
          [0, 1000, 0],
          [1000, 0, 2000],
          [0, 0, 2000],
        ] as Vec3[],
        faces: [{ loop: [0, 1, 2, 3] }, { loop: [1, 0, 5, 4] }],
      });

    it('refuses to stretch a face over another face in its plane, whichever of the two moves', () => {
      const geom = twoSheets();
      // Towards the other face, short of it: fine.
      expect(moved(moveEdge(geom, 2, 3, [0, 500, 0])).geometry.vertices[2]).toEqual([3000, 1500, 0]);
      // Right over it; halfway across it; the other face's near edge into this one.
      expect(reasonOf(moveEdge(geom, 2, 3, [0, 3000, 0]))).toBe(EDGE_MOVE_REASON_PASSES);
      expect(reasonOf(moveEdge(geom, 2, 3, [0, 1250, 0]))).toBe(EDGE_MOVE_REASON_PASSES);
      expect(reasonOf(moveEdge(geom, 4, 5, [0, -1500, 0]))).toBe(EDGE_MOVE_REASON_PASSES);
      // Lifted out of the plane the same move is no overlap.
      expect(moveEdge(geom, 2, 3, [0, 3000, 500]).ok).toBe(true);
    });

    it('refuses an overlap that leaves no vertex of either face inside the other', () => {
      // A narrow strip beside a wide one: stretched across it the two make a cross.
      const geom: FreeformGeometry = deepFreeze({
        vertices: [
          [1000, -500, 0],
          [2000, -500, 0],
          [2000, 0, 0],
          [1000, 0, 0],
          [0, 1000, 0],
          [3000, 1000, 0],
          [3000, 1500, 0],
          [0, 1500, 0],
        ] as Vec3[],
        faces: [{ loop: [0, 1, 2, 3] }, { loop: [4, 5, 6, 7] }],
      });
      expect(moveEdge(geom, 2, 3, [0, 500, 0]).ok).toBe(true);
      expect(reasonOf(moveEdge(geom, 2, 3, [0, 2500, 0]))).toBe(EDGE_MOVE_REASON_PASSES);
    });

    it('refuses to fold a wall flat onto the floor it stands on', () => {
      const geom = floorAndWall();
      expect(edgeMoveFreedom(geom, 4, 5).dimension).toBe(3);
      // Leaning is fine, over the floor and away from it; flat on the ground away from the floor too.
      expectPlanar(moved(moveEdge(geom, 4, 5, [0, 600, -300])).geometry);
      expectPlanar(moved(moveEdge(geom, 4, 5, [0, -600, -300])).geometry);
      expectPlanar(moved(moveEdge(geom, 4, 5, [0, -2000, -2000])).geometry);
      // Flat onto the floor: past its far edge, exactly onto it, and short of it.
      expect(reasonOf(moveEdge(geom, 4, 5, [0, 2000, -2000]))).toBe(EDGE_MOVE_REASON_PASSES);
      expect(reasonOf(moveEdge(geom, 4, 5, [0, 1000, -2000]))).toBe(EDGE_MOVE_REASON_PASSES);
      expect(reasonOf(moveEdge(geom, 4, 5, [0, 500, -2000]))).toBe(EDGE_MOVE_REASON_PASSES);
    });
  });

  it('does not mutate its input', () => {
    const geom = box();
    const before = JSON.stringify(geom);
    moveEdge(geom, 4, 5, [0, 700, -200]);
    moveEdge(geom, 4, 5, [0, D * 1.5, -H / 4]);
    expect(JSON.stringify(geom)).toBe(before);
  });
});
