/**
 * Stage 11 node probe: a 60-tick parameter drag on a stress model through the store, once with
 * every tick committing (as the sliders did before stage 11) and once as a gesture with a preview
 * frame every N ticks (default 4: ticks arriving faster than frames).
 *
 *   npx vite-node scripts/stress/scrubProbe.ts -- --size large [--every 4] [--reps 3]
 *
 * Prints per mode: undo steps, pipelines run, the store calls' total and per-tick time, the frame
 * time (preview pipelines) and the end commit; freezing off, as in production.
 */
import '../../tests/ui/indexedDBStub';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { useStore } from '@state/store';
import { setFreezeModels, setVerifyCommits } from '@state/commitDraft';
import { endGesture, gestureStats, inGesture, resetGestureStats, setPreviewScheduler } from '@state/gesture';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const flag = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SIZE = flag('size', 'large');
const EVERY = Math.max(1, Number(flag('every', '4')));
const REPS = Math.max(1, Number(flag('reps', '3')));
const TICKS = 60;

setFreezeModels(false);
setVerifyCommits(false);
const t0 = performance.now();
const say = (s: string) => process.stdout.write(`[scrubProbe] ${((performance.now() - t0) / 1000).toFixed(1)}s ${s}\n`);

const json = fs.readFileSync(path.join(ROOT, 'stress', 'out', `${SIZE}.json`), 'utf8');
const s = () => useStore.getState();
s().loadJson(json);
say(`loaded ${SIZE}`);
const pid = Object.keys(s().model.parameters).find((id) => !s().model.parameters[id].expr)!;
const v0 = s().model.parameters[pid].value;

let queued: (() => void)[] = [];
setPreviewScheduler((run) => {
  queued.push(run);
  return () => {
    queued = queued.filter((f) => f !== run);
  };
});
const frame = (): number => {
  const run = queued;
  queued = [];
  const a = performance.now();
  for (const f of run) f();
  return performance.now() - a;
};

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const rows: Record<string, number[]>[] = [];
const total = REPS * 2;
let done = 0;
for (let rep = 0; rep < REPS; rep++) {
  const m0 = s().model;
  const h0 = s().history;
  // Per tick: 60 commits.
  let a = performance.now();
  for (let i = 1; i <= TICKS; i++) s().setParameterValue(pid, v0 + i * 5);
  const perTickMs = performance.now() - a;
  const perTickSteps = s().history.past.length - h0.past.length;
  useStore.setState({ model: m0, history: h0 });
  done++;
  say(`${done}/${total} (${Math.round((100 * done) / total)}%) per tick: ${perTickMs.toFixed(0)} ms, ${perTickSteps} steps (MAX_HISTORY caps it)`);
  // Gesture: ticks, a frame every EVERY ticks, then the end.
  resetGestureStats();
  let tickMs = 0;
  let frameMs = 0;
  const frames: number[] = [];
  for (let i = 1; i <= TICKS; i++) {
    a = performance.now();
    inGesture('probe', () => s().setParameterValue(pid, v0 + i * 5));
    tickMs += performance.now() - a;
    if (i % EVERY === 0) {
      const f = frame();
      frames.push(f);
      frameMs += f;
    }
  }
  a = performance.now();
  endGesture('probe', { close: true });
  const endMs = performance.now() - a;
  const steps = s().history.past.length - h0.past.length;
  rows.push({
    perTickMs: [perTickMs],
    perTickPerCommitMs: [perTickMs / TICKS],
    gestureTicksMs: [tickMs],
    gestureFramesMs: [frameMs],
    gestureFrameMedianMs: [median(frames)],
    gestureEndMs: [endMs],
    gestureTotalMs: [tickMs + frameMs + endMs],
    gesturePipelines: [gestureStats.previewPipelines + gestureStats.endPipelines],
    gestureSteps: [steps],
    perTickSteps: [perTickSteps],
  });
  useStore.setState({ model: m0, history: h0 });
  done++;
  say(`${done}/${total} (${Math.round((100 * done) / total)}%) gesture: ticks ${tickMs.toFixed(1)} ms, ${frames.length} frames ${frameMs.toFixed(0)} ms (median ${median(frames).toFixed(1)}), end ${endMs.toFixed(1)} ms, ${steps} step`);
}
const out: Record<string, number> = {};
for (const k of Object.keys(rows[0])) out[k] = median(rows.map((r) => r[k][0]));
process.stdout.write(JSON.stringify({ size: SIZE, every: EVERY, reps: REPS, medians: out }, null, 2) + '\n');
