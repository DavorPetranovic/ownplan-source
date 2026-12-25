/**
 * Work done a piece at a time, so that the page answers in between. No React.
 */

/** A slice ends after the piece with which it passes this, ms. */
const SLICE_MS = 40;

/** Runs `steps` to its end over as many tasks as it takes, then calls `done`. Returns what stops it. */
export const inSlices = (steps: Iterator<unknown>, done: () => void = () => {}): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slice = (): void => {
    const until = performance.now() + SLICE_MS;
    do {
      if (steps.next().done) {
        done();
        return;
      }
    } while (performance.now() < until);
    timer = setTimeout(slice);
  };
  timer = setTimeout(slice);
  return () => clearTimeout(timer);
};
