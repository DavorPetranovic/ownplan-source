/**
 * Stage 17: where a big load spends its time. Builds the campus in memory (as scaleProbe.ts), then
 * loads it through the store under a CPU profile and prints the heaviest functions by self time and
 * the store's own load phases.
 *
 *   node --max-old-space-size=16000 node_modules/vite-node/dist/cli.mjs scripts/stress/loadProfile.ts -- --size large --scale 10 [--out prof.cpuprofile]
 */
import '../../tests/ui/indexedDBStub';
import fs from 'node:fs';
import { Session } from 'node:inspector/promises';
import { useStore } from '@state/store';
import { setFreezeModels } from '@state/commitDraft';
import { replicateModel } from '@core/stress/replicate';
import { generateStressProject } from '@state/stress/catalog';
import type { StressSize } from '@core/stress/generate';

setFreezeModels(false);
const args = process.argv.slice(2).filter((a) => a !== '--');
const opt = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SIZE = opt('size', 'large') as StressSize;
const SCALE = Number(opt('scale', '10'));
const OUT = opt('out', '');
const t0 = performance.now();
const secs = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
const STEPS = 4;
let step = 0;
const progress = (s: string) => {
  step++;
  console.log(`[loadProfile] step ${step}/${STEPS} (${Math.floor((100 * step) / STEPS)}%) ${secs()} ${s}`);
};

interface Node {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  hitCount?: number;
  children?: number[];
}

const main = async () => {
  const base = generateStressProject(SIZE, 1);
  progress(`generated ${SIZE}`);
  const campus = replicateModel(base, SCALE);
  progress(`campus of ${SCALE}`);
  const session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.setSamplingInterval', { interval: 200 });
  await session.post('Profiler.start');
  const tl = performance.now();
  useStore.getState().loadSaveObject(campus);
  const loadMs = performance.now() - tl;
  const { profile } = await session.post('Profiler.stop');
  progress(`loaded in ${loadMs.toFixed(0)} ms`);
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(profile));
  // Self time per function, and inclusive time per function (each function counted once per stack).
  const nodes = new Map<number, Node>((profile.nodes as Node[]).map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of nodes.values()) for (const c of n.children ?? []) parent.set(c, n.id);
  const dt = (profile.endTime - profile.startTime) / 1000 / Math.max(1, profile.samples.length);
  const self = new Map<string, number>();
  const incl = new Map<string, number>();
  const name = (n: Node) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').slice(-2).join('/')}:${n.callFrame.lineNumber + 1}`;
  for (const s of profile.samples as number[]) {
    const n = nodes.get(s)!;
    self.set(name(n), (self.get(name(n)) ?? 0) + dt);
    const seen = new Set<string>();
    for (let id: number | undefined = s; id !== undefined; id = parent.get(id)) {
      const k = name(nodes.get(id)!);
      if (seen.has(k)) continue;
      seen.add(k);
      incl.set(k, (incl.get(k) ?? 0) + dt);
    }
  }
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `  ${v.toFixed(0).padStart(6)} ms  ${k}`).join('\n');
  console.log(`self time, top 25:\n${top(self, 25)}`);
  console.log(`inclusive time, top 40:\n${top(incl, 40)}`);
  progress('done');
  process.exit(0);
};
void main();
