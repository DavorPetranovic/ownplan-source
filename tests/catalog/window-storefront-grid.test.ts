// @vitest-environment jsdom
import { describeCatalogType, expectCatalogTypeFlexes } from '../helpers/catalogFlex';
import { describe, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/window-storefront-grid';

describe(def.id, () => {
  it('flexes in width, height and wall thickness', () => {
    expectCatalogTypeFlexes(def, { sizes: [{ width: 1200, height: 1200 }] });
  });

  it('prints its parts at the nominal size', () => {
    console.log(describeCatalogType(def));
  });
});
