/**
 * Slider and scrub gestures (incremental scale, stage 11).
 *
 * A range slider or a colour picker fires an input event on every tick of a
 * drag. Before this stage each tick was a full commit: 60 ticks cost 60 runs
 * of the commit pipeline and left 60 undo steps. Two tools replace that:
 *
 * - **Live preview.** While a gesture scope is open (`inGesture`), the store's
 *   commit does not commit: it records the tick's transform as the gesture's
 *   newest and schedules one preview frame. The frame runs the newest transform
 *   from the gesture's base model through the whole pipeline, with no history,
 *   and shows the result. Ticks that arrive between two frames only replace the
 *   pending transform, so the pipeline runs at most once per frame. Ending the
 *   gesture (`endGesture`) commits the newest transform from the base as one
 *   ordinary commit (one undo step), reusing the last frame's pipeline result
 *   when that frame already ran the newest transform.
 * - **Coalescing.** `commit(fn, label, { coalesceKey })` merges into the undo
 *   step the previous commit with the same key made, while nothing else has
 *   happened since (same model and history objects) and within
 *   {@link COALESCE_WINDOW_MS}. A gesture's end commit carries the gesture key,
 *   so keyboard steps on a focused slider (each one ends a preview) still make
 *   one undo step. A merged step that lands back on the data the step started
 *   from is dropped. `endGesture(key, { close: true })` (pointer up, blur)
 *   stops further merging.
 *
 * Save, the unsaved-changes check and anything else that reads the committed
 * state use `committedModel` (store.ts), which is the gesture's base while a
 * preview is shown. Undo during a preview cancels the preview; any other
 * commit ends it first (the preview is committed, then the other edit runs).
 *
 * Transforms run in a gesture must be value edits: a preview frame runs the
 * transform again from the base on every frame, and the end commit once more.
 */

let scope: string | null = null;
let tickSeq = 0;
let gesturesOn = true;

/**
 * The stress driver's before/after switch: off, `inGesture` runs its
 * function as a plain call, so every tick commits as before stage 11.
 */
export const setGesturesEnabled = (on: boolean): void => {
  gesturesOn = on;
};

/** The key of the gesture whose tick is running now, or null. */
export const gestureScope = (): string | null => scope;

/** Counts one call of `inGesture`; commits inside the same call compose into one tick. */
export const gestureTick = (): number => tickSeq;

/**
 * Run one tick of the gesture `key`: every commit `fn` makes is turned into a
 * preview of the gesture (store.ts) instead of an undo step. Several commits in
 * one tick compose, in order, into one transform.
 */
export const inGesture = <T>(key: string, fn: () => T): T => {
  if (!gesturesOn) return fn();
  const prev = scope;
  scope = key;
  tickSeq++;
  try {
    return fn();
  } finally {
    scope = prev;
  }
};

// ---------------------------------------------------------------- frame scheduling

/** Schedules `run` for the next frame; returns a cancel function. */
export type FrameScheduler = (run: (frameTime?: number) => void) => () => void;

const defaultScheduler: FrameScheduler = (run) => {
  if (typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function') {
    const h = requestAnimationFrame((ts) => run(ts));
    return () => cancelAnimationFrame(h);
  }
  const h = setTimeout(run, 16);
  return () => clearTimeout(h);
};

let scheduler: FrameScheduler = defaultScheduler;

/** Tests: drive preview frames by hand (null restores requestAnimationFrame). */
export const setPreviewScheduler = (s: FrameScheduler | null): void => {
  scheduler = s ?? defaultScheduler;
};

export const schedulePreviewFrame = (run: (frameTime?: number) => void): (() => void) => scheduler(run);

// ---------------------------------------------------------------- coalescing clock

/** Two commits with the same coalesce key merge only when they are at most this far apart. */
export const COALESCE_WINDOW_MS = 1000;

const defaultClock = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
let clock: () => number = defaultClock;

export const gestureNow = (): number => clock();

/** Tests: a fake clock for the coalesce window (null restores the real one). */
export const setGestureClock = (c: (() => number) | null): void => {
  clock = c ?? defaultClock;
};

// ---------------------------------------------------------------- stats

/**
 * Counters for tests and the stress driver: ticks received, preview frames
 * run, pipelines run by previews and by gesture end commits, end commits that
 * reused the last frame's pipeline result, cancels, and merged commits.
 */
export interface GestureStats {
  ticks: number;
  frames: number;
  previewPipelines: number;
  endPipelines: number;
  endReused: number;
  ends: number;
  cancels: number;
  coalesced: number;
}

export const gestureStats: GestureStats = {
  ticks: 0,
  frames: 0,
  previewPipelines: 0,
  endPipelines: 0,
  endReused: 0,
  ends: 0,
  cancels: 0,
  coalesced: 0,
};

export const resetGestureStats = (): void => {
  for (const k of Object.keys(gestureStats) as (keyof GestureStats)[]) gestureStats[k] = 0;
  pipelineTimes = recordingTimes ? [] : null;
};

/**
 * When the stress driver records them: one entry per pipeline a gesture ran
 * (preview frames, and end commits that did not reuse a frame), with its
 * performance.now() and, for a preview frame, the animation frame's
 * timestamp. Preview pipelines that share a frame timestamp ran in the same
 * frame; an end commit runs in an input task between two frames.
 */
export interface GesturePipelineMark {
  at: number;
  frame: number | null;
}
let recordingTimes = false;
let pipelineTimes: GesturePipelineMark[] | null = null;
export const recordGesturePipelineTimes = (on: boolean): void => {
  recordingTimes = on;
  pipelineTimes = on ? [] : null;
};
export const gesturePipelineTimes = (): readonly GesturePipelineMark[] => pipelineTimes ?? [];
export const noteGesturePipeline = (frame?: number): void => {
  if (pipelineTimes) pipelineTimes.push({ at: typeof performance !== 'undefined' ? performance.now() : Date.now(), frame: frame ?? null });
};

// ---------------------------------------------------------------- store hookup

/**
 * The store installs its gesture end here (store.ts), so UI code and tests can
 * end a gesture without importing the store's internals.
 */
export interface GestureEndOptions {
  /** Drop the preview and show the base model again (no undo step). */
  cancel?: boolean;
  /** Stop merging later commits of this key into the step this gesture made. */
  close?: boolean;
}

type EndFn = (key: string | null, opts?: GestureEndOptions) => void;
let endImpl: EndFn = () => {};

export const installGestureEnd = (fn: EndFn): void => {
  endImpl = fn;
};

/**
 * End the gesture `key` (null: whichever is active): commit its newest
 * preview as one undo step, or drop it with `cancel`. A no-op when no preview
 * of that key is active, except that `close` still stops coalescing.
 */
export const endGesture = (key: string | null, opts?: GestureEndOptions): void => endImpl(key, opts);
