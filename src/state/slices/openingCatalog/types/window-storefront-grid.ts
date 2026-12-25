import { defineOpeningType } from '../kit';

// Storefront grid of fixed lights, read from the photo: a perimeter frame in grey
// aluminium, two accented (orange) vertical mullions running full height between head
// and sill frame, and one horizontal transom split into one bar per bay between them.
// Three equal bays, two rows; the transom sits a little below mid height (about 45 %).
// The bay count is a variable because a storefront grows by adding bays; the row
// count stays at two (one transom), as in the photo.
export default defineOpeningType({
  id: 'window-storefront-grid',
  name: 'Window - Storefront Grid',
  kind: 'window',
  operation: 'fixed',
  nominal: { width: 3000, height: 2400, wallThickness: 200, sill: 100 },
  range: { width: [1200, 6000], height: [1200, 3000] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Storefront grid of fixed lights: three bays by two rows, two accented vertical mullions, one transom.',
  },
  variables: [
    { name: 'Frame', value: 45, min: 30, max: 100 },
    { name: 'Mullion', value: 50, min: 30, max: 120 },
    { name: 'Transom', value: 45, min: 30, max: 120 },
    { name: 'Frame Depth', value: 114, min: 50, max: 250 },
    { name: 'Glass', value: 24, min: 6, max: 40 },
    { name: 'Bays', value: 3, unit: 'count', min: 1, max: 'max(1, floor((Width - 90) / 400))' },
    { name: 'Transom At', value: 45, unit: 'count', min: 20, max: 80 },
    { name: 'Depth', value: 0, expr: 'min([Frame Depth], WallThickness)', hidden: true },
    { name: 'Glass T', value: 0, expr: 'min(Glass, [Depth] - 10)', hidden: true },
    { name: 'Bay', value: 0, expr: '(Width - 2 * Frame - (Bays - 1) * Mullion) / Bays', hidden: true },
    {
      name: 'Transom Z',
      value: 0,
      expr: 'clamp(Height * [Transom At] / 100 - Transom / 2, Frame + 100, Height - Frame - Transom - 100)',
      hidden: true,
    },
  ],
  materials: [
    { key: 'frame', name: 'Clear anodised aluminium', color: '#b4b8bc', roughness: 0.4, metalness: 0.6 },
    { key: 'mullion', name: 'Accent mullion (orange)', color: '#c2672a', roughness: 0.5, metalness: 0.3 },
    { name: 'Glass', key: 'glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
  ],
  parts: [
    // Perimeter: jambs full height, head and sill frame between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-[Depth] / 2', '[Depth] / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-[Depth] / 2', '[Depth] / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-[Depth] / 2', '[Depth] / 2'], z: ['Height - Frame', 'Height'] },
    { name: 'Sill Frame', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-[Depth] / 2', '[Depth] / 2'], z: [0, 'Frame'] },
    // Accented vertical mullions, continuous from sill frame to head.
    {
      name: 'Mullion',
      material: 'mullion',
      x: ['Frame + Bay', 'Frame + Bay + Mullion'],
      y: ['-[Depth] / 2', '[Depth] / 2'],
      z: ['Frame', 'Height - Frame'],
      array: { axis: 'x', count: 'Bays - 1', spacing: 'Bay + Mullion' },
    },
    // Transom: one bar per bay, fitted between jambs and mullions.
    {
      name: 'Transom',
      material: 'frame',
      x: ['Frame', 'Frame + Bay'],
      y: ['-[Depth] / 2', '[Depth] / 2'],
      z: ['[Transom Z]', '[Transom Z] + Transom'],
      array: { axis: 'x', count: 'Bays', spacing: 'Bay + Mullion' },
    },
    // Fixed lights, one per bay per row, centred in the frame depth.
    {
      name: 'Light Lower',
      material: 'glass',
      x: ['Frame', 'Frame + Bay'],
      y: ['-[Glass T] / 2', '[Glass T] / 2'],
      z: ['Frame', '[Transom Z]'],
      array: { axis: 'x', count: 'Bays', spacing: 'Bay + Mullion' },
    },
    {
      name: 'Light Upper',
      material: 'glass',
      x: ['Frame', 'Frame + Bay'],
      y: ['-[Glass T] / 2', '[Glass T] / 2'],
      z: ['[Transom Z] + Transom', 'Height - Frame'],
      array: { axis: 'x', count: 'Bays', spacing: 'Bay + Mullion' },
    },
  ],
  overhang: [],
});
