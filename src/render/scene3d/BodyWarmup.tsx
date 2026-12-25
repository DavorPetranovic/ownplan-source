/**
 * Cold-load creasing in workers (incremental scale stage 16, design section 5
 * "Worker pool for cold-load creasing").
 *
 * Wraps the 3D view's solid layers. When the view first shows a model, or a
 * model is swapped in from outside the edit history (a file load or a Space
 * switch: the store's `modelEpoch` moves), and most of its walls and slabs
 * have no body yet, the gate holds the layers back, has the crease workers
 * (`creasePool.ts`) crease every cold wall, slab and opening part, primes the
 * arrays for the body builders, and then mounts the layers, which build their
 * bodies without creasing on the main thread. Edits never wait, however many
 * meshes they replace: a commit, undo, redo or gesture tick keeps the epoch,
 * so the gate passes and the new bodies are creased where they always were.
 * A smooth-angle change also passes (the old bodies stay on screen while the
 * main thread creases, as before).
 *
 * The gate holds a lease on the body store while it is mounted, so the store
 * does not count the layers it holds back as a closed 3D view (that would
 * drop the element meshes the workers were given). Without workers the gate
 * always passes.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { projectOpeningLines, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { useStyle3d } from '../useStyle3d';
import { BodyLease, sharedBodyStore } from './bodyStore';
import { isPrimed, unprime, type CreaseInput } from './crease';
import { sharedCreasePool } from './creasePool';
import { partBodyKnown } from './OpeningObjects3D';
import { openingItems3d } from './openingParts3d';
import { sharedElementMeshes } from './sharedMeshes';

/** A model whose cold wall and slab vertices are fewer than this is creased on the main thread. */
export const WARM_MIN_VERTICES = 20_000;
/** ... and so is one where fewer than this share of its walls and slabs are cold. */
export const WARM_MIN_SHARE = 0.5;
/** The gate opens after this long whatever the workers do. */
export const WARM_TIMEOUT_MS = 10_000;

/** Load timings for the stress driver (DEV: `window.__caddWarmup`); `holding`: gates that hold their layers back right now. */
export const warmupStats = { runs: 0, meshes: 0, primed: 0, ms: 0, lastMs: 0, held: 0, holding: 0 };
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddWarmup = warmupStats;

/** The cold mesh data of a model at `angle`: walls and slabs with no body, and (when those are cold) every opening part. */
export const coldMeshes = (model: SceneModel, angle: number): { cold: CreaseInput[]; share: number; vertices: number } => {
  const all = [...Object.values(sharedElementMeshes.wallMeshes(model)), ...Object.values(sharedElementMeshes.extrusionMeshes(model))];
  const cold: CreaseInput[] = [];
  let vertices = 0;
  for (const d of all) {
    if (!d || sharedBodyStore.knows(d, angle) || isPrimed(d, angle)) continue;
    cold.push(d);
    vertices += d.positions.length / 3;
  }
  const share = all.length ? cold.length / all.length : 0;
  return { cold, share, vertices };
};

type Plan = { epoch: number; cold: CreaseInput[]; angle: number };

export const BodyWarmup = ({ children, minVertices = WARM_MIN_VERTICES }: { children: ReactNode; minVertices?: number }) => {
  const model = useStore((s) => s.model);
  const epoch = useStore((s) => s.modelEpoch);
  const { smoothAngle } = useStyle3d();
  const pool = sharedCreasePool();
  // The epoch the layers last showed (null before they first show anything).
  const shown = useRef<number | null>(null);
  const [warmed, setWarmed] = useState<Plan | null>(null);
  // Decided once per epoch: a model loaded or switched in that the view has not
  // shown, mostly cold, with workers to crease it. An edit keeps the epoch.
  const plan = useMemo((): Plan | null => {
    if (!pool.available || epoch === shown.current) return null;
    const { cold, share, vertices } = coldMeshes(model, smoothAngle);
    if (vertices < minVertices || share < WARM_MIN_SHARE) return null;
    // The opening parts the view will draw (shared evaluations: the layer reads the same parts),
    // less those that already have a body or a primed crease.
    const parts = new Set<CreaseInput>();
    for (const it of openingItems3d(model, null, {}, projectOpeningLines(model))) for (const p of it.parts) parts.add(p.mesh);
    for (const p of parts) if (!isPrimed(p, smoothAngle) && !partBodyKnown(p, smoothAngle)) cold.push(p);
    return { epoch, cold, angle: smoothAngle };
    // The model and angle are read with the epoch: an edit or an angle change alone never holds the view back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch, pool]);
  const held = !!plan && warmed !== plan;

  // The gate's own lease keeps the store open while the layers are held back.
  const [lease] = useState(() => new BodyLease(sharedBodyStore));
  useLayoutEffect(() => {
    lease.begin();
    lease.end();
    return () => lease.dispose();
  }, [lease]);

  useEffect(() => {
    if (!plan) return;
    let live = true;
    const t0 = performance.now();
    warmupStats.runs++;
    warmupStats.held++;
    warmupStats.holding++;
    const open = () => {
      if (!live) return;
      live = false;
      warmupStats.holding--;
      warmupStats.lastMs = performance.now() - t0;
      warmupStats.ms += warmupStats.lastMs;
      setWarmed(plan);
    };
    const timer = setTimeout(open, WARM_TIMEOUT_MS);
    void pool.prime(plan.cold, plan.angle).then((r) => {
      warmupStats.meshes += plan.cold.length;
      warmupStats.primed += r.primed;
      clearTimeout(timer);
      open();
    });
    return () => {
      if (live) warmupStats.holding--;
      live = false;
      clearTimeout(timer);
    };
  }, [plan, pool]);

  // Once the layers have built their bodies from the primed arrays, drop the primes
  // (the bodies hold the arrays; a later body of the same data is creased as usual).
  useEffect(() => {
    if (held) return;
    shown.current = epoch;
    if (plan && warmed === plan) for (const d of plan.cold) unprime(d);
  }, [held, epoch, plan, warmed]);

  return held ? null : <>{children}</>;
};
