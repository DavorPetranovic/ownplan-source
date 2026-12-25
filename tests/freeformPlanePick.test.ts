/**
 * The pure parts of the Free form tool's "pick a plane": the planar face of a
 * triangle mesh around one triangle (flood fill, plane, outline), and the
 * camera pose that looks square at a plane. Synthetic meshes, no renderer.
 */
import { describe, expect, it } from 'vitest';
import {
  blendPose,
  chainLoops,
  coplanarFace,
  planeFacing,
  sourceTriangleCount,
  squarePose,
  vec3,
  POLE_TILT,
  type OrbitPose,
  type Plane3,
  type TriangleSource,
} from '@core/freeform';
import type { Vec3 } from '@core/geometry/vec3';

/** An indexed 1 x 1 x 1 m box at the origin, two triangles per side, outward winding. */
const boxSource = (): TriangleSource => {
  const positions = [0, 0, 0, 1000, 0, 0, 1000, 1000, 0, 0, 1000, 0, 0, 0, 1000, 1000, 0, 1000, 1000, 1000, 1000, 0, 1000, 1000];
  const quads = [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const indices: number[] = [];
  for (const [a, b, c, d] of quads) indices.push(a, b, c, a, c, d);
  return { positions, indices };
};

/** A flat n x n grid of unit squares in the plane z = `z`, non-indexed (every triangle has its own corners). */
const gridSource = (n: number, size: number, z = 0, skip: (i: number, j: number) => boolean = () => false): TriangleSource => {
  const positions: number[] = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if (skip(i, j)) continue;
      const [x0, y0, x1, y1] = [i * size, j * size, (i + 1) * size, (j + 1) * size];
      positions.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y0, z, x1, y1, z, x0, y1, z);
    }
  return { positions };
};

const loopArea = (loop: Vec3[], normal: Vec3): number => {
  let sum: Vec3 = [0, 0, 0];
  for (let i = 0; i < loop.length; i++) sum = vec3.add(sum, vec3.cross(loop[i], loop[(i + 1) % loop.length]));
  return vec3.dot(sum, normal) / 2;
};

describe('coplanarFace', () => {
  it('takes the two triangles of a box side, its plane and its four-corner outline', () => {
    const src = boxSource();
    expect(sourceTriangleCount(src)).toBe(12);
    const top = coplanarFace(src, 2)!;
    expect(top.triangles.sort()).toEqual([2, 3]);
    expect(top.plane.normal).toEqual([0, 0, 1]);
    expect(top.plane.origin[2]).toBe(1000);
    expect(top.outline).toHaveLength(1);
    expect(top.outline[0]).toHaveLength(4);
    expect(top.outline[0].every((p) => p[2] === 1000)).toBe(true);
    expect(loopArea(top.outline[0], top.plane.normal)).toBeCloseTo(1e6, 6);
    expect(top.vertices).toHaveLength(4);
    expect(top.positions).toHaveLength(18);
    // The other triangle of the side gives the same face.
    expect(coplanarFace(src, 3)!.triangles.sort()).toEqual([2, 3]);
    // The bottom looks down.
    expect(coplanarFace(src, 0)!.plane.normal).toEqual([0, 0, -1]);
  });

  it('welds positions: a non-indexed grid is one face, and a hole gives a second loop', () => {
    const whole = coplanarFace(gridSource(4, 500), 7)!;
    expect(whole.triangles).toHaveLength(32);
    expect(whole.outline).toHaveLength(1);
    expect(loopArea(whole.outline[0], [0, 0, 1])).toBeCloseTo(2000 * 2000, 6);
    expect(whole.vertices).toHaveLength(25);

    const ring = coplanarFace(gridSource(3, 500, 0, (i, j) => i === 1 && j === 1), 0)!;
    expect(ring.triangles).toHaveLength(16);
    expect(ring.outline).toHaveLength(2);
    const areas = ring.outline.map((l) => loopArea(l, [0, 0, 1])).sort((a, b) => a - b);
    // The hole runs the other way round.
    expect(areas[0]).toBeCloseTo(-500 * 500, 6);
    expect(areas[1]).toBeCloseTo(1500 * 1500, 6);
  });

  it('stops at an edge it shares with nothing: two coplanar patches that only touch at a corner, or lie apart, stay two faces', () => {
    // Squares (0, 0) and (1, 1) of a 2 x 2 grid meet at one corner only.
    const corner = gridSource(2, 500, 0, (i, j) => i !== j);
    expect(coplanarFace(corner, 0)!.triangles.sort()).toEqual([0, 1]);
    expect(coplanarFace(corner, 2)!.triangles.sort()).toEqual([2, 3]);
  });

  it('leaves out triangles off the plane by more than the tolerance, turned by more than the angle, or facing the other way', () => {
    const flat = gridSource(1, 1000).positions as number[];
    // A neighbour across the edge x = 1000: lifted 0.3 mm at its far side over 1 m (0.017 degrees) joins; 20 mm (1.1 degrees) does not.
    const neighbour = (lift: number) => [1000, 0, 0, 2000, 0, lift, 2000, 1000, lift, 1000, 0, 0, 2000, 1000, lift, 1000, 1000, 0];
    expect(coplanarFace({ positions: [...flat, ...neighbour(0.3)] }, 0)!.triangles).toHaveLength(4);
    expect(coplanarFace({ positions: [...flat, ...neighbour(20)] }, 0)!.triangles).toHaveLength(2);
    // The same strip 0.4 mm wide and steep: inside the plane tolerance but turned 45 degrees.
    const steep = [1000, 0, 0, 1000.4, 0, 0.4, 1000.4, 1000, 0.4, 1000, 0, 0, 1000.4, 1000, 0.4, 1000, 1000, 0];
    expect(coplanarFace({ positions: [...flat, ...steep] }, 0)!.triangles).toHaveLength(2);
    // A back-to-back copy (wound the other way) is another face.
    const back = [0, 0, 0, 1000, 1000, 0, 1000, 0, 0, 0, 0, 0, 0, 1000, 0, 1000, 1000, 0];
    const both = { positions: [...flat, ...back] };
    expect(coplanarFace(both, 0)!.triangles.sort()).toEqual([0, 1]);
    expect(coplanarFace(both, 2)!.plane.normal).toEqual([0, 0, -1]);
  });

  it('applies the world matrix: a rotated, moved and scaled mesh gives a world plane and world points', () => {
    // Column-major: x -> 2y, y -> z, z -> x, then moved by (100, 200, 300). The top (z = 1000) lands on x = 1100.
    const matrix = [0, 2, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 100, 200, 300, 1];
    const top = coplanarFace({ ...boxSource(), matrix }, 2)!;
    expect(top.plane.normal).toEqual([1, 0, 0]);
    expect(top.vertices.every((p) => Math.abs(p[0] - 1100) < 1e-9)).toBe(true);
    const ys = top.vertices.map((p) => p[1]).sort((a, b) => a - b);
    expect([ys[0], ys[3]]).toEqual([200, 2200]);
    expect(top.triangles.sort()).toEqual([2, 3]);
  });

  it('honours the drawn range, the accept test and the triangle cap', () => {
    const grid = gridSource(4, 500);
    expect(coplanarFace({ ...grid, triangles: 8 }, 0)!.triangles).toHaveLength(8);
    expect(coplanarFace({ ...grid, triangles: 8 }, 9)).toBeNull();
    // Hidden solids of a merged mesh: the first column only.
    const column = coplanarFace({ ...grid, accept: (t) => t < 8 }, 0)!;
    expect(column.triangles).toHaveLength(8);
    expect(coplanarFace({ ...grid, accept: (t) => t < 8 }, 12)).toBeNull();
    expect(coplanarFace(grid, 0, { maxTriangles: 5 })!.triangles).toHaveLength(5);
    // A triangle with no area has no plane.
    expect(coplanarFace({ positions: [0, 0, 0, 1, 0, 0, 2, 0, 0] }, 0)).toBeNull();
  });
});

describe('chainLoops and planeFacing', () => {
  it('chains directed edges into loops, whatever their order', () => {
    expect(chainLoops([[2, 3], [0, 1], [3, 0], [1, 2]])).toEqual([[2, 3, 0, 1]]);
    expect(chainLoops([[0, 1], [5, 6], [1, 2], [6, 7], [2, 0], [7, 5]])).toEqual([[0, 1, 2], [5, 6, 7]]);
    // An open run is kept as it is.
    expect(chainLoops([[0, 1], [1, 2]])).toEqual([[0, 1, 2]]);
  });

  it('turns a plane to look at the eye', () => {
    const plane: Plane3 = { origin: [0, 0, 1000], normal: [0, 0, 1] };
    expect(planeFacing(plane, [0, 0, 5000])).toBe(plane);
    expect(planeFacing(plane, [0, 0, -5000])).toEqual({ origin: [0, 0, 1000], normal: [0, 0, -1] });
  });
});

describe('squarePose', () => {
  const lens = { kind: 'perspective' as const, fovDeg: 45, aspect: 2 };
  const current: OrbitPose = { position: [12000, -12000, 9000], target: [4000, 3000, 1500] };
  const tan = Math.tan(Math.PI / 8);

  it('looks along minus the normal of a vertical face, Z up, the face centred and fitted with a margin', () => {
    // A 4 m wide, 2 m high wall face at y = 0 looking south.
    const plane: Plane3 = { origin: [0, 0, 0], normal: [0, -1, 0] };
    const fit: Vec3[] = [[1000, 0, 500], [5000, 0, 500], [5000, 0, 2500], [1000, 0, 2500]];
    const pose = squarePose(plane, fit, lens, current);
    expect(pose.target).toEqual([3000, 0, 1500]);
    const back = vec3.normalize(vec3.sub(pose.position, pose.target));
    expect(back[0]).toBeCloseTo(0, 12);
    expect(back[1]).toBeCloseTo(-1, 12);
    expect(back[2]).toBeCloseTo(0, 12);
    // The wider side decides here: half the width over (tan * aspect) equals half the height over tan.
    const dist = vec3.distance(pose.position, pose.target);
    expect(dist).toBeCloseTo((1000 / tan) * 1.25, 6);
    expect(pose.halfHeight).toBeCloseTo(1000 * 1.25, 6);
    // A tall face is fitted by its height.
    const tall = squarePose(plane, [[0, 0, 0], [1000, 0, 0], [1000, 0, 6000], [0, 0, 6000]], lens, current);
    expect(vec3.distance(tall.position, tall.target)).toBeCloseTo((3000 / tan) * 1.25, 6);
  });

  it('over a horizontal face it looks straight down and keeps the heading the camera had', () => {
    const plane: Plane3 = { origin: [0, 0, 3000], normal: [0, 0, 1] };
    const fit: Vec3[] = [[0, 0, 3000], [4000, 0, 3000], [4000, 3000, 3000], [0, 3000, 3000]];
    const pose = squarePose(plane, fit, lens, current);
    const off = vec3.sub(pose.position, pose.target);
    const dist = vec3.length(off);
    // Square to the face but for the pole tilt.
    expect(Math.acos(off[2] / dist)).toBeCloseTo(POLE_TILT, 9);
    // The eye stays on the side of the target it was on: the same heading.
    const was = vec3.sub(current.position, current.target);
    const heading = (v: Vec3) => Math.atan2(v[1], v[0]);
    expect(heading(off)).toBeCloseTo(heading(was), 9);
    expect(pose.target[2]).toBeCloseTo(3000, 9);
    // The face is inside the frame: its corners project within the half extents at that distance.
    const back = vec3.scale(off, 1 / dist);
    const right = vec3.normalize(vec3.cross([0, 0, 1], back));
    const up = vec3.cross(back, right);
    for (const p of fit) {
      const d = vec3.sub(p, pose.target);
      expect(Math.abs(vec3.dot(d, up))).toBeLessThanOrEqual(dist * tan + 1e-6);
      expect(Math.abs(vec3.dot(d, right))).toBeLessThanOrEqual(dist * tan * lens.aspect + 1e-6);
    }
    // From below (the normal looks down) the eye is under the face.
    const under = squarePose({ origin: [0, 0, 3000], normal: [0, 0, -1] }, fit, lens, current);
    expect(under.position[2]).toBeLessThan(3000);
    expect(heading(vec3.sub(under.position, under.target))).toBeCloseTo(heading(was), 9);
  });

  it('keeps a given distance for a point on the floor, and a tiny face is not blown up to the frame', () => {
    const floor: Plane3 = { origin: [0, 0, 0], normal: [0, 0, 1] };
    const at = squarePose(floor, [[7000, 2000, 0]], lens, current, { distance: 8000 });
    expect(vec3.distance(at.target, [7000, 2000, 0])).toBeLessThan(1e-9);
    expect(vec3.distance(at.position, at.target)).toBeCloseTo(8000, 9);
    expect(at.halfHeight).toBeNull();
    const tiny = squarePose({ origin: [0, 0, 0], normal: [1, 0, 0] }, [[0, 0, 0], [0, 10, 0], [0, 10, 10]], lens, current);
    expect(vec3.distance(tiny.position, tiny.target)).toBeCloseTo((250 / tan) * 1.25, 6);
  });

  it('an orthographic lens keeps the eye distance and names the half height to show', () => {
    const plane: Plane3 = { origin: [0, 0, 0], normal: [0, -1, 0] };
    const pose = squarePose(plane, [[0, 0, 0], [8000, 0, 0], [8000, 0, 1000], [0, 0, 1000]], { kind: 'orthographic', aspect: 2 }, current);
    expect(vec3.distance(pose.position, pose.target)).toBeCloseTo(vec3.distance(current.position, current.target), 6);
    expect(pose.halfHeight).toBeCloseTo((4000 / 2) * 1.25, 6);
  });

  it('a sloped face is seen with up the slope up on screen', () => {
    const n = vec3.normalize([0, -1, 1]);
    const pose = squarePose({ origin: [0, 0, 0], normal: n }, [[0, 0, 0], [1000, 0, 0], [1000, 1000, 1000], [0, 1000, 1000]], lens, current);
    const back = vec3.normalize(vec3.sub(pose.position, pose.target));
    expect(vec3.dot(back, n)).toBeCloseTo(1, 12);
    expect(pose.target[0]).toBeCloseTo(500, 9);
    expect(pose.target[1]).toBeCloseTo(500, 9);
    expect(pose.target[2]).toBeCloseTo(500, 9);
  });
});

describe('blendPose', () => {
  const a: OrbitPose = { position: [10000, 0, 0], target: [0, 0, 0] };
  const b: OrbitPose = { position: [1000, 6000, 0], target: [1000, 1000, 0] };

  it('ends on its two poses and swings the eye about a target that moves in a line', () => {
    expect(blendPose(a, b, 0)).toBe(a);
    expect(blendPose(a, b, 1)).toBe(b);
    const mid = blendPose(a, b, 0.5);
    expect(mid.target).toEqual([500, 500, 0]);
    const off = vec3.sub(mid.position, mid.target);
    // Half way round a quarter turn, at the mean distance.
    expect(vec3.length(off)).toBeCloseTo(7500, 9);
    expect(Math.atan2(off[1], off[0])).toBeCloseTo(Math.PI / 4, 9);
  });

  it('opposite eyes go round over the side, never through the target', () => {
    const c: OrbitPose = { position: [-10000, 0, 0], target: [0, 0, 0] };
    const mid = blendPose(a, c, 0.5);
    expect(vec3.length(vec3.sub(mid.position, mid.target))).toBeCloseTo(10000, 6);
  });
});
