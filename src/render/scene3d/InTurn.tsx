/**
 * Mounts its children one after another, a task each, so that a large model
 * does not hold the page for all of its parts at once. `now`: together.
 */
import { Children, useEffect, useState, type ReactNode } from 'react';

export const InTurn = ({ now = false, children }: { now?: boolean; children: ReactNode }) => {
  const parts = Children.toArray(children);
  const [count, setCount] = useState(now ? parts.length : 1);
  const more = count < parts.length;
  useEffect(() => {
    if (!more) return;
    const timer = setTimeout(() => setCount((n) => n + 1));
    return () => clearTimeout(timer);
  }, [more, count]);
  return <>{parts.slice(0, count)}</>;
};
