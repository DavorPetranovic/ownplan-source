/**
 * Stage 1 guard on a whole project: on the generated medium stress project
 * (and large with STRESS_LARGE=1, about a minute to generate), a click ray
 * through the bucket trees hits the same front solid, at the same distance,
 * as three's per-solid raycast over one mesh per solid (the path before the
 * buckets); walls, ungrouped extrusions, groups and openings all carry a
 * candidate. Both paths read the same candidates (one pickCandidate3d call per
 * solid), so this test checks the front solid and its distance only; the
 * candidate rules are checked against the plan pick in tests/pick3d.test.ts
 * and tests/booleanTargetPick3d.test.tsx.
 * The latency of both paths is printed; the tree path must stay within a few
 * milliseconds per pick (a loose bound, the CI machine varies).
 */
import { describe, expect, it } from 'vitest';
import { generateStressProject } from '@state/stress/catalog';
import type { StressSize } from '@core/stress/generate';
import { bucketBvh } from '../src/render/scene3d/bucketPick';
import { DEFAULT_INSTANCING, type InstancingPolicy } from '../src/render/scene3d/solidBatch';
import { bucketMeshes, bucketPick, referenceFront, referenceMeshes, referencePick, sceneRays, sceneSolids } from './helpers/batchScene';

const SIZES: StressSize[] = process.env.STRESS_LARGE === '1' ? ['medium', 'large'] : ['medium'];
const RAYS = 300;
/** Float32 world positions in the buckets against float64 placement in the oracle. */
const TOL_MM = 0.05;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

const MODES: [string, InstancingPolicy | null][] = [
  ['spatial buckets', null],
  // Stage 16: most solids draw instanced; the pick reads each instance's box and its own triangles.
  ['instanced classes (stage 16)', DEFAULT_INSTANCING],
];

describe.each(SIZES)('3D click pick on the %s stress project', (size) => {
  it.each(MODES)('%s: hits the same front solid as the per-solid oracle, within a few ms', { timeout: 600_000 }, (mode, instancing) => {
    const m = generateStressProject(size, 1);
    const solids = sceneSolids(m);
    expect(solids.length).toBeGreaterThan(100);
    const kinds = new Set(solids.map((s) => s.spec.pick.candidate?.kind));
    // Walls, ungrouped extrusions (slabs), groups and openings all select in 3D.
    for (const k of ['wall', 'face', 'group', 'opening']) expect(kinds.has(k as never)).toBe(true);

    const ref = referenceMeshes(solids);
    const { buckets, meshes, insts } = bucketMeshes(solids, true, instancing);
    if (instancing) expect(insts.reduce((n, b) => n + b.count, 0)).toBeGreaterThan(solids.length / 2);
    const tb = performance.now();
    for (const b of buckets) bucketBvh(b);
    const buildMs = performance.now() - tb;

    const rays = sceneRays(solids, RAYS);
    const tree: number[] = [];
    const perSolid: number[] = [];
    let same = 0;
    let ties = 0;
    for (const ray of rays) {
      let t = performance.now();
      const got = bucketPick(meshes, ray);
      tree.push(performance.now() - t);
      t = performance.now();
      const want = referencePick(ref, ray);
      perSolid.push(performance.now() - t);
      expect(!!got).toBe(!!want);
      if (!got || !want) continue;
      expect(Math.abs(got.distance - want.distance)).toBeLessThan(TOL_MM);
      if (got.pick === want.pick) same++;
      else {
        // Coplanar faces of two solids: either is the front hit.
        expect(referenceFront(ref, ray, TOL_MM).has(got.pick!)).toBe(true);
        ties++;
      }
    }
    console.log(
      `[stage 1 pick] ${size}, ${mode}: ${solids.length} solids in ${buckets.length} face buckets and ${insts.length} instanced classes, trees ${buildMs.toFixed(1)} ms; ` +
        `${same} same solid, ${ties} coplanar ties of ${RAYS}; pick median ${median(tree).toFixed(3)} ms (tree) vs ${median(perSolid).toFixed(3)} ms (per solid)`,
    );
    expect(same).toBeGreaterThan(RAYS * 0.9);
    expect(median(tree)).toBeLessThan(5);
  });
});
