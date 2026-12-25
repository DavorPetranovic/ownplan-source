/** Counts the time for `pageClock.ts`: browsers slow the timers of a page in the background, not those of a worker. */
const scope = self as unknown as { onmessage: ((e: MessageEvent<{ id: number; ms: number }>) => void) | null; postMessage: (id: number) => void };
scope.onmessage = ({ data: { id, ms } }) => void setTimeout(() => scope.postMessage(id), ms);
