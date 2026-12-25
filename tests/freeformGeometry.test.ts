/**
 * Free form geometry helpers: vector and plane math, ray tools, the derived
 * mesh (triangles per face, outward winding), edges, bounds and snap points.
 */
import { describe, expect, it } from 'vitest';
import { type MeshData } from '../src/core/mesh/extrude';
import { type Vec3 } from '../src/core/geometry/vec3';
import {
  axisInference,
  closestOnLineToRay,
  distancePointSegment3,
  facePlane,
  freeformBounds,
  freeformEdges,
  freeformMesh,
  freeformSnapPoints,
  freeformVolume,
  fromPlane2d,
  newellNormal,
  planeBasis,
  pointInFace,
  rayPlane,
  toPlane2d,
  vec3,
  type FreeformGeometry,
  type Plane3,
} from '../src/core/freeform';

const close = (a: Vec3, b: Vec3, digits = 6): void => {
  for (let k = 0; k < 3; k++) expect(a[k]).toBeCloseTo(b[k], digits);
};

/** A 4000 x 3000 x 3000 box written by hand, faces outward. */
const box = (): FreeformGeometry => ({
  vertices: [
    [0, 0, 0],
    [4000, 0, 0],
    [4000, 3000, 0],
    [0, 3000, 0],
    [0, 0, 3000],
    [4000, 0, 3000],
    [4000, 3000, 3000],
    [0, 3000, 3000],
  ],
  faces: [
    { loop: [3, 2, 1, 0] }, // bottom
    { loop: [4, 5, 6, 7] }, // top
    { loop: [0, 1, 5, 4] },
    { loop: [1, 2, 6, 5] },
    { loop: [2, 3, 7, 6] },
    { loop: [3, 0, 4, 7] },
  ],
});

/** A 1000 square at z = 0 with a 200 square hole in the middle. */
const washer = (): FreeformGeometry => ({
  vertices: [
    [0, 0, 0],
    [1000, 0, 0],
    [1000, 1000, 0],
    [0, 1000, 0],
    [400, 400, 0],
    [600, 400, 0],
    [600, 600, 0],
    [400, 600, 0],
  ],
  faces: [{ loop: [0, 1, 2, 3], holes: [[7, 6, 5, 4]] }],
});

describe('freeform vector and plane math', () => {
  it('does the basic vector arithmetic', () => {
    expect(vec3.add([1, 2, 3], [4, 5, 6])).toEqual([5, 7, 9]);
    expect(vec3.sub([4, 5, 6], [1, 2, 3])).toEqual([3, 3, 3]);
    expect(vec3.scale([1, -2, 3], 2)).toEqual([2, -4, 6]);
    expect(vec3.dot([1, 2, 3], [4, 5, 6])).toBe(32);
    expect(vec3.cross([1, 0, 0], [0, 1, 0])).toEqual([0, 0, 1]);
    expect(vec3.length([3, 4, 12])).toBe(13);
    expect(vec3.normalize([0, 0, 5])).toEqual([0, 0, 1]);
    expect(vec3.normalize([0, 0, 0])).toEqual([0, 0, 0]);
    expect(vec3.lerp([0, 0, 0], [10, 20, 30], 0.5)).toEqual([5, 10, 15]);
    expect(vec3.distance([1, 1, 1], [4, 5, 13])).toBe(13);
  });

  it('gives a counter-clockwise loop a normal towards the viewer', () => {
    close(newellNormal([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]), [0, 0, 1]);
    close(newellNormal([[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]]), [0, 0, -1]);
    expect(newellNormal([[0, 0, 0], [1, 0, 0], [2, 0, 0]])).toEqual([0, 0, 0]);
  });

  it('reads a face plane from the geometry', () => {
    const g = box();
    const top = facePlane(g, 1);
    close(top.normal, [0, 0, 1]);
    expect(top.origin).toBe(g.vertices[4]);
    close(facePlane(g, 0).normal, [0, 0, -1]);
    close(facePlane(g, 2).normal, [0, -1, 0]);
  });

  it('picks a stable right-handed basis', () => {
    const up = planeBasis({ origin: [0, 0, 0], normal: [0, 0, 1] });
    expect(up.u).toEqual([1, 0, 0]);
    close(up.v, [0, 1, 0]);
    const down = planeBasis({ origin: [0, 0, 0], normal: [0, 0, -1] });
    expect(down.u).toEqual([1, 0, 0]);
    close(down.v, [0, -1, 0]);
    for (const normal of [[0, -1, 0], [1, 0, 0], vec3.normalize([1, 2, 3]), vec3.normalize([-2, 1, -0.5])] as Vec3[]) {
      const { u, v } = planeBasis({ origin: [0, 0, 0], normal });
      close(vec3.cross(u, v), normal);
      expect(vec3.length(u)).toBeCloseTo(1, 9);
      expect(vec3.dot(u, v)).toBeCloseTo(0, 9);
      expect(u[2]).toBe(0); // u stays horizontal
    }
    // On a wall, v points up.
    close(planeBasis({ origin: [0, 0, 0], normal: [0, -1, 0] }).v, [0, 0, 1]);
  });

  it('round-trips plane coordinates', () => {
    const plane: Plane3 = { origin: [100, 200, 300], normal: vec3.normalize([1, 2, 3]) };
    const world = fromPlane2d(plane, [250, -40]);
    expect(vec3.dot(vec3.sub(world, plane.origin), plane.normal)).toBeCloseTo(0, 9);
    const back = toPlane2d(plane, world);
    expect(back[0]).toBeCloseTo(250, 9);
    expect(back[1]).toBeCloseTo(-40, 9);
  });

  it('intersects a ray with a plane, or says it cannot', () => {
    const ground: Plane3 = { origin: [0, 0, 0], normal: [0, 0, 1] };
    const dir = vec3.normalize([1, 0, -1]);
    close(rayPlane({ origin: [0, 0, 1000], dir }, ground) as Vec3, [1000, 0, 0]);
    expect(rayPlane({ origin: [0, 0, 1000], dir: [1, 0, 0] }, ground)).toBeNull(); // parallel
    expect(rayPlane({ origin: [0, 0, 1000], dir: [0, 0, 1] }, ground)).toBeNull(); // behind
  });

  it('turns a cursor ray into a distance along a normal line', () => {
    // Line: straight up from (0,0,3000). Ray: horizontal at z = 3700 passing 500 in front of it.
    const t = closestOnLineToRay([0, 0, 3000], [0, 0, 1], { origin: [-5000, 500, 3700], dir: [1, 0, 0] });
    expect(t).toBeCloseTo(700, 9);
    const below = closestOnLineToRay([0, 0, 3000], [0, 0, 1], { origin: [-5000, 500, 2500], dir: [1, 0, 0] });
    expect(below).toBeCloseTo(-500, 9);
    // A slanted ray meets the line exactly.
    const dir = vec3.normalize([1, 0, 1]);
    expect(closestOnLineToRay([1000, 0, 0], [0, 0, 1], { origin: [0, 0, 0], dir })).toBeCloseTo(1000, 6);
    // Parallel to the line: no answer.
    expect(closestOnLineToRay([0, 0, 0], [0, 0, 1], { origin: [10, 0, 0], dir: [0, 0, 1] })).toBeNull();
    // The line's nearest approach lies behind the eye: measured from the eye instead.
    expect(closestOnLineToRay([0, 0, 0], [0, 0, 1], { origin: [100, 0, 250], dir: [1, 0, 0] })).toBeCloseTo(250, 9);
  });

  it('measures a point to a segment', () => {
    expect(distancePointSegment3([5, 3, 4], [0, 0, 0], [10, 0, 0])).toBe(5);
    expect(distancePointSegment3([-3, 4, 0], [0, 0, 0], [10, 0, 0])).toBe(5);
    expect(distancePointSegment3([13, 0, 4], [0, 0, 0], [10, 0, 0])).toBe(5);
    expect(distancePointSegment3([3, 4, 0], [0, 0, 0], [0, 0, 0])).toBe(5);
  });

  it('tests a point against a face and its holes', () => {
    const g = washer();
    expect(pointInFace(g, 0, [100, 100, 0])).toBe(true);
    expect(pointInFace(g, 0, [500, 500, 0])).toBe(false); // in the hole
    expect(pointInFace(g, 0, [1500, 500, 0])).toBe(false); // outside
    expect(pointInFace(g, 0, [100, 100, 20])).toBe(false); // off the plane
    expect(pointInFace(g, 0, [100, 100, 20], 50)).toBe(true);
    expect(pointInFace(box(), 3, [4000, 1500, 1500])).toBe(true); // a wall
    expect(pointInFace(box(), 3, [4000, 1500, 3500])).toBe(false);
  });
});

describe('freeform mesh', () => {
  it('is a MeshData with one contiguous triangle run per face', () => {
    const g = box();
    const mesh = freeformMesh(g);
    const asMeshData: MeshData = mesh; // structural assignability, checked by tsc
    expect(asMeshData.positions).toBeInstanceOf(Float32Array);
    expect(mesh.indices).toBeInstanceOf(Uint32Array);
    expect(mesh.triFace).toBeInstanceOf(Uint32Array);
    expect(mesh.positions.length).toBe(6 * 4 * 3); // no vertex shared between faces
    expect(mesh.indices.length).toBe(12 * 3);
    expect(Array.from(mesh.triFace)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  });

  it('winds every triangle to its face normal', () => {
    for (const g of [box(), washer()]) {
      const mesh = freeformMesh(g);
      const at = (i: number): Vec3 => [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
      expect(mesh.triFace.length).toBe(mesh.indices.length / 3);
      for (let t = 0; t < mesh.triFace.length; t++) {
        const [a, b, c] = [at(mesh.indices[t * 3]), at(mesh.indices[t * 3 + 1]), at(mesh.indices[t * 3 + 2])];
        const n = vec3.normalize(vec3.cross(vec3.sub(b, a), vec3.sub(c, a)));
        close(n, facePlane(g, mesh.triFace[t]).normal, 5);
      }
    }
  });

  it('leaves a hole open', () => {
    const mesh = freeformMesh(washer());
    let area = 0;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const p = (i: number): Vec3 => [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
      const [a, b, c] = [p(mesh.indices[t]), p(mesh.indices[t + 1]), p(mesh.indices[t + 2])];
      area += vec3.length(vec3.cross(vec3.sub(b, a), vec3.sub(c, a))) / 2;
    }
    expect(area).toBeCloseTo(1000 * 1000 - 200 * 200, 3);
  });

  it('skips a face with no area instead of throwing', () => {
    const g: FreeformGeometry = { vertices: [[0, 0, 0], [1, 0, 0], [2, 0, 0]], faces: [{ loop: [0, 1, 2] }] };
    expect(freeformMesh(g).indices.length).toBe(0);
  });

  it('measures the volume of a closed solid', () => {
    expect(freeformVolume(box())).toBeCloseTo(4000 * 3000 * 3000, 0);
  });

  it('lists unique edges and bounds', () => {
    expect(freeformEdges(box())).toHaveLength(12);
    const edges = freeformEdges(washer());
    expect(edges).toHaveLength(8);
    for (const [a, b] of edges) expect(a).toBeLessThan(b);
    expect(freeformBounds(box())).toEqual({ min: [0, 0, 0], max: [4000, 3000, 3000] });
    expect(freeformBounds({ vertices: [], faces: [] })).toBeNull();
  });
});

describe('freeform snapping', () => {
  it('offers vertices and edge midpoints', () => {
    const points = freeformSnapPoints(box());
    expect(points.filter((p) => p.kind === 'vertex')).toHaveLength(8);
    expect(points.filter((p) => p.kind === 'midpoint')).toHaveLength(12);
    expect(points.some((p) => p.kind === 'midpoint' && vec3.distance(p.point, [2000, 0, 0]) < 1e-9)).toBe(true);
  });

  it('infers the world X and Y directions on the ground', () => {
    const ground: Plane3 = { origin: [0, 0, 0], normal: [0, 0, 1] };
    const x = axisInference([100, 100, 0], [900, 130, 0], ground, 50);
    expect(x?.axis).toBe('x');
    close(x!.point, [900, 100, 0]);
    const y = axisInference([100, 100, 0], [80, 700, 0], ground, 50);
    expect(y?.axis).toBe('y');
    close(y!.point, [100, 700, 0]);
    expect(axisInference([100, 100, 0], [600, 600, 0], ground, 50)).toBeNull();
    expect(axisInference([100, 100, 0], [100, 100, 0], ground, 50)).toBeNull();
  });

  it('infers Z on a vertical plane and skips the axis square to it', () => {
    const wall: Plane3 = { origin: [0, 0, 0], normal: [0, -1, 0] };
    const z = axisInference([500, 0, 0], [520, 0, 900], wall, 50);
    expect(z?.axis).toBe('z');
    close(z!.point, [500, 0, 900]);
    const x = axisInference([500, 0, 0], [1500, 0, 10], wall, 50);
    expect(x?.axis).toBe('x');
    // Y is square to this wall: a cursor near `from` never reports it.
    expect(axisInference([500, 0, 0], [500, 0, 300], wall, 50)?.axis).toBe('z');
  });

  it('follows the slope on a tilted plane and offers no Z there', () => {
    const slope: Plane3 = { origin: [0, 0, 0], normal: vec3.normalize([0, -1, 1]) };
    const hit = axisInference([0, 0, 0], [5, 700, 700], slope, 50);
    expect(hit?.axis).toBe('y');
    close(hit!.point, [0, 700, 700]);
  });
});
