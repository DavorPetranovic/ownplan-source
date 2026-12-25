// @vitest-environment jsdom
import { describeCatalogType, expectCatalogTypeFlexes, meshesOverlap, resolveCatalogType } from '../helpers/catalogFlex';
import { describe, expect, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/window-louvre-glass';

/** Neighbouring copies of one arrayed part never sink into each other, and stay inside the hole height. */
const expectRowsClear = (size: Parameters<typeof resolveCatalogType>[1]) => {
  const parts = resolveCatalogType(def, size);
  const height = size?.height ?? def.nominal.height;
  for (const name of ['Blade', 'Clip Left', 'Clip Right']) {
    const copies = parts.filter((p) => p.name === name).sort((a, b) => a.copy - b.copy);
    expect(copies.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < copies.length; i++)
      expect(meshesOverlap(copies[i - 1].mesh, copies[i].mesh), `${name} ${i - 1}/${i}`).toBe(false);
    for (const c of copies) {
      expect(c.bounds.z[0]).toBeGreaterThanOrEqual(-0.05);
      expect(c.bounds.z[1]).toBeLessThanOrEqual(height + 0.05);
    }
  }
};

describe(def.id, () => {
  it('flexes', () => {
    expectCatalogTypeFlexes(def);
  });
  it('turns the blades open by Blade Angle, about their own centre lines', () => {
    const blades = resolveCatalogType(def).filter((p) => p.name === 'Blade');
    expect(blades.length).toBe(6);
    // Turned 45 degrees: each blade spans about as much in depth as in height.
    for (const b of blades) {
      const dy = b.bounds.y[1] - b.bounds.y[0];
      const dz = b.bounds.z[1] - b.bounds.z[0];
      expect(Math.abs(dy - dz)).toBeLessThan(1);
      expect(Math.abs((b.bounds.y[0] + b.bounds.y[1]) / 2)).toBeLessThan(0.05);
    }
    // The blades stay one pitch apart.
    const pitch = blades[1].bounds.z[0] - blades[0].bounds.z[0];
    for (let i = 1; i < blades.length; i++)
      expect(blades[i].bounds.z[0] - blades[i - 1].bounds.z[0]).toBeCloseTo(pitch, 3);
  });
  it('keeps blades and clips apart from shut to wide open, at any size', () => {
    for (const angle of [0, 10, 45, 85])
      for (const size of [{}, { width: 300, height: 400 }, { width: 1200, height: 2400 }])
        expectRowsClear({ ...size, values: { 'Blade Angle': angle } });
    expectRowsClear({ values: { 'Blade Angle': 0, Glass: 8, 'Blade Pitch': 80 } });
  });
  it('table', () => {
    console.log(describeCatalogType(def));
    console.log(describeCatalogType(def, { values: { 'Blade Angle': 0 } }));
  });
});
