/**
 * Double entry door with sidelights and a transom, read from a product photo
 * (dark painted solid wood). One unit fills the hole:
 *
 *   - outer frame (jambs, head, threshold), a transom bar at door head height and
 *     two mullions that run from the threshold to the head, splitting the unit into
 *     sidelight | double door | sidelight below and three transom bays above;
 *   - two leaves, each: outer and meeting stiles, top rail, lock rail, bottom rail,
 *     one flat panel below with a raised field, a glazed area above with a fixed
 *     three rows of lites and a variable number of columns (3 in the photo);
 *   - sidelights: a narrow fixed sash with Side Rows lites stacked (4 in the photo);
 *   - transom: one lite over each sidelight, and over the doors a row of lites whose
 *     count follows the door zone width (7 in the photo, about 240 mm each).
 *
 * Proportions from the photo (unit about 270 x 315 px, so about 9.2 mm per px at
 * 2500 x 2900): frame 8 px, sidelight 32 px, mullion 6 px, transom lights 37 px,
 * leaf stile 10 px, bottom rail 22 px, panel 38 px, lock rail 12 px.
 *
 * Widths: sidelights, mullions, stiles and bars keep their size; the two leaves
 * take the width change. Heights: rails keep their size; the panel grows slowly
 * (15 % of the door height, clamped) and the glass takes the rest.
 */
import { defineOpeningType, type CatalogPart } from '../kit';

type Hinge = NonNullable<CatalogPart['hinge']>;
const LEFT_HINGE: Hinge = { about: ['[Door Left]', 'Leaf / 2'], angle: 'OpenAngle' };
const RIGHT_HINGE: Hinge = { about: ['[Door Right]', 'Leaf / 2'], angle: '-OpenAngle' };

/** The parts of one leaf. x0 is the leaf's left edge; meeting is the side of the meeting stile. */
function leafParts(side: 'Left' | 'Right'): CatalogPart[] {
  const x0 = side === 'Left' ? '[Door Left]' : '([Door Right] - [Leaf Width])';
  const x1 = side === 'Left' ? '([Door Left] + [Leaf Width])' : '[Door Right]';
  const hinge = side === 'Left' ? LEFT_HINGE : RIGHT_HINGE;
  const inL = `${x0} + Stile`;
  const inR = `${x1} - Stile`;
  // Meeting stile centre line, where the handle sits.
  const mc = side === 'Left' ? `${x1} - Stile / 2` : `${x0} + Stile / 2`;
  const leafY: [string, string] = ['-Leaf / 2', 'Leaf / 2'];
  const n = (s: string) => `${s} ${side}`;
  const bar = (row: number, z0: string, z1: string): CatalogPart => ({
    name: n(`Glazing Bar Vertical Row ${row}`),
    material: 'leaf',
    x: [`${inL} + [Column Pitch] - Bar / 2`, `${inL} + [Column Pitch] + Bar / 2`],
    y: ['-[Bar Depth] / 2', '[Bar Depth] / 2'],
    z: [z0, z1],
    array: { axis: 'x', count: '[Lite Columns] - 1', spacing: '[Column Pitch]' },
    hinge,
  });
  return [
    { name: n('Stile Outer'), material: 'leaf', x: side === 'Left' ? [x0, inL] : [inR, x1], y: leafY, z: ['Threshold', '[Door Top]'], hinge },
    { name: n('Stile Meeting'), material: 'leaf', x: side === 'Left' ? [inR, x1] : [x0, inL], y: leafY, z: ['Threshold', '[Door Top]'], hinge },
    { name: n('Rail Top'), material: 'leaf', x: [inL, inR], y: leafY, z: ['[Glass Top]', '[Door Top]'], hinge },
    { name: n('Rail Lock'), material: 'leaf', x: [inL, inR], y: leafY, z: ['[Panel Top]', '[Glass Bottom]'], hinge },
    { name: n('Rail Bottom'), material: 'leaf', x: [inL, inR], y: leafY, z: ['Threshold', 'Threshold + [Bottom Rail]'], hinge },
    { name: n('Panel'), material: 'leaf', x: [inL, inR], y: ['-Panel / 2', 'Panel / 2'], z: ['Threshold + [Bottom Rail]', '[Panel Top]'], hinge },
    {
      name: n('Panel Field'),
      material: 'leaf',
      x: [`${inL} + [Field Inset]`, `${inR} - [Field Inset]`],
      y: ['Panel / 2', 'Panel / 2 + 8'],
      z: ['Threshold + [Bottom Rail] + [Field Inset]', '[Panel Top] - [Field Inset]'],
      hinge,
    },
    { name: n('Glass'), material: 'glass', x: [inL, inR], y: ['-Glass / 2', 'Glass / 2'], z: ['[Glass Bottom]', '[Glass Top]'], hinge },
    // Two horizontal bars run the full glass width; vertical bars stop at them, row by row.
    {
      name: n('Glazing Bar Horizontal'),
      material: 'leaf',
      x: [inL, inR],
      y: ['-[Bar Depth] / 2', '[Bar Depth] / 2'],
      z: ['[Glass Bottom] + [Row Pitch] - Bar / 2', '[Glass Bottom] + [Row Pitch] + Bar / 2'],
      array: { axis: 'z', count: 2, spacing: '[Row Pitch]' },
      hinge,
    },
    bar(1, '[Glass Bottom]', '[Glass Bottom] + [Row Pitch] - Bar / 2'),
    bar(2, '[Glass Bottom] + [Row Pitch] + Bar / 2', '[Glass Bottom] + 2 * [Row Pitch] - Bar / 2'),
    bar(3, '[Glass Bottom] + 2 * [Row Pitch] + Bar / 2', '[Glass Top]'),
    // Handleset on the exterior face of the meeting stile: back plate, two standoffs, a vertical pull.
    { name: n('Handle Plate'), material: 'hardware', x: [`${mc} - 20`, `${mc} + 20`], y: ['Leaf / 2', 'Leaf / 2 + 8'], z: [880, 1260], hinge },
    {
      name: n('Handle Standoff'),
      material: 'hardware',
      x: [`${mc} - 8`, `${mc} + 8`],
      y: ['Leaf / 2 + 8', 'Leaf / 2 + 40'],
      z: [960, 985],
      array: { axis: 'z', count: 2, spacing: 215 },
      hinge,
    },
    { name: n('Handle Pull'), material: 'hardware', x: [`${mc} - 10`, `${mc} + 10`], y: ['Leaf / 2 + 40', 'Leaf / 2 + 58'], z: [940, 1220], hinge },
  ];
}

const SIDE_SPACING = 'Width - 2 * Frame - Sidelight';
const SIDE_IN_L = 'Frame + [Side Stile]';
const SIDE_IN_R = 'Frame + Sidelight - [Side Stile]';

function sideBars(side: 'Left' | 'Right'): CatalogPart {
  const shift = side === 'Left' ? '' : ` + ${SIDE_SPACING}`;
  return {
    name: `Sidelight Bar ${side}`,
    material: 'leaf',
    x: [`${SIDE_IN_L}${shift}`, `${SIDE_IN_R}${shift}`],
    y: ['-[Bar Depth] / 2', '[Bar Depth] / 2'],
    z: ['[Side Glass Bottom] + [Side Pitch] - Bar / 2', '[Side Glass Bottom] + [Side Pitch] + Bar / 2'],
    array: { axis: 'z', count: '[Side Rows] - 1', spacing: '[Side Pitch]' },
  };
}

export default defineOpeningType({
  id: 'door-entry-sidelights-transom',
  name: 'Door - Double Entry, Sidelights and Transom',
  kind: 'door',
  operation: 'double',
  nominal: { width: 2500, height: 2900, wallThickness: 110 },
  range: { width: [1700, 4000], height: [2400, 3200] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Dark painted solid wood double entry door, 9 lites over a panel per leaf, 4-lite sidelights, transom row of 7 lites over the doors plus one over each sidelight.',
  },
  variables: [
    { name: 'Frame', value: 70, min: 40, max: 150 },
    { name: 'Threshold', value: 20, min: 10, max: 60 },
    { name: 'Sidelight', value: 300, min: 150, max: 'min(600, (Width - 2 * Frame - 2 * Mullion - Gap - 600) / 2)' }, // each leaf keeps 300 (Stile follows the leaf)
    { name: 'Mullion', value: 60, min: 40, max: 150 },
    { name: 'Transom', value: 340, min: 150, max: 700 },
    { name: 'Transom Bar', value: 70, min: 40, max: 150 },
    { name: 'Transom Lite Width', value: 240, min: 120, max: 600 },
    { name: 'Leaf', value: 50, min: 35, max: 70 },
    { name: 'Stile', value: 100, min: 60, max: 'min(180, ([Leaf Width] - 60) / 2 - [Field Inset])' },
    { name: 'Top Rail', value: 150, min: 60, max: 250 },
    { name: 'Lock Rail', value: 110, min: 60, max: 250 },
    { name: 'Bottom Rail', value: 220, min: 100, max: 350 },
    { name: 'Bar', value: 30, min: 15, max: 60 },
    { name: 'Lite Columns', value: 3, unit: 'count', min: 1, max: 5 },
    { name: 'Side Stile', value: 50, min: 30, max: 'min(120, (Sidelight - 60) / 2)' },
    { name: 'Side Rail', value: 150, min: 50, max: 250 },
    { name: 'Side Bottom', value: 200, min: 60, max: 350 },
    { name: 'Side Rows', value: 4, unit: 'count', min: 1, max: 8 },
    { name: 'Glass', value: 10, min: 4, max: 24 },
    { name: 'Panel', value: 30, min: 15, max: 40 },
    { name: 'Gap', value: 4, min: 2, max: 10 },
    { name: 'Field Inset', value: 50, min: 20, max: 100, hidden: true },
    { name: 'Bar Depth', value: 0, expr: 'Leaf - 16', hidden: true },
    { name: 'Door Top', value: 0, expr: 'Height - Frame - Transom - [Transom Bar]', hidden: true },
    { name: 'Door Left', value: 0, expr: 'Frame + Sidelight + Mullion', hidden: true },
    { name: 'Door Right', value: 0, expr: 'Width - [Door Left]', hidden: true },
    { name: 'Door Zone', value: 0, expr: 'Width - 2 * [Door Left]', hidden: true },
    { name: 'Leaf Width', value: 0, expr: '([Door Zone] - Gap) / 2', hidden: true },
    { name: 'Panel Top', value: 0, expr: 'Threshold + [Bottom Rail] + clamp(0.15 * ([Door Top] - Threshold), 250, 550)', hidden: true },
    { name: 'Glass Bottom', value: 0, expr: '[Panel Top] + [Lock Rail]', hidden: true },
    { name: 'Glass Top', value: 0, expr: '[Door Top] - [Top Rail]', hidden: true },
    { name: 'Row Pitch', value: 0, expr: '([Glass Top] - [Glass Bottom]) / 3', hidden: true },
    { name: 'Column Pitch', value: 0, expr: '([Leaf Width] - 2 * Stile) / [Lite Columns]', hidden: true },
    { name: 'Side Glass Bottom', value: 0, expr: 'Threshold + [Side Bottom]', hidden: true },
    { name: 'Side Pitch', value: 0, expr: '([Door Top] - [Side Rail] - [Side Glass Bottom]) / [Side Rows]', hidden: true },
    { name: 'Transom Bottom', value: 0, expr: '[Door Top] + [Transom Bar]', hidden: true },
    { name: 'Transom Lites', value: 0, unit: 'count', expr: 'max(1, round([Door Zone] / [Transom Lite Width]))', hidden: true },
    { name: 'Transom Pitch', value: 0, expr: '[Door Zone] / [Transom Lites]', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Black painted frame', color: '#1b1c1e', roughness: 0.55 },
    { key: 'leaf', name: 'Black painted wood', color: '#232427', roughness: 0.5 },
    { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
    { key: 'hardware', name: 'Satin nickel', color: '#9a9c9e', roughness: 0.3, metalness: 0.85 },
  ],
  parts: [
    // Outer frame: jambs full height, head and threshold between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    { name: 'Threshold', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Threshold'] },
    { name: 'Transom Bar', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['[Door Top]', '[Transom Bottom]'] },
    // Mullions between sidelights and doors, below and above the transom bar (copy 1 = right).
    {
      name: 'Mullion Lower',
      material: 'frame',
      x: ['Frame + Sidelight', '[Door Left]'],
      y: ['-WallThickness / 2', 'WallThickness / 2'],
      z: ['Threshold', '[Door Top]'],
      array: { axis: 'x', count: 2, spacing: '[Door Zone] + Mullion' },
    },
    {
      name: 'Mullion Upper',
      material: 'frame',
      x: ['Frame + Sidelight', '[Door Left]'],
      y: ['-WallThickness / 2', 'WallThickness / 2'],
      z: ['[Transom Bottom]', 'Height - Frame'],
      array: { axis: 'x', count: 2, spacing: '[Door Zone] + Mullion' },
    },
    // Transom glazing: one lite over each sidelight, a row of lites over the doors.
    {
      name: 'Transom Side Glass',
      material: 'glass',
      x: ['Frame', 'Frame + Sidelight'],
      y: ['-Glass / 2', 'Glass / 2'],
      z: ['[Transom Bottom]', 'Height - Frame'],
      array: { axis: 'x', count: 2, spacing: SIDE_SPACING },
    },
    { name: 'Transom Glass', material: 'glass', x: ['[Door Left]', '[Door Right]'], y: ['-Glass / 2', 'Glass / 2'], z: ['[Transom Bottom]', 'Height - Frame'] },
    {
      name: 'Transom Glazing Bar',
      material: 'leaf',
      x: ['[Door Left] + [Transom Pitch] - Bar / 2', '[Door Left] + [Transom Pitch] + Bar / 2'],
      y: ['-[Bar Depth] / 2', '[Bar Depth] / 2'],
      z: ['[Transom Bottom]', 'Height - Frame'],
      array: { axis: 'x', count: '[Transom Lites] - 1', spacing: '[Transom Pitch]' },
    },
    // Sidelight sashes (copy 0 = left, copy 1 = right).
    {
      name: 'Sidelight Stile Outer',
      material: 'leaf',
      x: ['Frame', SIDE_IN_L],
      y: ['-Leaf / 2', 'Leaf / 2'],
      z: ['Threshold', '[Door Top]'],
      array: { axis: 'x', count: 2, spacing: 'Width - 2 * Frame - [Side Stile]' },
    },
    {
      name: 'Sidelight Stile Inner',
      material: 'leaf',
      x: [SIDE_IN_R, 'Frame + Sidelight'],
      y: ['-Leaf / 2', 'Leaf / 2'],
      z: ['Threshold', '[Door Top]'],
      array: { axis: 'x', count: 2, spacing: 'Width - 2 * Frame - 2 * Sidelight + [Side Stile]' },
    },
    {
      name: 'Sidelight Rail Top',
      material: 'leaf',
      x: [SIDE_IN_L, SIDE_IN_R],
      y: ['-Leaf / 2', 'Leaf / 2'],
      z: ['[Door Top] - [Side Rail]', '[Door Top]'],
      array: { axis: 'x', count: 2, spacing: SIDE_SPACING },
    },
    {
      name: 'Sidelight Rail Bottom',
      material: 'leaf',
      x: [SIDE_IN_L, SIDE_IN_R],
      y: ['-Leaf / 2', 'Leaf / 2'],
      z: ['Threshold', '[Side Glass Bottom]'],
      array: { axis: 'x', count: 2, spacing: SIDE_SPACING },
    },
    {
      name: 'Sidelight Glass',
      material: 'glass',
      x: [SIDE_IN_L, SIDE_IN_R],
      y: ['-Glass / 2', 'Glass / 2'],
      z: ['[Side Glass Bottom]', '[Door Top] - [Side Rail]'],
      array: { axis: 'x', count: 2, spacing: SIDE_SPACING },
    },
    sideBars('Left'),
    sideBars('Right'),
    ...leafParts('Left'),
    ...leafParts('Right'),
  ],
});
