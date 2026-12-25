// @vitest-environment jsdom
import { describeCatalogType, expectCatalogTypeFlexes, resolveCatalogType } from '../helpers/catalogFlex';
import { describe, expect, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/window-awning-over-fixed';

describe(def.id, () => {
  it('flexes in width, height and wall thickness', () => {
    expectCatalogTypeFlexes(def);
  });

  it('opens both sashes out about their head line, every sash part together', () => {
    const closed = resolveCatalogType(def);
    const open = resolveCatalogType(def, { open: true });
    const byKey = (parts: typeof closed) => new Map(parts.map((p) => [`${p.name}#${p.copy}`, p.bounds]));
    const c = byKey(closed);
    const o = byKey(open);
    // Frame, fixed lights and winder bodies do not move.
    for (const key of ['Head#0', 'Transom#0', 'Fixed Glass#1', 'Winder#1']) {
      expect(o.get(key)).toEqual(c.get(key));
    }
    const head = 1800 - 50;
    for (const copy of [0, 1]) {
      const rc = c.get(`Sash Rail Bottom#${copy}`)!;
      const ro = o.get(`Sash Rail Bottom#${copy}`)!;
      // The bottom rail swings out toward +Y and rises.
      expect(ro.y[1]).toBeGreaterThan(rc.y[1] + 250);
      expect(ro.z[0]).toBeGreaterThan(rc.z[0] + 40);
      // The top rail stays under the head, at the hinge line.
      const top = o.get(`Sash Rail Top#${copy}`)!;
      expect(top.z[1]).toBeCloseTo(head, 1);
      // Every sash part reaches no higher than the hinge line and turns with the rail.
      for (const name of ['Sash Stile Left', 'Sash Stile Right', 'Sash Glass', 'Sash Bead Bottom']) {
        const b = o.get(`${name}#${copy}`)!;
        expect(b.z[1]).toBeLessThanOrEqual(head + 0.05);
        expect(b.y[1]).toBeGreaterThan(300);
      }
      // The winder arm reaches the swung bottom rail.
      const arm = o.get(`Winder Arm#${copy}`)!;
      expect(arm.y[1]).toBeGreaterThan(ro.y[0]);
    }
  });

  it('prints its parts at the nominal size, closed and open', () => {
    console.log(describeCatalogType(def));
    console.log(describeCatalogType(def, { open: true }));
  });
});
