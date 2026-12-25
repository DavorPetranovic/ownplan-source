/**
 * Modern entry door with two full-height frosted sidelights. One unit in one hole: outer jambs, head and threshold, a
 * mullion each side of the leaf, a frosted sidelight between each jamb and its
 * mullion, and a dark walnut slab leaf with nine horizontal glass strips set
 * between a wide hinge stile and a wide lock stile, plus a long vertical pull bar
 * on the exterior (+Y) face near the lock edge.
 *
 * Read from the photo (unit about 233 x 318 px):
 * - sidelight clear width about 0.15 of the unit width each side; leaf about 0.58;
 * - strips span from 0.16 to 0.82 of the leaf width (hinge stile 0.16, lock stile 0.18);
 * - nine strips, each about 0.017 of the leaf height, first strip about 0.07 of the
 *   leaf height below its top, last about 0.085 above its bottom, evenly pitched;
 * - pull bar centred about 0.09 of the leaf width from the lock edge, from about
 *   0.31 to 0.49 of the height.
 *
 * Scaling: frame, mullions, stiles and strip height keep their section; the leaf
 * takes width changes (sidelights keep their width, clamped so the leaf stays at
 * least 700 wide); the nine strips keep their count and their pitch stretches with
 * height. Hardware keeps its size and its height above the floor.
 */
import { defineOpeningType } from '../kit';

const LEAF_HINGE = { about: ['[Leaf X0]', 'Leaf / 2'] as [string, string], angle: 'OpenAngle' };

export default defineOpeningType({
  id: 'door-modern-strips-sidelights',
  name: 'Door - Modern Strips with Sidelights',
  kind: 'door',
  operation: 'hinged',
  nominal: { width: 1780, height: 2440, wallThickness: 110 },
  range: { width: [1300, 2600], height: [2000, 3000] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Walnut slab entry door, nine horizontal frosted glass strips, full-height frosted sidelight each side, long pull handle.',
  },
  variables: [
    { name: 'Frame', value: 60, min: 40, max: 120 },
    { name: 'Mullion', value: 60, min: 40, max: 120 },
    { name: 'Threshold', value: 25, min: 10, max: 60 },
    { name: 'Sidelight', value: 280, min: 120, max: 600 },
    { name: 'Leaf', value: 45, min: 35, max: 70 },
    { name: 'Gap', value: 3, min: 0, max: 10 },
    { name: 'Hinge Stile', value: 160, min: 60, max: 300 },
    { name: 'Lock Stile', value: 175, min: 60, max: 300 },
    { name: 'Strips', value: 9, unit: 'count', min: 2, max: 15 },
    { name: 'Strip', value: 40, min: 20, max: 120 },
    { name: 'Glass', value: 24, min: 6, max: 'Leaf - 10' },
    { name: 'Sidelight Glass', value: 24, min: 6, max: 'Frame - 10' },
    { name: 'Handle Length', value: 450, min: 200, max: 1200 },
    { name: 'Handle Centre', value: 1005, min: 800, max: 1300 },
    { name: 'Handle Inset', value: 85, min: 40, max: 150 },
    // Calculated layout.
    { name: 'Side Width', value: 0, expr: 'clamp(Sidelight, 120, (Width - 2 * Frame - 2 * Mullion - 700) / 2)', hidden: true },
    { name: 'Leaf X0', value: 0, expr: 'Frame + [Side Width] + Mullion + Gap', hidden: true },
    { name: 'Leaf X1', value: 0, expr: 'Width - Frame - [Side Width] - Mullion - Gap', hidden: true },
    { name: 'Leaf Width', value: 0, expr: '[Leaf X1] - [Leaf X0]', hidden: true },
    { name: 'Leaf Z0', value: 0, expr: 'Threshold + Gap', hidden: true },
    { name: 'Leaf Z1', value: 0, expr: 'Height - Frame - Gap', hidden: true },
    { name: 'Leaf Height', value: 0, expr: '[Leaf Z1] - [Leaf Z0]', hidden: true },
    { name: 'Stile H', value: 0, expr: 'min([Hinge Stile], 0.3 * [Leaf Width])', hidden: true },
    { name: 'Stile L', value: 0, expr: 'min([Lock Stile], 0.3 * [Leaf Width])', hidden: true },
    { name: 'Rail Top', value: 0, expr: 'max(80, 0.07 * [Leaf Height])', hidden: true },
    { name: 'Rail Bottom', value: 0, expr: 'max(100, 0.085 * [Leaf Height])', hidden: true },
    {
      name: 'Strip Pitch',
      value: 0,
      expr: '([Leaf Height] - [Rail Top] - [Rail Bottom] - Strip) / max(1, Strips - 1)',
      hidden: true,
    },
    { name: 'Strip Z0', value: 0, expr: '[Leaf Z0] + [Rail Bottom]', hidden: true },
    { name: 'Handle X', value: 0, expr: '[Leaf X1] - [Handle Inset]', hidden: true },
    { name: 'Handle Z0', value: 0, expr: '[Handle Centre] - [Handle Length] / 2', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Dark walnut frame', color: '#3a2318', roughness: 0.6 },
    { key: 'leaf', name: 'Walnut leaf', color: '#5b3a29', roughness: 0.55 },
    { key: 'glass', name: 'Frosted strip glass', color: '#dfe7e8', opacity: 0.35, roughness: 0.3 },
    { key: 'frosted', name: 'Frosted sidelight glass', color: '#e4eaea', opacity: 0.45, roughness: 0.35 },
    { key: 'steel', name: 'Brushed stainless', color: '#b9bcbf', roughness: 0.3, metalness: 0.9 },
  ],
  parts: [
    // Outer frame: jambs full height, head and threshold between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    { name: 'Threshold', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Threshold'] },
    // Mullions between sidelights and leaf, standing on the threshold, under the head.
    {
      name: 'Mullion Left',
      material: 'frame',
      x: ['Frame + [Side Width]', 'Frame + [Side Width] + Mullion'],
      y: ['-WallThickness / 2', 'WallThickness / 2'],
      z: ['Threshold', 'Height - Frame'],
    },
    {
      name: 'Mullion Right',
      material: 'frame',
      x: ['Width - Frame - [Side Width] - Mullion', 'Width - Frame - [Side Width]'],
      y: ['-WallThickness / 2', 'WallThickness / 2'],
      z: ['Threshold', 'Height - Frame'],
    },
    // Full-height frosted sidelights.
    {
      name: 'Sidelight Left',
      material: 'frosted',
      x: ['Frame', 'Frame + [Side Width]'],
      y: ['-[Sidelight Glass] / 2', '[Sidelight Glass] / 2'],
      z: ['Threshold', 'Height - Frame'],
    },
    {
      name: 'Sidelight Right',
      material: 'frosted',
      x: ['Width - Frame - [Side Width]', 'Width - Frame'],
      y: ['-[Sidelight Glass] / 2', '[Sidelight Glass] / 2'],
      z: ['Threshold', 'Height - Frame'],
    },
    // Leaf: stiles full leaf height, rails and strips between them.
    {
      name: 'Stile Hinge',
      material: 'leaf',
      x: ['[Leaf X0]', '[Leaf X0] + [Stile H]'],
      y: ['-Leaf / 2', 'Leaf / 2'],
      z: ['[Leaf Z0]', '[Leaf Z1]'],
      hinge: LEAF_HINGE,
    },
    {
      name: 'Stile Lock',
      material: 'leaf',
      x: ['[Leaf X1] - [Stile L]', '[Leaf X1]'],
      y: ['-Leaf / 2', 'Leaf / 2'],
      z: ['[Leaf Z0]', '[Leaf Z1]'],
      hinge: LEAF_HINGE,
    },
    {
      name: 'Rail Bottom',
      material: 'leaf',
      x: ['[Leaf X0] + [Stile H]', '[Leaf X1] - [Stile L]'],
      y: ['-Leaf / 2', 'Leaf / 2'],
      z: ['[Leaf Z0]', '[Strip Z0]'],
      hinge: LEAF_HINGE,
    },
    {
      name: 'Rail Top',
      material: 'leaf',
      x: ['[Leaf X0] + [Stile H]', '[Leaf X1] - [Stile L]'],
      y: ['-Leaf / 2', 'Leaf / 2'],
      z: ['[Leaf Z1] - [Rail Top]', '[Leaf Z1]'],
      hinge: LEAF_HINGE,
    },
    {
      name: 'Rail Between',
      material: 'leaf',
      x: ['[Leaf X0] + [Stile H]', '[Leaf X1] - [Stile L]'],
      y: ['-Leaf / 2', 'Leaf / 2'],
      z: ['[Strip Z0] + Strip', '[Strip Z0] + [Strip Pitch]'],
      array: { axis: 'z', count: 'Strips - 1', spacing: '[Strip Pitch]' },
      hinge: LEAF_HINGE,
    },
    {
      name: 'Glass Strip',
      material: 'glass',
      x: ['[Leaf X0] + [Stile H]', '[Leaf X1] - [Stile L]'],
      y: ['-Glass / 2', 'Glass / 2'],
      z: ['[Strip Z0]', '[Strip Z0] + Strip'],
      array: { axis: 'z', count: 'Strips', spacing: '[Strip Pitch]' },
      hinge: LEAF_HINGE,
    },
    // Long pull bar on the exterior face, on two standoffs.
    {
      name: 'Pull Standoff',
      material: 'steel',
      x: ['[Handle X] - 10', '[Handle X] + 10'],
      y: ['Leaf / 2', 'Leaf / 2 + 45'],
      z: ['[Handle Z0] + 40', '[Handle Z0] + 60'],
      array: { axis: 'z', count: 2, spacing: '[Handle Length] - 100' },
      hinge: LEAF_HINGE,
    },
    {
      name: 'Pull Bar',
      material: 'steel',
      x: ['[Handle X] - 13', '[Handle X] + 13'],
      y: ['Leaf / 2 + 45', 'Leaf / 2 + 70'],
      z: ['[Handle Z0]', '[Handle Z0] + [Handle Length]'],
      hinge: LEAF_HINGE,
    },
  ],
});
