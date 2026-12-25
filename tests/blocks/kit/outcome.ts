/**
 * Outcome classes (design section 5.7, D11). A silent wrong answer scores
 * below an honest refusal.
 */
import type { InvariantResult } from './port-spec';

export type OutcomeClass = 'pass' | 'graceful' | 'refused' | 'timeout' | 'crash' | 'wrong' | 'skipped-cap';
export type ScoredClass = Exclude<OutcomeClass, 'skipped-cap'>;

export const OUTCOME_WEIGHT: Readonly<Record<ScoredClass, number>> = { pass: 1, graceful: 0.8, refused: 0.3, timeout: 0.1, crash: 0, wrong: -1 };

/** Worst first: `worst(a, b)` keeps the lower-weighted class (skipped-cap never wins over a scored class). */
export const worst = (a: OutcomeClass, b: OutcomeClass): OutcomeClass => {
  if (a === 'skipped-cap') return b;
  if (b === 'skipped-cap') return a;
  return OUTCOME_WEIGHT[a] <= OUTCOME_WEIGHT[b] ? a : b;
};

export interface OutcomeRecord {
  block: string;
  port: string;
  adapter: string;
  fixture: string;
  tier: string;
  category: string | null;
  tags: string[];
  expect: 'ok' | 'may-fail';
  class: OutcomeClass;
  /** Port reason for ok:false, `threw`, `timeout`, `requires:<cap>`, or `probe:<flag>`. */
  reason?: string;
  detail?: string;
  /** Failed must / contract invariants. */
  failed: InvariantResult[];
  /** Report-level measures (never fail). */
  reported: InvariantResult[];
  ms: number;
  hash?: string;
  /** The fixture's knownDefect ref for this adapter, if any. */
  knownDefect?: string;
}

/**
 * Class of one call:
 * - threw past the adapter boundary -> crash; deadline -> timeout;
 * - no result at all (a runner or host that lost it) -> crash, never a silent pass;
 * - ok:true with a failed must/contract invariant -> wrong;
 * - ok:false (the port result, or the first failed part) -> graceful on may-fail, refused on expect ok;
 * - otherwise pass.
 */
export const classify = (
  expect: 'ok' | 'may-fail',
  call: { threw?: string; timedOut?: boolean; ok?: boolean },
  failedInvariants: number,
  partFailed: boolean,
): OutcomeClass => {
  if (call.timedOut) return 'timeout';
  if (call.threw !== undefined) return 'crash';
  if (call.ok !== true && call.ok !== false) return 'crash';
  if (call.ok === false) return expect === 'may-fail' ? 'graceful' : 'refused';
  if (failedInvariants > 0) return 'wrong';
  if (partFailed) return expect === 'may-fail' ? 'graceful' : 'refused';
  return 'pass';
};

export const explain = (r: OutcomeRecord): string => {
  const head = `${r.adapter} on ${r.fixture}: ${r.class}${r.reason ? ` (${r.reason}${r.detail ? `: ${r.detail.slice(0, 300)}` : ''})` : ''}`;
  if (!r.failed.length) return head;
  const inv = r.failed
    .slice(0, 12)
    .map((i) => `  - ${i.name}: measured ${String(i.measured)}${i.limit !== undefined ? ` > limit ${String(i.limit)}` : ''}${i.detail ? ` [${i.detail.slice(0, 200)}]` : ''}`);
  return [head, ...inv, ...(r.failed.length > 12 ? [`  ... ${r.failed.length - 12} more`] : [])].join('\n');
};
