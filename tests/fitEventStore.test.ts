// @vitest-environment jsdom
/**
 * A new sheet template asks its pane to fit without loading a module in the
 * background: a late import kept the test run waiting on a busy PC, long after
 * the test that started it had ended.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onFitRequest } from '@state/fitEvent';
import { useStore } from '@state/store';

afterEach(() => vi.unstubAllGlobals());

describe('fit requests from the store', () => {
  it('frames a new sheet template two frames after it is made', () => {
    const frames: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
    const fit = vi.fn();
    const off = onFitRequest('2d', fit);
    useStore.getState().addMasterSpace();
    for (let i = 0; i < 2; i++) {
      expect(fit).not.toHaveBeenCalled();
      frames.splice(0).forEach((cb) => cb());
    }
    off();
    expect(fit).toHaveBeenCalledTimes(1);
  });

  it('starts no background import in the slices that ask for it', () => {
    for (const file of ['spaces', 'objectSpace'])
      expect(readFileSync(`src/state/slices/${file}.ts`, 'utf8')).not.toContain('void import(');
  });
});
