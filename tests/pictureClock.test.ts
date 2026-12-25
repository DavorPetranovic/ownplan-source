/**
 * The timers and frames of the page pictures are taken in: kept by a worker,
 * so they run while the browser tab is in the background, where the page's own
 * frames do not run at all.
 */
import { describe, expect, it, vi } from 'vitest';
import { runInBackground, type ClockPage, type ClockWorker } from '@render/picture/pageClock';

/** A page in the background: it takes timers and frames and runs none. */
const hiddenPage = () => {
  const asked: { fn: () => void; ms: number }[] = [];
  const cleared: number[] = [];
  const own = {
    setTimeout: (fn: () => void, ms: number) => asked.push({ fn, ms }),
    clearTimeout: (id: number) => void cleared.push(id),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: (id: number) => void cleared.push(id),
  };
  return { page: { ...own } as unknown as ClockPage, own, asked, cleared };
};

/** A worker whose time is moved on by hand. */
const handWorker = () => {
  const jobs: { id: number; at: number }[] = [];
  let now = 0;
  const worker = { onmessage: null, onerror: null, postMessage: ({ id, ms }: { id: number; ms: number }) => void jobs.push({ id, at: now + ms }), terminate: vi.fn() };
  const pass = (ms: number): void => {
    now += ms;
    for (const j of jobs.splice(0).sort((a, b) => a.at - b.at)) {
      if (j.at <= now) (worker.onmessage as ((e: { data: number }) => void) | null)?.({ data: j.id });
      else jobs.push(j);
    }
  };
  return { worker: worker as unknown as ClockWorker & { terminate: ReturnType<typeof vi.fn> }, pass };
};

describe('the clock of the picture page', () => {
  it('runs timers and frames of a page in the background', () => {
    const { page } = hiddenPage();
    const { worker, pass } = handWorker();
    runInBackground(page, () => worker);
    const frame = vi.fn();
    const timer = vi.fn();
    page.requestAnimationFrame(frame);
    page.setTimeout(timer as TimerHandler, 500, 'a', 2);
    pass(16);
    expect(frame).toHaveBeenCalledTimes(1);
    expect(frame.mock.calls[0][0]).toBeGreaterThan(0);
    expect(timer).not.toHaveBeenCalled();
    pass(500);
    expect(timer).toHaveBeenCalledWith('a', 2);
    pass(5000);
    expect(timer).toHaveBeenCalledTimes(1);
  });

  it('takes back one that is no longer wanted, the page\'s own too', () => {
    const { page, cleared } = hiddenPage();
    const { worker, pass } = handWorker();
    const before = page.setTimeout(() => undefined, 10);
    runInBackground(page, () => worker);
    const fn = vi.fn();
    page.clearTimeout(page.setTimeout(fn, 10));
    page.cancelAnimationFrame(page.requestAnimationFrame(fn));
    page.clearTimeout(before);
    page.clearTimeout(undefined);
    pass(100);
    expect(fn).not.toHaveBeenCalled();
    expect(cleared).toEqual([before]);
  });

  it('puts the page\'s own back when it ends', () => {
    const { page, own } = hiddenPage();
    const { worker } = handWorker();
    runInBackground(page, () => worker)();
    expect(page.setTimeout).toBe(own.setTimeout);
    expect(page.requestAnimationFrame).toBe(own.requestAnimationFrame);
    expect(worker.terminate).toHaveBeenCalled();
  });

  it('leaves what is waiting to the page when the worker does not start', () => {
    const { page, own, asked } = hiddenPage();
    const { worker } = handWorker();
    runInBackground(page, () => worker);
    const fn = vi.fn();
    page.setTimeout(fn, 700);
    (worker.onerror as () => void)();
    expect(page.setTimeout).toBe(own.setTimeout);
    expect(asked).toHaveLength(1);
    expect(asked[0].ms).toBe(700);
    asked[0].fn();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
