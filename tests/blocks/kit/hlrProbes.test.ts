/**
 * Kit self-tests: the hidden-line-projection capability probes (design 5.8),
 * one fixture set per cap of the port, on the committed probe fixtures
 * (lab/robust/hidden-line-projection.ts). For each cap: a correct claimer
 * passes, an adapter that claims the cap and lacks it is `wrong` (reason
 * probe:<flag>), and an honest non-claimer is excused (skipped-cap for an
 * 'unsupported' refusal, judged like any other answer otherwise).
 *
 * The positive control for modes and hiddenEdges is the exact oracle with its
 * heights and hidden outputs (no lab candidate claims either cap yet).
 */
import { describe, expect, it } from 'vitest';
import { fail, ok, type CommonReason, type Result } from '@core/blocks/port';
import { PORT, type HiddenLineCaps, type HiddenLineProjection, type HlrOutput, type HlrRequest } from '@core/blocks/hidden-line-projection/port';
import { threeEdgeProjectionVendored as incumbent } from '@render/blocks/hidden-line-projection/threeEdgeProjection';
import { exactHlr, exactHlrAdapter, meshTolerance } from './oracles/exactHlr';
import { cooperativeVerdict, hiddenLineSpec as spec, turnMesh, turnSegments } from './specs/hiddenLine';
import { inProcess } from './port-spec';
import { runOne, type RunOneOptions } from './runOne';
import { readFixtures } from './load';
import { probeTag } from './probes';
import type { FixtureJson } from './fixture';
import type { OutcomeRecord } from './outcome';

const all = readFixtures('hidden-line-projection');
const probeSet = (flag: string): FixtureJson[] => all.filter((f) => f.tags.includes(probeTag(flag)));
const byName = (name: string): FixtureJson => {
  const f = all.find((x) => x.id.endsWith(`/${name}`));
  if (!f) throw new Error(`fixture ${name} missing`);
  return f;
};
const opts: RunOneOptions = { deadlineMs: 30_000, ctx: { samples: 256, pieceSampleCap: 64 } };
const go = (a: HiddenLineProjection, fx: FixtureJson): Promise<OutcomeRecord> => runOne(spec, inProcess(spec, a), fx, opts);
const failedNames = (r: OutcomeRecord) => r.failed.map((i) => i.name);

const make = (id: string, caps: Partial<HiddenLineCaps>, task: HiddenLineProjection['task']): HiddenLineProjection => ({
  port: PORT,
  id,
  licence: 'MIT',
  loading: 'bundled',
  layer: 'core',
  caps: { ...exactHlrAdapter.caps, ...caps },
  task,
});
/** The incumbent with other claims (its task unchanged). */
const claiming = (caps: Partial<HiddenLineCaps>): HiddenLineProjection => ({ ...incumbent, id: 'custom:claims@1', caps: { ...incumbent.caps, ...caps } });
/** A plan-only engine (the incumbent before the plan cut's modes): refuses plan3d and plan3d-below. */
const planOnly = (caps: Partial<HiddenLineCaps> = {}): HiddenLineProjection => ({
  ...incumbent,
  id: 'custom:plan-only@1',
  caps: { ...incumbent.caps, modes: ['plan'], ...caps },
  *task(req) {
    if (req.mode !== 'plan') return fail('unsupported', `mode ${req.mode}`);
    return yield* incumbent.task(req);
  },
});

/** A correct engine for every mode and for hidden segments: the exact oracle (plan3d-below on the turned model). */
// eslint-disable-next-line require-yield
function* exactEverything(req: HlrRequest, crease = 50, heights?: (z: number) => number): Generator<void, Result<HlrOutput, CommonReason>> {
  const below = req.mode === 'plan3d-below';
  const meshes = below ? req.meshes.map(turnMesh) : [...req.meshes];
  const stride = req.mode === 'plan' ? 4 : 6;
  const r = exactHlr(meshes, { creaseAngleDeg: crease, intersectionEdges: true, tol: meshTolerance(meshes) }, { heights: stride === 6, hidden: req.hidden === true });
  const back = (a: Float32Array) => {
    const t = below ? turnSegments(a, stride) : a;
    if (heights && stride === 6) for (let i = 2; i < t.length; i += 3) t[i] = heights(t[i]);
    return t;
  };
  return ok({ stride, visible: back(r.visible), ...(r.hidden ? { hidden: back(r.hidden) } : {}) });
}
const EVERY_MODE: HiddenLineCaps['modes'] = ['plan', 'plan3d', 'plan3d-below'];

describe('hidden-line-projection probes: coverage', () => {
  it('every cap of the port has a probe set, and every fixture probe set has committed fixtures', () => {
    const flags = new Set(spec.probes.map((p) => p.flag));
    for (const cap of Object.keys(incumbent.caps)) expect(flags.has(cap), cap).toBe(true);
    for (const p of spec.probes) if (p.kind === 'fixtures') expect(probeSet(p.flag).length, p.flag).toBeGreaterThanOrEqual(1);
    expect(probeSet('modes').map((f) => (f.input as { mode: string }).mode).sort()).toEqual(['plan3d', 'plan3d', 'plan3d', 'plan3d-below', 'plan3d-below', 'plan3d-below']);
  });
});

describe('hidden-line-projection probes: modes', () => {
  const fixtures = probeSet('modes');

  it('a correct plan3d / plan3d-below engine passes every modes fixture', async () => {
    const good = make('custom:exact-modes@1', { modes: EVERY_MODE }, (req) => exactEverything(req));
    for (const fx of fixtures) expect((await go(good, fx)).class, fx.id).toBe('pass');
  });

  it('the incumbent passes every modes fixture (plan3d and plan3d-below, the plan cut)', async () => {
    expect(incumbent.caps.modes).toEqual(EVERY_MODE);
    for (const fx of fixtures) expect((await go(incumbent, fx)).class, fx.id).toBe('pass');
  });

  it('a plan-only engine refuses honestly: skipped-cap, not counted', async () => {
    for (const fx of fixtures) {
      const r = await go(planOnly(), fx);
      expect(r.class, fx.id).toBe('skipped-cap');
      expect(r.reason).toBe('unsupported');
    }
  });

  it('claiming a mode it refuses is wrong (probe:modes)', async () => {
    const r = await go(planOnly({ modes: EVERY_MODE }), byName('plan3d-box-under-slab'));
    expect(r.class).toBe('wrong');
    expect(r.reason).toBe('probe:modes');
  });

  it('answering an undeclared mode as plan is wrong for anyone (stride), claimed or not', async () => {
    const ignoresMode = make('custom:ignores-mode@1', {}, (req) => exactHlrAdapter.task({ ...req, mode: 'plan' }));
    const r = await go(ignoresMode, byName('plan3d-tilted-box-30deg'));
    expect(r.class).toBe('wrong');
    expect(failedNames(r)).toContain('stride');
  });

  it('plan3d-below answered from above is wrong: the box under the slab is not drawn', async () => {
    const fromAbove = make('custom:below-from-above@1', { modes: EVERY_MODE }, (req) => exactEverything({ ...req, mode: req.mode === 'plan3d-below' ? 'plan3d' : req.mode }));
    const r = await go(fromAbove, byName('plan3d-below-box-under-slab'));
    expect(r.class).toBe('wrong');
    expect(r.reason).toBe('probe:modes');
    expect(failedNames(r)).toContain('complete');
  });

  it('wrong heights are wrong (heights): flattened to 0, or shifted by 1 mm', async () => {
    for (const h of [() => 0, (z: number) => z + 1]) {
      const flat = make('custom:wrong-heights@1', { modes: EVERY_MODE }, (req) => exactEverything(req, 50, h));
      const r = await go(flat, byName('plan3d-tilted-box-30deg'));
      expect(r.class).toBe('wrong');
      expect(failedNames(r)).toContain('heights');
    }
  });
});

describe('hidden-line-projection probes: hiddenEdges', () => {
  const fixtures = probeSet('hiddenEdges');

  it('a correct hidden-edge engine passes every hiddenEdges fixture, with hidden segments judged', async () => {
    const good = make('custom:exact-hidden@1', { hiddenEdges: true }, (req) => exactEverything(req));
    for (const fx of fixtures) {
      const r = await go(good, fx);
      expect(r.class, fx.id).toBe('pass');
      expect(r.reported.find((i) => i.name === 'hidden:oracle')?.measured, fx.id).toMatch(/sure-hidden length judged/);
    }
  });

  it('a non-claimer that ignores the request is judged on its visible lines; one that refuses is excused', async () => {
    for (const fx of fixtures) expect((await go(incumbent, fx)).class, fx.id).toBe('pass');
    const refuses = make('custom:refuses-hidden@1', {}, (req) => (req.hidden ? (function* () { return fail('unsupported', 'hidden'); })() : exactHlrAdapter.task(req)));
    expect((await go(refuses, byName('hidden-box-under-slab'))).class).toBe('skipped-cap');
  });

  it('claiming hiddenEdges without returning them is wrong (probe:hiddenEdges, hidden:present)', async () => {
    const r = await go(claiming({ hiddenEdges: true }), byName('hidden-box-under-slab'));
    expect(r.class).toBe('wrong');
    expect(r.reason).toBe('probe:hiddenEdges');
    expect(failedNames(r)).toContain('hidden:present');
  });

  it('wrong hidden segments are wrong: the visible ones (sound-visibility), none (complete)', async () => {
    const asVisible = make('custom:hidden-is-visible@1', { hiddenEdges: true }, function* (req) {
      const r = yield* exactEverything(req);
      return r.ok ? ok({ ...r.value, hidden: r.value.visible }) : r;
    });
    // Box scenes cannot see it (a bottom edge that may be hidden lies beneath every visible outline); the tilted slab can.
    expect(failedNames(await go(asVisible, byName('hidden-overlapping-boxes')))).not.toContain('hidden:sound-visibility');
    const tilted = await go(asVisible, byName('hidden-tilted-slab-over-box'));
    expect(tilted.class).toBe('wrong');
    expect(failedNames(tilted)).toContain('hidden:sound-visibility');
    const none = make('custom:hidden-empty@1', { hiddenEdges: true }, function* (req) {
      const r = yield* exactEverything(req);
      return r.ok ? ok({ ...r.value, hidden: new Float32Array(0) }) : r;
    });
    const r = await go(none, byName('hidden-box-under-slab'));
    expect(r.class).toBe('wrong');
    expect(failedNames(r)).toContain('hidden:complete');
  });
});

describe('hidden-line-projection probes: cooperative', () => {
  const fx = byName('cooperative-orchard-20-trees');

  it('the verdict: mean and longest step within 4 slices + 8 ms, the longest also within half the run', () => {
    const s = (meanMs: number, maxMs: number, totalMs: number) => ({ sliceMs: 1, steps: Math.round(totalMs / meanMs), totalMs, meanMs, p90Ms: meanMs, maxMs });
    expect(cooperativeVerdict(s(1.5, 9, 120)).ok).toBe(true);
    expect(cooperativeVerdict(s(55, 90, 110)).ok).toBe(false); // one yield (the vendored generator's fixed one)
    expect(cooperativeVerdict(s(1.1, 100, 110)).ok).toBe(false); // empty yields first, then all the work at once
    expect(cooperativeVerdict(s(5, 5, 5)).ok).toBe(true); // too little work to slice
  });

  it('the incumbent keeps to the slice on the probe scene', async () => {
    const r = await go(incumbent, fx);
    expect(r.class, JSON.stringify(r.failed)).toBe('pass');
    expect(r.failed).toEqual([]);
  });

  it('the incumbent with its slice ignored (iterationTime Infinity, invisible to the golden) is wrong (probe:cooperative)', async () => {
    const blocking = { ...incumbent, id: 'custom:blocking@1', *task(req: HlrRequest) { return yield* incumbent.task({ ...req, sliceMs: Infinity }); } };
    const r = await go(blocking, fx);
    expect(r.class).toBe('wrong');
    expect(r.reason).toBe('probe:cooperative');
  });

  it('a non-yielding engine is wrong when it claims cooperative and passes when it does not', async () => {
    expect((await go({ ...exactHlrAdapter, caps: { ...exactHlrAdapter.caps, cooperative: true } }, fx)).class).toBe('wrong');
    const r = await go(exactHlrAdapter, fx);
    expect(r.class).toBe('pass');
    expect(r.reported.find((i) => i.name === 'cooperative-observed')?.measured).toMatch(/^1 steps/);
  });
});

describe('hidden-line-projection probes: creaseAngleDeg', () => {
  const fixtures = probeSet('creaseAngleDeg');

  it('the incumbent and the oracle pass at their declared 50 deg', async () => {
    for (const fx of fixtures) {
      expect((await go(incumbent, fx)).class, fx.id).toBe('pass');
      expect((await go(exactHlrAdapter, fx)).class, fx.id).toBe('pass');
    }
  });

  it('a crease rule other than the claim is wrong: 30 deg (draws non-features), 70 deg (drops features)', async () => {
    for (const fx of fixtures) {
      const at30 = await go(make('custom:crease-30@1', {}, (req) => exactEverything(req, 30)), fx);
      expect(at30.class, fx.id).toBe('wrong');
      expect(at30.reason).toBe('probe:creaseAngleDeg');
      expect(failedNames(at30)).toContain('sound-features');
      const at70 = await go(make('custom:crease-70@1', {}, (req) => exactEverything(req, 70)), fx);
      expect(at70.class, fx.id).toBe('wrong');
      expect(failedNames(at70)).toContain('complete');
    }
  });

  it('the same engine declaring its real value passes (judged at the declared angle)', async () => {
    for (const fx of fixtures) expect((await go(make('custom:crease-30@1', { creaseAngleDeg: 30 }, (req) => exactEverything(req, 30)), fx)).class, fx.id).toBe('pass');
  });
});

describe('hidden-line-projection probes: domFree', () => {
  const needsDom = (claim: boolean) =>
    make('custom:needs-dom@1', { domFree: claim }, (req) => {
      // A renderer-bound engine: it reaches for the DOM (a ReferenceError in plain Node, as in every lab host).
      const doc = (globalThis as { document?: { createElement(t: string): unknown } }).document;
      if (!doc) return (function* () { return fail('engine-error', 'document is not defined'); })();
      return exactHlrAdapter.task(req);
    });

  it('claiming domFree while needing the DOM is wrong (probe:domFree); disclaiming it skips the set', async () => {
    for (const fx of probeSet('domFree')) {
      expect(typeof (globalThis as { document?: unknown }).document, 'this kit test runs in plain Node').toBe('undefined');
      const r = await go(needsDom(true), fx);
      expect(r.class, fx.id).toBe('wrong');
      expect(r.reason).toBe('probe:domFree');
      expect((await go(needsDom(false), fx)).class, fx.id).toBe('skipped-cap');
      expect((await go(incumbent, fx)).class, fx.id).toBe('pass');
    }
  });
});
