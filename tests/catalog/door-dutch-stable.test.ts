// @vitest-environment jsdom
import { describeCatalogType, expectCatalogTypeFlexes } from '../helpers/catalogFlex';
import { describe, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/door-dutch-stable';

describe(def.id, () => {
  it('flexes in width, height and wall thickness', () => {
    // The two X braces cross in a half-lap and share the crossing.
    expectCatalogTypeFlexes(def, { allowOverlap: ['Bottom Brace Rising', 'Bottom Brace Falling'] });
  });

  it('prints its parts at the nominal size', () => {
    console.log(describeCatalogType(def));
  });
});
