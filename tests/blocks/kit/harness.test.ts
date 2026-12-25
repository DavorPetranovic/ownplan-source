/**
 * Kit self-tests: the harness (design 5.7 outcome classes, 5.8 probes, 5.9
 * runOne / loading) against fake adapters with known faults, plus a lint of
 * the committed polygon-boolean-2d corpus.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail, ok } from '@core/blocks/port';
import { PORT, type BoolOp, type PolygonBoolean2D, type PolygonBoolean2DCaps } from '@core/blocks/polygon-boolean-2d/port';
import type { MultiPoly, Ring } from '@core/geometry/polyTypes';
import { polygonClipping } from '@core/blocks/polygon-boolean-2d/polygonClipping';
import { runOne, type RunOneOptions } from './runConformance';
import { inProcess, inProcessSource } from './port-spec';
import { polygonBoolean2DSpec as spec } from './specs';
import { fixtureText, type FixtureJson } from './fixture';
import { loadFixtures, readFixtures } from './load';
import { recordAdapter, callFrame, callSite, type RecordedCall } from './record';
import { OUTCOME_WEIGHT, worst } from './outcome';
import { ringProblems } from './invariants/poly2d';

const rect = (x: number, y: number, w: number, h: number): Ring => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const one = (r: Ring): MultiPoly => [{ outer: r, holes: [] }];

const fixture = (over: Partial<FixtureJson> = {}): FixtureJson => ({
  fixture: 1,
  port: PORT,
  id: 'robust/coincident/self-test',
  tier: 's',
  tags: [],
  source: { kind: 'hand' },
  expect: 'ok',
  requires: [],
  truths: {},
  tolerance: {},
  knownDefect: {},
  input: { subject: one(rect(0, 0, 10, 10)), clip: one(rect(5, 0, 10, 10)) },
  ...over,
});

const CAPS: PolygonBoolean2DCaps = {
  supportsHoles: true,
  deterministic: true,
  acceptsOverlappingPieces: true,
  holesTouchingOuter: true,
  orientation: 'library',
  quantumMm: 0,
  maxAbsCoordMm: Infinity,
};
const fake = (apply: PolygonBoolean2D['apply'], caps: Partial<PolygonBoolean2DCaps> = {}, id = 'custom:fake@1'): PolygonBoolean2D => ({
  port: PORT,
  id,
  licence: 'MIT',
  loading: 'bundled',
  layer: 'core',
  caps: { ...CAPS, ...caps },
  apply,
});
const real = polygonClipping.apply;
const opts: RunOneOptions = { deadlineMs: 5_000, ctx: { samples: 256, pieceSampleCap: 64 } };
const go = (a: PolygonBoolean2D, fx = fixture(), o = opts) => runOne(spec, inProcess(spec, a), fx, o);

describe('kit harness: outcome classes', () => {
  it('the incumbent passes a plain overlap', async () => {
    const r = await go(polygonClipping);
    expect(r.class).toBe('pass');
    expect(r.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(r.failed).toEqual([]);
  });

  it('a throw past the boundary is crash; ok:false is refused (expect ok) or graceful (may-fail)', async () => {
    const thrower = fake(() => {
      throw new Error('boom');
    });
    expect((await go(thrower)).class).toBe('crash');
    const refuser = fake(() => fail('engine-error', 'nope'));
    const r = await go(refuser);
    expect(r.class).toBe('refused');
    expect(r.reason).toBe('engine-error');
    expect((await go(refuser, fixture({ expect: 'may-fail' }))).class).toBe('graceful');
  });

  it('ok:true with a wrong answer is wrong, and wrong beats a refused part (worst of four)', async () => {
    const swapped = fake((op, s, c) => real(op === 'union' ? 'intersection' : op === 'intersection' ? 'union' : op, s, c));
    expect((await go(swapped)).class).toBe('wrong');
    const xorRefused = fake((op, s, c) => (op === 'xor' ? fail('unsupported') : real(op, s, c)));
    expect((await go(xorRefused)).class).toBe('refused');
    const both = fake((op, s, c) => (op === 'xor' ? fail('unsupported') : op === 'union' ? ok(one(rect(0, 0, 1, 1))) : real(op, s, c)));
    expect((await go(both)).class).toBe('wrong');
  });

  it('a runner that returns no result (a lost host message) is crash, never a silent pass', async () => {
    const lost = { id: 'custom:lost@1', caps: CAPS, call: async () => ({ ms: 1 }), close: async () => {} };
    const r = await runOne(spec, lost, fixture(), opts);
    expect(r.class).toBe('crash');
    expect(r.reason).toBe('no-result');
    const malformed = { ...lost, call: async () => ({ result: {} as never, ms: 1 }) };
    expect((await runOne(spec, malformed, fixture(), opts)).class).toBe('crash');
  });

  it('weights and worst() follow design 5.7', () => {
    expect(OUTCOME_WEIGHT).toEqual({ pass: 1, graceful: 0.8, refused: 0.3, timeout: 0.1, crash: 0, wrong: -1 });
    expect(worst('refused', 'wrong')).toBe('wrong');
    expect(worst('skipped-cap', 'pass')).toBe('pass');
    expect(worst('timeout', 'crash')).toBe('crash');
  });

  it('a call that mutates its input is wrong', async () => {
    const mutator = fake((op, s, c) => {
      const r = real(op, s, c);
      if (s[0]) s[0].outer[0][0] += 1;
      return r;
    });
    const r = await go(mutator);
    expect(r.class).toBe('wrong');
    expect(r.failed.map((i) => i.name)).toContain('no-input-mutation');
  });
});

describe('kit harness: capability probes', () => {
  it('requires a cap the adapter does not declare: skipped-cap', async () => {
    const r = await go(fake(real, { holesTouchingOuter: false }), fixture({ requires: ['holesTouchingOuter'] }));
    expect(r.class).toBe('skipped-cap');
    expect(r.reason).toBe('requires:holesTouchingOuter');
  });

  it('a claimed flag whose probe fixture is refused is wrong (gate G5)', async () => {
    const r = await go(fake(() => fail('unsupported')), fixture({ tags: ['probe:acceptsOverlappingPieces'] }));
    expect(r.class).toBe('wrong');
    expect(r.reason).toBe('probe:acceptsOverlappingPieces');
  });

  it('deterministic: a claimed flag with varying output fails the repeat probe; disclaiming it excuses the adapter', async () => {
    let n = 0;
    const flaky = (claim: boolean) =>
      fake((op, s, c) => {
        const r = real(op, s, c);
        n++;
        return r.ok && op === 'xor' && n > 4 ? ok([...r.value].reverse()) : r;
      }, { deterministic: claim });
    const r = await go(flaky(true));
    expect(r.class).toBe('wrong');
    expect(r.failed.map((i) => i.name)).toContain('probe:deterministic');
    n = 0;
    expect((await go(flaky(false))).class).toBe('pass');
  });

  it('the translation-sweep probe binds only within the declared coordinate range', async () => {
    const sweep = fixture({ tags: ['probe:maxAbsCoordMm'], input: { subject: one(rect(1e9, 1e9, 10, 10)), clip: one(rect(1e9 + 5, 1e9, 10, 10)) } });
    const outOfRange = fake(() => fail('out-of-range'), { maxAbsCoordMm: 1e8 });
    expect((await go(outOfRange, sweep)).class).toBe('refused');
    const lying = fake(() => fail('out-of-range'), { maxAbsCoordMm: Infinity });
    expect((await go(lying, sweep)).class).toBe('wrong');
  });

  it('a metamorphic copy is related to its base through the same runner', async () => {
    const base = fixture({ id: 'robust/coincident/base' });
    const copy = fixture({
      id: 'robust/coincident/base~rot90',
      metamorphic: { base: base.id, transform: { kind: 'rotate90', k: 1 } },
      input: spec.metamorphic?.input(spec.decode(base), { kind: 'rotate90', k: 1 }),
    });
    const withBase: RunOneOptions = { ...opts, baseOf: (id) => (id === base.id ? base : undefined) };
    const r = await go(polygonClipping, copy, withBase);
    expect(r.class).toBe('pass');
    // An adapter that is right on the base and wrong on the rotated copy fails the relation.
    let calls = 0;
    const turnsWrong = fake((op, s, c) => {
      calls++;
      const res = real(op, s, c);
      return calls <= 4 || op !== 'union' || !res.ok ? res : ok(res.value.map((p) => ({ outer: p.outer.map(([x, y]) => [x + 3, y] as [number, number]), holes: p.holes })));
    }, { deterministic: false });
    const bad = await go(turnsWrong, copy, withBase);
    expect(bad.class).toBe('wrong');
    expect((await go(polygonClipping, fixture({ metamorphic: { base: 'nowhere', transform: { kind: 'mirror-x' } } }), withBase)).reported.map((i) => i.name)).toContain(
      'metamorphic:base',
    );
  });
});

describe('kit harness: loading, sources and recording', () => {
  it('loads by tier, applies the held-out split and checks ids against paths', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadd-kit-'));
    try {
      const write = (fx: FixtureJson) => {
        const f = path.join(dir, ...`${fx.id}.json`.split('/'));
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, fixtureText(fx));
      };
      write(fixture({ id: 'robust/degenerate/a' }));
      write(fixture({ id: 'robust/degenerate/b', tier: 'l' }));
      write(fixture({ id: 'real/example/site/12345678', source: { kind: 'model', model: 'repro:example-1' } }));
      const s = { block: 'x', port: PORT };
      expect(loadFixtures(s, ['s'], { dir }).map((f) => f.id)).toEqual(['robust/degenerate/a']);
      expect(loadFixtures(s, ['s'], { dir, heldout: true }).map((f) => f.id)).toEqual(['real/example/site/12345678', 'robust/degenerate/a']);
      expect(loadFixtures(s, ['s', 'l'], { dir }).length).toBe(2);
      fs.writeFileSync(path.join(dir, 'robust', 'degenerate', 'renamed.json'), fixtureText(fixture({ id: 'robust/degenerate/a' })));
      expect(() => readFixtures('x', dir)).toThrow(/does not match its path/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('inProcessSource names its runners before they exist', async () => {
    const src = inProcessSource(spec, [polygonClipping]);
    expect(src.ids).toEqual(['polygon-clipping@0.15.7']);
    const [r] = await src.create();
    expect(r.id).toBe('polygon-clipping@0.15.7');
    await r.close();
  });

  it('the recording decorator keeps port, id and caps, delegates, and names the call site', () => {
    const calls: RecordedCall[] = [];
    const rec = recordAdapter(polygonClipping, (c) => calls.push(c));
    expect([rec.port, rec.id, rec.caps]).toEqual([polygonClipping.port, polygonClipping.id, polygonClipping.caps]);
    const s = one(rect(0, 0, 10, 10));
    const r = rec.apply('intersection', s, one(rect(5, 5, 10, 10)));
    expect(r).toEqual(polygonClipping.apply('intersection', s, one(rect(5, 5, 10, 10))));
    s[0].outer[0][0] = 99; // a later mutation by the caller does not rewrite the record
    expect(calls.length).toBe(1);
    expect(calls[0].method).toBe('apply');
    expect((calls[0].args[1] as MultiPoly)[0].outer[0][0]).toBe(0);
    expect(typeof calls[0].site).toBe('string'); // kit frames are skipped, so the site is the runner's frame here
    expect(callSite('Error\n    at f (C:\\r\\src\\core\\blocks\\x.ts:1:1)\n    at g (C:\\r\\src\\core\\wall\\mesh.ts:57:9)')).toBe('src/core/wall/mesh.ts:57');
    expect(callSite('Error\n    at g (C:\\w\\ownplan-lab\\src\\core\\wall\\mesh.ts:57:9)')).toBe('src/core/wall/mesh.ts:57');
    expect(callFrame('Error\n    at Module.unionRegion (C:\\r\\src\\core\\geometry\\regionBoolean.ts:17:35)')).toEqual({
      site: 'src/core/geometry/regionBoolean.ts:17',
      fn: 'src/core/geometry/regionBoolean.ts#unionRegion',
    });
    expect(callFrame('Error\n    at C:\\r\\src\\core\\wall\\mesh.ts:57:9')).toEqual({ site: 'src/core/wall/mesh.ts:57' });
  });
});

describe('kit lint: the committed polygon-boolean-2d corpus', () => {
  const all = readFixtures('polygon-boolean-2d');
  const caps = new Set(Object.keys(CAPS));

  it('exists, fits the strict budget and has every robust category', () => {
    expect(all.length).toBeGreaterThan(50);
    expect(all.filter((f) => f.tier === 's' || f.tier === 'm').length).toBeLessThanOrEqual(300);
    const cats = new Set(all.map((f) => f.id.split('/')[1]));
    for (const c of ['degenerate', 'collinear', 'coincident', 'near-zero', 'survey', 'crossing']) expect(cats.has(c), c).toBe(true);
  });

  it('expect-ok inputs meet the port preconditions; requires name real caps; metamorphic bases exist', () => {
    const ids = new Set(all.map((f) => f.id));
    const bad: string[] = [];
    for (const f of all) {
      for (const r of f.requires) if (!caps.has(r.split('=')[0])) bad.push(`${f.id}: unknown cap ${r}`);
      if (f.metamorphic && !ids.has(f.metamorphic.base)) bad.push(`${f.id}: base ${f.metamorphic.base} missing`);
      if (f.expect !== 'ok') continue;
      const { subject, clip } = spec.decode(f);
      const short = [...subject, ...clip].some((p) => [p.outer, ...p.holes].some((r) => r.length < 3));
      if (short) bad.push(`${f.id}: a ring with < 3 points in an expect-ok fixture`);
      const closed = ringProblems([...subject, ...clip]).filter((p) => p.includes('closed') || p.includes('non-finite'));
      if (closed.length) bad.push(`${f.id}: ${closed.join('; ')}`);
      if (f.tags.includes('invalid-input')) bad.push(`${f.id}: invalid-input must be may-fail`);
    }
    expect(bad).toEqual([]);
  });

  it('every knownDefect names an adapter id and a reference', () => {
    for (const f of all) for (const [id, ref] of Object.entries(f.knownDefect)) expect(`${id} ${ref}`).toMatch(/^\S+@\S+ (BUILD-LOG|results Q\d+ )/);
  });

  it('truth areas are consistent with each other (union + intersection = xor + 2 intersection)', () => {
    for (const f of all) {
      const a = (f.truths as { area?: Partial<Record<BoolOp, number>> }).area;
      if (!a || a.union === undefined || a.intersection === undefined || a.xor === undefined) continue;
      expect(Math.abs(a.xor - (a.union - a.intersection)), f.id).toBeLessThanOrEqual(1e-9 * Math.max(1, a.union));
    }
  });
});
