// @vitest-environment jsdom
/**
 * The opening catalog registry lists every authored type: one per type file,
 * its id equal to the file name and unique, each builds through the store, and the demo places all
 * of them on its four rows with every opening typed and resolving to parts.
 */
import { catalogOpeningType } from '../helpers/catalogFlex'; // first: loads the indexedDB stub
import { afterAll, describe, expect, it } from 'vitest';
import { hostedOpenings } from '../helpers/hostedOpening';
import { useStore } from '@state/store';
import { catalogDefinitions } from '@state/slices/openingCatalog';
import { catalogDemoLayout, isCatalogDemoWall } from '@state/slices/openingCatalog/slice';
import { resolveOpeningObject } from '@core/index';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterAll(() => useStore.setState(INITIAL_STATE, true));

/** Every type file, by base name (examples, `_*`, included so they are skipped explicitly). */
const FILES = Object.keys(import.meta.glob('../../src/state/slices/openingCatalog/types/*.ts'))
  .map((p) => p.slice(p.lastIndexOf('/') + 1).replace(/\.ts$/, ''))
  .sort();

describe('opening catalog registry', () => {
  it('lists every type file once: id unique, equal to its file name and starting with its kind', () => {
    const defs = catalogDefinitions();
    const ids = defs.map((d) => d.id);
    expect(ids).toEqual(FILES.filter((f) => !f.startsWith('_')));
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of defs) expect(d.id.startsWith(`${d.kind}-`), `${d.id} starts with ${d.kind}-`).toBe(true);
    const names = defs.map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('builds each type through the store', () => {
    for (const def of catalogDefinitions()) {
      const type = catalogOpeningType(def);
      expect(type.def, def.id).toBeTruthy();
      expect(type.kind, def.id).toBe(def.kind);
    }
  });

  it('inserts the demo: four rows, every opening typed and resolving to parts', () => {
    const defs = catalogDefinitions();
    const layout = catalogDemoLayout(defs);
    expect(new Set(layout.map((e) => e.row))).toEqual(new Set([0, 1, 2, 3]));
    expect(layout).toHaveLength(defs.filter((d) => d.kind !== 'skylight').length * 2); // skylights (v90) sit on roofs, not on the demo walls
    for (const row of [0, 1, 2, 3]) {
      const onRow = layout.filter((e) => e.row === row).sort((a, b) => a.x - b.x);
      onRow.forEach((e, i) => {
        expect(e.x - e.width / 2, e.id).toBeGreaterThanOrEqual(0);
        if (i > 0) expect(e.x - e.width / 2, `${e.id} overlaps ${onRow[i - 1].id}`).toBeGreaterThan(onRow[i - 1].x + onRow[i - 1].width / 2);
      });
    }

    const first = s().insertCatalogDemo();
    expect(first, s().notice ?? '').toBeTruthy();
    const m = s().model;
    const walls = Object.values(m.walls).filter(isCatalogDemoWall);
    expect(walls).toHaveLength(4);
    const wallIds = new Set(walls.map((w) => w.id));
    const openings = hostedOpenings(m).filter((o) => wallIds.has(o.wallId));
    expect(openings).toHaveLength(layout.length);
    for (const w of walls) expect(openings.some((o) => o.wallId === w.id), w.name).toBe(true);
    for (const o of openings) {
      expect(o.typeId, o.id).toBeTruthy();
      expect(resolveOpeningObject(m, o)?.length ?? 0, o.id).toBeGreaterThan(0);
    }
  });
});
