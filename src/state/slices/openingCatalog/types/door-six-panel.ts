import { defineOpeningType } from '../kit';

// Six-panel interior door: two short top panels, two tall middle panels, two medium bottom
// panels, read from the photo as fractions of the free panel height (212 : 588 : 552).
// Stiles, mullions and rails keep their section; the panels take any change in size.
// Each panel is a recessed board with a raised field on both faces (stepped, no bevel).

const HINGE = { about: ['[Leaf X0]', 'Leaf / 2'] as [string, string], angle: 'OpenAngle' };
const FY = ['-Leaf / 2', 'Leaf / 2'] as [string, string];

export default defineOpeningType({
  id: 'door-six-panel',
  name: 'Door - Six Panel Interior',
  kind: 'door',
  operation: 'hinged',
  nominal: { width: 880, height: 2080, wallThickness: 110 },
  range: { width: [600, 1200], height: [1900, 2700] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'White moulded six-panel interior slab: two small top panels, two tall middle, two medium bottom; frame and stops added.',
  },
  variables: [
    { name: 'Frame', value: 30, min: 18, max: 60 },
    { name: 'Stop', value: 12, min: 6, max: 25 },
    { name: 'Gap', value: 3, min: 1, max: 6 },
    { name: 'Undercut', value: 10, min: 0, max: 25 },
    { name: 'Leaf', value: 35, min: 32, max: 50 },
    { name: 'Stile', value: 100, min: 60, max: 'min(150, ([Leaf Width] - Mullion) / 2 - 100)' }, // each panel keeps 100
    { name: 'Mullion', value: 115, min: 60, max: 160 },
    { name: 'Top Rail', value: 110, min: 70, max: 160 },
    { name: 'Cross Rail', value: 125, min: 70, max: 180 },
    { name: 'Lock Rail', value: 190, min: 100, max: 250 },
    { name: 'Bottom Rail', value: 260, min: 120, max: 320 },
    { name: 'Recess', value: 8, min: 4, max: 12 },
    { name: 'Field Inset', value: 35, min: 15, max: 'min(60, ([Panel Width] - 30) / 2)' },
    { name: 'Raise', value: 5, min: 2, max: 'Recess - 1' },
    { name: 'Panel', value: 0, expr: 'Leaf - 2 * Recess', hidden: true },
    { name: 'Leaf X0', value: 0, expr: 'Frame + Gap', hidden: true },
    { name: 'Leaf X1', value: 0, expr: 'Width - Frame - Gap', hidden: true },
    { name: 'Leaf Z1', value: 0, expr: 'Height - Frame - Gap', hidden: true },
    { name: 'Leaf Width', value: 0, expr: '[Leaf X1] - [Leaf X0]', hidden: true },
    { name: 'Leaf Height', value: 0, expr: '[Leaf Z1] - Undercut', hidden: true },
    { name: 'Panel Width', value: 0, expr: 'max(40, ([Leaf Width] - 2 * Stile - Mullion) / 2)', hidden: true },
    {
      name: 'Free Height',
      value: 0,
      expr: 'max(300, [Leaf Height] - [Top Rail] - [Cross Rail] - [Lock Rail] - [Bottom Rail])',
      hidden: true,
    },
    { name: 'Top Panel', value: 0, expr: '[Free Height] * 0.157', hidden: true },
    { name: 'Middle Panel', value: 0, expr: '[Free Height] * 0.435', hidden: true },
    { name: 'Bottom Panel', value: 0, expr: '[Free Height] - [Top Panel] - [Middle Panel]', hidden: true },
    // Rail levels, bottom to top.
    { name: 'Z Bottom Panel', value: 0, expr: 'Undercut + [Bottom Rail]', hidden: true },
    { name: 'Z Lock Rail', value: 0, expr: '[Z Bottom Panel] + [Bottom Panel]', hidden: true },
    { name: 'Z Middle Panel', value: 0, expr: '[Z Lock Rail] + [Lock Rail]', hidden: true },
    { name: 'Z Cross Rail', value: 0, expr: '[Z Middle Panel] + [Middle Panel]', hidden: true },
    { name: 'Z Top Panel', value: 0, expr: '[Z Cross Rail] + [Cross Rail]', hidden: true },
    { name: 'Z Top Rail', value: 0, expr: '[Z Top Panel] + [Top Panel]', hidden: true },
    // Panel columns: left panel starts after the stile, right one a panel plus a mullion later.
    { name: 'Panel X0', value: 0, expr: '[Leaf X0] + Stile', hidden: true },
    { name: 'Panel Step', value: 0, expr: '[Panel Width] + Mullion', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Painted pine frame', color: '#f1f0ec', roughness: 0.55 },
    { key: 'leaf', name: 'Primed white moulded leaf', color: '#f7f7f5', roughness: 0.7 },
  ],
  parts: [
    // Frame: jambs full height, head between them, stops on the -Y side of the leaf.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    { name: 'Stop Left', material: 'frame', x: ['Frame', 'Frame + Stop'], y: ['-Leaf / 2 - Stop', '-Leaf / 2'], z: [0, 'Height - Frame'] },
    { name: 'Stop Right', material: 'frame', x: ['Width - Frame - Stop', 'Width - Frame'], y: ['-Leaf / 2 - Stop', '-Leaf / 2'], z: [0, 'Height - Frame'] },
    {
      name: 'Stop Head',
      material: 'frame',
      x: ['Frame + Stop', 'Width - Frame - Stop'],
      y: ['-Leaf / 2 - Stop', '-Leaf / 2'],
      z: ['Height - Frame - Stop', 'Height - Frame'],
    },

    // Leaf: stiles full leaf height, rails between them, mullions between rails.
    { name: 'Stile Hinge', material: 'leaf', x: ['[Leaf X0]', '[Leaf X0] + Stile'], y: FY, z: ['Undercut', '[Leaf Z1]'], hinge: HINGE },
    { name: 'Stile Lock', material: 'leaf', x: ['[Leaf X1] - Stile', '[Leaf X1]'], y: FY, z: ['Undercut', '[Leaf Z1]'], hinge: HINGE },
    { name: 'Rail Bottom', material: 'leaf', x: ['[Panel X0]', '[Leaf X1] - Stile'], y: FY, z: ['Undercut', '[Z Bottom Panel]'], hinge: HINGE },
    { name: 'Rail Lock', material: 'leaf', x: ['[Panel X0]', '[Leaf X1] - Stile'], y: FY, z: ['[Z Lock Rail]', '[Z Middle Panel]'], hinge: HINGE },
    { name: 'Rail Cross', material: 'leaf', x: ['[Panel X0]', '[Leaf X1] - Stile'], y: FY, z: ['[Z Cross Rail]', '[Z Top Panel]'], hinge: HINGE },
    { name: 'Rail Top', material: 'leaf', x: ['[Panel X0]', '[Leaf X1] - Stile'], y: FY, z: ['[Z Top Rail]', '[Leaf Z1]'], hinge: HINGE },
    {
      name: 'Mullion Bottom',
      material: 'leaf',
      x: ['[Panel X0] + [Panel Width]', '[Panel X0] + [Panel Step]'],
      y: FY,
      z: ['[Z Bottom Panel]', '[Z Lock Rail]'],
      hinge: HINGE,
    },
    {
      name: 'Mullion Middle',
      material: 'leaf',
      x: ['[Panel X0] + [Panel Width]', '[Panel X0] + [Panel Step]'],
      y: FY,
      z: ['[Z Middle Panel]', '[Z Cross Rail]'],
      hinge: HINGE,
    },
    {
      name: 'Mullion Top',
      material: 'leaf',
      x: ['[Panel X0] + [Panel Width]', '[Panel X0] + [Panel Step]'],
      y: FY,
      z: ['[Z Top Panel]', '[Z Top Rail]'],
      hinge: HINGE,
    },

    // Panels: recessed boards, two per row (array along X), each with a raised field on both faces.
    ...([
      ['Bottom', '[Z Bottom Panel]', '[Z Lock Rail]'],
      ['Middle', '[Z Middle Panel]', '[Z Cross Rail]'],
      ['Top', '[Z Top Panel]', '[Z Top Rail]'],
    ] as const).flatMap(([row, z0, z1]) => [
      {
        name: `Panel ${row}`,
        material: 'leaf',
        x: ['[Panel X0]', '[Panel X0] + [Panel Width]'] as [string, string],
        y: ['-Panel / 2', 'Panel / 2'] as [string, string],
        z: [z0, z1] as [string, string],
        array: { axis: 'x' as const, count: 2, spacing: '[Panel Step]' },
        hinge: HINGE,
      },
      ...([
        ['Front', 'Panel / 2', 'Panel / 2 + Raise'],
        ['Back', '-Panel / 2 - Raise', '-Panel / 2'],
      ] as const).map(([face, y0, y1]) => ({
        name: `Field ${row} ${face}`,
        material: 'leaf',
        x: ['[Panel X0] + [Field Inset]', '[Panel X0] + [Panel Width] - [Field Inset]'] as [string, string],
        y: [y0, y1] as [string, string],
        z: [`${z0} + [Field Inset]`, `${z1} - [Field Inset]`] as [string, string],
        array: { axis: 'x' as const, count: 2, spacing: '[Panel Step]' },
        hinge: HINGE,
      })),
    ]),
  ],
});
