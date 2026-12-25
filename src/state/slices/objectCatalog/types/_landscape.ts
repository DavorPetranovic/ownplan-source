/**
 * Shared builder of the landscape types (v104, gap G38): trees in three states
 * (existing to retain, existing to remove, proposed) and shrubs, each at a
 * canopy diameter. The file name starts with an underscore, so the catalog
 * registry skips it; each `landscape-*.ts` file calls it once.
 *
 * The frame: the plant stands centred on the frame origin, so a drop puts the
 * trunk on the click point and a rotation turns the plant in place.
 * Width = Depth = the canopy diameter. 3D: a trunk and a two-tier octagonal canopy. Plan symbols
 * follow residential site plan practice:
 *  - existing to retain: the canopy circle filled pale green, the trunk, and
 *    a centre cross;
 *  - existing to remove: the canopy circle dashed with a cross through it and
 *    the trunk, no fill;
 *  - proposed: a scalloped canopy filled pale green and a filled trunk dot;
 *  - shrub: a scalloped outline filled pale green, no trunk.
 */
import { defineObjectType, type ObjectTypeDefinition } from '../kit';
import type { PlanSymbolSpecItem } from '../kit';
import { CROWN_PLAN_FILL as CANOPY_FILL, TRUNK_COLOR, UPPER_TIER, crownTiers, octagon } from '@core/planting/crown';

export type TreeState = 'retain' | 'remove' | 'proposed' | 'shrub';

const STATE_NAME: Record<TreeState, string> = {
  retain: 'Tree - Existing to Retain',
  remove: 'Tree - Existing to Remove',
  proposed: 'Tree - Proposed',
  shrub: 'Shrub',
};

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/** A scalloped outline of `n` lobes reaching radius `r` round (0, cy). */
const scallops = (r: number, cy: number, n: number): PlanSymbolSpecItem[] => {
  const rl = r * Math.sin(Math.PI / n) * 1.15;
  const rc = r - rl;
  return Array.from({ length: n }, (_, i) => {
    const t = (360 * i) / n;
    const c: [number, number] = [r3(rc * Math.cos((t * Math.PI) / 180)), r3(cy + rc * Math.sin((t * Math.PI) / 180))];
    return { arc: { center: c, radius: r3(rl), start: r3(t - 80), end: r3(t + 80) } };
  });
};

export const defineLandscapeType = (state: TreeState, diameter: number): ObjectTypeDefinition => {
  const metres = diameter / 1000;
  const shrub = state === 'shrub';
  const height = shrub ? Math.max(600, diameter) : Math.max(4000, Math.round(diameter * 1.1));
  const r = diameter / 2;
  const cy = 0; // centred on the origin: the trunk lands on the drop point
  const trunk = shrub ? 0 : Math.max(150, Math.round(diameter / 40));
  const { clear, split } = crownTiers(height);
  const symbol: PlanSymbolSpecItem[] = [];
  if (state === 'retain') {
    symbol.push({ circle: { center: [0, cy], radius: r }, fill: CANOPY_FILL });
    symbol.push({ circle: { center: [0, cy], radius: trunk } });
    symbol.push({ line: [[-r * 0.25, cy], [r * 0.25, cy]] }, { line: [[0, cy - r * 0.25], [0, cy + r * 0.25]] });
  } else if (state === 'remove') {
    const k = r3(r * Math.SQRT1_2);
    symbol.push({ circle: { center: [0, cy], radius: r }, dashed: true });
    symbol.push({ circle: { center: [0, cy], radius: trunk } });
    symbol.push({ line: [[-k, cy - k], [k, cy + k]] }, { line: [[-k, cy + k], [k, cy - k]] });
  } else {
    symbol.push({ circle: { center: [0, cy], radius: r3(r * 0.86) }, fill: CANOPY_FILL });
    symbol.push(...scallops(r, cy, shrub ? 7 : 10));
    if (!shrub) symbol.push({ circle: { center: [0, cy], radius: trunk }, fill: '#1e293b' });
  }
  const parts = shrub
    ? [{ name: 'Body', material: 'canopy', section: { along: 'z' as const, points: octagon(r, cy) }, z: [0, height] as [number, number] }]
    : [
        { name: 'Trunk', material: 'trunk', x: [-trunk, trunk] as [number, number], y: [cy - trunk, cy + trunk] as [number, number], z: [0, split] as [number, number] },
        { name: 'Canopy', material: 'canopy', section: { along: 'z' as const, points: octagon(r, cy) }, z: [clear, split] as [number, number] },
        { name: 'Crown', material: 'canopy', section: { along: 'z' as const, points: octagon(r * UPPER_TIER, cy) }, z: [split, height] as [number, number] },
      ];
  return defineObjectType({
    id: `landscape-${state === 'shrub' ? 'shrub' : `tree-${state}`}-${metres}m`,
    name: `${STATE_NAME[state]} ${metres} m`,
    category: 'landscape',
    nominal: { width: diameter, depth: diameter, height },
    source: {
      page: 'Residential site plan tree and shrub symbols',
      note: 'Canopy diameter as named. Existing to retain, existing to remove and proposed drawn by common site plan practice.',
    },
    materials: [
      { key: 'trunk', name: 'Trunk', color: TRUNK_COLOR },
      { key: 'canopy', name: state === 'remove' ? 'Canopy (to remove)' : 'Canopy', color: state === 'remove' ? '#a3a07a' : '#6f9a4f' },
    ],
    parts,
    planSymbol: symbol,
  });
};
