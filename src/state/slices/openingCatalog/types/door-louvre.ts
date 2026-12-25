/**
 * Timber open louvre door (cedar coloured): a single hinged leaf with two
 * stiles, top rail, a wide mid (lock) rail and a bottom rail. Each of the two
 * bays (above and below the mid rail) is split by a centre muntin into two
 * columns of louvre slats. Slat count follows the bay height (a fixed pitch),
 * so a taller door gets more slats, not taller ones.
 *
 * Kit limit: blades cannot tilt, so each slat is drawn as an upright thin
 * blade with a gap above it. From the front this reads as louvres (light bands
 * with dark lines); in section the blades are vertical, not at 45 degrees.
 */
import { defineOpeningType } from '../kit';

const HINGE = { about: ['[Leaf X0]', 'Leaf / 2'] as [string, string], angle: 'OpenAngle' };

// One column of slats in one bay: x span and bay z span given as formulas.
function slats(name: string, x: [string, string], bay: 'Upper' | 'Lower') {
  const z0 = `[${bay} Bay Z0]`;
  return {
    name,
    material: 'slat',
    x,
    y: ['-Slat / 2', 'Slat / 2'] as [string, string],
    z: [`${z0} + [Slat Gap] / 2`, `${z0} + [${bay} Spacing] - [Slat Gap] / 2`] as [string, string],
    array: { axis: 'z' as const, count: `[${bay} Slats]`, spacing: `[${bay} Spacing]` },
    hinge: HINGE,
  };
}

export default defineOpeningType({
  id: 'door-louvre',
  name: 'Door - Timber Open Louvre',
  kind: 'door',
  operation: 'hinged',
  nominal: { width: 890, height: 2080, wallThickness: 110 },
  range: { width: [600, 1200], height: [1800, 2700] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Timber louvre door: two columns of louvre slats above a mid rail, two columns below. Hole includes a 35 mm jamb and head.',
  },
  variables: [
    { name: 'Frame', value: 35, min: 20, max: 80 },
    { name: 'Leaf', value: 40, min: 30, max: 'WallThickness' },
    { name: 'Gap', value: 3, min: 1, max: 10 },
    { name: 'Undercut', value: 10, min: 0, max: 40 },
    { name: 'Stile', value: 85, min: 50, max: '[Leaf Width] / 4' },
    { name: 'Top Rail', value: 70, min: 50, max: 200 },
    { name: 'Mid Rail', value: 145, min: 60, max: 300 },
    { name: 'Bottom Rail', value: 90, min: 50, max: 300 },
    { name: 'Muntin', value: 30, min: 15, max: 80 },
    { name: 'Mid Rail Ratio', value: 0.41, unit: 'count', min: 0.25, max: 0.6 },
    { name: 'Slat Pitch', value: 30, min: 20, max: 80 },
    { name: 'Slat Gap', value: 9, min: 2, max: '[Slat Pitch] - 6' },
    { name: 'Slat', value: 10, min: 4, max: '[Leaf] - 10' },
    // Leaf extents.
    { name: 'Leaf X0', value: 0, expr: 'Frame + Gap', hidden: true },
    { name: 'Leaf X1', value: 0, expr: 'Width - Frame - Gap', hidden: true },
    { name: 'Leaf Z0', value: 0, expr: 'Undercut', hidden: true },
    { name: 'Leaf Z1', value: 0, expr: 'Height - Frame - Gap', hidden: true },
    { name: 'Leaf Width', value: 0, expr: '[Leaf X1] - [Leaf X0]', hidden: true },
    { name: 'Leaf Height', value: 0, expr: '[Leaf Z1] - [Leaf Z0]', hidden: true },
    // Columns between the stiles, split by the muntin.
    { name: 'Inner X0', value: 0, expr: '[Leaf X0] + Stile', hidden: true },
    { name: 'Inner X1', value: 0, expr: '[Leaf X1] - Stile', hidden: true },
    { name: 'Muntin X0', value: 0, expr: '([Inner X0] + [Inner X1]) / 2 - Muntin / 2', hidden: true },
    { name: 'Muntin X1', value: 0, expr: '[Muntin X0] + Muntin', hidden: true },
    // Mid rail: centred at Mid Rail Ratio of the leaf height (photo: 0.41), clamped so both bays stay at least 200 tall.
    {
      name: 'Mid Z0',
      value: 0,
      expr: '[Leaf Z0] + clamp([Mid Rail Ratio] * [Leaf Height] - [Mid Rail] / 2, [Bottom Rail] + 200, [Leaf Height] - [Top Rail] - [Mid Rail] - 200)',
      hidden: true,
    },
    { name: 'Mid Z1', value: 0, expr: '[Mid Z0] + [Mid Rail]', hidden: true },
    // Bays and slat arrays.
    { name: 'Upper Bay Z0', value: 0, expr: '[Mid Z1]', hidden: true },
    { name: 'Upper Bay Z1', value: 0, expr: '[Leaf Z1] - [Top Rail]', hidden: true },
    { name: 'Lower Bay Z0', value: 0, expr: '[Leaf Z0] + [Bottom Rail]', hidden: true },
    { name: 'Lower Bay Z1', value: 0, expr: '[Mid Z0]', hidden: true },
    { name: 'Upper Slats', value: 0, unit: 'count', expr: 'max(1, floor(([Upper Bay Z1] - [Upper Bay Z0]) / [Slat Pitch]))', hidden: true },
    { name: 'Lower Slats', value: 0, unit: 'count', expr: 'max(1, floor(([Lower Bay Z1] - [Lower Bay Z0]) / [Slat Pitch]))', hidden: true },
    { name: 'Upper Spacing', value: 0, expr: '([Upper Bay Z1] - [Upper Bay Z0]) / [Upper Slats]', hidden: true },
    { name: 'Lower Spacing', value: 0, expr: '([Lower Bay Z1] - [Lower Bay Z0]) / [Lower Slats]', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Cedar frame', color: '#c98f5e', roughness: 0.7 },
    { key: 'leaf', name: 'Cedar', color: '#e2ab7c', roughness: 0.65 },
    { key: 'slat', name: 'Cedar louvre', color: '#d49a69', roughness: 0.7 },
  ],
  parts: [
    // Frame: jambs full height, head between them. No threshold (door to floor).
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    // Leaf: stiles full leaf height, rails between them, muntins between rails.
    { name: 'Stile Hinge', material: 'leaf', x: ['[Leaf X0]', '[Inner X0]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Leaf Z0]', '[Leaf Z1]'], hinge: HINGE },
    { name: 'Stile Lock', material: 'leaf', x: ['[Inner X1]', '[Leaf X1]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Leaf Z0]', '[Leaf Z1]'], hinge: HINGE },
    { name: 'Rail Top', material: 'leaf', x: ['[Inner X0]', '[Inner X1]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Upper Bay Z1]', '[Leaf Z1]'], hinge: HINGE },
    { name: 'Rail Middle', material: 'leaf', x: ['[Inner X0]', '[Inner X1]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Mid Z0]', '[Mid Z1]'], hinge: HINGE },
    { name: 'Rail Bottom', material: 'leaf', x: ['[Inner X0]', '[Inner X1]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Leaf Z0]', '[Lower Bay Z0]'], hinge: HINGE },
    { name: 'Muntin Upper', material: 'leaf', x: ['[Muntin X0]', '[Muntin X1]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Upper Bay Z0]', '[Upper Bay Z1]'], hinge: HINGE },
    { name: 'Muntin Lower', material: 'leaf', x: ['[Muntin X0]', '[Muntin X1]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Lower Bay Z0]', '[Lower Bay Z1]'], hinge: HINGE },
    // Louvre slats: four columns, count from the bay height and pitch.
    slats('Slats Upper Left', ['[Inner X0]', '[Muntin X0]'], 'Upper'),
    slats('Slats Upper Right', ['[Muntin X1]', '[Inner X1]'], 'Upper'),
    slats('Slats Lower Left', ['[Inner X0]', '[Muntin X0]'], 'Lower'),
    slats('Slats Lower Right', ['[Muntin X1]', '[Inner X1]'], 'Lower'),
  ],
});
