// @vitest-environment jsdom
/**
 * Stage 17, imported-model item: heavy hidden-line projections run in a worker pool,
 * and the print and export routes run one HLR per content and reuse what the
 * screen already projected.
 *
 * Oracle throughout: `hlrPlanSegments` on the main thread. The worker module
 * itself (hlrWorker.ts) answers the stand-in workers, so its real code is what
 * the pool's results are compared against the oracle with.
 */
import * as THREE from 'three';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  emptyModel,
  encodeMesh,
  extrudeOutline,
  importedContentRev,
  type ImportedModel,
  type ImportedModelDef,
  type MeshData,
  type View,
} from '../src/core/index';
import type { HlrMode as PortHlrMode } from '../src/core/blocks/hidden-line-projection/port';
import { hlrPlanSegments, type HlrMode } from '../src/render/projection/hlr';
import { HlrPool, setHlrPoolForTests, WORKER_MIN_TRIANGLES, type HlrWorkerLike } from '../src/render/projection/hlrPool';
import { hlrExportStats, hlrScheduleStats, hlrSegmentsNow, resetHlrCache, useHlrPlanSegments } from '../src/render/projection/hlrCache';
import { precomputePlanProjections, precomputePlanProjectionsForViews, warmPlanProjections } from '../src/render/projection/planExport';

type Handler = (e: { data: unknown }) => void;
let workerHandler: Handler;
let deliver: (msg: unknown) => void = () => undefined;

beforeAll(async () => {
  // The worker module sets `self.onmessage` and answers through `self.postMessage`.
  const scope = { onmessage: null as Handler | null, postMessage: (msg: unknown) => deliver(msg) };
  const prev = (globalThis as { self?: unknown }).self;
  (globalThis as { self?: unknown }).self = scope;
  await import('../src/render/projection/hlrWorker');
  (globalThis as { self?: unknown }).self = prev;
  workerHandler = scope.onmessage!;
});

/** A stand-in worker: runs hlrWorker.ts's handler on a later task, like a real worker would. */
class StandIn implements HlrWorkerLike {
  static spawned = 0;
  static terminated = 0;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  private dead = false;
  constructor(private readonly broken = false) {
    StandIn.spawned++;
  }
  postMessage(msg: unknown): void {
    setTimeout(() => {
      if (this.dead) return;
      if (this.broken) {
        this.onerror?.(new Error('no module workers'));
        return;
      }
      let out: unknown;
      deliver = (m) => (out = m);
      workerHandler({ data: structuredClone(msg) });
      if (!this.dead) this.onmessage?.({ data: out });
    }, 0);
  }
  terminate(): void {
    this.dead = true;
    StandIn.terminated++;
  }
}

const segmentSet = (a: Float32Array | null, stride = 4): string[] => {
  const out: string[] = [];
  if (a) for (let i = 0; i < a.length; i += stride) out.push(Array.from(a.subarray(i, i + stride)).join(','));
  return out.sort();
};

const knot = (tubular: number, radial: number, dx = 0): MeshData => {
  const g = new THREE.TorusKnotGeometry(800, 250, tubular, radial);
  g.rotateX(Math.PI / 2);
  g.translate(dx, 0, 1100);
  return { positions: new Float32Array(g.getAttribute('position').array as ArrayLike<number>), indices: new Uint32Array(g.getIndex()!.array as ArrayLike<number>) };
};
const box = (dx: number): MeshData[] => [
  extrudeOutline([[dx, 0], [dx + 1000, 0], [dx + 1000, 2000], [dx, 2000]], [], 0, 3000)!,
  extrudeOutline([[dx - 500, -500], [dx + 1500, -500], [dx + 1500, 600], [dx - 500, 600]], [], 3500, 200)!,
];

const frame = () => act(async () => new Promise<void>((r) => setTimeout(r, 5)));
const until = async (done: () => boolean, frames = 2000) => {
  for (let i = 0; i < frames && !done(); i++) await frame();
};
const settle = (pool: HlrPool) => until(() => pool.pending.queued === 0 && pool.pending.running === 0);

afterEach(() => {
  setHlrPoolForTests(null);
  resetHlrCache();
});

describe('HLR worker pool (stage 17)', () => {
  const heavy = knot(160, 16); // 5,120 triangles
  it('the heavy fixture is past the worker threshold, the small one under it', () => {
    expect(heavy.indices.length / 3).toBeGreaterThanOrEqual(WORKER_MIN_TRIANGLES);
    expect(box(0).reduce((a, m) => a + m.indices.length / 3, 0)).toBeLessThan(WORKER_MIN_TRIANGLES);
  });

  it('oracle: the worker returns the main thread segments in every mode', async () => {
    const pool = new HlrPool(() => new StandIn(), 2);
    const modes: [HlrMode, PortHlrMode, number][] = [['plan', 'plan', 4], ['h3', 'plan3d', 6], ['h3below', 'plan3d-below', 6]];
    const got: Record<string, Float32Array> = {};
    for (const [mode, port, stride] of modes) {
      pool.run([heavy, ...box(3000)], port, (s) => (got[mode] = s), (r) => {
        throw new Error(r);
      });
      void stride;
    }
    await settle(pool);
    for (const [mode, , stride] of modes) {
      expect(got[mode]).toBeInstanceOf(Float32Array);
      expect(got[mode].length).toBeGreaterThan(0);
      expect(segmentSet(got[mode], stride)).toEqual(segmentSet(hlrPlanSegments([heavy, ...box(3000)], mode), stride));
    }
    expect(pool.stats.done).toBe(3);
  });

  it('a cancelled queued job never answers; a cancelled running job ends its worker and the queue moves on', async () => {
    const t0 = StandIn.terminated;
    const pool = new HlrPool(() => new StandIn(), 1);
    const calls: string[] = [];
    const cancelA = pool.run([heavy], 'plan', () => calls.push('a'), () => calls.push('a-fail'));
    const cancelB = pool.run(box(0), 'plan', () => calls.push('b'), () => calls.push('b-fail'));
    pool.run(box(5000), 'plan', () => calls.push('c'), () => calls.push('c-fail'));
    expect(pool.pending).toEqual({ queued: 2, running: 1 });
    cancelB(); // queued
    cancelA(); // running: its worker is terminated, c starts on a new one
    expect(StandIn.terminated - t0).toBe(1);
    await settle(pool);
    expect(calls).toEqual(['c']);
    expect(pool.stats.cancelled).toBe(2);
  });

  it('a failing worker hands every job back through onFail and the pool stops', async () => {
    const pool = new HlrPool(() => new StandIn(true), 2);
    const fails: string[] = [];
    pool.run([heavy], 'plan', () => fails.push('done?'), (r) => fails.push(r));
    pool.run([heavy], 'plan', () => fails.push('done?'), (r) => fails.push(r));
    await until(() => fails.length === 2);
    expect(fails).toEqual(['disposed', 'disposed']);
    expect(pool.available).toBe(false);
    const later: string[] = [];
    pool.run([heavy], 'plan', () => later.push('done?'), (r) => later.push(r));
    expect(later).toEqual(['no-workers']);
  });
});

describe('hlrCache routes heavy projections to the pool (stage 17)', () => {
  const heavy = knot(160, 16);
  it('heavy content lands from the worker, small content stays in slices; both equal the oracle', async () => {
    const pool = new HlrPool(() => new StandIn(), 2);
    setHlrPoolForTests(pool);
    const s0 = { ...hlrScheduleStats };
    const ids = ['h-0', 'h-1', 'h-2'];
    const hooks = ids.map((id) => renderHook(() => useHlrPlanSegments(id, [heavy])));
    const small = renderHook(() => useHlrPlanSegments('small', box(0)));
    await until(() => hooks.every((h) => h.result.current !== null) && small.result.current !== null);
    expect(hlrScheduleStats.workers - s0.workers).toBe(1); // three placements, one content, one worker job
    expect(hlrScheduleStats.started - s0.started).toBe(2);
    expect(pool.stats.posted).toBe(1);
    const direct = segmentSet(hlrPlanSegments([heavy]));
    for (const h of hooks) expect(segmentSet(h.result.current)).toEqual(direct);
    expect(segmentSet(small.result.current)).toEqual(segmentSet(hlrPlanSegments(box(0))));
    for (const h of [...hooks, small]) h.unmount();
  });

  it('a geometry change mid-run cancels the worker job and the new content lands', async () => {
    const pool = new HlrPool(() => new StandIn(), 1);
    setHlrPoolForTests(pool);
    const other = knot(160, 16, 4000);
    const h = renderHook(({ m }) => useHlrPlanSegments('moving', m), { initialProps: { m: [heavy] } });
    h.rerender({ m: [other] });
    await until(() => h.result.current !== null && pool.pending.running === 0);
    expect(pool.stats.cancelled).toBe(1);
    expect(segmentSet(h.result.current)).toEqual(segmentSet(hlrPlanSegments([other])));
    h.unmount();
  });

  it('when the pool fails, the job falls back to the main-thread slices with the same result', async () => {
    setHlrPoolForTests(new HlrPool(() => new StandIn(true), 1));
    const s0 = { ...hlrScheduleStats };
    const h = renderHook(() => useHlrPlanSegments('fallback', [heavy]));
    await until(() => h.result.current !== null);
    expect(hlrScheduleStats.workerFallbacks - s0.workerFallbacks).toBe(1);
    expect(segmentSet(h.result.current)).toEqual(segmentSet(hlrPlanSegments([heavy])));
    h.unmount();
  });
});

describe('export routes: one HLR per content, screen results reused (stage 17)', () => {
  it('hlrSegmentsNow equals the oracle, reuses an id entry of the same content, and runs once per content', async () => {
    const meshes = box(0);
    const s0 = { ...hlrExportStats };
    const seen = new Map<string, Float32Array>();
    const a = hlrSegmentsNow(meshes, 'plan', 'x-0', seen);
    const b = hlrSegmentsNow(box(0), 'plan', 'x-1', seen); // same content, another array object
    expect(hlrExportStats.runs - s0.runs).toBe(1);
    expect(b).toBe(a);
    expect(segmentSet(a)).toEqual(segmentSet(hlrPlanSegments(meshes)));
    // h3 is its own content.
    const h3 = hlrSegmentsNow(meshes, 'h3', 'x-0', seen);
    expect(segmentSet(h3, 6)).toEqual(segmentSet(hlrPlanSegments(meshes, 'h3'), 6));
    expect(hlrExportStats.runs - s0.runs).toBe(2);
    // A solid the screen projected: its entry is used.
    resetHlrCache();
    const shown = renderHook(() => useHlrPlanSegments('screen', box(7000)));
    await until(() => shown.result.current !== null);
    const r0 = hlrExportStats.runs;
    expect(hlrSegmentsNow(box(7000), 'plan', 'screen')).toBe(shown.result.current);
    expect(hlrExportStats.runs).toBe(r0);
    shown.unmount();
  });

  it('a plan print of N placements of one imported def runs one HLR and gives every placement the oracle', () => {
    const m = emptyModel();
    const level = Object.keys(m.levels)[0];
    const mesh = knot(100, 16);
    const parts = [{ mesh: encodeMesh(mesh) }];
    const def: ImportedModelDef = { id: 'def-k', fileName: 'k.glb', format: 'glb', parts, rev: importedContentRev(parts) };
    m.importedModelDefs[def.id] = def;
    for (let k = 0; k < 6; k++) {
      const im: ImportedModel = { id: `im-${k}`, name: 'k', defId: def.id, position: [k * 3000, 0], rotation: 0 };
      m.importedModels[im.id] = im;
    }
    const view = { id: 'v-plan', kind: 'plan', levelId: level, name: 'Plan' } as unknown as View;
    m.views[view.id] = view;
    const s0 = { ...hlrExportStats };
    const out = precomputePlanProjectionsForViews(m, [view]);
    expect(Object.keys(out).sort()).toEqual(Object.keys(m.importedModels).sort());
    expect(hlrExportStats.runs - s0.runs).toBe(1);
    const direct = segmentSet(hlrPlanSegments([mesh]));
    for (const id of Object.keys(out)) expect(segmentSet(out[id])).toEqual(direct);
    // A second print is served from the content table.
    const r1 = hlrExportStats.runs;
    precomputePlanProjectionsForViews(m, [view]);
    expect(hlrExportStats.runs).toBe(r1);
  });
});

describe('a print warms its heavy plan projections in the pool (stage 17)', () => {
  it('warmPlanProjections runs each heavy content once in the workers; the print then runs no HLR and equals the oracle', async () => {
    const pool = new HlrPool(() => new StandIn(), 3);
    setHlrPoolForTests(pool);
    const m = emptyModel();
    const level = Object.keys(m.levels)[0];
    const defs = [knot(160, 16), knot(120, 20)]; // 5,120 and 4,800 triangles
    defs.forEach((mesh, d) => {
      const parts = [{ mesh: encodeMesh(mesh) }];
      const def: ImportedModelDef = { id: `def-${d}`, fileName: `${d}.glb`, format: 'glb', parts, rev: importedContentRev(parts) };
      m.importedModelDefs[def.id] = def;
      for (let k = 0; k < 4; k++) m.importedModels[`im-${d}-${k}`] = { id: `im-${d}-${k}`, name: 'k', defId: def.id, position: [k * 3000, d * 4000], rotation: 0 } as ImportedModel;
    });
    const view = { id: 'v-plan', kind: 'plan', levelId: level, name: 'Plan' } as unknown as View;
    m.views[view.id] = view;
    m.sheets['sh-1'] = { id: 'sh-1', name: 'S', viewports: { vp: { id: 'vp', viewId: view.id } } } as never;
    expect(await warmPlanProjections(m, ['sh-1'])).toBe(2);
    expect(pool.stats.posted).toBe(2);
    const r0 = hlrExportStats.runs;
    const out = precomputePlanProjections(m, ['sh-1']);
    expect(hlrExportStats.runs).toBe(r0);
    expect(Object.keys(out)).toHaveLength(8);
    for (const [id, segs] of Object.entries(out)) {
      const d = Number(id.split('-')[1]);
      expect(segmentSet(segs)).toEqual(segmentSet(hlrPlanSegments([defs[d]])));
    }
    // Nothing left to warm.
    expect(await warmPlanProjections(m, ['sh-1'])).toBe(0);
  });

  it('without workers warming does nothing and the print computes as before', async () => {
    setHlrPoolForTests(new HlrPool(null, 0));
    expect(await warmPlanProjections(emptyModel(), [])).toBe(0);
  });
});
