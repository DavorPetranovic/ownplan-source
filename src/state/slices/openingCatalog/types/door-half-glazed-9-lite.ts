import { defineOpeningType } from '../kit';

// Half-glazed fir door: nine lites (3 x 3) over two raised panels.
// Photo ratios (leaf height 2032, width 864): top rail 0.05 H, glazed zone 0.46 H,
// lock rail 0.088 H (its underside at 0.405 H), panels 0.30 H, bottom rail 0.107 H;
// stiles 0.12 W, centre mullion between the panels 0.11 W, glazing bars about 0.03 W.
// Rails, stiles, mullion and bars keep their section; lites and panels take up the change,
// and the lite grid stays 3 x 3 at every size (that is how the product is sold).

const HINGE = { about: ['[Leaf X0]', 'Leaf / 2'] as [string, string], angle: 'OpenAngle' };

export default defineOpeningType({
  id: 'door-half-glazed-9-lite',
  name: 'Door - Half Glazed 9 Lite',
  kind: 'door',
  operation: 'hinged',
  nominal: { width: 950, height: 2085, wallThickness: 110 },
  range: { width: [700, 1200], height: [1900, 2400] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Half-glazed fir door: nine-lite glazed top (3 x 3) over two raised panels, in a fir jamb.',
  },
  variables: [
    { name: 'Frame', value: 40, min: 25, max: 80 },
    { name: 'Leaf', value: 45, min: 35, max: 60 },
    { name: 'Gap', value: 3, min: 1, max: 6 },
    { name: 'Undercut', value: 10, min: 0, max: 25 },
    { name: 'Stile', value: 105, min: 60, max: 'Width / 6' },
    { name: 'Top Rail', value: 100, min: 60, max: 200 },
    { name: 'Lock Rail', value: 180, min: 100, max: 260 },
    { name: 'Bottom Rail', value: 220, min: 120, max: 300 },
    { name: 'Mullion', value: 95, min: 60, max: 140 },
    { name: 'Bar', value: 25, min: 15, max: 45 },
    { name: 'Glass', value: 6, min: 3, max: 24 },
    { name: 'Panel', value: 16, min: 10, max: 30 },
    { name: 'Raise', value: 6, min: 0, max: 12 },
    { name: 'Bevel', value: 40, min: 15, max: 60 },
    { name: 'Stop', value: 12, min: 8, max: 25 },
    { name: 'Stop Depth', value: 12, min: 8, max: 25 },
    { name: 'Lock Rail Ratio', value: 0.405, min: 0.3, max: 0.5 },

    // Leaf extents
    { name: 'Leaf X0', value: 0, expr: 'Frame + Gap', hidden: true },
    { name: 'Leaf X1', value: 0, expr: 'Width - Frame - Gap', hidden: true },
    { name: 'Leaf Z0', value: 0, expr: 'Undercut', hidden: true },
    { name: 'Leaf Z1', value: 0, expr: 'Height - Frame - Gap', hidden: true },
    { name: 'Leaf Width', value: 0, expr: '[Leaf X1] - [Leaf X0]', hidden: true },
    { name: 'Leaf Height', value: 0, expr: '[Leaf Z1] - [Leaf Z0]', hidden: true },

    // Lock rail: underside at a fixed share of the leaf, kept clear of the rails above and below
    {
      name: 'Lock Z0',
      value: 0,
      expr: '[Leaf Z0] + clamp([Lock Rail Ratio] * [Leaf Height], [Bottom Rail] + 150, [Leaf Height] - [Top Rail] - [Lock Rail] - 300)',
      hidden: true,
    },
    { name: 'Lock Z1', value: 0, expr: '[Lock Z0] + [Lock Rail]', hidden: true },

    // Glazed zone, three columns and three rows of lites
    { name: 'Glaze X0', value: 0, expr: '[Leaf X0] + Stile', hidden: true },
    { name: 'Glaze Z1', value: 0, expr: '[Leaf Z1] - [Top Rail]', hidden: true },
    { name: 'Lite Width', value: 0, expr: '([Leaf Width] - 2 * Stile - 2 * Bar) / 3', hidden: true },
    { name: 'Lite Height', value: 0, expr: '([Glaze Z1] - [Lock Z1] - 2 * Bar) / 3', hidden: true },
    { name: 'Lite Pitch X', value: 0, expr: '[Lite Width] + Bar', hidden: true },
    { name: 'Lite Pitch Z', value: 0, expr: '[Lite Height] + Bar', hidden: true },

    // Panel zone, two panels either side of the mullion
    { name: 'Panel Z0', value: 0, expr: '[Leaf Z0] + [Bottom Rail]', hidden: true },
    { name: 'Panel Width', value: 0, expr: '([Leaf Width] - 2 * Stile - Mullion) / 2', hidden: true },
    { name: 'Panel Pitch', value: 0, expr: '[Panel Width] + Mullion', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Fir jamb', color: '#d6b184', roughness: 0.65 },
    { key: 'leaf', name: 'Fir leaf', color: '#e3c49c', roughness: 0.6 },
    { key: 'glass', name: 'Glass', color: '#b8ccd6', opacity: 0.3, roughness: 0.05 },
  ],
  parts: [
    // Frame: jambs full height and full wall depth, head between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    // Door stops on the side away from the swing; the leaf closes against them.
    { name: 'Stop Left', material: 'frame', x: ['Frame', 'Frame + Stop'], y: ['-Leaf / 2 - [Stop Depth]', '-Leaf / 2'], z: [0, 'Height - Frame'] },
    { name: 'Stop Right', material: 'frame', x: ['Width - Frame - Stop', 'Width - Frame'], y: ['-Leaf / 2 - [Stop Depth]', '-Leaf / 2'], z: [0, 'Height - Frame'] },
    { name: 'Stop Head', material: 'frame', x: ['Frame + Stop', 'Width - Frame - Stop'], y: ['-Leaf / 2 - [Stop Depth]', '-Leaf / 2'], z: ['Height - Frame - Stop', 'Height - Frame'] },

    // Leaf: stiles full leaf height, rails between them.
    { name: 'Stile Left', material: 'leaf', x: ['[Leaf X0]', '[Leaf X0] + Stile'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Leaf Z0]', '[Leaf Z1]'], hinge: HINGE },
    { name: 'Stile Right', material: 'leaf', x: ['[Leaf X1] - Stile', '[Leaf X1]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Leaf Z0]', '[Leaf Z1]'], hinge: HINGE },
    { name: 'Top Rail', material: 'leaf', x: ['[Glaze X0]', '[Leaf X1] - Stile'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Glaze Z1]', '[Leaf Z1]'], hinge: HINGE },
    { name: 'Lock Rail', material: 'leaf', x: ['[Glaze X0]', '[Leaf X1] - Stile'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Lock Z0]', '[Lock Z1]'], hinge: HINGE },
    { name: 'Bottom Rail', material: 'leaf', x: ['[Glaze X0]', '[Leaf X1] - Stile'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Leaf Z0]', '[Panel Z0]'], hinge: HINGE },
    { name: 'Mullion', material: 'leaf', x: ['[Glaze X0] + [Panel Width]', '[Glaze X0] + [Panel Width] + Mullion'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Panel Z0]', '[Lock Z0]'], hinge: HINGE },

    // Glazing bars: two full-height verticals; the horizontals stop at them (three short pieces per row).
    {
      name: 'Bar Vertical', material: 'leaf',
      x: ['[Glaze X0] + [Lite Width]', '[Glaze X0] + [Lite Width] + Bar'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Lock Z1]', '[Glaze Z1]'],
      array: { axis: 'x', count: 2, spacing: '[Lite Pitch X]' }, hinge: HINGE,
    },
    {
      name: 'Bar Horizontal Lower', material: 'leaf',
      x: ['[Glaze X0]', '[Glaze X0] + [Lite Width]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Lock Z1] + [Lite Height]', '[Lock Z1] + [Lite Height] + Bar'],
      array: { axis: 'x', count: 3, spacing: '[Lite Pitch X]' }, hinge: HINGE,
    },
    {
      name: 'Bar Horizontal Upper', material: 'leaf',
      x: ['[Glaze X0]', '[Glaze X0] + [Lite Width]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Lock Z1] + 2 * [Lite Pitch Z] - Bar', '[Lock Z1] + 2 * [Lite Pitch Z]'],
      array: { axis: 'x', count: 3, spacing: '[Lite Pitch X]' }, hinge: HINGE,
    },

    // Nine lites, one arrayed part per row, glass centred in the leaf.
    {
      name: 'Lite Bottom Row', material: 'glass',
      x: ['[Glaze X0]', '[Glaze X0] + [Lite Width]'], y: ['-Glass / 2', 'Glass / 2'], z: ['[Lock Z1]', '[Lock Z1] + [Lite Height]'],
      array: { axis: 'x', count: 3, spacing: '[Lite Pitch X]' }, hinge: HINGE,
    },
    {
      name: 'Lite Middle Row', material: 'glass',
      x: ['[Glaze X0]', '[Glaze X0] + [Lite Width]'], y: ['-Glass / 2', 'Glass / 2'], z: ['[Lock Z1] + [Lite Pitch Z]', '[Lock Z1] + [Lite Pitch Z] + [Lite Height]'],
      array: { axis: 'x', count: 3, spacing: '[Lite Pitch X]' }, hinge: HINGE,
    },
    {
      name: 'Lite Top Row', material: 'glass',
      x: ['[Glaze X0]', '[Glaze X0] + [Lite Width]'], y: ['-Glass / 2', 'Glass / 2'], z: ['[Lock Z1] + 2 * [Lite Pitch Z]', '[Glaze Z1]'],
      array: { axis: 'x', count: 3, spacing: '[Lite Pitch X]' }, hinge: HINGE,
    },

    // Two raised panels: a thin core filling the opening, a raised field stepped proud on each face.
    // The sloped bevel between core and field cannot be drawn with boxes; it reads as a flat step.
    {
      name: 'Panel Core', material: 'leaf',
      x: ['[Glaze X0]', '[Glaze X0] + [Panel Width]'], y: ['-Panel / 2', 'Panel / 2'], z: ['[Panel Z0]', '[Lock Z0]'],
      array: { axis: 'x', count: 2, spacing: '[Panel Pitch]' }, hinge: HINGE,
    },
    {
      name: 'Panel Field Front', material: 'leaf',
      x: ['[Glaze X0] + Bevel', '[Glaze X0] + [Panel Width] - Bevel'], y: ['Panel / 2', 'Panel / 2 + max(Raise, 1)'], z: ['[Panel Z0] + Bevel', '[Lock Z0] - Bevel'],
      array: { axis: 'x', count: 2, spacing: '[Panel Pitch]' }, hinge: HINGE,
    },
    {
      name: 'Panel Field Back', material: 'leaf',
      x: ['[Glaze X0] + Bevel', '[Glaze X0] + [Panel Width] - Bevel'], y: ['-Panel / 2 - max(Raise, 1)', '-Panel / 2'], z: ['[Panel Z0] + Bevel', '[Lock Z0] - Bevel'],
      array: { axis: 'x', count: 2, spacing: '[Panel Pitch]' }, hinge: HINGE,
    },
  ],
});
