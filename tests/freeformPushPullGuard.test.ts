/**
 * Push/pull correctness of a Free form: the swept-volume guard shared by slide
 * and extrude, the flush refusal, the cap rule, and a fixed sequence of
 * operations that must keep a closed solid closed.
 */
import { describe, expect, it } from 'vitest';
import { type Vec3 } from '../src/core/geometry/vec3';
import {
  addFace,
  facePlane,
  freeformBounds,
  freeformFaceArea,
  freeformTriangulation,
  freeformVolume,
  isClosedSolid,
  newFaceGeometry,
  planeBasis,
  pushPullFace,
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
const rect = (x0: number, y0: number, x1: number, y1: number, z = 0): Vec3[] => [
  [x0, y0, z],
  [x1, y0, z],
  [x1, y1, z],
  [x0, y1, z],
];
/** The face whose normal is `normal` and whose plane passes through `through`. */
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
const expectSolid = (g: FreeformGeometry, volume: number): void => {
  expect(isClosedSolid(g)).toBe(true);
  expect(freeformVolume(g)).toBeCloseTo(volume, 0);
  expect(volume).toBeGreaterThan(0);
};

/**
 * An oracle independent of the guard: the number of triangle edges that pass
 * through the inside of a triangle of another face. 0 for a body that does
 * not cut through itself.
 */
const piercings = (g: FreeformGeometry): number => {
  const mesh = freeformTriangulation(g);
  const at = (i: number): Vec3 => g.vertices[mesh.source[i]];
  const tris = mesh.triFace.map((face, t) => ({
    face,
    p: [at(mesh.indices[t * 3]), at(mesh.indices[t * 3 + 1]), at(mesh.indices[t * 3 + 2])] as Vec3[],
  }));
  const EPS = 1e-3;
  let count = 0;
  for (const a of tris) {
    for (const b of tris) {
      if (a.face === b.face) continue;
      const n = vec3.normalize(vec3.cross(vec3.sub(b.p[1], b.p[0]), vec3.sub(b.p[2], b.p[0])));
      if (vec3.length(n) === 0) continue;
      for (let e = 0; e < 3; e++) {
        const p = a.p[e];
        const q = a.p[(e + 1) % 3];
        const dp = vec3.dot(vec3.sub(p, b.p[0]), n);
        const dq = vec3.dot(vec3.sub(q, b.p[0]), n);
        if (Math.abs(dp) < EPS || Math.abs(dq) < EPS || dp > 0 === dq > 0) continue;
        const x = vec3.lerp(p, q, dp / (dp - dq));
        // Strictly inside b: on the inner side of each edge by more than EPS.
        const inside = [0, 1, 2].every((k) => {
          const edge = vec3.normalize(vec3.sub(b.p[(k + 1) % 3], b.p[k]));
          return vec3.dot(vec3.cross(edge, vec3.sub(x, b.p[k])), n) > EPS;
        });
        if (inside) count++;
      }
    }
  }
  return count;
};

/** A 1000 cube standing on the ground; `top` is its lid. */
const cube = (): { g: FreeformGeometry; top: number } => {
  const r = ok(pushPullFace(ok(newFaceGeometry(rect(0, 0, 1000, 1000))).geometry, 0, 1000));
  return { g: r.geometry, top: r.face };
};
/** The cube with a 600 x 600 face drawn on its lid. */
const cubeWithInner = (): { g: FreeformGeometry; top: number; inner: number } => {
  const { g, top } = cube();
  const r = ok(addFace(g, rect(200, 200, 800, 800, 1000), top));
  return { g: r.geometry, top, inner: r.face };
};

describe('push/pull: the swept volume may not reach other geometry', () => {
  it('refuses the first push of a drawn-on face to or through the opposite side (finding 1)', () => {
    const { g, inner } = cubeWithInner();
    expect(reason(pushPullFace(g, inner, -1000))).toMatch(/another part/);
    expect(reason(pushPullFace(g, inner, -1500))).toMatch(/another part/);
    expectSolid(ok(pushPullFace(g, inner, -999)).geometry, 1e9 - 600 * 600 * 999);
  });

  it('refuses a recess floor slid through the bottom (finding 1)', () => {
    const { g, inner } = cubeWithInner();
    const recess = ok(pushPullFace(g, inner, -500));
    expect(reason(pushPullFace(recess.geometry, recess.face, -500))).toMatch(/another part/);
    expect(reason(pushPullFace(recess.geometry, recess.face, -2000))).toMatch(/another part/);
    expectSolid(ok(pushPullFace(recess.geometry, recess.face, -499)).geometry, 1e9 - 600 * 600 * 999);
  });

  it('refuses a boss pulled into an overhang of the same body', () => {
    // A C-shaped section pulled along y: the lower arm's top faces the upper arm's underside.
    const section: Vec3[] = [
      [0, 0, 0],
      [1000, 0, 0],
      [1000, 0, 300],
      [300, 0, 300],
      [300, 0, 700],
      [1000, 0, 700],
      [1000, 0, 1000],
      [0, 0, 1000],
    ];
    const r = ok(pushPullFace(ok(newFaceGeometry(section)).geometry, 0, -1000)); // drawn looking along -y
    expect(isClosedSolid(r.geometry)).toBe(true);
    const lower = faceAt(r.geometry, [0, 0, 1], [500, 500, 300]);
    const drawn = ok(addFace(r.geometry, [[500, 300, 300], [800, 300, 300], [800, 600, 300], [500, 600, 300]], lower));
    expect(reason(pushPullFace(drawn.geometry, drawn.face, 400))).toMatch(/another part/);
    expect(reason(pushPullFace(drawn.geometry, drawn.face, 600))).toMatch(/another part/);
    expect(isClosedSolid(ok(pushPullFace(drawn.geometry, drawn.face, 399)).geometry)).toBe(true);
  });

  it('refuses a slide through a recess the face is not attached to (finding 2)', () => {
    const { g, inner } = cubeWithInner();
    const recess = ok(pushPullFace(g, inner, -700)).geometry; // floor at z = 300
    const bottom = faceAt(recess, [0, 0, -1], [0, 0, 0]);
    expect(reason(pushPullFace(recess, bottom, -600))).toMatch(/another part/);
    expect(reason(pushPullFace(recess, bottom, -300))).toMatch(/another part/);
    expectSolid(ok(pushPullFace(recess, bottom, -200)).geometry, 800 * 1e6 - 600 * 600 * 700);
    // A side wall stops at the recess too.
    const east = faceAt(recess, [1, 0, 0], [1000, 0, 0]);
    expect(reason(pushPullFace(recess, east, -250))).toMatch(/another part/);
    expect(pushPullFace(recess, east, -150).ok).toBe(true);
  });

  it('slides a boss wall past corners that are nowhere near it (finding 3)', () => {
    const outline: Vec3[] = [
      [0, 0, 0],
      [2000, 0, 0],
      [2000, 1000, 0],
      [1000, 1000, 0],
      [1000, 2000, 0],
      [0, 2000, 0],
    ];
    const body = ok(pushPullFace(ok(newFaceGeometry(outline)).geometry, 0, 1000));
    const drawn = ok(addFace(body.geometry, rect(200, 200, 600, 600, 1000), body.face));
    const boss = ok(pushPullFace(drawn.geometry, drawn.face, 300)).geometry;
    const wall = faceAt(boss, [1, 0, 0], [600, 0, 0]);
    const bodyVolume = 3e9;

    // To x = 1100: past the notch corner at x = 1000, clear of everything.
    expectSolid(ok(pushPullFace(boss, wall, 500)).geometry, bodyVolume + 900 * 400 * 300);
    // Back to its own opposite wall, and off the end of the arm.
    expect(reason(pushPullFace(boss, wall, -400))).toMatch(/another part/);
    expect(reason(pushPullFace(boss, wall, 1500))).toMatch(/edge of a face/);
    expect(reason(pushPullFace(boss, wall, 1400))).toMatch(/edge of a face/);
    expect(pushPullFace(boss, wall, 1399).ok).toBe(true);

    // The same wall of a recess, widened past the notch corner.
    const recess = ok(pushPullFace(drawn.geometry, drawn.face, -300)).geometry;
    const side = faceAt(recess, [-1, 0, 0], [600, 0, 0]);
    expectSolid(ok(pushPullFace(recess, side, -500)).geometry, bodyVolume - 900 * 400 * 300);
    // Through the end of the arm is into other geometry.
    expect(reason(pushPullFace(recess, side, -1400))).toMatch(/another part/);
  });

  it('says what to do when a recess or boss is brought back flush or past it (finding 4)', () => {
    const { g, top, inner } = cubeWithInner();
    const recess = ok(pushPullFace(g, inner, -500));
    for (const d of [500, 501, 900]) {
      const why = reason(pushPullFace(recess.geometry, recess.face, d));
      expect(why).toMatch(/flush/);
      expect(why).toMatch(/not merged in this version/);
      expect(why).not.toMatch(/another part/);
    }
    expect(pushPullFace(recess.geometry, recess.face, 499).ok).toBe(true);

    const boss = ok(pushPullFace(g, inner, 500));
    expect(reason(pushPullFace(boss.geometry, boss.face, -500))).toMatch(/flush/);
    expect(reason(pushPullFace(boss.geometry, boss.face, -700))).toMatch(/flush/);
    // The lid rising around the boss comes flush with the boss top.
    expect(reason(pushPullFace(boss.geometry, top, 500))).toMatch(/flush/);
    expect(pushPullFace(boss.geometry, top, 499).ok).toBe(true);
  });
});

describe('push/pull: a cap where a cap closes the body (finding 5)', () => {
  it('closes a lone face, both ways', () => {
    const flat = ok(newFaceGeometry(rect(0, 0, 1000, 1000))).geometry;
    expectSolid(ok(pushPullFace(flat, 0, 500)).geometry, 5e8);
    expectSolid(ok(pushPullFace(flat, 0, -500)).geometry, 5e8);
  });

  it('closes a boss and a recess on a host without a cap', () => {
    const { g, inner } = cubeWithInner();
    const boss = ok(pushPullFace(g, inner, 300)).geometry;
    expect(boss.faces).toHaveLength(11);
    expectSolid(boss, 1e9 + 600 * 600 * 300);
    const recess = ok(pushPullFace(g, inner, -300)).geometry;
    expect(recess.faces).toHaveLength(11);
    expectSolid(recess, 1e9 - 600 * 600 * 300);
  });

  it('closes a face drawn on the ground against the foot of a body', () => {
    const { g } = cube();
    // Two of its corners are the cube's own bottom corners.
    const beside = ok(addFace(g, rect(1000, 0, 2000, 1000)));
    expect(beside.geometry.vertices).toHaveLength(10);
    const up = ok(pushPullFace(beside.geometry, beside.face, 500));
    expect(up.face).toBe(beside.face);
    expect(up.geometry.faces).toHaveLength(12);
    expectSolid(up.geometry, 1e9 + 5e8);
    expect(facePlane(up.geometry, up.face).origin[2]).toBe(500);
    expectSolid(ok(pushPullFace(beside.geometry, beside.face, -500)).geometry, 1e9 + 5e8);
    // The cube is as it was: the block stands on vertices of its own.
    g.faces.forEach((f, i) => expect(up.geometry.faces[i]).toBe(f));
  });

  it('closes two flat faces that share an edge once both are pulled', () => {
    const first = ok(newFaceGeometry(rect(0, 0, 1000, 1000)));
    const second = ok(addFace(first.geometry, rect(1000, 0, 2000, 1000)));
    expect(second.geometry.vertices).toHaveLength(6);
    const one = ok(pushPullFace(second.geometry, first.face, 500));
    // The first block is closed on its own; the second face is still a flat face beside it.
    expect(one.geometry.faces).toHaveLength(7);
    const block: FreeformGeometry = { vertices: one.geometry.vertices, faces: one.geometry.faces.filter((_, i) => i !== second.face) };
    expectSolid(block, 5e8);
    const both = ok(pushPullFace(one.geometry, second.face, 800));
    expectSolid(both.geometry, 5e8 + 8e8);
  });

  it('closes the ring around a face drawn on a flat face, both ways', () => {
    const flat = ok(newFaceGeometry(rect(0, 0, 1000, 1000)));
    const drawn = ok(addFace(flat.geometry, rect(200, 200, 800, 800), flat.face));
    const ringArea = 1e6 - 600 * 600;

    // Forwards: walls round a pocket whose floor is the inner face.
    const up = ok(pushPullFace(drawn.geometry, flat.face, 500));
    expect(up.face).toBe(flat.face);
    expectSolid(up.geometry, ringArea * 500);
    expect(up.geometry.faces[drawn.face]).toBe(drawn.geometry.faces[drawn.face]);
    expect(freeformBounds(up.geometry)).toEqual({ min: [0, 0, 0], max: [1000, 1000, 500] });
    // The floor has nothing under it: it rises, it does not sink.
    expect(reason(pushPullFace(up.geometry, drawn.face, -100))).toMatch(/nothing behind/);
    expectSolid(ok(pushPullFace(up.geometry, drawn.face, 200)).geometry, ringArea * 500 + 600 * 600 * 200);

    // Backwards: a whole block under the sheet, the inner face still in its top.
    const down = ok(pushPullFace(drawn.geometry, flat.face, -500));
    expect(down.face).toBe(flat.face);
    expectSolid(down.geometry, 1e6 * 500);
    expect(facePlane(down.geometry, down.face).normal[2]).toBeCloseTo(-1, 9);
    expect(down.geometry.faces[drawn.face]).toBe(drawn.geometry.faces[drawn.face]);
    expect(freeformBounds(down.geometry)).toEqual({ min: [0, 0, -500], max: [1000, 1000, 0] });
  });
});

describe('push/pull: a fixed sequence of operations on a closed solid', () => {
  // [face seed, distance]: the face is seed modulo the face count at that step.
  const STEPS: [number, number][] = [
    [0, 250], [7, -300], [3, 120], [11, -80], [5, 400], [2, -1200], [9, 60], [6, -450], [1, 333], [8, -75],
    [4, 900], [10, -640], [13, 210], [12, -999], [15, 45], [14, -130], [17, 700], [16, -20], [19, 1500], [18, -510],
    [21, 95], [20, -260], [23, 30], [22, -2400], [25, 480], [24, -35], [27, 640], [26, -710], [29, 15], [28, -150],
    [31, 820], [30, -90], [33, 55], [32, -330], [35, 275], [34, -1800], [37, 110], [36, -65], [39, 390], [38, -470],
    [41, 1000], [40, -1000], [43, 500], [42, -500], [45, 200], [44, -200], [47, 100], [46, -100], [49, 50], [48, -50],
    [3, -3000], [5, 3000], [8, -600], [13, 600], [21, -340], [34, 340], [55, -89], [89, 89], [144, -233], [233, 233],
    [6, -140], [28, 496], [12, -360], [18, 720], [20, -42], [24, 84], [30, -168], [36, 336], [40, -672], [42, 1344],
  ];

  /** A 40 mm square in the plane of a face, about the centre of its largest triangle. */
  const squareOn = (g: FreeformGeometry, face: number): Vec3[] => {
    const mesh = freeformTriangulation(g);
    let best: Vec3[] = [];
    let bestArea = -1;
    mesh.triFace.forEach((f, t) => {
      if (f !== face) return;
      const p = [0, 1, 2].map((k) => g.vertices[mesh.source[mesh.indices[t * 3 + k]]]);
      const area = vec3.length(vec3.cross(vec3.sub(p[1], p[0]), vec3.sub(p[2], p[0])));
      if (area > bestArea) [best, bestArea] = [p, area];
    });
    const centre = vec3.scale(vec3.add(vec3.add(best[0], best[1]), best[2]), 1 / 3);
    const { u, v } = planeBasis(facePlane(g, face));
    const corner = (a: number, b: number): Vec3 => vec3.add(centre, vec3.add(vec3.scale(u, a), vec3.scale(v, b)));
    return [corner(-20, -20), corner(20, -20), corner(20, 20), corner(-20, 20)];
  };

  const run = (start: FreeformGeometry): { accepted: number; refused: number; drawnOn: number } => {
    let g = start;
    let drawnOn = 0;
    let accepted = 0;
    let refused = 0;
    expect(isClosedSolid(g)).toBe(true);
    STEPS.forEach(([seed, dist], step) => {
      let face = seed % g.faces.length;
      if (step % 3 === 0) {
        // Every third step first draws a 40 mm square on the face and pushes that instead.
        const drawn = addFace(g, squareOn(g, face), face);
        if (drawn.ok && drawn.geometry.faces[face].holes?.length !== g.faces[face].holes?.length) {
          expect(isClosedSolid(drawn.geometry), `step ${step}: drawn on face ${face}`).toBe(true);
          g = deepFreeze(drawn.geometry);
          face = drawn.face;
          drawnOn++;
        }
      }
      const before = freeformVolume(g);
      const area = freeformFaceArea(g, face);
      const r = pushPullFace(g, face, dist);
      if (!r.ok) {
        expect(r.reason.length).toBeGreaterThan(10);
        refused++;
        return;
      }
      accepted++;
      const label = `step ${step}: face ${face} by ${dist}`;
      expect(r.face, label).toBe(face);
      expect(isClosedSolid(r.geometry), label).toBe(true);
      const volume = freeformVolume(r.geometry);
      expect(volume, label).toBeGreaterThan(0);
      // The face sweeps its own area times the distance.
      expect(Math.abs(volume - (before + area * dist)), label).toBeLessThan(1);
      expect(piercings(r.geometry), label).toBe(0);
      g = deepFreeze(r.geometry);
    });
    return { accepted, refused, drawnOn };
  };

  it('keeps a cube with a boss and a recess a closed solid of positive volume', () => {
    const { g, inner } = cubeWithInner();
    const boss = ok(pushPullFace(g, inner, 300)).geometry;
    const east = faceAt(boss, [1, 0, 0], [1000, 0, 0]);
    const drawn = ok(addFace(boss, [[1000, 300, 300], [1000, 700, 300], [1000, 700, 700], [1000, 300, 700]], east));
    const start = ok(pushPullFace(drawn.geometry, drawn.face, -250)).geometry;
    const { accepted, refused, drawnOn } = run(start);
    expect(drawnOn).toBeGreaterThan(5);
    expect(accepted).toBeGreaterThan(20);
    expect(refused).toBeGreaterThan(5);
  });

  it('keeps an L-shaped body with two bosses a closed solid of positive volume', () => {
    const outline: Vec3[] = [[0, 0, 0], [2000, 0, 0], [2000, 1000, 0], [1000, 1000, 0], [1000, 2000, 0], [0, 2000, 0]];
    const body = ok(pushPullFace(ok(newFaceGeometry(outline)).geometry, 0, 1000));
    const a = ok(addFace(body.geometry, rect(200, 200, 600, 600, 1000), body.face));
    const b = ok(addFace(ok(pushPullFace(a.geometry, a.face, 300)).geometry, rect(1300, 300, 1700, 700, 1000), body.face));
    const start = ok(pushPullFace(b.geometry, b.face, 450)).geometry;
    const { accepted, refused, drawnOn } = run(start);
    expect(drawnOn).toBeGreaterThan(5);
    expect(accepted).toBeGreaterThan(20);
    expect(refused).toBeGreaterThan(5);
  });
});
