// @vitest-environment jsdom
import { describeCatalogType, expectCatalogTypeFlexes } from '../helpers/catalogFlex';
import { describe, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/window-sash-six-over-six';

describe(def.id, () => {
  it('flexes in width, height and wall thickness', () => {
    expectCatalogTypeFlexes(def);
  });

  it('prints its parts at the nominal size', () => {
    console.log(describeCatalogType(def));
  });
});
