/**
 * Boolean-editing a terrain material region (Phase B). A region is single-ring, so
 * a reshape rewrites its outline, a cut-through spawns sibling regions (they
 * overpaint), and an interior subtract (which would need a hole) is rejected.
 */
import { describe, it, expect } from 'vitest';
import { emptyModel, applyRegionBoolean, polygonArea, type SceneModel, type Ring } from '@core/index';

type Pt = [number, number];
const rect = (x: number, y: number, w: number, h: number): Pt[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** A terrain with one 100×100 material region at the origin. */
const withRegion = (): SceneModel => {
  const m = emptyModel();
  m.terrains['t1'] = {
    id: 't1',
    name: 'Site',
    boundary: [[-50, -50, 0], [250, -50, 0], [250, 250, 0], [-50, 250, 0]],
    points: {},
    contours: {},
    regions: { r1: { id: 'r1', name: 'Grass', outline: rect(0, 0, 100, 100), materialId: 'mat-grass', fillId: 'fill-earth' } },
  };
  return m;
};

const target = { kind: 'terrainRegion', terrainId: 't1', id: 'r1' } as const;
const outlineArea = (m: SceneModel) => polygonArea(m.terrains.t1.regions.r1.outline);

describe('applyRegionBoolean — terrainRegion', () => {
  it('reshapes the outline in place', () => {
    const m = withRegion();
    const res = applyRegionBoolean(m, target, 'subtract', rect(80, 80, 40, 40) as Ring);
    expect(res.ok).toBe(true);
    expect(res.createdIds).toHaveLength(0);
    expect(outlineArea(m)).toBeCloseTo(10000 - 20 * 20, 6);
  });

  it('a cut-through spawns a sibling region cloning material + fill', () => {
    const m = withRegion();
    const res = applyRegionBoolean(m, target, 'subtract', rect(40, -10, 20, 120) as Ring);
    expect(res.ok).toBe(true);
    expect(res.createdIds).toHaveLength(1);
    const sib = m.terrains.t1.regions[res.createdIds[0]];
    expect(sib.materialId).toBe('mat-grass');
    expect(sib.fillId).toBe('fill-earth');
    expect(outlineArea(m)).toBeCloseTo(4000, 6);
  });

  it('rejects an interior subtract that would need a hole (single-ring)', () => {
    const m = withRegion();
    const res = applyRegionBoolean(m, target, 'subtract', rect(40, 40, 20, 20) as Ring);
    expect(res.ok).toBe(false);
    expect(outlineArea(m)).toBeCloseTo(10000, 6); // untouched
  });
});
