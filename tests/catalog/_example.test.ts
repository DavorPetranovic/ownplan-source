// @vitest-environment jsdom
/**
 * The worked example of the opening catalog authoring guide: flex the
 * definition through the store and the resolver, and print its part table
 * once. Copy this file to tests/catalog/<id>.test.ts for a new type.
 */
import { describeCatalogType, expectCatalogTypeFlexes } from '../helpers/catalogFlex'; // first: loads the indexedDB stub
import { describe, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/_example-fixed-window';

describe(def.id, () => {
  it('flexes in width, height and wall thickness', () => {
    expectCatalogTypeFlexes(def);
  });

  it('prints its parts at the nominal size', () => {
    console.log(describeCatalogType(def));
  });
});
