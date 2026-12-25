/**
 * Add vertex and Divide on an edge of a free form, the core op: new vertices
 * go into every loop and hole where the edge's two vertices follow each
 * other, in that loop's own direction, so faces stay planar and a closed
 * solid stays closed.
 */
import { describe, expect, it } from 'vitest';
import {
  EDGE_MOVE_REASON_GONE,
  EDGE_SPLIT_REASON_INSIDE,
  facePlane,
  distanceToPlane,
  freeformDividePoints,
  freeformEdges,
  freeformFaceArea,
  freeformMesh,
  freeformVolume,
  insertEdgeVertices,
  isClosedSolid,
  isFreeformEdge,
  loopPoints,
  validateGeometry,
  type FreeformGeometry,
} from '@core/freeform';
import type { Vec3 } from '@core/geometry/vec3';

/** A 1 x 1 x 1 m box at the origin, faces counter-clockwise seen from outside. Edge 0-1 is the front bottom edge. */
const box = (): FreeformGeometry => ({
  vertices: [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [0, 1000, 0], [0, 0, 1000], [1000, 0, 1000], [1000, 1000, 1000], [0, 1000, 1000]],
  faces: [{ loop: [3, 2, 1, 0] }, { loop: [4, 5, 6, 7] }, { loop: [0, 1, 5, 4] }, { loop: [1, 2, 6, 5] }, { loop: [2, 3, 7, 6] }, { loop: [3, 0, 4, 7] }],
});

/** A 2 m square on the ground with a 1 m square hole in its middle. */
const holed = (): FreeformGeometry => ({
  vertices: [[0, 0, 0], [2000, 0, 0], [2000, 2000, 0], [0, 2000, 0], [500, 500, 0], [1500, 500, 0], [1500, 1500, 0], [500, 1500, 0]],
  faces: [{ loop: [0, 1, 2, 3], holes: [[7, 6, 5, 4]] }],
});

/** Every face of `g` lies on its plane. */
const expectPlanar = (g: FreeformGeometry) => {
  g.faces.forEach((f, i) => {
    const plane = facePlane(g, i);
    for (const p of loopPoints(g, f.loop)) expect(Math.abs(distanceToPlane(plane, p))).toBeLessThan(1e-9);
    for (const h of f.holes ?? []) for (const p of loopPoints(g, h)) expect(Math.abs(distanceToPlane(plane, p))).toBeLessThan(1e-9);
  });
};

const ok = (r: ReturnType<typeof insertEdgeVertices>) => {
  if (!r.ok) throw new Error(r.reason);
  return r;
};

describe('insertEdgeVertices', () => {
  it('a box edge shared by two faces gets the vertex in both loops, each in its own direction', () => {
    const g = box();
    const r = ok(insertEdgeVertices(g, 0, 1, [[300, 0, 0]]));
    expect(r.vertices).toEqual([8]);
    expect(r.geometry.vertices[8]).toEqual([300, 0, 0]);
    // The bottom runs 1 -> 0, the front 0 -> 1.
    expect(r.geometry.faces[0].loop).toEqual([3, 2, 1, 8, 0]);
    expect(r.geometry.faces[2].loop).toEqual([0, 8, 1, 5, 4]);
    // Faces that do not use the edge are the same objects.
    for (const i of [1, 3, 4, 5]) expect(r.geometry.faces[i]).toBe(g.faces[i]);
    // Existing indices keep their vertices; the input is not changed.
    expect(r.geometry.vertices.slice(0, 8)).toEqual(box().vertices);
    expect(g).toEqual(box());
    expect(isFreeformEdge(r.geometry, 0, 1)).toBe(false);
    expect(isFreeformEdge(r.geometry, 0, 8)).toBe(true);
    expect(isFreeformEdge(r.geometry, 8, 1)).toBe(true);
    expect(freeformEdges(r.geometry)).toHaveLength(13);
  });

  it('the box stays a closed solid of the same volume, its faces planar and of the same area; validateGeometry accepts it as it is', () => {
    const g = box();
    const r = ok(insertEdgeVertices(g, 0, 1, [[300, 0, 0]]));
    expect(isClosedSolid(r.geometry)).toBe(true);
    expect(freeformVolume(r.geometry)).toBeCloseTo(freeformVolume(g), 3);
    g.faces.forEach((_, i) => expect(freeformFaceArea(r.geometry, i)).toBeCloseTo(freeformFaceArea(g, i), 3));
    expectPlanar(r.geometry);
    expect(validateGeometry(r.geometry)).toBe(r.geometry);
    // The faces still triangulate: 2 triangles a quad, 3 for each face with the new vertex.
    expect(freeformMesh(r.geometry).indices.length / 3).toBe(14);
  });

  it('an edge of a hole gets the vertex in the hole, in the hole direction', () => {
    const g = holed();
    expect(isFreeformEdge(g, 4, 5)).toBe(true);
    const r = ok(insertEdgeVertices(g, 4, 5, [[1000, 500, 0]]));
    expect(r.geometry.faces[0].loop).toEqual([0, 1, 2, 3]);
    expect(r.geometry.faces[0].holes).toEqual([[7, 6, 5, 8, 4]]);
    expect(freeformFaceArea(r.geometry, 0)).toBeCloseTo(freeformFaceArea(g, 0), 3);
    expectPlanar(r.geometry);
    expect(validateGeometry(r.geometry)).toBe(r.geometry);
  });

  it('a point a hair off the edge is laid onto it', () => {
    const r = ok(insertEdgeVertices(box(), 0, 1, [[400, 0.004, -0.003]]));
    expect(r.geometry.vertices[8]).toEqual([400, 0, 0]);
    expectPlanar(r.geometry);
  });

  it('refuses a gone edge, a point at an end, off the edge or on another new point; the indices can come either way round', () => {
    const g = box();
    expect(insertEdgeVertices(g, 0, 6, [[500, 500, 500]])).toEqual({ ok: false, reason: EDGE_MOVE_REASON_GONE });
    const inside = { ok: false, reason: EDGE_SPLIT_REASON_INSIDE };
    expect(insertEdgeVertices(g, 0, 1, [[0, 0, 0]])).toEqual(inside);
    expect(insertEdgeVertices(g, 0, 1, [[1000, 0, 0]])).toEqual(inside);
    expect(insertEdgeVertices(g, 0, 1, [[1200, 0, 0]])).toEqual(inside);
    expect(insertEdgeVertices(g, 0, 1, [[500, 10, 0]])).toEqual(inside);
    expect(insertEdgeVertices(g, 0, 1, [[500, 0, 0], [500, 0, 0]])).toEqual(inside);
    expect(insertEdgeVertices(g, 0, 1, [])).toEqual(inside);
    // b, a: the points are still taken from b's side as given, ordered along a -> b.
    const r = ok(insertEdgeVertices(g, 1, 0, [[300, 0, 0]]));
    expect(r.geometry.faces[2].loop).toEqual([0, 8, 1, 5, 4]);
  });
});

describe('Divide on a free form edge', () => {
  it('freeformDividePoints: N - 1 points at equal steps from p to q', () => {
    const pts = freeformDividePoints([0, 0, 0], [1000, 0, 2000], 4);
    expect(pts).toEqual([[250, 0, 500], [500, 0, 1000], [750, 0, 1500]] as Vec3[]);
    expect(freeformDividePoints([0, 0, 0], [1, 0, 0], 1)).toEqual([]);
  });

  it('divides a shared box edge into 4 in both loop directions, in order', () => {
    const g = box();
    // Edge 1-5 (front right upright): the front runs 1 -> 5, the right side 5 -> 1.
    const r = ok(insertEdgeVertices(g, 1, 5, freeformDividePoints(g.vertices[1], g.vertices[5], 4)));
    expect(r.vertices).toEqual([8, 9, 10]);
    expect(r.geometry.vertices.slice(8)).toEqual([[1000, 0, 250], [1000, 0, 500], [1000, 0, 750]]);
    expect(r.geometry.faces[2].loop).toEqual([0, 1, 8, 9, 10, 5, 4]);
    expect(r.geometry.faces[3].loop).toEqual([1, 2, 6, 5, 10, 9, 8]);
    expect(isClosedSolid(r.geometry)).toBe(true);
    expect(freeformVolume(r.geometry)).toBeCloseTo(1e9, 0);
    expectPlanar(r.geometry);
    expect(validateGeometry(r.geometry)).toBe(r.geometry);
    // Points given out of order are put in order along the edge.
    const shuffled = ok(insertEdgeVertices(g, 1, 5, [[1000, 0, 750], [1000, 0, 250], [1000, 0, 500]]));
    expect(shuffled.geometry).toEqual(r.geometry);
  });
});
