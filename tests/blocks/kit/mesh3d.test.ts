/**
 * Kit self-tests for the mesh-boolean-3d invariants (design section 5.5):
 * hand-made boxes whose booleans are boxes again, so every expected answer is
 * known without an engine. A kit bug must not be mistaken for an adapter bug.
 */
import { describe, expect, it } from 'vitest';
import type { MeshData } from '@core/mesh/extrude';
import { MeshInside, degenerateTriangles, hausdorffMesh, meshOrigin, signedVolume, toLocal, topology, type V3 } from './geom/mesh';
import { box, boxVolume, filterTriangles, mergeMeshes, reverseMesh, rotateZMesh, soupOf, translateMesh, type P3 } from './geom/solids';
import { checkMesh3D, meshVolume } from './invariants/mesh3d';
import { toleranceFor } from './tolerance';
import { measureMeshBool } from './specs/meshBoolean3D';
import type { SolidOperation } from '@core/types';

const lm = (m: MeshData) => toLocal(m, meshOrigin([m]));
const A = box([0, 0, 0], [2000, 2000, 2000], { soup: true });
const B = box([1000, 0, 0], [3000, 2000, 2000], { soup: true });
const RESULT: Record<SolidOperation, MeshData> = {
  union: box([0, 0, 0], [3000, 2000, 2000]),
  intersect: box([1000, 0, 0], [2000, 2000, 2000]),
  subtract: box([0, 0, 0], [1000, 2000, 2000]),
};

const check = (op: SolidOperation, main: MeshData | null, aux: Partial<Record<SolidOperation, MeshData>> = RESULT, extra: Partial<Parameters<typeof checkMesh3D>[0]> = {}) => {
  const input = { target: A, ops: [{ op, mesh: B }] };
  const tol = toleranceFor({}, {}, measureMeshBool(input), true);
  return checkMesh3D({
    target: A,
    ops: input.ops,
    main: main ? { mesh: main } : null,
    aux: Object.fromEntries(Object.entries(aux).map(([k, v]) => [k, v ? { mesh: v } : null])),
    tol,
    caps: { manifoldOutput: true },
    truths: {},
    seed: `self-test-${op}`,
    samples: 256,
    ...extra,
  });
};
const failed = (r: ReturnType<typeof checkMesh3D>) => r.filter((x) => !x.ok && x.level !== 'report').map((x) => x.name);

describe('kit mesh geometry', () => {
  it('measures volume by the divergence theorem, also at survey offsets', () => {
    expect(signedVolume(lm(box([0, 0, 0], [1, 2, 3])))).toBeCloseTo(6, 12);
    expect(signedVolume(lm(box([0, 0, 0], [1, 2, 3], { soup: true })))).toBeCloseTo(6, 12);
    expect(signedVolume(lm(reverseMesh(box([0, 0, 0], [1, 2, 3]))))).toBeCloseTo(-6, 12);
    // 4096 mm is exact in float32 at 6.25e9 (ulp 512 mm).
    const far = translateMesh(box([0, 0, 0], [4096, 4096, 4096]), [3e8, 6.25e9, 0]);
    expect(meshVolume(far)).toBe(4096 ** 3);
  });

  it('reads an indexed box and the extruder-style soup as closed, an open box as open', () => {
    expect(topology(lm(box([0, 0, 0], [1, 1, 1])), 1e-6)).toMatchObject({ closed: true, tJunctions: 0, nonManifold: 0, triangles: 12 });
    expect(topology(lm(box([0, 0, 0], [1, 1, 1], { soup: true })), 1e-6)).toMatchObject({ closed: true, tJunctions: 0 });
    const open = topology(lm(filterTriangles(box([0, 0, 0], [1, 1, 1]), (t) => t > 1)), 1e-6);
    expect(open.closed).toBe(false);
    expect(open.unbalanced).toBe(4);
  });

  it('accepts a T-junction (vertex on a neighbour edge) as closed and counts it', () => {
    // Two boxes stacked: their union as one mesh with the shared face removed has T-junctions only when
    // the faces differ; here: a 2 x 1 x 1 box whose top is split into two quads at x = 1, bottom whole.
    const p: P3[] = [
      [0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0],
      [0, 0, 1], [1, 0, 1], [2, 0, 1], [2, 1, 1], [1, 1, 1], [0, 1, 1],
    ];
    const tri = [
      0, 3, 2, 0, 2, 1, // bottom
      4, 5, 8, 4, 8, 9, 5, 6, 7, 5, 7, 8, // top, split at x = 1
      0, 1, 6, 0, 6, 5, 0, 5, 4, // front (y = 0) fan through the T vertex 5
      3, 9, 8, 3, 8, 7, 3, 7, 2, // back (y = 1) through 8
      0, 4, 9, 0, 9, 3, // x = 0
      1, 2, 7, 1, 7, 6, // x = 2
    ];
    const m: MeshData = { positions: new Float32Array(p.flat()), indices: new Uint32Array(tri) };
    const t = topology(lm(m), 1e-6);
    expect(t.closed).toBe(true);
    expect(signedVolume(lm(m))).toBeCloseTo(2, 12);
    // Remove the vertex 5 split of the front: the T-junction at 5 now sits on edge 0-6 only.
    const tj: MeshData = { positions: m.positions, indices: new Uint32Array([...tri.slice(0, 18), 0, 1, 6, 0, 6, 4, ...tri.slice(27)]) };
    const t2 = topology(lm(tj), 1e-6);
    expect(t2.closed).toBe(true);
    expect(t2.tJunctions).toBeGreaterThan(0);
  });

  it('finds degenerate triangles by height', () => {
    const m = box([0, 0, 0], [1, 1, 1]);
    expect(degenerateTriangles(lm(m), 1e-6).count).toBe(0);
    const needle = mergeMeshes(m, { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0.5, 1e-9, 0]), indices: new Uint32Array([0, 1, 2]) });
    expect(degenerateTriangles(lm(needle), 1e-6).count).toBe(1);
  });

  it('classifies membership by ray winding, exactly through edges and vertices', () => {
    const inside = new MeshInside(lm(box([0, 0, 0], [2, 2, 2])));
    const q = (p: V3) => inside.classify(p);
    expect(q([1, 1, 1])).toMatchObject({ inside: true, split: false });
    expect(q([3, 1, 1]).inside).toBe(false);
    // On a face diagonal's line (the quad split): counted once along every axis.
    expect(q([0.5, 0.5, 0.5])).toMatchObject({ inside: true, split: false, winding: [1, 1, 1] });
    // Through a vertex line (y = z = 0 is an edge; y = z = 2 too): outside the box but on the edge's extension.
    expect(q([-1, 0, 0]).onSurface || !q([-1, 0, 0]).inside).toBe(true);
    expect(q([1, 2, 1]).onSurface).toBe(true);
    // A cavity (inner box inside-out) is outside.
    const hollow = new MeshInside(lm(mergeMeshes(box([0, 0, 0], [4, 4, 4]), reverseMesh(box([1, 1, 1], [3, 3, 3])))));
    expect(hollow.classify([2, 2, 2]).inside).toBe(false);
    expect(hollow.classify([0.5, 2, 2]).inside).toBe(true);
    // Rotated (no axis-aligned faces): still exact.
    const rot = new MeshInside(lm(rotateZMesh(box([0, 0, 0], [2, 2, 2]), 0.3, [1, 1])));
    expect(rot.classify([1, 1, 1]).inside).toBe(true);
    expect(rot.classify([2.3, 2.3, 1]).inside).toBe(false);
  });

  it('measures Hausdorff from vertices to the other surface', () => {
    const a = box([0, 0, 0], [1, 1, 1]);
    expect(hausdorffMesh(lm(a), lm(soupOf(a)))).toBe(0);
    const o = meshOrigin([a]);
    expect(hausdorffMesh(toLocal(a, o), toLocal(translateMesh(a, [0, 0, 0.25]), o))).toBeCloseTo(0.25, 6);
  });
});

describe('kit mesh3d invariants', () => {
  it('passes the exact answers of all three ops', () => {
    for (const op of ['union', 'intersect', 'subtract'] as const) expect(failed(check(op, RESULT[op]))).toEqual([]);
  });

  it('judges membership: a wrong op is caught even when its volume matches', () => {
    // A subtract answered as the other half: same volume and box size, wrong place.
    const wrong = box([2000, 0, 0], [3000, 2000, 2000]);
    expect(failed(check('subtract', wrong, { ...RESULT, subtract: wrong }))).toContain('membership:main');
  });

  it('catches an open result, an inside-out result and a result outside the operands', () => {
    const open = filterTriangles(RESULT.subtract, (t) => t !== 0);
    expect(failed(check('subtract', open, { ...RESULT, subtract: open }))).toContain('watertight:main');
    const inv = reverseMesh(RESULT.subtract);
    expect(failed(check('subtract', inv, { ...RESULT, subtract: inv }))).toContain('positive-volume:main');
    const out = translateMesh(RESULT.subtract, [0, 0, 500]);
    expect(failed(check('subtract', out, { ...RESULT, subtract: out }))).toContain('bbox-within-operands:main');
  });

  it('checks the volume identities across the three ops', () => {
    const bigUnion = box([0, 0, 0], [3000, 2000, 2100]);
    const f = failed(check('subtract', RESULT.subtract, { ...RESULT, union: bigUnion }));
    expect(f).toContain('identity:|AuB|+|AnB|=|A|+|B|');
    expect(f).not.toContain('identity:|A-B|+|AnB|=|A|');
  });

  it('checks truths, the manifold-output contract and provenance', () => {
    const t = check('intersect', RESULT.intersect, RESULT, { truths: { volume: boxVolume([1000, 0, 0], [2000, 2000, 2000]) + 1e7 } });
    expect(failed(t)).toContain('truth:volume');
    const p = check('intersect', RESULT.intersect, RESULT, { caps: { provenance: true }, main: { mesh: RESULT.intersect, triSource: new Int32Array(3) } });
    expect(failed(p)).toContain('provenance');
    // Disjoint operands: the intersection is empty, and an empty mesh is a valid answer.
    const far = box([5000, 0, 0], [6000, 1000, 1000], { soup: true });
    const none = { positions: new Float32Array(0), indices: new Uint32Array(0) };
    const empty = check('intersect', none, {}, { ops: [{ op: 'intersect', mesh: far }], truths: { empty: true } });
    expect(failed(empty)).toEqual([]);
    const notEmpty = check('intersect', none, {}, { truths: { empty: true } });
    // A wrong truth would pass here; the membership oracle still sees the missing overlap.
    expect(failed(notEmpty)).toEqual(['membership:main']);
  });
});
