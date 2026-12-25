// @vitest-environment jsdom
import { describeCatalogType, expectCatalogTypeFlexes, resolveCatalogType } from '../helpers/catalogFlex';
import { describe, expect, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/window-casement-pair-open';

describe(def.id, () => {
  it('flexes', () => {
    expectCatalogTypeFlexes(def);
  });

  it('is a casement standing open by default, as in the photo', () => {
    expect(def.operation).toBe('casement');
    const open = (def.variables ?? []).find((v) => v.name === 'OpenAngle');
    expect(open?.value).toBe(45);
  });

  it('swings each sash out toward +Y on its own jamb', () => {
    const parts = resolveCatalogType(def, { open: true });
    const bounds = (name: string) => parts.find((p) => p.name === name)!.bounds;
    const left = bounds('Left Sash Stile Meeting');
    const right = bounds('Right Sash Stile Meeting');
    // Free stiles leave the frame toward +Y and stay on their own half.
    expect(left.y[1]).toBeGreaterThan(300);
    expect(right.y[1]).toBeGreaterThan(300);
    expect(left.x[1]).toBeLessThan(750);
    expect(right.x[0]).toBeGreaterThan(750);
    // Hinge stiles stay at their jambs.
    expect(bounds('Left Sash Stile Hinge').x[0]).toBeGreaterThanOrEqual(54.9);
    expect(bounds('Right Sash Stile Hinge').x[1]).toBeLessThanOrEqual(1445.1);
  });

  it('table', () => {
    console.log(describeCatalogType(def));
    console.log(describeCatalogType(def, { open: true }));
  });
});
