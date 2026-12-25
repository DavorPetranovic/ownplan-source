/**
 * The View settings card opens above floating palettes (Sheets…, Layers…) so
 * its controls stay clickable where the two overlap, and stays below the
 * Navigator popovers and the menu bar dropdowns.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const zOf = (file: string, selector: string): number => {
  const css = readFileSync(resolve(__dirname, '..', file), 'utf8');
  const at = css.indexOf(`${selector} {`);
  expect(at).toBeGreaterThanOrEqual(0);
  const block = css.slice(at, css.indexOf('}', at));
  const m = /z-index:\s*(\d+)/.exec(block);
  expect(m).not.toBeNull();
  return Number(m![1]);
};

describe('View settings card stacking', () => {
  it('sits above floating palettes and below popovers and menus', () => {
    const card = zOf('src/ui/tiles/tiles.css', '.vs-card');
    expect(card).toBeGreaterThan(zOf('src/styles/global.css', '.float-palette'));
    expect(card).toBeLessThan(zOf('src/ui/navigator/navigator.css', '.dn-pop'));
    expect(card).toBeLessThan(zOf('src/styles/global.css', '.menu-dropdown'));
  });
});
