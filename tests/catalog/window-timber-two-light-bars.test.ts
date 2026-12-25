// @vitest-environment jsdom
import { describeCatalogType, expectCatalogTypeFlexes } from '../helpers/catalogFlex';
import { describe, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/window-timber-two-light-bars';

describe(def.id, () => {
  it('flexes', () => {
    expectCatalogTypeFlexes(def);
  });
  it('table', () => {
    console.log(describeCatalogType(def));
  });
});
