// @vitest-environment jsdom
import { describeCatalogType, expectCatalogTypeFlexes } from '../helpers/catalogFlex'; // first: loads the indexedDB stub
import { describe, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/door-half-glazed-9-lite';

describe(def.id, () => {
  it('flexes in width, height and wall thickness', () => {
    expectCatalogTypeFlexes(def);
  });

  it('prints its parts at the nominal size', () => {
    console.log(describeCatalogType(def));
  });
});
