/**
 * Stage 17: the commit writer copies a table key by key (faster than a spread
 * for V8's large dictionary-mode objects). The copy must be the spread's: same
 * keys, same order (integer-like keys first, as V8 orders them), same values,
 * own keys only, undefined values kept.
 */
import { describe, expect, it } from 'vitest';
import { copyTable } from '../src/core/modelWriter';

describe('copyTable equals a spread', () => {
  it('on mixed keys, deleted and re-added keys, undefined values and a large table', () => {
    const t: Record<string, unknown> = { b: 1, a: { x: 1 }, 10: 'ten', 2: 'two', z: undefined, 'e_1': [1] };
    delete t.a;
    t.a = 'again';
    const big: Record<string, unknown> = {};
    for (let i = 0; i < 5000; i++) big[`edge_${(i * 2654435761) >>> 0}`] = { i };
    for (let i = 0; i < 5000; i += 7) delete big[`edge_${(i * 2654435761) >>> 0}`];
    for (const src of [t, big, {}]) {
      const a = copyTable(src);
      const b = { ...src };
      expect(Object.keys(a)).toEqual(Object.keys(b));
      for (const k of Object.keys(b)) expect(a[k]).toBe(b[k]);
      expect(a).not.toBe(src);
    }
    expect('z' in copyTable(t)).toBe(true);
  });
  it('a table with another prototype is spread (own keys only)', () => {
    const proto = { inherited: 1 };
    const t = Object.create(proto) as Record<string, unknown>;
    t.own = 2;
    expect(Object.keys(copyTable(t))).toEqual(['own']);
  });
});
