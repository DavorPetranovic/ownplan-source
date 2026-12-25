/**
 * The model step log in core (incremental scale, stage 8): which ChangeSet led
 * to each published model, so a derived consumer that last saw model A can ask
 * what changed on the way to model B without diffing the tables.
 *
 * The store reports every step through `noteModelStep` (depsIndex.ts), which
 * records it here. A step is kept on the NEW model (a WeakMap entry) with a
 * WeakRef to its predecessor, so the log never keeps an old model alive. Undo
 * and redo are steps too: the restored model's entry then names the model it
 * was restored from (the latest step into a model wins).
 *
 * {@link changesBetween} walks back from the newer model to the older one. It
 * answers `null` (the caller recomputes in full) when the older model is not
 * found within a few steps, a predecessor was collected, or a step was opaque
 * or unitemised. It never guesses.
 *
 * React-free and store-free: src/core must not import src/state.
 */
import type { ChangeSet } from '../changeSet';
import type { SceneModel } from '../types';

/** WeakRef (ES2021; tsconfig targets ES2020 libs). Without it every path is unknown: full recompute. */
interface Ref<T> {
  deref(): T | undefined;
}
const WeakRefCtor = (globalThis as unknown as { WeakRef?: new <T extends object>(t: T) => Ref<T> }).WeakRef;
const weakRef = <T extends object>(t: T): Ref<T> => (WeakRefCtor ? new WeakRefCtor(t) : { deref: () => undefined });

interface Step {
  prev: Ref<SceneModel>;
  changes: ChangeSet;
}

const steps = new WeakMap<SceneModel, Step>();

/** Record the step `prev -> next` with its ChangeSet (a missing or opaque one is recorded as unknown). */
export const recordModelStep = (prev: SceneModel | null, next: SceneModel, changes: ChangeSet | null): void => {
  if (!prev || prev === next) return;
  if (!changes || changes.opaque) {
    steps.delete(next);
    return;
  }
  steps.set(next, { prev: weakRef(prev), changes });
};

/** How many steps {@link changesBetween} walks back before giving up. */
export const MAX_STEP_WALK = 16;

/** One known step: the model before, the model after, and what changed. */
export interface ModelStep {
  prev: SceneModel;
  next: SceneModel;
  changes: ChangeSet;
}

/**
 * The steps from `from` to `to`, newest first, or null when the path is
 * unknown. `[]` when the two are the same model.
 */
export const changesBetween = (from: SceneModel, to: SceneModel, maxSteps = MAX_STEP_WALK): ModelStep[] | null => {
  const out: ModelStep[] = [];
  let m: SceneModel = to;
  for (let i = 0; i <= maxSteps; i++) {
    if (m === from) return out;
    const s = steps.get(m);
    if (!s) return null;
    const prev = s.prev.deref();
    if (!prev) return null;
    out.push({ prev, next: m, changes: s.changes });
    m = prev;
  }
  return null;
};

