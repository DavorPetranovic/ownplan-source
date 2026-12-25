/**
 * Hidden-layer selection guards. An element on a hidden layer is not drawn, so
 * no selection path may reach it: `entitiesInRect` (marquee) must skip hidden
 * terrains/groups, and the shared `isTerrainHidden` / `isGroupHidden` rules
 * are what the hover-pick filter (store.updateHoverAt) applies to candidates.
 * Regression for: "Terrain object selectable even when layer hidden".
 */

import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  entitiesInRect,
  isGroupHidden,
  isTerrainHidden,
  type SceneModel,
} from '../src/core/index';
import { type Group } from '../src/core/types';

/** A scene with one terrain on layer L, wholly inside [0,0]-[300,300]. */
const scene = (): SceneModel => {
  const m = emptyModel();
  m.terrains['ter'] = {
    id: 'ter',
    name: 'Site',
    boundary: [
      [200, 200, 0],
      [260, 200, 0],
      [260, 260, 0],
      [200, 260, 0],
    ],
    points: {},
    contours: {},
    regions: {},
    layerId: 'L',
  };
  return m;
};

describe('hidden-layer selection guards', () => {
  it('a terrain on a visible layer is box-selectable (both rules)', () => {
    const m = scene();
    expect(entitiesInRect(m, [0, 0], [300, 300], 'window', null, null, {}).terrainIds).toEqual(['ter']);
    expect(entitiesInRect(m, [0, 0], [220, 220], 'crossing', null, null, {}).terrainIds).toEqual(['ter']);
    // No hidden map at all (default parameter) behaves the same.
    expect(entitiesInRect(m, [0, 0], [300, 300], 'window', null).terrainIds).toEqual(['ter']);
  });

  it('a terrain on a hidden layer is not box-selectable', () => {
    const m = scene();
    const hidden = { L: true };
    expect(entitiesInRect(m, [0, 0], [300, 300], 'window', null, null, hidden).terrainIds).toEqual([]);
    expect(entitiesInRect(m, [0, 0], [220, 220], 'crossing', null, null, hidden).terrainIds).toEqual([]);
    // An unrelated hidden layer does not affect it.
    expect(entitiesInRect(m, [0, 0], [300, 300], 'window', null, null, { other: true }).terrainIds).toEqual(['ter']);
  });

  it('isTerrainHidden: only a present, toggled-off layer hides', () => {
    expect(isTerrainHidden({ layerId: 'L' }, { L: true })).toBe(true);
    expect(isTerrainHidden({ layerId: 'L' }, {})).toBe(false);
    expect(isTerrainHidden({ layerId: 'L' }, { other: true })).toBe(false);
    expect(isTerrainHidden({}, { L: true })).toBe(false); // no layer = always visible
  });

  it('isGroupHidden mirrors the same rule for groups', () => {
    const g = { id: 'g', defId: 'd', transform: { t: [0, 0], r: 0, m: false }, layerId: 'L' } as unknown as Group;
    expect(isGroupHidden(g, { L: true })).toBe(true);
    expect(isGroupHidden(g, {})).toBe(false);
  });
});
