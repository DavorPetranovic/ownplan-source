/**
 * Framed, ledged and braced boarded door (pine), after a Haldane Fisher
 * catalogue photo. Read from the photo (leaf 118 x 314 px, about 762 x 1981):
 * stiles and top rail about a tenth of the leaf width, a middle rail (ledge)
 * whose centre sits at 0.52 of the leaf height, a deeper bottom rail (about
 * 0.086 of the height), six to eight vertical V-jointed boards across the
 * panel, and one diagonal brace in each of the two panels, low at the hinge
 * side and high at the lock side.
 *
 * Construction: the stiles and top rail run the full leaf thickness; the
 * boards sit on the +Y (exterior) face and run from the bottom of the leaf up
 * to the top rail; the middle and bottom rails and the braces sit behind the
 * boards on the -Y (interior) face, which is the face the photo shows.
 *
 * Each brace is one slope part with level ends: its lower end sits on the rail
 * below, tucked into the corner against the hinge stile, and its upper end
 * meets the rail above, tucked into the corner against the lock stile, as in
 * the photo. A level end reaches `Cut` either side of its point along X, with
 * Cut = Brace x length / (2 x rise); the panel's Cut solves that relation with
 * the run (Panel Width - 2 Cut) as a quadratic, so both ends touch their
 * stiles at every width and height.
 */
import { defineOpeningType, type CatalogPart, type CatalogVariable } from '../kit';

const HINGE = { about: ['Frame + Gap', 'Leaf / 2'] as [string, string], angle: 'OpenAngle' };

/** Calculated variables of the brace in one panel, from the panel's bottom and top z. */
function braceVariables(panel: string, zLo: string, zHi: string): CatalogVariable[] {
  const v = (name: string, expr: string): CatalogVariable => ({ name: `${panel} ${name}`, value: 0, expr, hidden: true });
  const n = (name: string) => `[${panel} ${name}]`;
  return [
    v('Lo', zLo),
    v('Hi', zHi),
    // Rise kept above the brace width so a level cut stays finite.
    v('Rise', `max(Brace + 20, ${n('Hi')} - ${n('Lo')})`),
    // Cut^2 (R^2 - B^2) + B^2 P Cut - B^2 (P^2 + R^2) / 4 = 0, positive root.
    v('Qa', `${n('Rise')} * ${n('Rise')} - Brace * Brace`),
    v('Qb', 'Brace * Brace * [Panel Width]'),
    v('Cut', `(sqrt(${n('Qb')} * ${n('Qb')} + ${n('Qa')} * Brace * Brace * ([Panel Width] * [Panel Width] + ${n('Rise')} * ${n('Rise')})) - ${n('Qb')}) / (2 * ${n('Qa')})`),
  ];
}

/** The diagonal brace in one panel: hinge side low, lock side high. */
function bracePart(panel: string): CatalogPart {
  const n = (name: string) => `[${panel} ${name}]`;
  return {
    name: `Brace ${panel}`,
    material: 'ledge',
    slope: {
      from: [`[Inner Left] + ${n('Cut')}`, n('Lo')],
      to: [`[Inner Right] - ${n('Cut')}`, n('Hi')],
      width: 'Brace',
    },
    y: ['-Leaf / 2', 'Leaf / 2 - Board'],
    array: { axis: 'x', count: 'Braces', spacing: 0 },
    hinge: HINGE,
  };
}

export default defineOpeningType({
  id: 'door-ledged-braced',
  name: 'Door - Framed Ledged and Braced',
  kind: 'door',
  operation: 'hinged',
  // Leaf 762 x 1982 (2'6" x 6'6") in a 45 mm lining: 762 + 2 x (45 + 3) = 858 -> 860.
  nominal: { width: 860, height: 2040, wallThickness: 110 },
  range: { width: [700, 1200], height: [1900, 2400] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Framed, ledged and braced pine door: vertical V-jointed boards, top, middle and bottom rails, two diagonal braces.',
  },
  variables: [
    { name: 'Frame', value: 45, min: 25, max: 100 },
    { name: 'Gap', value: 3, min: 1, max: 10 },
    { name: 'Floor Gap', value: 10, min: 0, max: 30 },
    { name: 'Leaf', value: 44, min: 35, max: 60 },
    { name: 'Board', value: 12, min: 8, max: 22 },
    { name: 'Groove', value: 4, min: 1, max: 10 },
    { name: 'Groove Depth', value: 3, min: 1, max: 6 },
    { name: 'Stile', value: 95, min: 60, max: 150 },
    { name: 'Top Rail', value: 95, min: 60, max: 200 },
    { name: 'Middle Rail', value: 120, min: 60, max: 250 },
    { name: 'Bottom Rail', value: 170, min: 80, max: 300 },
    { name: 'Brace', value: 95, min: 50, max: 150 },
    { name: 'Board Width', value: 100, min: 60, max: 200 },
    { name: 'Braces', value: 1, unit: 'count', min: 0, max: 1 },
    { name: 'Inner Left', value: 0, expr: 'Frame + Gap + Stile', hidden: true },
    { name: 'Inner Right', value: 0, expr: 'Width - Frame - Gap - Stile', hidden: true },
    { name: 'Panel Width', value: 0, expr: '[Inner Right] - [Inner Left]', hidden: true },
    { name: 'Leaf Top', value: 0, expr: 'Height - Frame - Gap', hidden: true },
    { name: 'Leaf Height', value: 0, expr: '[Leaf Top] - [Floor Gap]', hidden: true },
    { name: 'Middle Rail Z', value: 0, expr: '[Floor Gap] + 0.52 * [Leaf Height] - [Middle Rail] / 2', hidden: true },
    { name: 'Boards', value: 0, expr: 'max(1, round([Panel Width] / [Board Width]))', hidden: true },
    { name: 'Board Pitch', value: 0, expr: '[Panel Width] / Boards', hidden: true },
    ...braceVariables('Lower', '[Floor Gap] + [Bottom Rail]', '[Middle Rail Z]'),
    ...braceVariables('Upper', '[Middle Rail Z] + [Middle Rail]', '[Leaf Top] - [Top Rail]'),
  ],
  materials: [
    { key: 'lining', name: 'Pine lining', color: '#dcc49a', roughness: 0.7 },
    { key: 'pine', name: 'Pine frame', color: '#e3cc9f', roughness: 0.7 },
    { key: 'ledge', name: 'Pine ledges and braces', color: '#e8d3a8', roughness: 0.7 },
    { key: 'boards', name: 'Pine boards', color: '#ddc293', roughness: 0.75 },
  ],
  parts: [
    // Lining: jambs full height, head between them, through the wall.
    { name: 'Jamb Left', material: 'lining', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'lining', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'lining', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    // Leaf frame, full thickness.
    { name: 'Stile Hinge', material: 'pine', x: ['Frame + Gap', '[Inner Left]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Floor Gap]', '[Leaf Top]'], hinge: HINGE },
    { name: 'Stile Lock', material: 'pine', x: ['[Inner Right]', 'Width - Frame - Gap'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Floor Gap]', '[Leaf Top]'], hinge: HINGE },
    { name: 'Rail Top', material: 'pine', x: ['[Inner Left]', '[Inner Right]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Leaf Top] - [Top Rail]', '[Leaf Top]'], hinge: HINGE },
    // Ledges behind the boards (interior face).
    { name: 'Rail Middle', material: 'ledge', x: ['[Inner Left]', '[Inner Right]'], y: ['-Leaf / 2', 'Leaf / 2 - Board'], z: ['[Middle Rail Z]', '[Middle Rail Z] + [Middle Rail]'], hinge: HINGE },
    { name: 'Rail Bottom', material: 'ledge', x: ['[Inner Left]', '[Inner Right]'], y: ['-Leaf / 2', 'Leaf / 2 - Board'], z: ['[Floor Gap]', '[Floor Gap] + [Bottom Rail]'], hinge: HINGE },
    // Boards: a backing layer (the tongues) and the V-jointed faces in front of it.
    { name: 'Board Backing', material: 'boards', x: ['[Inner Left]', '[Inner Right]'], y: ['Leaf / 2 - Board', 'Leaf / 2 - [Groove Depth]'], z: ['[Floor Gap]', '[Leaf Top] - [Top Rail]'], hinge: HINGE },
    {
      name: 'Board Face',
      material: 'boards',
      x: ['[Inner Left] + Groove / 2', '[Inner Left] + [Board Pitch] - Groove / 2'],
      y: ['Leaf / 2 - [Groove Depth]', 'Leaf / 2'],
      z: ['[Floor Gap]', '[Leaf Top] - [Top Rail]'],
      array: { axis: 'x', count: 'Boards', spacing: '[Board Pitch]' },
      hinge: HINGE,
    },
    // Two true diagonal braces between the rails, on the interior face.
    bracePart('Lower'),
    bracePart('Upper'),
  ],
});
