/**
 * A layer's lease on the shared body store (bodyStore.ts), released when the
 * layer unmounts. A layer that builds bodies in a memo calls `begin`, `get`
 * per body and `end` inside it, and `useReleaseRetired(lease, items)` after.
 *
 * Before stage 7 Revolves3D, Sweeps3D, Lofts3D, RevolvedRegions3D and
 * BooleanSolids3D built a new body for every solid on every commit and never
 * disposed the old ones, which is where the 3D share of the per-edit GPU
 * buffer leak came from (build log, stages 0 and 3). Through the store a solid
 * whose mesh is unchanged keeps its body, and dropped bodies are disposed.
 */
import { useEffect, useLayoutEffect, useState } from 'react';
import { BodyLease, sharedBodyStore } from './bodyStore';

export const useBodyLease = (): BodyLease => {
  const [lease] = useState(() => new BodyLease(sharedBodyStore));
  useEffect(() => {
    lease.attach();
    return () => lease.dispose();
  }, [lease]);
  return lease;
};

/** Disposes the bodies the store retired once the render that dropped them has committed. */
export const useReleaseRetired = (lease: BodyLease, deps: unknown): void => {
  useLayoutEffect(() => lease.releaseRetired(), [lease, deps]);
};
