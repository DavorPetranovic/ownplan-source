import { defineOpeningType } from '../kit';

/**
 * Worked example (not registered): glass louvres held by aluminium clips,
 * every blade turned about its own horizontal centre line. One tilted,
 * arrayed part per blade row: copy i tilts about the line shifted i * Pitch
 * up, so the blades open together and stay one Pitch apart.
 */
export default defineOpeningType({
  id: 'example-louvre-window',
  name: 'Example - Glass Louvre Window',
  kind: 'window',
  operation: 'louvre',
  nominal: { width: 900, height: 1200, wallThickness: 110, sill: 900 },
  range: { width: [400, 1500], height: [400, 2400] },
  source: { page: 'none (worked example)', note: 'Glass louvre blades in aluminium clips, turned open.' },
  variables: [
    // A window declares OpenAngle to have one; sections and elevations draw it at 0 (blades shut, edge to edge).
    { name: 'OpenAngle', value: 35, unit: 'deg', min: 0, max: 80 },
    { name: 'Frame', value: 40, min: 25, max: 80 },
    { name: 'Blade', value: 6, min: 4, max: 12 },
    { name: 'Blade Target', value: 100, min: 60, max: 200 },
    { name: 'Clip', value: 18, min: 10, max: 40 },
    { name: 'Blades', value: 1, unit: 'count', expr: 'max(1, round((Height - 2 * Frame) / [Blade Target]))', hidden: true },
    { name: 'Pitch', value: 0, expr: '(Height - 2 * Frame) / Blades', hidden: true },
  ],
  materials: [
    { key: 'alu', name: 'Anodised aluminium', color: '#b9bcbf', roughness: 0.4, metalness: 0.6 },
    { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
  ],
  parts: [
    { name: 'Jamb Left', material: 'alu', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'alu', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'alu', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    { name: 'Sill', material: 'alu', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Frame'] },
    // Copy 0 is the lowest blade, Pitch high, turned about its centre line (y = 0, z = Frame + Pitch / 2).
    {
      name: 'Blade',
      material: 'glass',
      x: ['Frame + 3', 'Width - Frame - 3'],
      y: ['-Blade / 2', 'Blade / 2'],
      z: ['Frame', 'Frame + Pitch'],
      tilt: { axis: 'x', at: [0, 'Frame + Pitch / 2'], angle: 'OpenAngle' },
      array: { axis: 'z', count: 'Blades', spacing: 'Pitch' },
    },
    // The clips turn about the same line as their blade.
    {
      name: 'Clip Left',
      material: 'alu',
      x: ['Frame', 'Frame + Clip'],
      y: [-10, 10],
      z: ['Frame + Pitch / 2 - 15', 'Frame + Pitch / 2 + 15'],
      tilt: { axis: 'x', at: [0, 'Frame + Pitch / 2'], angle: 'OpenAngle' },
      array: { axis: 'z', count: 'Blades', spacing: 'Pitch' },
    },
    {
      name: 'Clip Right',
      material: 'alu',
      x: ['Width - Frame - Clip', 'Width - Frame'],
      y: [-10, 10],
      z: ['Frame + Pitch / 2 - 15', 'Frame + Pitch / 2 + 15'],
      tilt: { axis: 'x', at: [0, 'Frame + Pitch / 2'], angle: 'OpenAngle' },
      array: { axis: 'z', count: 'Blades', spacing: 'Pitch' },
    },
  ],
});
