/**
 * Stage 17: three's creasing against creaseFast.ts on every wall and extrusion mesh of a stress model (node).
 *
 *   npx vite-node scripts/stress/creaseTiming.ts -- [--size large] [--reps 3]
 *
 * Prints the median of --reps passes of each path, edges and faces apart, with a progress line per pass.
 */
import '../../tests/ui/indexedDBStub';
import { generateStressProject } from '@state/stress/catalog';
import type { StressSize } from '@core/stress/generate';
import type { MeshData } from '@core/index';
import { sharedElementMeshes } from '../../src/render/scene3d/sharedMeshes';
import { creaseEdges, creaseFaces, threeCreaseEdges, threeCreaseFaces } from '../../src/render/scene3d/crease';

const args = process.argv.slice(2).filter((a) => a !== '--');
const opt = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SIZE = opt('size', 'large') as StressSize;
const REPS = Math.max(1, Number(opt('reps', '3')));
const ANGLE = 30;

const t0 = performance.now();
const m = generateStressProject(SIZE, 1);
const meshes = [...Object.values(sharedElementMeshes.wallMeshes(m)), ...Object.values(sharedElementMeshes.extrusionMeshes(m))].filter((d): d is MeshData => !!d);
const verts = meshes.reduce((a, d) => a + d.positions.length / 3, 0);
console.log(`[crease] ${SIZE}: ${meshes.length} meshes, ${verts} vertices (${((performance.now() - t0) / 1000).toFixed(1)}s)`);
const paths = { threeEdges: threeCreaseEdges, fastEdges: creaseEdges, threeFaces: threeCreaseFaces, fastFaces: creaseFaces } as const;
const times: Record<string, number[]> = {};
const total = REPS * 4;
let done = 0;
for (let r = 0; r < REPS; r++)
  for (const [name, fn] of Object.entries(paths)) {
    const t = performance.now();
    for (const d of meshes) fn(d, ANGLE);
    (times[name] ??= []).push(performance.now() - t);
    done++;
    console.log(`[crease] ${done}/${total} (${Math.round((100 * done) / total)}%) ${name} ${(performance.now() - t).toFixed(0)} ms, elapsed ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  }
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
console.log(JSON.stringify(Object.fromEntries(Object.entries(times).map(([k, v]) => [k, Math.round(med(v))]))));
