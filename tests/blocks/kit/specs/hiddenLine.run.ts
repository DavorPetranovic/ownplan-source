/**
 * The hidden-line-projection port call, and nothing else: lab hosts bundle
 * this file next to a candidate (design 5.9). The task runs to the end
 * (sliceMs Infinity, one call); the cooperative stepping is the app's concern.
 *
 * Probe fixtures may ask for more (design 5.8): `hidden` is passed through
 * (the hiddenEdges probe), and a finite `sliceMs` steps the task the way
 * hlrCache does, timing every `.next()` (the cooperative probe); the step
 * profile rides along on the output as `stepping`, which the hash ignores.
 */
import type { Result } from '@core/blocks/port';
import { runToEnd, type HiddenLineProjection, type HlrMode, type HlrOutput } from '@core/blocks/hidden-line-projection/port';
import type { MeshData } from '@core/mesh/extrude';

export interface HlrIn {
  meshes: MeshData[];
  mode: HlrMode;
  /** Ask for hidden segments too (HlrRequest.hidden). */
  hidden?: boolean;
  /** Step the task with this slice and time each step (absent: one call, sliceMs Infinity). */
  sliceMs?: number;
}

/** Step profile of a stepped task: wall time inside each `.next()`, ms. */
export interface Stepping {
  sliceMs: number;
  steps: number;
  totalMs: number;
  meanMs: number;
  p90Ms: number;
  maxMs: number;
}

export type HlrOut = HlrOutput & { stepping?: Stepping };

const stepped = (adapter: HiddenLineProjection, input: HlrIn, sliceMs: number): Result<HlrOut, string> => {
  const g = adapter.task({ meshes: input.meshes, mode: input.mode, sliceMs, ...(input.hidden ? { hidden: true } : {}) });
  const steps: number[] = [];
  for (;;) {
    const t = performance.now();
    const r = g.next();
    steps.push(performance.now() - t);
    if (!r.done) continue;
    if (!r.value.ok) return r.value;
    const total = steps.reduce((s, x) => s + x, 0);
    const sorted = [...steps].sort((a, b) => a - b);
    const round = (x: number) => Math.round(x * 1000) / 1000;
    const stepping: Stepping = {
      sliceMs,
      steps: steps.length,
      totalMs: round(total),
      meanMs: round(total / steps.length),
      p90Ms: round(sorted[Math.min(sorted.length - 1, Math.floor(0.9 * sorted.length))]),
      maxMs: round(sorted[sorted.length - 1]),
    };
    return { ...r.value, value: { ...r.value.value, stepping } };
  }
};

export const run = (adapter: HiddenLineProjection, input: HlrIn): Result<HlrOut, string> =>
  input.sliceMs !== undefined && Number.isFinite(input.sliceMs)
    ? stepped(adapter, input, input.sliceMs)
    : runToEnd(adapter.task({ meshes: input.meshes, mode: input.mode, sliceMs: Infinity, ...(input.hidden ? { hidden: true } : {}) }));
