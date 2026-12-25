import { defineOpeningType } from '../kit';

// Four-bay fixed window with a transom light over each bay, each transom split
// into two lites by a vertical glazing bar. White painted frame and mullions,
// wide white exterior trim (casing) and a sill nosing.
//
// Read from the photo (frame outline about 260 x 228 px):
// - four equal bays, mullions running sill to head, about 3 % of the width;
// - transom light about 17.5 % of the height, its bar sitting between the mullions;
// - each transom light split in two equal lites by one thin vertical bar;
// - bottom rail a little heavier than the head and jambs;
// - exterior casing about 5 % of the width on both sides and over the head.
export default defineOpeningType({
  id: 'window-four-bay-transom',
  name: 'Window - Four Bay with Transoms',
  kind: 'window',
  operation: 'fixed',
  nominal: { width: 2800, height: 2400, wallThickness: 110, sill: 500 },
  range: { width: [1200, 4000], height: [1200, 2900] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Four-bay window with a tall pane in each bay and a two-lite transom light above each.',
  },
  variables: [
    { name: 'Frame', value: 70, min: 40, max: 120 },
    { name: 'Bottom Rail', value: 90, min: 40, max: 160 },
    { name: 'Mullion', value: 80, min: 40, max: 150 },
    { name: 'Transom Bar', value: 70, min: 40, max: 150 },
    { name: 'Lite Bar', value: 35, min: 15, max: 80 },
    { name: 'Bays', value: 4, unit: 'count', min: 1, max: 'max(1, floor((Width - 2 * Frame) / 350))' },
    { name: 'Transom Ratio', value: 0.17, unit: 'count', min: 0.08, max: 0.3 },
    { name: 'Casing', value: 120, min: 20, max: 250 },
    { name: 'Glass', value: 10, min: 4, max: 24 },
    { name: 'Nosing', value: 40, min: 0, max: 100 },
    { name: 'Transom Light', value: 0, expr: 'clamp(Height * [Transom Ratio], 200, 550)', hidden: true },
    { name: 'Bay Width', value: 0, expr: '(Width - 2 * Frame - (Bays - 1) * Mullion) / Bays', hidden: true },
    { name: 'Bay Pitch', value: 0, expr: '[Bay Width] + Mullion', hidden: true },
    { name: 'Lite Width', value: 0, expr: '([Bay Width] - [Lite Bar]) / 2', hidden: true },
    { name: 'Transom Top', value: 0, expr: 'Height - Frame', hidden: true },
    { name: 'Transom Base', value: 0, expr: 'Height - Frame - [Transom Light]', hidden: true },
    { name: 'Pane Top', value: 0, expr: '[Transom Base] - [Transom Bar]', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'White painted frame', color: '#f4f4f1', roughness: 0.5 },
    { key: 'trim', name: 'White exterior trim', color: '#eceae5', roughness: 0.7 },
    { key: 'glass', name: 'Glass', color: '#8fb3c9', opacity: 0.3, roughness: 0.05 },
    { key: 'sill', name: 'Painted sill', color: '#e2e0da', roughness: 0.7 },
  ],
  parts: [
    // Outer frame: jambs full height, head and bottom rail between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    { name: 'Bottom Rail', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, '[Bottom Rail]'] },
    // Mullions run from the bottom rail to the head; the bay count multiplies them.
    {
      name: 'Mullion',
      material: 'frame',
      x: ['Frame + [Bay Width]', 'Frame + [Bay Width] + Mullion'],
      y: ['-WallThickness / 2', 'WallThickness / 2'],
      z: ['[Bottom Rail]', 'Height - Frame'],
      array: { axis: 'x', count: 'Bays - 1', spacing: '[Bay Pitch]' },
    },
    // Transom bar in each bay, between the mullions.
    {
      name: 'Transom Bar',
      material: 'frame',
      x: ['Frame', 'Frame + [Bay Width]'],
      y: ['-WallThickness / 2', 'WallThickness / 2'],
      z: ['[Pane Top]', '[Transom Base]'],
      array: { axis: 'x', count: 'Bays', spacing: '[Bay Pitch]' },
    },
    // Tall pane in each bay.
    {
      name: 'Pane',
      material: 'glass',
      x: ['Frame', 'Frame + [Bay Width]'],
      y: ['-Glass / 2', 'Glass / 2'],
      z: ['[Bottom Rail]', '[Pane Top]'],
      array: { axis: 'x', count: 'Bays', spacing: '[Bay Pitch]' },
    },
    // Transom light: two lites per bay either side of a thin vertical bar.
    {
      name: 'Transom Lite Left',
      material: 'glass',
      x: ['Frame', 'Frame + [Lite Width]'],
      y: ['-Glass / 2', 'Glass / 2'],
      z: ['[Transom Base]', '[Transom Top]'],
      array: { axis: 'x', count: 'Bays', spacing: '[Bay Pitch]' },
    },
    {
      name: 'Lite Bar',
      material: 'frame',
      x: ['Frame + [Lite Width]', 'Frame + [Lite Width] + [Lite Bar]'],
      y: [-20, 20],
      z: ['[Transom Base]', '[Transom Top]'],
      array: { axis: 'x', count: 'Bays', spacing: '[Bay Pitch]' },
    },
    {
      name: 'Transom Lite Right',
      material: 'glass',
      x: ['Frame + [Lite Width] + [Lite Bar]', 'Frame + [Bay Width]'],
      y: ['-Glass / 2', 'Glass / 2'],
      z: ['[Transom Base]', '[Transom Top]'],
      array: { axis: 'x', count: 'Bays', spacing: '[Bay Pitch]' },
    },
    // Exterior trim on the +Y face: side casings stand on the sill nosing, head casing spans over them.
    { name: 'Casing Left', material: 'trim', x: ['-Casing', 0], y: ['WallThickness / 2', 'WallThickness / 2 + 20'], z: [0, 'Height'] },
    { name: 'Casing Right', material: 'trim', x: ['Width', 'Width + Casing'], y: ['WallThickness / 2', 'WallThickness / 2 + 20'], z: [0, 'Height'] },
    { name: 'Casing Head', material: 'trim', x: ['-Casing', 'Width + Casing'], y: ['WallThickness / 2', 'WallThickness / 2 + 20'], z: ['Height', 'Height + Casing'] },
    { name: 'Sill Nosing', material: 'sill', x: ['-Casing - Nosing', 'Width + Casing + Nosing'], y: [0, 'WallThickness / 2 + Nosing'], z: [-35, 0] },
  ],
  overhang: ['Casing Left', 'Casing Right', 'Casing Head', 'Sill Nosing'],
});
