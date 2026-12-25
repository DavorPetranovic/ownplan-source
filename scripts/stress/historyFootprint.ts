/**
 * Deterministic history footprint per undo step (scripts/stress/node-baseline.ts).
 *
 * The node GC heap delta per step spreads up to about 400 KB per step between runs on large
 * (stage 0 review: object width gave 475 to 891 KB per step over six runs), so later stages
 * compare these two counts instead and report the heap delta only as a min-max range:
 * - unshared record JSON bytes: JSON length of every record whose identity differs from the
 *   step before (a re-created table object counts only its re-identified entries);
 * - re-created table entries: the entry count of every table object whose identity changed.
 * A non-object field whose identity changed counts its whole JSON length.
 */
export interface StepFootprint {
  unsharedRecordJsonBytes: number;
  recreatedTableEntries: number;
}

type Table = Record<string, unknown>;

/** Footprint of `next` against `prev`: what `next` holds that `prev` does not share. */
export function stepFootprint(prev: object, next: object): StepFootprint {
  const A = prev as Record<string, unknown>;
  const B = next as Record<string, unknown>;
  let bytes = 0;
  let ents = 0;
  for (const k of Object.keys(B)) {
    if (A[k] === B[k]) continue;
    const nb = B[k];
    if (nb && typeof nb === 'object' && !Array.isArray(nb)) {
      const na = A[k] as Table | undefined;
      ents += Object.keys(nb).length;
      for (const id of Object.keys(nb)) {
        const rec = (nb as Table)[id];
        if (na?.[id] !== rec) bytes += JSON.stringify(rec)?.length ?? 0;
      }
    } else bytes += JSON.stringify(nb)?.length ?? 0;
  }
  return { unsharedRecordJsonBytes: bytes, recreatedTableEntries: ents };
}

/** One footprint per step along a history chain (oldest first, current model last). */
export function chainFootprints(chain: readonly object[]): StepFootprint[] {
  const out: StepFootprint[] = [];
  for (let i = 1; i < chain.length; i++) out.push(stepFootprint(chain[i - 1], chain[i]));
  return out;
}
