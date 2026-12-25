/**
 * Capability probes (design section 5.8). Every claimable flag has a probe
 * set, tagged `probe:<flag>` on its fixtures. A candidate that claims a flag
 * must pass its probe (a failure is `wrong`, gate G5); a candidate that
 * disclaims it is excused, and fixtures that require the flag are
 * `skipped-cap` for it.
 */
import type { FixtureJson } from './fixture';
import type { ProbeSet } from './port-spec';

export const probeTag = (flag: string): string => `probe:${flag}`;
const tagged = (flag: string) => (fx: FixtureJson) => fx.tags.includes(probeTag(flag));

/**
 * A boolean cap (`holesTouchingOuter`, `acceptsOverlappingPieces`, ...): its tagged fixtures must pass when it is
 * true. `refusable`: the fixtures ask for the flag (no `requires`), and a non-claimer's 'unsupported' is an honest
 * refusal (port-spec.ts ProbeSet).
 */
export const boolCapProbe = (flag: string, opts: { refusable?: boolean } = {}): ProbeSet => ({
  flag,
  kind: 'fixtures',
  covers: tagged(flag),
  claimed: (caps) => (caps as Record<string, unknown>)[flag] === true,
  ...(opts.refusable ? { refusable: true } : {}),
});

/**
 * A list-valued cap (`modes`): a tagged fixture names one value (`valueOf`); it must pass when the adapter lists
 * that value, and a non-lister's 'unsupported' is an honest refusal.
 */
export const listCapProbe = (flag: string, valueOf: (fx: FixtureJson) => unknown): ProbeSet => ({
  flag,
  kind: 'fixtures',
  covers: tagged(flag),
  claimed: (caps, _m, fx) => {
    const list = (caps as Record<string, unknown>)[flag];
    return Array.isArray(list) && list.includes(valueOf(fx));
  },
  refusable: true,
});

/** A numeric model cap every adapter declares (`creaseAngleDeg`): its tagged fixtures must pass, judged at the declared value. */
export const valueCapProbe = (flag: string): ProbeSet => ({
  flag,
  kind: 'fixtures',
  covers: tagged(flag),
  claimed: (caps) => Number.isFinite((caps as Record<string, unknown>)[flag]),
});

/** `deterministic`: every expect-ok fixture twice (two fresh hosts in the lab); output hashes must match bitwise. */
export const deterministicProbe: ProbeSet = {
  flag: 'deterministic',
  kind: 'repeat',
  covers: (fx) => fx.expect === 'ok',
  claimed: (caps) => (caps as { deterministic?: unknown }).deterministic === true,
};

/**
 * The translation sweep (`maxAbsCoordMm`, `quantumMm`): a sweep fixture whose largest coordinate is within the
 * adapter's declared range must pass; beyond it the adapter may answer `out-of-range` (scored as usual).
 */
export const rangeProbes: readonly ProbeSet[] = ['maxAbsCoordMm', 'quantumMm'].map((flag) => ({
  flag,
  kind: 'fixtures' as const,
  covers: tagged(flag),
  claimed: (caps, m) => ((caps as { maxAbsCoordMm?: number }).maxAbsCoordMm ?? Infinity) >= m.maxAbs,
}));

/** A cap with a value whose contract `spec.check` enforces on every ok result (e.g. `orientation: 'normalized'`). */
export const contractProbe = (flag: string, value: unknown): ProbeSet => ({
  flag: `${flag}=${String(value)}`,
  kind: 'contract',
  covers: (fx) => fx.expect === 'ok',
  claimed: (caps) => (caps as Record<string, unknown>)[flag] === value,
});
