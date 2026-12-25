// @vitest-environment jsdom
import { describeCatalogType, expectCatalogTypeFlexes, resolveCatalogType } from '../helpers/catalogFlex';
import { describe, expect, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/window-curtain-wall-grid';

describe(def.id, () => {
  it('flexes in width, height and wall thickness', () => {
    expectCatalogTypeFlexes(def, { sizes: [{ width: 12000, height: 3000 }] });
  });

  it('grows its grid with the host: bays from the run length, rows from the height', () => {
    const count = (width: number, height: number, name: string) =>
      resolveCatalogType(def, { width, height }).filter((p) => p.name.startsWith(name)).length;
    // 3600 / 1200 = 3 bays (4 mullions); 2700 / 1500 rounds to 2 rows (3 transom lines, 6 panels).
    expect(count(3600, 2700, 'Mullion')).toBe(4);
    expect(count(3600, 2700, 'Transom')).toBe(3 * 3);
    expect(count(3600, 2700, 'Glass')).toBe(6);
    // A 9600 run takes 8 bays; a 6000 high wall 4 rows.
    expect(count(9600, 6000, 'Mullion')).toBe(9);
    expect(count(9600, 6000, 'Transom')).toBe(5 * 8);
    expect(count(9600, 6000, 'Glass')).toBe(32);
  });

  it('prints its parts at the nominal size', () => {
    console.log(describeCatalogType(def));
  });
});
