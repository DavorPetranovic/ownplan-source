/**
 * A getter that computes its value on the first call and returns that same
 * value after. Wrapped in a `useMemo` on the inputs, it defers derived work a
 * render may never need (snap candidates before any snap, a schedule no
 * annotation shows) and still computes it at most once per set of inputs.
 */
export const lazyOnce = <T>(compute: () => T): (() => T) => {
  let done = false;
  let value: T;
  return () => {
    if (!done) {
      value = compute();
      done = true;
    }
    return value;
  };
};
