/**
 * Stage 17: the view-side costs of a big model, one by one, in node. Builds the campus in memory
 * (as scaleProbe.ts), loads it through the store, then times each view computation cold and warm
 * under a CPU profile and prints its heaviest functions: the DA schedule (`daScheduleRows`), the
 * site surfaces (`siteSurfaceAreas`) and the door and window schedule rows.
 *
 *   node --max-old-space-size=16000 node_modules/vite-node/dist/cli.mjs scripts/stress/viewCostProbe.ts -- --size large --scale 10
 */
import '../../tests/ui/indexedDBStub';
import { Session } from 'node:inspector/promises';
import { useStore } from '@state/store';
import { setFreezeModels } from '@state/commitDraft';
import { replicateModel } from '@core/stress/replicate';
import { generateStressProject } from '@state/stress/catalog';
import type { StressSize } from '@core/stress/generate';
import { daScheduleRows } from '@core/index';
import { clearSurfaceMemo, siteSurfaceAreas, siteSurfaceAreasFull } from '@core/schedule/surfaces';

setFreezeModels(false);
const args = process.argv.slice(2).filter((a) => a !== '--');
const opt = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SIZE = opt('size', 'large') as StressSize;
const SCALE = Number(opt('scale', '10'));
const t0 = performance.now();
const secs = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
const STEPS = 3 + 4;
let step = 0;
const progress = (s: string) => {
  step++;
  console.log(`[viewCost] step ${step}/${STEPS} (${Math.floor((100 * step) / STEPS)}%) ${secs()} ${s}`);
};

interface Node {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  children?: number[];
}
interface Profile {
  nodes: Node[];
  samples: number[];
  startTime: number;
  endTime: number;
}

const report = (profile: Profile, n = 14) => {
  const nodes = new Map<number, Node>(profile.nodes.map((x) => [x.id, x]));
  const parent = new Map<number, number>();
  for (const x of nodes.values()) for (const c of x.children ?? []) parent.set(c, x.id);
  const dt = (profile.endTime - profile.startTime) / 1000 / Math.max(1, profile.samples.length);
  const self = new Map<string, number>();
  const incl = new Map<string, number>();
  const name = (x: Node) => `${x.callFrame.functionName || '(anon)'} ${x.callFrame.url.split('/').slice(-2).join('/')}:${x.callFrame.lineNumber + 1}`;
  for (const s of profile.samples) {
    const x = nodes.get(s)!;
    self.set(name(x), (self.get(name(x)) ?? 0) + dt);
    const seen = new Set<string>();
    for (let id: number | undefined = s; id !== undefined; id = parent.get(id)) {
      const k = name(nodes.get(id)!);
      if (seen.has(k)) continue;
      seen.add(k);
      incl.set(k, (incl.get(k) ?? 0) + dt);
    }
  }
  const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `    ${v.toFixed(0).padStart(6)} ms  ${k}`).join('\n');
  return `  self:\n${top(self)}\n  inclusive:\n${top(incl)}`;
};

const main = async () => {
  const base = generateStressProject(SIZE, 1);
  const campus = SCALE > 1 ? replicateModel(base, SCALE) : base;
  progress(`campus of ${SCALE} of ${SIZE}`);
  useStore.getState().loadSaveObject(campus);
  const m = useStore.getState().model;
  progress(`loaded: ${Object.keys(m.extrusions).length} extrusions, ${Object.keys(m.terrains).length} terrains`);
  const session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.setSamplingInterval', { interval: 200 });
  const profiled = async (label: string, fn: () => unknown) => {
    await session.post('Profiler.start');
    const t = performance.now();
    fn();
    const ms = performance.now() - t;
    const { profile } = (await session.post('Profiler.stop')) as unknown as { profile: Profile };
    progress(`${label}: ${ms.toFixed(0)} ms\n${report(profile)}`);
    return ms;
  };
  clearSurfaceMemo();
  await profiled('siteSurfaceAreasFull (cold, the oracle)', () => siteSurfaceAreasFull(m));
  clearSurfaceMemo();
  await profiled('siteSurfaceAreas (cold)', () => siteSurfaceAreas(m));
  clearSurfaceMemo();
  await profiled('daScheduleRows (cold surfaces)', () => daScheduleRows(m));
  await profiled('daScheduleRows (warm)', () => daScheduleRows(m));
  process.exit(0);
};
void main();
