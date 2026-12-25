/** Time limits that count only the time a page is at work. */

/** The longest one wait between two looks counts for, ms: longer, and the computer slept, the browser stopped the tab or the page stood still. */
const PAUSE_MS = 5000;

/** How long a page has been at work since `from`, ms: pauses count for next to nothing. */
export const workTime = (from: number) => {
  let last = from;
  let spent = 0;
  return (now: number): number => {
    spent += Math.min(now - last, PAUSE_MS);
    last = now;
    return spent;
  };
};

const LOOK_MS = 1000;

/** Calls `late` once, when the page has been at work for `ms` since this call or the last `again`. */
export const workLimit = (ms: number, late: () => void): { again: () => void; stop: () => void } => {
  let worked = workTime(performance.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = (): void => {
    if (worked(performance.now()) >= ms) late();
    else timer = setTimeout(look, LOOK_MS);
  };
  timer = setTimeout(look, LOOK_MS);
  return {
    again: () => (worked = workTime(performance.now())),
    stop: () => clearTimeout(timer),
  };
};
