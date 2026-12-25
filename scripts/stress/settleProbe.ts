/**
 * Stage 17: resolveModel on the 10x campus (what a load runs), then the load through the store and
 * the idle verify twice (verifyPassesOn, settleLinks), node.
 *
 *   node --max-old-space-size=16000 node_modules/vite-node/dist/cli.mjs scripts/stress/settleProbe.ts -- [--scale 10] [--reps 3] [--prof out.cpuprofile]
 */
import '../../tests/ui/indexedDBStub';
import fs from 'node:fs';
import inspector from 'node:inspector';
import { resolveModel } from '@core/solver/resolve';
import { verifyPassesOn } from '@core/linkVerify';
import { replicateModel } from '@core/stress/replicate';
import { generateStressProject } from '@state/stress/catalog';
import { setFreezeModels } from '@state/commitDraft';
import { useStore } from '@state/store';

setFreezeModels(false);
const args = process.argv.slice(2).filter((a) => a !== '--');
const opt = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SCALE = Number(opt('scale', '10'));
const REPS = Number(opt('reps', '3'));
const PROF = opt('prof', '');
const t0 = performance.now();
const secs = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
const base = generateStressProject('large', 1);
const campus = replicateModel(base, SCALE);
console.log(`campus ready ${secs()}`);
const times: number[] = [];
const session = new inspector.Session();
session.connect();
const post = (m: string, p?: object) => new Promise<any>((res, rej) => session.post(m, p ?? {}, (e, r) => (e ? rej(e) : res(r))));
if (PROF) {
  await post('Profiler.enable');
  await post('Profiler.setSamplingInterval', { interval: 200 });
  await post('Profiler.start');
}
for (let i = 0; i < REPS; i++) {
  const t = performance.now();
  resolveModel(campus);
  times.push(performance.now() - t);
  console.log(`resolveModel ${i + 1}/${REPS} (${Math.round((100 * (i + 1)) / REPS)}%) ${times[i].toFixed(0)} ms ${secs()}`);
}
const tl = performance.now();
useStore.getState().loadSaveObject(campus);
console.log(`loadSaveObject ${(performance.now() - tl).toFixed(0)} ms ${secs()}`);
const tv = performance.now();
const r = verifyPassesOn(useStore.getState().model);
console.log(`verifyPassesOn ${(performance.now() - tv).toFixed(0)} ms, diffs ${r.diffs.length} ${secs()}`);
const ts = performance.now();
useStore.getState().settleLinks();
console.log(`settleLinks ${(performance.now() - ts).toFixed(0)} ms ${secs()}`);
if (PROF) {
  const { profile } = await post('Profiler.stop');
  fs.writeFileSync(PROF, JSON.stringify(profile));
  console.log(`profile -> ${PROF}`);
}
console.log(JSON.stringify({ resolveMs: times }));
