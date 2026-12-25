// @vitest-environment jsdom
/**
 * Nine-over-nine sash window with board-and-batten shutters: flex the
 * definition through the store and the resolver, and print its part table once.
 */
import { describeCatalogType, expectCatalogTypeFlexes } from '../helpers/catalogFlex'; // first: loads the indexedDB stub
import { describe, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/window-sash-with-shutters';

describe(def.id, () => {
  it('flexes in width, height and wall thickness', () => {
    expectCatalogTypeFlexes(def);
  });

  it('prints its parts at the nominal size', () => {
    console.log(describeCatalogType(def));
  });
});
