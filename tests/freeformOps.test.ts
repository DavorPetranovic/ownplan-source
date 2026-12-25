/**
 * Free form editing operations: drawing a face, drawing a face on a face,
 * push/pull (slide, extrude, boss, recess, refusals), whole-geometry
 * transforms, load-time validation and the closed-solid test. Inputs are
 * deep-frozen: an operation that mutates one throws.
 */
import { describe, expect, it } from 'vitest';
import { type Vec3 } from '../src/core/geometry/vec3';
import {
  addFace,
  compactGeometry,
  facePlane,
  freeformBounds,
  freeformMesh,
  freeformVolume,
  isClosedSolid,
  newFaceGeometry,
  pushPullFace,
  transformGeometry,
  translateGeometry,
  validateGeometry,
  vec3,
  type FreeformEdit,
  type FreeformGeometry,
  type FreeformResult,
} from '../src/core/freeform';

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
};

const ok = (r: FreeformResult): FreeformEdit => {
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  deepFreeze(r.geometry);
  return r;
};
const reason = (r: FreeformResult): string => {
  expect(r.ok).toBe(false);
  return r.ok ? '' : r.reason;
};

const RECT: Vec3[] = deepFreeze([
  [0, 0, 0],
  [4000, 0, 0],
  [4000, 3000, 0],
  [0, 3000, 0],
]);
const W = 4000;
const D = 3000;
const H = 3000;

/** The index of the face whose normal is `normal` and whose plane passes through `through`. */
const faceAt = (g: FreeformGeometry, normal: Vec3, through: Vec3): number => {
  const hits = g.faces
    .map((_, i) => i)
    .filter((i) => {
      const p = facePlane(g, i);
      return vec3.distance(p.normal, normal) < 1e-6 && Math.abs(vec3.dot(vec3.sub(through, p.origin), p.normal)) < 1e-6;
    });
  expect(hits).toHaveLength(1);
  return hits[0];
};

/** Every mesh triangle agrees with its face's normal, and every face has triangles. */
const expectMeshAgrees = (g: FreeformGeometry): void => {
  const mesh = freeformMesh(g);
  const at = (i: number): Vec3 => [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
  expect(new Set(mesh.triFace).size).toBe(g.faces.length);
  for (let t = 0; t < mesh.triFace.length; t++) {
    const [a, b, c] = [at(mesh.indices[t * 3]), at(mesh.indices[t * 3 + 1]), at(mesh.indices[t * 3 + 2])];
    const n = vec3.normalize(vec3.cross(vec3.sub(b, a), vec3.sub(c, a)));
    const fn = facePlane(g, mesh.triFace[t]).normal;
    expect(vec3.dot(n, fn)).toBeCloseTo(1, 5);
    if (t > 0) expect(mesh.triFace[t]).toBeGreaterThanOrEqual(mesh.triFace[t - 1]);
  }
};

const base = (): FreeformEdit => ok(newFaceGeometry(RECT));
const prism = (): FreeformEdit => ok(pushPullFace(base().geometry, 0, H));

describe('drawing a face', () => {
  it('makes one upward face from a rectangle, whichever way it was drawn', () => {
    const ccw = base();
    expect(ccw.geometry.faces).toHaveLength(1);
    expect(ccw.geometry.vertices).toHaveLength(4);
    expect(ccw.face).toBe(0);
    expect(facePlane(ccw.geometry, 0).normal[2]).toBeCloseTo(1, 9);

    const cw = ok(newFaceGeometry(deepFreeze([...RECT].reverse())));
    expect(facePlane(cw.geometry, 0).normal[2]).toBeCloseTo(1, 9);
  });

  it('drops repeated points, including a closing repeat of the first', () => {
    const r = ok(newFaceGeometry([RECT[0], RECT[0], RECT[1], RECT[2], [4000, 3000, 0.001], RECT[3], RECT[0]]));
    expect(r.geometry.vertices).toHaveLength(4);
    expect(r.geometry.faces[0].loop).toHaveLength(4);
  });

  it('refuses fewer than three points, a line, a warped loop and a crossing loop', () => {
    expect(reason(newFaceGeometry([RECT[0], RECT[1]]))).toMatch(/three points/);
    expect(reason(newFaceGeometry([RECT[0], RECT[1], RECT[1]]))).toMatch(/three points/);
    expect(reason(newFaceGeometry([[0, 0, 0], [1000, 0, 0], [2000, 0, 0]]))).toMatch(/one line/);
    expect(reason(newFaceGeometry([RECT[0], RECT[1], [4000, 3000, 40], RECT[3]]))).toMatch(/not in one plane/);
    // A bow tie: symmetric (no net area) and lopsided.
    expect(reason(newFaceGeometry([RECT[0], RECT[1], RECT[3], RECT[2]]))).toMatch(/crosses itself/);
    expect(reason(newFaceGeometry([RECT[0], RECT[1], [1000, 3000, 0], [4000, 2000, 0]]))).toMatch(/crosses itself/);
    expect(reason(newFaceGeometry([RECT[0], [NaN, 0, 0], RECT[2]]))).toMatch(/valid position/);
  });

  it('flattens a loop that is within tolerance of its plane', () => {
    const r = ok(newFaceGeometry([RECT[0], RECT[1], [4000, 3000, 0.3], RECT[3]]));
    const plane = facePlane(r.geometry, 0);
    for (const v of r.geometry.vertices) {
      expect(Math.abs(vec3.dot(vec3.sub(v, plane.origin), plane.normal))).toBeLessThan(1e-9);
    }
  });

  it('keeps a vertical face as drawn', () => {
    const r = ok(newFaceGeometry([[0, 0, 0], [1000, 0, 0], [1000, 0, 2000], [0, 0, 2000]]));
    expect(facePlane(r.geometry, 0).normal[1]).toBeCloseTo(-1, 9);
  });
});

describe('push/pull', () => {
  it('pulls a lone rectangle up into a closed prism', () => {
    const start = base();
    const r = ok(pushPullFace(start.geometry, 0, H));
    const g = r.geometry;
    expect(g.faces).toHaveLength(6);
    expect(g.vertices).toHaveLength(8);
    expect(isClosedSolid(g)).toBe(true);
    expect(freeformVolume(g)).toBeCloseTo(W * D * H, 0);
    expectMeshAgrees(g);
    // The pulled face is still face `r.face`, now on top and looking up.
    const top = facePlane(g, r.face);
    expect(top.normal[2]).toBeCloseTo(1, 9);
    expect(top.origin[2]).toBeCloseTo(H, 9);
    expect(freeformBounds(g)).toEqual({ min: [0, 0, 0], max: [W, D, H] });
    // The source is untouched (it is frozen) and its vertices are reused by identity.
    expect(start.geometry.faces).toHaveLength(1);
    for (const v of start.geometry.vertices) expect(g.vertices).toContain(v);
  });

  it('pulls a lone rectangle down into a prism that still looks outward', () => {
    const r = ok(pushPullFace(base().geometry, 0, -500));
    const g = r.geometry;
    expect(g.faces).toHaveLength(6);
    expect(g.vertices).toHaveLength(8);
    expect(isClosedSolid(g)).toBe(true);
    expect(freeformVolume(g)).toBeCloseTo(W * D * 500, 0);
    expect(freeformBounds(g)).toEqual({ min: [0, 0, -500], max: [W, D, 0] });
    expect(facePlane(g, r.face).normal[2]).toBeCloseTo(-1, 9);
    expectMeshAgrees(g);
  });

  it('slides the top of a prism instead of stacking a new one', () => {
    const box = prism();
    const r = ok(pushPullFace(box.geometry, box.face, 500));
    const g = r.geometry;
    expect(g.faces).toHaveLength(6);
    expect(g.vertices).toHaveLength(8);
    expect(r.face).toBe(box.face);
    expect(freeformBounds(g)).toEqual({ min: [0, 0, 0], max: [W, D, H + 500] });
    expect(isClosedSolid(g)).toBe(true);
    expect(freeformVolume(g)).toBeCloseTo(W * D * (H + 500), 0);
    // Faces are reused by identity; only the four top vertices are new tuples.
    g.faces.forEach((f, i) => expect(f).toBe(box.geometry.faces[i]));
    expect(g.vertices.filter((v) => !box.geometry.vertices.includes(v))).toHaveLength(4);
    expectMeshAgrees(g);
  });

  it('slides a side wall of the box', () => {
    const box = prism().geometry;
    const east = faceAt(box, [1, 0, 0], [W, 0, 0]);
    const g = ok(pushPullFace(box, east, 1000)).geometry;
    expect(g.faces).toHaveLength(6);
    expect(g.vertices).toHaveLength(8);
    expect(freeformBounds(g)).toEqual({ min: [0, 0, 0], max: [W + 1000, D, H] });
    expect(isClosedSolid(g)).toBe(true);

    const pushed = ok(pushPullFace(box, east, -1500)).geometry;
    expect(pushed.faces).toHaveLength(6);
    expect(freeformVolume(pushed)).toBeCloseTo((W - 1500) * D * H, 0);
  });

  it('refuses a slide to or past the opposite face', () => {
    const box = prism();
    expect(reason(pushPullFace(box.geometry, box.face, -H))).toMatch(/another part/);
    expect(reason(pushPullFace(box.geometry, box.face, -H - 200))).toMatch(/another part/);
    expect(pushPullFace(box.geometry, box.face, -H + 1).ok).toBe(true);
  });

  it('refuses a zero distance and a missing face', () => {
    const box = prism();
    expect(reason(pushPullFace(box.geometry, box.face, 0))).toMatch(/distance/);
    expect(reason(pushPullFace(box.geometry, box.face, 1e-9))).toMatch(/distance/);
    expect(reason(pushPullFace(box.geometry, box.face, NaN))).toMatch(/distance/);
    expect(reason(pushPullFace(box.geometry, 99, 100))).toMatch(/no longer exists/);
  });

  it('extrudes a slanted-sided top instead of sliding it', () => {
    // Two top corners shifted sideways: some side no longer runs along the top's normal.
    const box = prism();
    const g0 = box.geometry;
    const topLoop = g0.faces[box.face].loop;
    const lean = new Set([topLoop[0], topLoop[1]]);
    const wedge = deepFreeze({
      vertices: g0.vertices.map((v, i) => (lean.has(i) ? ([v[0], v[1] + 500, v[2]] as Vec3) : v)),
      faces: g0.faces,
    });
    const r = ok(pushPullFace(wedge, box.face, 400));
    expect(r.geometry.faces).toHaveLength(10);
    expect(r.geometry.vertices).toHaveLength(12);
    expect(isClosedSolid(r.geometry)).toBe(true);
  });
});

describe('a face drawn on a face', () => {
  const INNER: Vec3[] = deepFreeze([
    [1000, 1000, H],
    [2000, 1000, H],
    [2000, 2000, H],
    [1000, 2000, H],
  ]);
  const drawn = (points: Vec3[] = INNER): { box: FreeformEdit; r: FreeformEdit } => {
    const box = prism();
    return { box, r: ok(addFace(box.geometry, points, box.face)) };
  };

  it('cuts a hole in the host and adds a seventh face', () => {
    const { box, r } = drawn();
    const g = r.geometry;
    expect(g.faces).toHaveLength(7);
    expect(g.vertices).toHaveLength(12);
    expect(r.face).toBe(6);
    expect(g.faces[box.face].holes).toHaveLength(1);
    expect(g.faces[box.face].holes![0]).toEqual([...g.faces[6].loop].reverse());
    expect(facePlane(g, 6).normal[2]).toBeCloseTo(1, 9);
    // Host and inner face tile the old top exactly: still a closed solid of the same volume.
    expect(isClosedSolid(g)).toBe(true);
    expect(freeformVolume(g)).toBeCloseTo(W * D * H, 0);
    expectMeshAgrees(g);
    // Untouched faces and all old vertices are reused.
    g.faces.forEach((f, i) => {
      if (i < 6 && i !== box.face) expect(f).toBe(box.geometry.faces[i]);
    });
    box.geometry.vertices.forEach((v, i) => expect(g.vertices[i]).toBe(v));
  });

  it('takes the host direction whichever way the loop was drawn', () => {
    const { r } = drawn([...INNER].reverse());
    expect(facePlane(r.geometry, r.face).normal[2]).toBeCloseTo(1, 9);
    expect(isClosedSolid(r.geometry)).toBe(true);
  });

  it('pulls the inner face up into a boss', () => {
    const { r } = drawn();
    const boss = ok(pushPullFace(r.geometry, r.face, 1000));
    const g = boss.geometry;
    expect(g.faces).toHaveLength(11);
    expect(g.vertices).toHaveLength(16);
    expect(isClosedSolid(g)).toBe(true);
    expect(freeformVolume(g)).toBeCloseTo(W * D * H + 1000 * 1000 * 1000, 0);
    expect(freeformBounds(g)!.max[2]).toBe(H + 1000);
    expectMeshAgrees(g);

    // Pulling the boss top again slides it.
    const taller = ok(pushPullFace(g, boss.face, 250)).geometry;
    expect(taller.faces).toHaveLength(11);
    expect(freeformVolume(taller)).toBeCloseTo(W * D * H + 1000 * 1000 * 1250, 0);
  });

  it('pushes the inner face down into a recess', () => {
    const { r } = drawn();
    const recess = ok(pushPullFace(r.geometry, r.face, -500));
    const g = recess.geometry;
    expect(g.faces).toHaveLength(11);
    expect(g.vertices).toHaveLength(16);
    expect(isClosedSolid(g)).toBe(true);
    expect(freeformVolume(g)).toBeCloseTo(W * D * H - 1000 * 1000 * 500, 0);
    expect(freeformBounds(g)!.max[2]).toBe(H);
    expect(facePlane(g, recess.face).origin[2]).toBeCloseTo(H - 500, 9);
    expect(facePlane(g, recess.face).normal[2]).toBeCloseTo(1, 9);
    expectMeshAgrees(g);

    // The pocket floor slides deeper, and may not come back up to the rim.
    const deeper = ok(pushPullFace(g, recess.face, -200)).geometry;
    expect(deeper.faces).toHaveLength(11);
    expect(freeformVolume(deeper)).toBeCloseTo(W * D * H - 1000 * 1000 * 700, 0);
    expect(reason(pushPullFace(g, recess.face, 500))).toMatch(/flush/);
  });

  it('slides the host around a boss, down to the boss height and no further', () => {
    const { box, r } = drawn();
    const boss = ok(pushPullFace(r.geometry, r.face, 1000)).geometry;
    const raised = ok(pushPullFace(boss, box.face, 400)).geometry;
    expect(raised.faces).toHaveLength(11);
    expect(isClosedSolid(raised)).toBe(true);
    expect(freeformVolume(raised)).toBeCloseTo(W * D * (H + 400) + 1000 * 1000 * 600, 0);
    expect(reason(pushPullFace(boss, box.face, 1000))).toMatch(/flush/);
  });

  it('refuses a loop that crosses or touches the host outline, or an opening', () => {
    const { box, r } = drawn();
    const crossing: Vec3[] = [[3000, 1000, H], [5000, 1000, H], [5000, 2000, H], [3000, 2000, H]];
    expect(reason(addFace(box.geometry, crossing, box.face))).toMatch(/outline/);
    const fromCorner: Vec3[] = [[0, 0, H], [500, 0, H], [500, 500, H], [0, 500, H]];
    expect(reason(addFace(box.geometry, fromCorner, box.face))).toMatch(/outline/);
    const overHole: Vec3[] = [[1500, 1500, H], [2500, 1500, H], [2500, 2500, H], [1500, 2500, H]];
    expect(reason(addFace(r.geometry, overHole, box.face))).toMatch(/opening/);
    const aroundHole: Vec3[] = [[500, 500, H], [2500, 500, H], [2500, 2500, H], [500, 2500, H]];
    expect(reason(addFace(r.geometry, aroundHole, box.face))).toMatch(/surrounds an opening/);
    const around: Vec3[] = [[-500, -500, H], [5000, -500, H], [5000, 4000, H], [-500, 4000, H]];
    expect(reason(addFace(box.geometry, around, box.face))).toMatch(/surrounds the face/);
  });

  it('adds a second opening beside the first', () => {
    const { box, r } = drawn();
    const second: Vec3[] = [[2500, 500, H], [3500, 500, H], [3500, 1500, H], [2500, 1500, H]];
    const g = ok(addFace(r.geometry, second, box.face)).geometry;
    expect(g.faces).toHaveLength(8);
    expect(g.faces[box.face].holes).toHaveLength(2);
    expect(isClosedSolid(g)).toBe(true);
  });

  it('adds a plain face when the points are off the host plane or beside the host', () => {
    const box = prism();
    const above = INNER.map((p) => [p[0], p[1], H + 800] as Vec3);
    const g = ok(addFace(box.geometry, above, box.face)).geometry;
    expect(g.faces).toHaveLength(7);
    expect(g.faces[box.face]).toBe(box.geometry.faces[box.face]);
    const beside: Vec3[] = [[6000, 0, H], [7000, 0, H], [7000, 1000, H], [6000, 1000, H]];
    const g2 = ok(addFace(box.geometry, beside, box.face)).geometry;
    expect(g2.faces[box.face].holes).toBeUndefined();
    expect(g2.faces).toHaveLength(7);
  });

  it('welds new points to existing vertices', () => {
    const box = prism();
    // A wall-height fin standing on the top's east edge: two points are the box's own corners.
    const corners = box.geometry.faces[box.face].loop.map((i) => box.geometry.vertices[i]);
    const a = corners.find((v) => v[0] === W && v[1] === 0)!;
    const b = corners.find((v) => v[0] === W && v[1] === D)!;
    const fin: Vec3[] = [[a[0], a[1], a[2] + 0.004], b, [W, D, H + 900], [W, 0, H + 900]];
    const r = ok(addFace(box.geometry, fin));
    expect(r.geometry.vertices).toHaveLength(10);
    expect(r.geometry.faces[r.face].loop).toContain(box.geometry.vertices.indexOf(a));
    expect(r.geometry.faces[r.face].loop).toContain(box.geometry.vertices.indexOf(b));
  });
});

describe('whole-geometry edits', () => {
  it('translates without touching faces', () => {
    const box = prism().geometry;
    const moved = translateGeometry(box, [100, 200, 300]);
    expect(moved).not.toBe(box);
    expect(freeformBounds(moved)).toEqual({ min: [100, 200, 300], max: [W + 100, D + 200, H + 300] });
    moved.faces.forEach((f, i) => expect(f).toBe(box.faces[i]));
    expect(freeformBounds(box)).toEqual({ min: [0, 0, 0], max: [W, D, H] });
  });

  it('rotates keeping the winding and mirrors flipping it', () => {
    const box = prism().geometry;
    const rotated = transformGeometry(box, ([x, y, z]) => [-y, x, z], false);
    expect(isClosedSolid(rotated)).toBe(true);
    expect(freeformVolume(rotated)).toBeCloseTo(W * D * H, 0);

    const mirror = ([x, y, z]: Vec3): Vec3 => [-x, y, z];
    expect(freeformVolume(transformGeometry(box, mirror, false))).toBeCloseTo(-W * D * H, 0);
    const mirrored = transformGeometry(box, mirror, true);
    expect(isClosedSolid(mirrored)).toBe(true);
    expect(freeformVolume(mirrored)).toBeCloseTo(W * D * H, 0);
    expect(freeformBounds(mirrored)!.min[0]).toBe(-W);
  });

  it('flips holes with their face', () => {
    const box = prism();
    const withHole = ok(addFace(box.geometry, [[1000, 1000, H], [2000, 1000, H], [2000, 2000, H], [1000, 2000, H]], box.face));
    const mirrored = transformGeometry(withHole.geometry, ([x, y, z]) => [x, -y, z], true);
    expect(isClosedSolid(mirrored)).toBe(true);
    expect(freeformVolume(mirrored)).toBeCloseTo(W * D * H, 0);
  });

  it('drops unused vertices and renumbers', () => {
    const g: FreeformGeometry = deepFreeze({
      vertices: [[9, 9, 9], [0, 0, 0], [1000, 0, 0], [5, 5, 5], [1000, 1000, 0]],
      faces: [{ loop: [1, 2, 4] }],
    });
    const c = compactGeometry(g);
    expect(c.vertices).toEqual([[0, 0, 0], [1000, 0, 0], [1000, 1000, 0]]);
    expect(c.faces).toEqual([{ loop: [0, 1, 2] }]);
    expect(c.vertices[0]).toBe(g.vertices[1]);
    expect(compactGeometry(c)).toBe(c);
  });
});

describe('validateGeometry', () => {
  it('returns a clean geometry as it is', () => {
    const box = prism().geometry;
    expect(validateGeometry(box)).toBe(box);
  });

  it('drops bad vertices, short faces and bad holes', () => {
    const dirty = deepFreeze({
      vertices: [
        [0, 0, 0],
        [1000, 0, 0],
        [1000, 1000, 0],
        [0, 1000, 0],
        [NaN, 0, 0],
        [Infinity, 1, 2],
        [400, 400, 0],
        [600, 400, 0],
        [600, 600, 0],
        [1, 2],
      ],
      faces: [
        { loop: [0, 1, 2, 3], holes: [[8, 7, 6], [8, 7, 4], [8, 7, 99], [8, 7]] },
        { loop: [0, 1, 4] }, // a non-finite vertex leaves two
        { loop: [0, 1, 1, 0] }, // two distinct
        { loop: [0, 1, 77, 2] }, // out of range index dropped, three remain
        { loop: [0, 1, 9] }, // malformed vertex
        { holes: [[0, 1, 2]] },
        null,
      ],
    }) as unknown as FreeformGeometry;
    const clean = validateGeometry(dirty);
    expect(clean.vertices).toHaveLength(7);
    for (const v of clean.vertices) expect(v.every(Number.isFinite)).toBe(true);
    expect(clean.faces).toEqual([{ loop: [0, 1, 2, 3], holes: [[6, 5, 4]] }, { loop: [0, 1, 2] }]);
    expect(validateGeometry(clean)).toBe(clean);
  });

  it('survives a geometry with no arrays', () => {
    expect(validateGeometry({} as FreeformGeometry)).toEqual({ vertices: [], faces: [] });
  });
});

describe('isClosedSolid', () => {
  it('rejects an open shell, a flipped face and an empty geometry', () => {
    const box = prism().geometry;
    expect(isClosedSolid(base().geometry)).toBe(false);
    expect(isClosedSolid({ vertices: [], faces: [] })).toBe(false);
    expect(isClosedSolid({ vertices: box.vertices, faces: box.faces.slice(1) })).toBe(false);
    const flipped = box.faces.map((f, i) => (i === 2 ? { loop: [...f.loop].reverse() } : f));
    expect(isClosedSolid({ vertices: box.vertices, faces: flipped })).toBe(false);
  });
});
