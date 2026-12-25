/**
 * Opt-in perf bench for the plan cut's CPU side (set PLANCUT_BENCH=1). A
 * generated storey: 400 wall boxes + 40 tables over chairs + 20 dense revolve
 * trees, one plan region over a quarter of it. Reports the per-edit work that
 * runs on the main thread: cut, below clip, occluder build (plain and clipped
 * to the region), and the first-load HLR per element (h3), which is cached.
 */
import { describe, it } from 'vitest';
import {
  emptyModel,
  extrudeOutline,
  createPolygonProfile,
  createRevolve,
  revolveSectionMeshes,
  planCutMesh,
  clipMeshToViewRange,
  occluderMesh,
  cutAndBelowMeshes,
  type MeshData,
  type PlanRangeArea,
  type PlanViewRange,
} from '../src/core/index';
import { hlrPlanSegments } from '../src/render/projection/hlr';

const run = process.env.PLANCUT_BENCH ? describe : describe.skip;

run('plan cut bench', () => {
  it('reports per-edit and first-load costs', () => {
    const meshes: MeshData[] = [];
    for (let i = 0; i < 400; i++) {
      const x = (i % 20) * 3000;
      const y = Math.floor(i / 20) * 3000;
      meshes.push(extrudeOutline([[x, y], [x + 2800, y], [x + 2800, y + 200], [x, y + 200]], [], 0, 2700)!);
    }
    for (let i = 0; i < 40; i++) {
      const x = (i % 10) * 5000 + 1000;
      const y = Math.floor(i / 10) * 5000 + 1000;
      meshes.push(extrudeOutline([[x, y], [x + 1500, y], [x + 1500, y + 900], [x, y + 900]], [], 720, 30)!);
      meshes.push(extrudeOutline([[x + 200, y + 200], [x + 600, y + 200], [x + 600, y + 600], [x + 200, y + 600]], [], 0, 450)!);
    }
    const m = emptyModel();
    const trunk = createPolygonProfile(m, [[0, 0], [100, 0], [100, 2000], [0, 2000]], 't');
    const canopy = createPolygonProfile(m, [[0, 2000], [700, 2000], [1500, 2800], [1500, 2808], [700, 3608], [0, 3608]], 'c');
    for (let i = 0; i < 20; i++) {
      const id = createRevolve(m, [{ profileId: trunk }, { profileId: canopy }], {
        axisOrigin: [i * 4000, -5000],
        axisDir: [0, 1],
        sweepAngle: 2 * Math.PI,
        upright: true,
      });
      meshes.push(...revolveSectionMeshes(m, m.revolves[id]).map((s) => s.mesh));
    }
    const tris = meshes.reduce((s, x) => s + x.indices.length / 3, 0);
    const range: PlanViewRange = { cutZ: 1200, bottomZ: 0, topZ: 3000 };
    const region: [number, number][] = [[-1000, -6000], [29500, -6000], [29500, 29500], [-1000, 29500]];
    const levelArea: PlanRangeArea = { id: 'level', range, outside: [region] };

    let t = performance.now();
    const lower = cutAndBelowMeshes(meshes, range);
    for (const x of lower) planCutMesh(x, range.cutZ);
    const cutMs = performance.now() - t;

    t = performance.now();
    const below = lower.map((x) => clipMeshToViewRange(x, range)).filter((x): x is MeshData => !!x);
    const belowMs = performance.now() - t;

    t = performance.now();
    for (const x of below) occluderMesh(x);
    const occMs = performance.now() - t;

    t = performance.now();
    for (const x of below) occluderMesh(x, levelArea);
    const occClipMs = performance.now() - t;

    t = performance.now();
    let n = 0;
    for (const x of below) n += hlrPlanSegments([x], 'h3').length / 6;
    const hlrMs = performance.now() - t;

    console.log(
      `[plan cut bench] ${meshes.length} meshes, ${tris} tris | per edit: cut ${cutMs.toFixed(1)} ms, below clip ${belowMs.toFixed(1)} ms, occluders ${occMs.toFixed(1)} ms, occluders clipped to a region (worst case, all pieces) ${occClipMs.toFixed(1)} ms | first load (cached after): HLR h3 per element ${hlrMs.toFixed(0)} ms (${n} segments)`,
    );
  }, 600000);
});
