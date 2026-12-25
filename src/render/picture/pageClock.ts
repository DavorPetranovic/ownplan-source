/**
 * Timers and animation frames that keep time while the browser tab is in the
 * background. There a browser runs no animation frames at all and timers once
 * a second, after five minutes once a minute, so a 3D view started in a page
 * like that never gets to the end of what it draws: its bodies are put on the
 * graphics card in animation frames. The page pictures are taken in runs both
 * from a worker, which the browser does not slow down.
 */

/** The part of a worker this needs. */
export type ClockWorker = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;
/** The page whose timers are replaced. */
export type ClockPage = Pick<Window, 'setTimeout' | 'clearTimeout' | 'requestAnimationFrame' | 'cancelAnimationFrame'>;

const FRAME_MS = 16;
/** Ids from here on are this clock's; the browser's own count up from 1. */
const FIRST_ID = 1 << 30;

const pageWorker = (): ClockWorker => new Worker(new URL('./pageClockWorker.ts', import.meta.url), { type: 'module' });

/** Run the page's timers and frames from a worker from now on. Returns what puts the page's own back. */
export const runInBackground = (page: ClockPage = window, start: () => ClockWorker = pageWorker): (() => void) => {
  const own = {
    setTimeout: page.setTimeout,
    clearTimeout: page.clearTimeout,
    requestAnimationFrame: page.requestAnimationFrame,
    cancelAnimationFrame: page.cancelAnimationFrame,
  };
  const waiting = new Map<number, { run: () => void; ms: number }>();
  let next = FIRST_ID;
  const fire = (id: number): void => {
    const t = waiting.get(id);
    waiting.delete(id);
    t?.run();
  };
  let worker: ClockWorker;
  try {
    worker = start();
  } catch {
    // A browser that gives no worker: the page's own timers stay.
    return () => undefined;
  }
  worker.onmessage = (e) => fire(e.data as number);
  const stop = (): void => {
    Object.assign(page, own);
    worker.terminate();
    waiting.clear();
  };
  // No worker, no clock: the page's own timers take over, with what is still waiting.
  worker.onerror = () => {
    const left = [...waiting.values()];
    stop();
    for (const t of left) own.setTimeout.call(page, t.run, t.ms);
  };
  const add = (run: () => void, ms: number): number => {
    const id = next++;
    waiting.set(id, { run, ms });
    worker.postMessage({ id, ms });
    return id;
  };
  Object.assign(page, {
    setTimeout: (fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => add(() => fn(...args), ms),
    clearTimeout: (id?: number) => {
      if (id !== undefined && !waiting.delete(id)) own.clearTimeout.call(page, id);
    },
    requestAnimationFrame: (fn: FrameRequestCallback) => add(() => fn(performance.now()), FRAME_MS),
    cancelAnimationFrame: (id: number) => {
      if (!waiting.delete(id)) own.cancelAnimationFrame.call(page, id);
    },
  });
  return stop;
};
