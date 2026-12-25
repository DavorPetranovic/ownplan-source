/**
 * Architecture ratchet: upward imports, value import cycles, core purity, files
 * over 1000 lines and the size of store.ts and worker/index.ts may not rise
 * above scripts/health/arch-baseline.json. After a cut, `npm run arch:lower`
 * writes the smaller numbers; the baseline never goes up.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs script without types
import { lowered, limitOf, overLimit, readBaseline, readMetrics } from '../scripts/health/arch-ratchet.mjs';

describe('architecture ratchet', () => {
  it('no number is over its limit', () => {
    expect(overLimit(readMetrics(), readBaseline()).join('\n')).toBe('');
  }, 60_000);

  it('a rise fails and names the offenders, a fall lowers the baseline, a rise never raises it', () => {
    const base = { upwardImports: 1, corePurity: 0, storeLines: 1000, workerLines: 1000 };
    const same = { upwardImports: ['a -> b'], corePurity: [], storeLines: 1000, workerLines: 1000 };
    expect(overLimit(same, base)).toEqual([]);
    expect(overLimit({ ...same, upwardImports: ['a -> b', 'c -> d'] }, base)).toEqual(['upwardImports 2, limit 1\n    a -> b\n    c -> d']);
    expect(overLimit({ ...same, storeLines: 1020 }, base)).toEqual([]);
    expect(overLimit({ ...same, storeLines: 1021 }, base)).toEqual(['storeLines 1021, limit 1020']);
    expect(overLimit({ ...same, upwardImports: undefined }, base)).toHaveLength(1); // a number gone missing is not a pass
    expect(limitOf('upwardImports', 8)).toBe(8);
    expect(lowered({ ...same, upwardImports: [], storeLines: 1015 }, base)).toEqual({ ...base, upwardImports: 0 });
  });
});
