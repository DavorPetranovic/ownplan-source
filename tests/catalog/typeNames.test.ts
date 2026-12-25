/**
 * Review 2026-11-28 (pooled item 45): the Type list scans in one pattern.
 * Every catalog type is named "<Family> - <detail>", the family taken from its
 * id ("window-..." is "Window - ..."). Adopted types are matched by id, so a
 * rename leaves saved projects alone.
 */
import '../ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import { catalogDefinitions } from '@state/slices/openingCatalog';

describe('catalog type names', () => {
  it('start with the family their id names', () => {
    const defs = catalogDefinitions();
    expect(defs.length).toBeGreaterThan(10);
    for (const d of defs) {
      const family = d.id.slice(0, d.id.indexOf('-'));
      const prefix = `${family[0].toUpperCase()}${family.slice(1)} - `;
      expect(d.name.startsWith(prefix), `${d.id}: ${d.name}`).toBe(true);
    }
  });
});
