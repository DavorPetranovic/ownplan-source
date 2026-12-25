/**
 * One fixture through one runner (design section 5.9): caps gate, decode, call
 * (+ repeat when the adapter claims `deterministic`), check, metamorphic
 * relation, classify (design 5.7), probes (5.8). No Vitest import, so lab
 * scripts (bench, score, shrink) can call it outside a test run.
 */
import type { AnyAdapter } from '@core/blocks/port';
import type { CallRecord, CheckContext, InvariantResult, PortSpec, Runner } from './port-spec';
import { capHolds, categoryOf, type FixtureJson } from './fixture';
import { classify, type OutcomeRecord } from './outcome';
import { toleranceFor } from './tolerance';
import { hashValue } from './hash';

export interface RunOneOptions {
  deadlineMs: number;
  ctx: Omit<CheckContext, 'fixture'>;
  /** Looks up a metamorphic copy's base fixture. */
  baseOf?: (id: string) => FixtureJson | undefined;
}

const base = (spec: { block: string; port: string }, runnerId: string, fx: FixtureJson): Omit<OutcomeRecord, 'class' | 'ms'> => ({
  block: spec.block,
  port: spec.port,
  adapter: runnerId,
  fixture: fx.id,
  tier: fx.tier,
  category: categoryOf(fx),
  tags: fx.tags,
  expect: fx.expect,
  failed: [],
  reported: [],
  ...(fx.knownDefect[runnerId] ? { knownDefect: fx.knownDefect[runnerId] } : {}),
});

/** One fixture through one runner: caps gate, decode, call (+ repeat when deterministic), check, classify. */
export const runOne = async <A extends AnyAdapter, In, Out>(
  spec: PortSpec<A, In, Out>,
  runner: Runner<In, Out>,
  fx: FixtureJson,
  opts: RunOneOptions,
): Promise<OutcomeRecord> => {
  const head = base(spec, runner.id, fx);
  const missing = fx.requires.filter((r) => !capHolds(runner.caps, r));
  if (missing.length) return { ...head, class: 'skipped-cap', reason: `requires:${missing.join(',')}`, ms: 0 };

  const input = spec.decode(fx);
  const m = spec.measure(input);
  const tol = toleranceFor(fx, runner.caps as { quantumMm?: number }, m, spec.float32);
  const before = hashValue(input);
  const call: CallRecord<Out> = await runner.call(input, opts.deadlineMs);
  const inv: InvariantResult[] = [];
  let partial: { reason: string; detail?: string } | null = null;
  let hash: string | undefined;

  if (call.result?.ok) {
    const out = call.result.value;
    hash = spec.hash(out);
    inv.push(...spec.check(input, out, tol, runner.caps, { ...opts.ctx, fixture: fx }));
    if (hashValue(input) !== before) inv.push({ name: 'no-input-mutation', level: 'must', ok: false, detail: 'the call changed its input' });
    partial = spec.failureOf?.(out) ?? null;

    for (const p of spec.probes) {
      if (p.kind !== 'repeat' || !p.covers(fx) || !p.claimed(runner.caps, m, fx)) continue;
      const again = await runner.call(spec.decode(fx), opts.deadlineMs, { replica: 1 });
      const h2 = again.result?.ok ? spec.hash(again.result.value) : `not ok: ${again.threw ?? again.result?.ok ?? 'timeout'}`;
      inv.push({ name: `probe:${p.flag}`, level: 'must', ok: h2 === hash, measured: h2, limit: hash });
    }

    const mm = fx.metamorphic;
    const baseFx = mm ? opts.baseOf?.(mm.base) : undefined;
    if (mm && spec.metamorphic && baseFx) {
      const baseIn = spec.decode(baseFx);
      const baseCall = await runner.call(baseIn, opts.deadlineMs);
      if (baseCall.result?.ok) {
        const tolBase = toleranceFor(baseFx, runner.caps as { quantumMm?: number }, spec.measure(baseIn), spec.float32);
        inv.push(...spec.metamorphic.relate(baseCall.result.value, out, mm.transform, tolBase, tol));
      } else inv.push({ name: 'metamorphic:base', level: 'report', ok: true, measured: 'base call failed' });
    } else if (mm && !baseFx) inv.push({ name: 'metamorphic:base', level: 'report', ok: true, measured: `base ${mm.base} not loaded` });
  }

  const failed = inv.filter((i) => !i.ok && i.level !== 'report');
  const reported = inv.filter((i) => i.level === 'report');
  let cls = classify(fx.expect, { threw: call.threw, timedOut: call.timedOut, ok: call.result?.ok }, failed.length, partial !== null);
  let reason: string | undefined = call.timedOut
    ? 'timeout'
    : call.threw !== undefined
      ? 'threw'
      : typeof call.result?.ok !== 'boolean'
        ? 'no-result'
        : !call.result.ok
          ? call.result.reason
          : partial?.reason;
  let detail: string | undefined = call.threw ?? (call.result && !call.result.ok ? call.result.detail : partial?.detail);
  // Asked for a flag it does not claim and said so ('unsupported'): an honest refusal, excused as a disclaimer is
  // (design 5.8), whatever else the fixture probes, since the adapter could not be judged on it.
  const refusedHonestly =
    call.result && !call.result.ok && call.result.reason === 'unsupported'
      ? spec.probes.find((p) => p.kind === 'fixtures' && p.refusable && p.covers(fx) && !p.claimed(runner.caps, m, fx))
      : undefined;
  if (refusedHonestly) {
    cls = 'skipped-cap';
    detail = `does not claim ${refusedHonestly.flag}: an honest refusal, not counted${detail ? ` (${detail})` : ''}`;
  } else
    for (const p of spec.probes) {
      if (p.kind !== 'fixtures' || !p.covers(fx) || !p.claimed(runner.caps, m, fx) || cls === 'pass') continue;
      detail = `claimed ${p.flag} but the probe fixture was ${cls}${reason ? ` (${reason})` : ''}`;
      cls = 'wrong';
      reason = `probe:${p.flag}`;
    }
  return { ...head, class: cls, ...(reason ? { reason } : {}), ...(detail ? { detail } : {}), failed, reported, ms: call.ms, ...(hash ? { hash } : {}) };
};

