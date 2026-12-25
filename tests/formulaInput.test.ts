/**
 * Formula-field autocomplete logic (v53/v54): token detection at the caret and
 * candidate insertion (bare names, bracketed names with spaces, functions with
 * an open paren, completing inside an open bracket). Plus a guard that every
 * function in the registry carries help metadata for the reference popup.
 */
import { describe, expect, it } from 'vitest';
import { tokenAt, insertCandidate } from '../src/ui/panels/FormulaInput';
import { FUNCTIONS } from '../src/core/index';

describe('tokenAt', () => {
  it('finds the bare identifier ending at the caret', () => {
    const t = tokenAt('min(Hei', 7);
    expect(t.partial).toBe('Hei');
    expect(t.bracket).toBe(false);
    expect(t.start).toBe(4);
  });

  it('finds a bracketed partial (name with spaces)', () => {
    const t = tokenAt('2 * [Corner ra', 14);
    expect(t.partial).toBe('Corner ra');
    expect(t.bracket).toBe(true);
    expect(t.start).toBe(5); // just after '['
  });

  it('is empty right after an operator', () => {
    expect(tokenAt('Height + ', 9).partial).toBe('');
  });
});

describe('insertCandidate', () => {
  it('inserts a bare variable name', () => {
    const r = insertCandidate('min(Hei', 7, { name: 'Height', kind: 'var' });
    expect(r.text).toBe('min(Height');
    expect(r.caret).toBe(10);
  });

  it('brackets a name with spaces', () => {
    const r = insertCandidate('2 * Cor', 7, { name: 'Corner radius', kind: 'var' });
    expect(r.text).toBe('2 * [Corner radius]');
  });

  it('closes an already-open bracket', () => {
    const r = insertCandidate('2 * [Corner ra', 14, { name: 'Corner radius', kind: 'var' });
    expect(r.text).toBe('2 * [Corner radius]');
    expect(r.caret).toBe(r.text.length);
  });

  it('inserts a function with an open paren', () => {
    const r = insertCandidate('mi', 2, { name: 'min', kind: 'fn' });
    expect(r.text).toBe('min(');
    expect(r.caret).toBe(4);
  });
});

describe('function help metadata', () => {
  it('every registered function documents a signature, summary and detail', () => {
    for (const [name, spec] of Object.entries(FUNCTIONS)) {
      expect(spec.signature, name).toBeTruthy();
      expect(spec.summary.length, name).toBeGreaterThan(0);
      expect(spec.detail.length, name).toBeGreaterThan(20);
    }
  });
});
