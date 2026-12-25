/**
 * Per-solid cache + frame-sliced scheduler for HLR plan projections.
 *
 * The performance contract (dev note): a solid's projection is computed **once**
 * and re-used until *that solid's geometry* changes — an unrelated model commit
 * is a cache hit (the key is a content hash of the solid's mesh, `hlrKey`). When
 * geometry does change, the recompute runs **off the interaction path**: the HLR
 * task is stepped in ~12ms slices inside requestAnimationFrame, and the plan
 * keeps showing the previous (stale) segments until the new result lands — no
 * frame hitch, no flicker.
 *
 * The cache is module-level (survives component remounts) and pruned against the
 * live solid ids each render pass via `pruneHlrCache`.
 */

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { type Id, type MeshData, type SceneModel } from '@core/index';
import { hlrKey, hlrPlanSegments, hlrPlanTask, portHlrMode, type HlrMode, type PlanSegments } from './hlr';
import { hiddenLineProjection } from '../blocks/hidden-line-projection';
import { threeEdgeProjectionVendored } from '../blocks/hidden-line-projection/threeEdgeProjection';
import { meshTriangles, sharedHlrPool, WORKER_MIN_TRIANGLES } from './hlrPool';

interface Entry {
  key: string;
  segments: PlanSegments;
}

const cache = new Map<Id, Entry>();
const running = new Map<Id, { key: string; cancel: () => void }>();
/** How many mounted drawings show an id: a clean-up never takes it from under them, whatever model it was made for. */
const shown = new Map<Id, number>();
/** Content no engine could project, so that it is neither asked for again nor waited for. */
const failed = new Set<string>();
const listeners = new Set<() => void>();

/**
 * Finished projections by CONTENT key, shared across solid ids (v62): N
 * placements of one imported-model def have identical oriented meshes — the
 * first to finish donates its segments to the rest, so a forest of one tree
 * costs one HLR run, not N. An LRU; per-id entries above stay the source of
 * truth for display. Stage 17: 256 entries (was 32), so a print of a plan
 * with more distinct heavy contents than that (43 on a project furnished from a large imported model library)
 * does not evict its own results before it reads them.
 */
const byContent = new Map<string, PlanSegments>();
const CONTENT_LRU_CAP = 256;

const donateContent = (key: string, segments: PlanSegments): void => {
  byContent.delete(key);
  byContent.set(key, segments);
  if (byContent.size > CONTENT_LRU_CAP) {
    const oldest = byContent.keys().next().value;
    if (oldest !== undefined) byContent.delete(oldest);
  }
};

/** Bumped on every cache change (the multi-id hook's snapshot). */
let cacheVersion = 0;

const notify = (): void => {
  cacheVersion++;
  for (const l of listeners) l();
};

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/**
 * Stage 17: one task per content key. Every placement of an imported-model def
 * projects the same frozen mesh, so before any finished (a load) each id used
 * to start its own task for the same content: 254 placements of 28 heavy imported defs
 * ran 254 HLRs side by side, about 470 s of main-thread work. A second id
 * asking for content already being computed joins that task instead, and gets
 * its segments when it lands (the same segments a task of its own would make).
 */
interface ContentRun {
  ids: Set<Id>;
  stop: () => void;
}
const contentRuns = new Map<string, ContentRun>();

/** Counters for tests: tasks started, and ids that joined a running task. */
export const hlrScheduleStats = { started: 0, joined: 0, workers: 0, workerFallbacks: 0 };

/** Leave the content run `key` (the last id to leave stops it). */
const leaveRun = (key: string, id: Id): void => {
  const run = contentRuns.get(key);
  if (!run) return;
  run.ids.delete(id);
  if (run.ids.size === 0) {
    run.stop();
    contentRuns.delete(key);
  }
};

/** Step `task` in rAF slices until done, then commit to the cache. */
const schedule = (id: Id, key: string, meshes: MeshData[], mode: HlrMode = 'plan'): void => {
  const current = running.get(id);
  if (current?.key === key) return; // already computing this exact geometry
  current?.cancel(); // geometry changed mid-run → abandon the outdated task
  running.delete(id);
  // Another solid already projected this exact content → adopt it instantly.
  const donated = byContent.get(key);
  if (donated) {
    cache.set(id, { key, segments: donated });
    notify();
    return;
  }
  const join = (run: ContentRun): void => {
    run.ids.add(id);
    running.set(id, { key, cancel: () => leaveRun(key, id) });
  };
  const live = contentRuns.get(key);
  if (live) {
    hlrScheduleStats.joined++;
    join(live);
    return;
  }
  hlrScheduleStats.started++;
  const run: ContentRun = { ids: new Set(), stop: () => undefined };
  const land = (segments: PlanSegments): void => {
    contentRuns.delete(key);
    for (const rid of run.ids) {
      running.delete(rid);
      cache.set(rid, { key, segments });
    }
    donateContent(key, segments);
    notify();
  };
  /** The main-thread route: the task stepped in rAF slices. */
  const sliced = (): void => {
    const task = hlrPlanTask(meshes, 12, mode);
    let raf = 0;
    run.stop = () => cancelAnimationFrame(raf);
    const step = (): void => {
      let r: ReturnType<typeof task.next>;
      try {
        r = task.next();
      } catch (e) {
        console.warn('a drawing could not be projected', e);
        contentRuns.delete(key);
        for (const rid of run.ids) running.delete(rid);
        failed.add(key);
        notify();
        return;
      }
      if (r.done) {
        land(r.value);
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  };
  contentRuns.set(key, run);
  join(run);
  // Stage 17: a heavy projection runs in a worker while the production engine
  // is the active one (a lab swap keeps the main thread, where its adapter
  // lives). A worker that fails hands the job back to the slices.
  const pool = sharedHlrPool();
  if (pool.available && hiddenLineProjection.get() === threeEdgeProjectionVendored && meshTriangles(meshes) >= WORKER_MIN_TRIANGLES) {
    hlrScheduleStats.workers++;
    run.stop = pool.run(meshes, portHlrMode(mode), land, () => {
      if (contentRuns.get(key) !== run) return;
      hlrScheduleStats.workerFallbacks++;
      sliced();
    });
  } else {
    sliced();
  }
};

/**
 * The cached plan segments for solid `id` derived from `meshes`, or `null`
 * before the first result. A stale entry (older geometry) is returned while the
 * replacement computes, so the plan never blanks during an edit.
 */
export const useHlrPlanSegments = (id: Id, meshes: MeshData[], mode: HlrMode = 'plan'): PlanSegments | null => {
  // Content hash per render — cheap (µs) against what it guards; `meshes` is
  // freshly derived by the caller on model changes, so identity can't be a key.
  // The slot key (the active adapter id) prefixes it, so neither the per-id
  // entries nor the byContent LRU serve one engine's segments to another
  // (design 4.1: Node runs install adapters per test file). The mode is part of
  // the key too: the same meshes give stride-4 plan segments in 'plan' mode and
  // stride-6 height segments in the h3 modes, and the shared `byContent` table
  // must never hand one to the other (the plan cut passes the ORIGINAL mesh
  // object through when it lies wholly in range).
  const key = useMemo(
    () => `${hiddenLineProjection.key()}|${mode === 'plan' ? '' : `${mode}:`}${hlrKey(meshes)}`,
    [meshes, mode],
  );
  // Two consumers of one id can ask for different content (S6: a section tile
  // drawing through the shared settings beside a sheet drawing of the same
  // line through its own): each reads its own content first, so neither shows
  // the other's linework.
  const segments = useSyncExternalStore(subscribe, () => {
    const e = cache.get(id);
    if (e?.key === key) return e.segments;
    return byContent.get(key) ?? e?.segments ?? null;
  });
  useEffect(() => {
    shown.set(id, (shown.get(id) ?? 0) + 1);
    return () => {
      const n = shown.get(id)! - 1;
      if (n) shown.set(id, n);
      else shown.delete(id);
    };
  }, [id]);
  useEffect(() => {
    if (failed.has(key) || cache.get(id)?.key === key || byContent.has(key)) return; // up to date: the compute-once fast path
    // Re-checked whenever the cache moves (`segments` dep): a run for the
    // other consumer of this id may have replaced ours, so ask again.
    schedule(id, key, meshes, mode);
  }, [id, key, meshes, segments, mode]);
  return segments;
};

/** Whether the lines of `meshes` could not be worked out at all. */
export const useHlrFailed = (meshes: MeshData[]): boolean => {
  const key = useMemo(() => `${hiddenLineProjection.key()}|${hlrKey(meshes)}`, [meshes]);
  return useSyncExternalStore(subscribe, () => failed.has(key));
};

const EMPTY_SEGMENTS: Record<Id, PlanSegments> = {};

/**
 * `useHlrPlanSegments` for a variable set of solids (plan mode): the cached
 * segments by id, for every id whose result has landed. Each id is scheduled
 * and cached exactly as the single hook does, so a solid the plan canvas
 * already projected is a cache hit. The record keeps its identity until one
 * of its entries changes, so callers can cache on it.
 */
export const useHlrPlanSegmentsMany = (entries: ReadonlyMap<Id, MeshData[]>): Record<Id, PlanSegments> => {
  const keys = useMemo(() => {
    const k = new Map<Id, string>();
    for (const [id, meshes] of entries) if (meshes.length) k.set(id, `${hiddenLineProjection.key()}|${hlrKey(meshes)}`);
    return k;
  }, [entries]);
  const version = useSyncExternalStore(subscribe, () => cacheVersion);
  const prev = useRef<Record<Id, PlanSegments>>(EMPTY_SEGMENTS);
  const segments = useMemo(() => {
    const next: Record<Id, PlanSegments> = {};
    for (const [id, key] of keys) {
      const e = cache.get(id);
      const s = e?.key === key ? e.segments : byContent.get(key) ?? e?.segments;
      if (s) next[id] = s;
    }
    const old = prev.current;
    const ids = Object.keys(next);
    if (ids.length === Object.keys(old).length && ids.every((id) => old[id] === next[id])) return old;
    prev.current = next;
    return next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, version]);
  useEffect(() => {
    for (const [id, key] of keys) {
      if (failed.has(key) || cache.get(id)?.key === key || byContent.has(key)) continue;
      schedule(id, key, entries.get(id)!);
    }
  }, [keys, entries, version]);
  return segments;
};

/**
 * Every id that legitimately owns an HLR cache entry: plan solids (revolves,
 * sweeps, lofts, extrusions, imported models — Projections2D's per-solid
 * keys) UNION section lines (SectionView2D's per-line key, covering the whole
 * beyond scene of that section). One shared list so neither renderer's prune
 * call evicts the OTHER's live entries — the cache is a single global module,
 * so a prune call must protect every valid key, not just the ones its own
 * caller happens to compute.
 */
export const hlrLiveIds = (model: SceneModel): Set<Id> =>
  new Set<Id>([
    ...Object.keys(model.revolves),
    ...Object.keys(model.sweeps),
    ...Object.keys(model.lofts),
    ...Object.keys(model.extrusions),
    ...Object.keys(model.importedModels),
    ...Object.keys(model.sectionLines),
    // Plan cut (v73) projects every solid kind, not just the HLR ones above.
    ...Object.keys(model.walls),
    ...Object.keys(model.groups),
    ...Object.keys(model.stairs ?? {}),
    ...Object.keys(model.roofs ?? {}),
    // Beams and columns (v82): plan cut jobs, and the sloped-beam plan outline in Projections2D.
    ...Object.keys(model.structuralMembers ?? {}),
    // A 3D view on a sheet (G22): its whole hidden-line drawing under the view id.
    ...Object.keys(model.views),
    // Railings (v95): plan cut and section jobs.
    ...Object.keys(model.railings ?? {}),
    // Free doors and windows (v118): their section jobs are `opening/opening#i`.
    ...Object.values(model.openings ?? {}).flatMap((o) => (o.free ? [o.id] : [])),
    // Free forms (v119): plan cut and section jobs.
    ...Object.keys(model.freeforms ?? {}),
    // Plants (v124): section jobs `plant#i`.
    ...Object.keys(model.plants ?? {}),
  ]);

/** Drop cache/running entries for solids that no longer exist. */
export const pruneHlrCache = (liveIds: ReadonlySet<Id>): void => {
  // Derived entries (`<solid id>~<suffix>`, e.g. the plan cut's below-cut
  // projection per range area, PlanCut2D) live as long as their solid. A
  // grouped/sectioned job id (`group/member#i`) lives as long as its first part.
  // A section on a sheet (`sheet:<view id>`, ui/sheetDrawing.tsx) lives as long as its view.
  const live = (id: Id): boolean => {
    if (shown.has(id)) return true;
    const base = id.split('~')[0].replace(/^sheet:/, '');
    return liveIds.has(base) || liveIds.has(base.split(/[/#]/)[0]);
  };
  for (const id of cache.keys()) if (!live(id)) cache.delete(id);
  for (const [id, job] of running) {
    if (!live(id)) {
      job.cancel();
      running.delete(id);
    }
  }
};

/**
 * The export route (stage 17): `meshes`' segments now, synchronously, for a
 * print or DXF export. A result the screen already has is taken from the
 * cache: the entry of `id` when it holds this content, or the content table.
 * Otherwise the HLR runs here, once per content within one export (`seen`,
 * shared by the caller across its solids: N placements of one imported def
 * are one run), and the result is donated to the content table so the screen
 * can use it too. Same segments as `hlrPlanSegments(meshes, mode)`.
 */
export const hlrSegmentsNow = (meshes: MeshData[], mode: HlrMode = 'plan', id?: Id, seen?: Map<string, PlanSegments>): PlanSegments => {
  const key = `${hiddenLineProjection.key()}|${mode === 'plan' ? '' : `${mode}:`}${hlrKey(meshes)}`;
  const own = id !== undefined ? cache.get(id) : undefined;
  if (own?.key === key) {
    hlrExportStats.hits++;
    return own.segments;
  }
  const known = seen?.get(key) ?? byContent.get(key);
  if (known) {
    hlrExportStats.hits++;
    seen?.set(key, known);
    return known;
  }
  hlrExportStats.runs++;
  const segments = hlrPlanSegments(meshes, mode);
  seen?.set(key, segments);
  donateContent(key, segments);
  return segments;
};

/** Counters for tests and probes: export lookups served from a cache, and HLR runs. */
export const hlrExportStats = { hits: 0, runs: 0 };

/**
 * Before a synchronous export (stage 17): runs every heavy content among
 * `meshLists` that the content table does not hold yet in the worker pool,
 * in parallel, and donates each result, so the export's `hlrSegmentsNow`
 * finds them and the main thread stays free meanwhile. Resolves with the
 * number of contents run. Without a pool, with a lab engine, or for light
 * contents it does nothing (the export computes those itself, as before); a
 * job the pool fails is left to the export too.
 */
export const warmHlrContents = (meshLists: Iterable<MeshData[]>, mode: HlrMode = 'plan'): Promise<number> => {
  const pool = sharedHlrPool();
  if (!pool.available || hiddenLineProjection.get() !== threeEdgeProjectionVendored) return Promise.resolve(0);
  const todo = new Map<string, MeshData[]>();
  for (const meshes of meshLists) {
    if (meshes.length === 0 || meshTriangles(meshes) < WORKER_MIN_TRIANGLES) continue;
    const key = `${hiddenLineProjection.key()}|${mode === 'plan' ? '' : `${mode}:`}${hlrKey(meshes)}`;
    if (!byContent.has(key)) todo.set(key, meshes);
  }
  const runs = [...todo].map(
    ([key, meshes]) =>
      new Promise<void>((resolve) => {
        pool.run(
          meshes,
          portHlrMode(mode),
          (segments) => {
            donateContent(key, segments);
            resolve();
          },
          () => resolve(),
        );
      }),
  );
  return Promise.all(runs).then(() => todo.size);
};

/** Test/HMR hook: clear everything (also cancels in-flight tasks). */
export const resetHlrCache = (): void => {
  for (const job of running.values()) job.cancel();
  running.clear();
  for (const run of contentRuns.values()) run.stop();
  contentRuns.clear();
  cache.clear();
  byContent.clear();
  notify();
};
