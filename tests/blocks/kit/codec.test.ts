/**
 * Kit self-tests: fixture codec, hashes, PRNG, fixture format, tolerance.
 */
import { describe, it, expect } from 'vitest';
import { canonicalJson, decodeValue, encodeValue } from './codec';
import { hash8, hashValue } from './hash';
import { mulberry32, seedOf } from './prng';
import { capHolds, categoryOf, fixtureErrors, fixtureText, type FixtureJson } from './fixture';
import { toleranceFor, ulp } from './tolerance';

const fx = (over: Partial<FixtureJson> = {}): FixtureJson => ({
  fixture: 1,
  port: 'polygon-boolean-2d@1',
  id: 'robust/degenerate/x',
  tier: 's',
  tags: [],
  source: { kind: 'hand' },
  expect: 'ok',
  requires: [],
  truths: {},
  tolerance: {},
  knownDefect: {},
  input: { subject: [], clip: [] },
  ...over,
});

describe('kit codec', () => {
  it('round-trips typed arrays through tagged base64, at odd offsets too', () => {
    const v = { p: new Float32Array([1.5, -2, 3e-8]), i: new Uint32Array([0, 4294967295]), d: new Float64Array([Math.PI, -0]), n: [1, 2.5] };
    const j = JSON.parse(JSON.stringify(encodeValue(v)));
    expect(Object.keys(j.p)).toEqual(['$f32']);
    const back = decodeValue(j) as typeof v;
    expect(back.p).toEqual(v.p);
    expect(back.i).toEqual(v.i);
    expect(Array.from(back.d)).toEqual([Math.PI, -0]);
    expect(back.n).toEqual([1, 2.5]);
  });

  it('reads only its own tags: a one-key object named like an Object.prototype member stays an object', () => {
    for (const v of [{ constructor: 'AAAA' }, { toString: 'x' }, { a: { hasOwnProperty: 'AAAAAAAA' } }]) expect(decodeValue(v)).toEqual(v);
  });

  it('rejects numbers JSON cannot carry and normalises -0', () => {
    expect(() => encodeValue({ a: NaN })).toThrow(/NaN/);
    expect(() => encodeValue([Infinity])).toThrow();
    expect(Object.is(encodeValue(-0), 0)).toBe(true);
  });

  it('canonicalJson sorts keys at every level and ends with a newline', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } }, 0)).toBe('{"a":{"c":3,"d":2},"b":1}\n');
  });
});

describe('kit hash', () => {
  it('hashes decoded values: key order and formatting do not matter, values and types do', () => {
    expect(hashValue({ a: 1, b: [2, 3] })).toBe(hashValue(JSON.parse('{ "b": [2,3],\r\n "a": 1 }')));
    expect(hashValue([1, 2])).not.toBe(hashValue([2, 1]));
    expect(hashValue(new Float32Array([1]))).not.toBe(hashValue(new Float64Array([1])));
    expect(hashValue(0.1 + 0.2)).not.toBe(hashValue(0.3));
    expect(hashValue('ab')).not.toBe(hashValue(['a', 'b']));
    expect(hashValue({ a: undefined })).toBe(hashValue({}));
    expect(hashValue(null)).toMatch(/^[0-9a-f]{16}$/);
    expect(hash8({ x: 1 })).toBe(hashValue({ x: 1 }).slice(0, 8));
  });
});

describe('kit prng', () => {
  it('mulberry32 is seeded, in [0, 1), and seedOf is stable', () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(xs).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(new Set(xs).size).toBeGreaterThan(990);
    expect(seedOf('robust/degenerate/x')).toBe(seedOf('robust/degenerate/x'));
    expect(seedOf('a')).not.toBe(seedOf('b'));
  });
});

describe('kit fixture format', () => {
  it('accepts a well-formed fixture and names every problem of a bad one', () => {
    expect(fixtureErrors(fx(), 'robust/degenerate/x')).toEqual([]);
    expect(fixtureErrors(fx(), 'robust/degenerate/y')[0]).toMatch(/does not match its path/);
    const bad = fixtureErrors({ ...fx(), fixture: 2, tier: 'q', expect: 'maybe', id: 'nowhere/x', input: undefined }) as string[];
    expect(bad.join('|')).toMatch(/fixture: 2/);
    expect(bad.join('|')).toMatch(/tier: q/);
    expect(bad.join('|')).toMatch(/expect: maybe/);
    expect(bad.join('|')).toMatch(/id group nowhere/);
    expect(fixtureErrors({ ...fx(), id: 'robust/weird/x' }).join('|')).toMatch(/robust category weird/);
    expect(fixtureErrors('nope')).toEqual(['not a JSON object']);
  });

  it('categoryOf reads the cat: tag first, then the robust id', () => {
    expect(categoryOf({ id: 'robust/survey/a', tags: [] })).toBe('survey');
    expect(categoryOf({ id: 'robust/survey/a', tags: ['cat:collinear'] })).toBe('collinear');
    expect(categoryOf({ id: 'real/example-house/x/1', tags: [] })).toBeNull();
  });

  it('capHolds: flags must be true, flag=value compares the string form', () => {
    const caps = { holesTouchingOuter: true, acceptsOverlappingPieces: false, orientation: 'library', quantumMm: 0 };
    expect(capHolds(caps, 'holesTouchingOuter')).toBe(true);
    expect(capHolds(caps, 'acceptsOverlappingPieces')).toBe(false);
    expect(capHolds(caps, 'orientation=library')).toBe(true);
    expect(capHolds(caps, 'orientation=normalized')).toBe(false);
    expect(capHolds(caps, 'missing')).toBe(false);
  });

  it('fixtureText is valid JSON, keeps the spec key order and puts one input piece per line', () => {
    const f = fx({ input: { subject: [{ outer: [[0, 0], [1, 0], [1, 1]], holes: [] }, { outer: [[5, 5], [6, 5], [6, 6]], holes: [] }], clip: [] } });
    const text = fixtureText(f);
    expect(JSON.parse(text)).toEqual(f);
    expect(Object.keys(JSON.parse(text))).toEqual(['fixture', 'port', 'id', 'tier', 'tags', 'source', 'expect', 'requires', 'truths', 'tolerance', 'knownDefect', 'input']);
    expect(text.split('\n').filter((l) => l.includes('"outer"')).length).toBe(2);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.includes('\r')).toBe(false);
  });
});

describe('kit tolerance (design 5.6)', () => {
  const m = (maxAbs: number) => ({ maxAbs, perimeterMm: 1000, surfaceAreaMm2: 500 });

  it('float64 at survey offsets: about 1.5e-5 mm at 6.25e9 (ulp ~9.5e-7)', () => {
    expect(ulp(6.25e9, 52)).toBe(2 ** -20);
    const t = toleranceFor({}, { quantumMm: 0 }, m(6.25e9), false);
    expect(t.lengthMm).toBeCloseTo(1.526e-5, 7);
    expect(t.areaMm2).toBeCloseTo(2 * t.lengthMm * 1000, 12);
    expect(t.volumeMm3).toBeCloseTo(2 * t.lengthMm * 500, 12);
  });

  it('the fixture floor and an integer clipper quantum widen it; float32 is 16 x 512 mm at 6.25e9', () => {
    expect(toleranceFor({}, {}, m(1000), false).lengthMm).toBe(1e-6);
    expect(toleranceFor({ tolerance: { lengthMm: 1e-3 } }, {}, m(1000), false).lengthMm).toBe(1e-3);
    expect(toleranceFor({}, { quantumMm: 0.01 }, m(1000), false).lengthMm).toBe(0.01);
    expect(toleranceFor({}, {}, m(6.25e9), true).lengthMm).toBe(16 * 512);
  });
});
