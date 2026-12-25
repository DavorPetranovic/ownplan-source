/**
 * Stage 17: per-edit commit time in node on a campus built in memory (no save file), for sizes
 * past what one JSON string can hold (100x of large).
 *
 *   node --max-old-space-size=48000 node_modules/vite-node/dist/cli.mjs scripts/stress/scaleProbe.ts -- --size large --scale 100 [--reps 3]
 *
 * Generates the project, repeats it --scale times (core/stress/replicate.ts), loads the model object
 * through the store (loadSaveObject), then times the same edits as stress:node (a no-op, a wall
 * move, a parameter edit, an object width edit, a one-edge move) with the commit profile's phase
 * split, undo and redo, and the heap after load. Prints a progress line per step and a JSON
 * summary; --out writes it to a file.
 */
import '../../tests/ui/indexedDBStub';
import fs from 'node:fs';
import v8 from 'node:v8';
import vm from 'node:vm';
import { useStore } from '@state/store';
import { setFreezeModels } from '@state/commitDraft';
import { startCommitProfile, stopCommitProfile, type CommitRecord } from '@state/commitProfile';
import { replicateModel } from '@core/stress/replicate';
import { generateStressProject } from '@state/stress/catalog';
import type { StressSize } from '@core/stress/generate';

v8.setFlagsFromString('--expose_gc');
const gc = vm.runInNewContext('gc') as () => void;
setFreezeModels(false);

const args = process.argv.slice(2).filter((a) => a !== '--');
const opt = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SIZE = opt('size', 'large') as StressSize;
const SCALE = Number(opt('scale', '10'));
const REPS = Math.max(1, Number(opt('reps', '3')));
const OUT = opt('out', '');

const t0 = performance.now();
const secs = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
const STEPS = 3 + 5 + 1;
let step = 0;
const progress = (s: string) => {
  step++;
  console.log(`[scale] step ${step}/${STEPS} (${Math.floor((100 * step) / STEPS)}%) ${secs()} ${s}`);
};
const heapMB = () => {
  gc();
  return Math.round(process.memoryUsage().heapUsed / 1048576);
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const base = generateStressProject(SIZE, 1);
progress(`generated ${SIZE}`);
const campus = replicateModel(base, SCALE, { onProgress: (d, t) => d % Math.max(1, Math.floor(t / 10)) === 0 && console.log(`  copies ${d}/${t} (${Math.round((100 * d) / t)}%) ${secs()}`) });
const records = Object.values(campus as unknown as Record<string, unknown>).reduce<number>((a, t) => a + (t && typeof t === 'object' && !Array.isArray(t) ? Object.keys(t).length : 0), 0);
progress(`campus of ${SCALE}: ${records} records, heap ${heapMB()} MB`);
const s = () => useStore.getState();
const tl = performance.now();
s().loadSaveObject(campus);
const loadMs = performance.now() - tl;
progress(`loaded through the store in ${loadMs.toFixed(0)} ms, heap ${heapMB()} MB`);

const m = s().model;
const wallId = Object.keys(m.walls)[0];
const pid = Object.keys(m.parameters).find((id) => !m.parameters[id].expr)!;
const refsOf = (o: Record<string, string[]>) => ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...o });
const linked = new Set<string>();
for (const l of Object.values(m.links)) (linked.add(l.referenceEdgeId), linked.add(l.dependentEdgeId));
const inProfile = new Set(Object.values(m.profiles).flatMap((p) => p.edgeIds));
const edgeId = Object.keys(m.edges).find((id) => !linked.has(id) && inProfile.has(id))!;
const groupId = Object.keys(m.groups).find((id) => Object.values(m.groups[id].variables ?? {}).some((v) => v.name === 'Width' && !v.expr))!;
const edits: Record<string, (i: number) => void> = {
  noop: () => s().setParameterValue(pid, s().model.parameters[pid].value),
  moveWall: (i) => {
    s().startSelectionMove(refsOf({ wallIds: [wallId] }) as never);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', i % 2 ? -500 : 500);
    s().commitMove();
  },
  changeParameter: (i) => s().setParameterValue(pid, s().model.parameters[pid].value + (i % 2 ? -10 : 10)),
  objectWidth: (i) => {
    const g = s().model.groups[groupId];
    const vid = Object.values(g.variables!).find((v) => v.name === 'Width')!.id;
    s().setVariableValue({ kind: 'group', id: groupId } as never, vid, g.variables![vid].value + (i % 2 ? -20 : 20));
  },
  moveEdge: (i) => {
    s().startSelectionMove(refsOf({ edgeIds: [edgeId] }) as never);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', i % 2 ? -37 : 37);
    s().commitMove();
  },
};
const result: Record<string, unknown> = { size: SIZE, scale: SCALE, records, loadMs, heapAfterLoadMB: heapMB() };
for (const [name, run] of Object.entries(edits)) {
  run(0); // warm-up
  const recs: CommitRecord[] = [];
  const wall: number[] = [];
  for (let i = 1; i <= REPS; i++) {
    startCommitProfile();
    const tt = performance.now();
    run(i);
    wall.push(performance.now() - tt);
    recs.push(...stopCommitProfile());
  }
  const phases: Record<string, number> = {};
  for (const r of recs) for (const [p, v] of Object.entries(r.phases)) phases[p] = (phases[p] ?? 0) + (v as number) / REPS;
  const top = Object.entries(phases).filter(([, v]) => v >= 1).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ');
  result[name] = { medianMs: median(wall), phases };
  progress(`${name}: median ${median(wall).toFixed(1)} ms over ${REPS} (${top})`);
}
const tu = performance.now();
s().undo();
const undoMs = performance.now() - tu;
const tr = performance.now();
s().redo();
result.undoMs = undoMs;
result.redoMs = performance.now() - tr;
progress(`undo ${undoMs.toFixed(1)} ms, redo ${(result.redoMs as number).toFixed(1)} ms`);
console.log(JSON.stringify(result));
if (OUT) fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
process.exit(0);
