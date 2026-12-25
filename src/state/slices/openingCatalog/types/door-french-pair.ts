/**
 * Pair of fully glazed oak French doors in an oak frame with a projecting sill.
 * Read from the photo (unit about 169 px wide by 295 px tall, H/W about 1.74):
 * two equal leaves meeting at the centre, each one large lite between stiles
 * about 0.085 of the unit width, a top rail about 0.05 H and a bottom rail about
 * 0.09 H. The frame head and jambs are slim (about 0.04 W); the sill (about
 * 0.04 H deep) runs the full width with short horns past the jambs and a nosing
 * to the outside; each leaf has a weatherboard at its foot. Black hinges (three
 * per leaf) at the jambs and a black lever handle on the meeting stile of the
 * right leaf at about 0.5 of the height.
 */
import { defineOpeningType, type CatalogPart } from '../kit';

type Side = 'Left' | 'Right';

const leafY: [string, string] = ['-Leaf / 2', 'Leaf / 2'];

/** One leaf: two stiles, two rails, a glass lite, a weatherboard and hinges, all on the leaf's own hinge. */
function leafParts(side: Side): CatalogPart[] {
  const x0 = side === 'Left' ? 'Frame' : '[Right Leaf X]';
  const hinge =
    side === 'Left'
      ? { about: ['Frame', 'Leaf / 2'] as [string, string], angle: 'OpenAngle' }
      : { about: ['Width - Frame', 'Leaf / 2'] as [string, string], angle: '-OpenAngle' };
  const xEnd = `${x0} + [Leaf Width]`;
  return [
    { name: `Stile ${side} Outer`, material: 'leaf', hinge, y: leafY, z: ['[Leaf Bottom]', '[Leaf Top]'],
      x: side === 'Left' ? [x0, `${x0} + Stile`] : [`${xEnd} - Stile`, xEnd] },
    { name: `Stile ${side} Meeting`, material: 'leaf', hinge, y: leafY, z: ['[Leaf Bottom]', '[Leaf Top]'],
      x: side === 'Left' ? [`${xEnd} - Stile`, xEnd] : [x0, `${x0} + Stile`] },
    { name: `Rail ${side} Top`, material: 'leaf', hinge, y: leafY, z: ['[Leaf Top] - [Top Rail]', '[Leaf Top]'],
      x: [`${x0} + Stile`, `${xEnd} - Stile`] },
    { name: `Rail ${side} Bottom`, material: 'leaf', hinge, y: leafY, z: ['[Leaf Bottom]', '[Leaf Bottom] + [Bottom Rail]'],
      x: [`${x0} + Stile`, `${xEnd} - Stile`] },
    { name: `Glass ${side}`, material: 'glass', hinge, y: ['-Glass / 2', 'Glass / 2'],
      z: ['[Leaf Bottom] + [Bottom Rail]', '[Leaf Top] - [Top Rail]'],
      x: [`${x0} + Stile`, `${xEnd} - Stile`] },
    // Weatherboard: a drip moulding across the foot of the leaf, on the outside face.
    { name: `Weatherboard ${side}`, material: 'leaf', hinge, y: ['Leaf / 2', 'Leaf / 2 + [Weatherboard Depth]'],
      z: ['[Leaf Bottom]', '[Leaf Bottom] + 40'], x: [x0, xEnd] },
    // Hinge knuckles: a short black block at the hinge line, on the outside face.
    { name: `Hinge ${side}`, material: 'iron', hinge, y: ['Leaf / 2', 'Leaf / 2 + 14'],
      z: ['[Leaf Bottom] + 150', '[Leaf Bottom] + 250'],
      x: side === 'Left' ? ['Frame - 7', 'Frame + 7'] : ['Width - Frame - 7', 'Width - Frame + 7'],
      array: { axis: 'z' as const, count: 'Hinges', spacing: '[Hinge Spacing]' } },
  ];
}

const rightHinge = { about: ['Width - Frame', 'Leaf / 2'] as [string, string], angle: '-OpenAngle' };

export default defineOpeningType({
  id: 'door-french-pair',
  name: 'Door - French Pair Oak',
  kind: 'door',
  operation: 'double',
  nominal: { width: 1200, height: 2090, wallThickness: 110 },
  range: { width: [900, 2400], height: [1800, 2500] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Pair of fully glazed timber French doors in a frame with a sill.',
  },
  variables: [
    { name: 'Frame', value: 50, min: 40, max: 90 },
    { name: 'Sill Height', value: 80, min: 30, max: 120 },
    { name: 'Nosing', value: 45, min: 0, max: 80 },
    { name: 'Horn', value: 20, min: 0, max: 60 },
    { name: 'Weatherboard Depth', value: 20, min: 1, max: 40 },
    { name: 'Leaf', value: 44, min: 35, max: 58 },
    { name: 'Glass', value: 24, min: 4, max: 32 },
    { name: 'Stile', value: 100, min: 60, max: '[Leaf Width] / 3' },
    { name: 'Top Rail', value: 105, min: 60, max: 200 },
    { name: 'Bottom Rail', value: 180, min: 60, max: 300 },
    { name: 'Gap', value: 3, min: 1, max: 6 },
    { name: 'Hinges', value: 3, unit: 'count', min: 2, max: 4 },
    { name: 'Handle Height', value: 1050, min: 800, max: 1200 },
    { name: 'Leaf Width', value: 0, expr: '(Width - 2 * Frame - Gap) / 2', hidden: true },
    { name: 'Right Leaf X', value: 0, expr: 'Width - Frame - [Leaf Width]', hidden: true },
    { name: 'Leaf Bottom', value: 0, expr: '[Sill Height] + Gap', hidden: true },
    { name: 'Leaf Top', value: 0, expr: 'Height - Frame - Gap', hidden: true },
    { name: 'Hinge Spacing', value: 0, expr: '([Leaf Top] - [Leaf Bottom] - 350) / max(1, Hinges - 1)', hidden: true },
    { name: 'Handle X', value: 0, expr: '[Right Leaf X] + Stile / 2', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Oak frame', color: '#c9a46c', roughness: 0.7 },
    { key: 'leaf', name: 'Oak leaf', color: '#d2ad74', roughness: 0.65 },
    { key: 'sill', name: 'Oak sill', color: '#bd955c', roughness: 0.7 },
    { key: 'glass', name: 'Glass', color: '#b9c7cf', opacity: 0.3, roughness: 0.05 },
    { key: 'iron', name: 'Black ironmongery', color: '#1e1e1e', roughness: 0.4, metalness: 0.6 },
  ],
  parts: [
    // Frame: the sill runs the full width with horns; jambs stand on it; the head fits between the jambs.
    { name: 'Sill', material: 'sill', x: ['-Horn', 'Width + Horn'], y: ['-WallThickness / 2', 'WallThickness / 2 + Nosing'], z: [0, '[Sill Height]'] },
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['[Sill Height]', 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['[Sill Height]', 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    ...leafParts('Left'),
    ...leafParts('Right'),
    // Lever handle on the right leaf's meeting stile, outside and inside.
    { name: 'Handle Plate Outside', material: 'iron', hinge: rightHinge, x: ['[Handle X] - 15', '[Handle X] + 15'], y: ['Leaf / 2', 'Leaf / 2 + 8'], z: ['[Handle Height] - 90', '[Handle Height] + 110'] },
    { name: 'Handle Neck Outside', material: 'iron', hinge: rightHinge, x: ['[Handle X] - 9', '[Handle X] + 9'], y: ['Leaf / 2 + 8', 'Leaf / 2 + 45'], z: ['[Handle Height] - 9', '[Handle Height] + 9'] },
    { name: 'Lever Outside', material: 'iron', hinge: rightHinge, x: ['[Handle X] + 9', '[Handle X] + 120'], y: ['Leaf / 2 + 30', 'Leaf / 2 + 45'], z: ['[Handle Height] - 9', '[Handle Height] + 9'] },
    { name: 'Handle Plate Inside', material: 'iron', hinge: rightHinge, x: ['[Handle X] - 15', '[Handle X] + 15'], y: ['-Leaf / 2 - 8', '-Leaf / 2'], z: ['[Handle Height] - 90', '[Handle Height] + 110'] },
    { name: 'Handle Neck Inside', material: 'iron', hinge: rightHinge, x: ['[Handle X] - 9', '[Handle X] + 9'], y: ['-Leaf / 2 - 45', '-Leaf / 2 - 8'], z: ['[Handle Height] - 9', '[Handle Height] + 9'] },
    { name: 'Lever Inside', material: 'iron', hinge: rightHinge, x: ['[Handle X] + 9', '[Handle X] + 120'], y: ['-Leaf / 2 - 45', '-Leaf / 2 - 30'], z: ['[Handle Height] - 9', '[Handle Height] + 9'] },
  ],
  overhang: ['Sill'],
});
