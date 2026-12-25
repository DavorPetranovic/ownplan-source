import { defineOpeningType, type CatalogPart } from '../kit';

// Twin double-hung window in one timber box frame, read from the reference photo:
// overall W/H about 1.16; jambs about 0.075 W, head about 0.08 H, bottom frame rail about
// 0.055 H; a wide centre mullion about 0.10 W; in each bay a six-lite upper sash (3 across,
// 2 high) over a single-pane lower sash, the meeting rails a little below mid height (the
// lower sash takes about 0.47 of the sash opening); a raw timber sill below the frame that
// runs past both jambs.
//
// Depth: the upper sash sits in the outer plane (+Y, exterior), the lower sash in the inner
// plane, so the two meeting rails line up in elevation without touching. The lower sash of
// each bay slides up by OpenSlide on the room side of the upper one.

const SASH = 'sash';
// The lower sashes ride up by OpenSlide (mm, per opening; sections and elevations draw them at 0).
const up = (z: [string, string]): [string, string] => [`${z[0]} + OpenSlide`, `${z[1]} + OpenSlide`];

/** The parts of one bay; `dx` shifts it along X (0 for the left bay, [Bay Pitch] for the right). */
function bay(label: string, dx: string): CatalogPart[] {
  const x0 = `Frame${dx}`; // left edge of the sash opening of this bay
  const x1 = `Frame + Bay${dx}`; // right edge
  const upperY: [string, string] = ['Gap / 2', 'Gap / 2 + Sash'];
  const lowerY: [string, string] = ['-Gap / 2 - Sash', '-Gap / 2'];
  const upperGlassY: [string, string] = ['Gap / 2 + Sash / 2 - Glass / 2', 'Gap / 2 + Sash / 2 + Glass / 2'];
  const lowerGlassY: [string, string] = ['-Gap / 2 - Sash / 2 - Glass / 2', '-Gap / 2 - Sash / 2 + Glass / 2'];
  const innerX: [string, string] = [`${x0} + Stile`, `${x1} - Stile`];
  return [
    // Upper sash (outer plane), from the meeting line to the head.
    { name: `Upper Stile Left ${label}`, material: SASH, x: [x0, `${x0} + Stile`], y: upperY, z: ['Meet', 'Top'] },
    { name: `Upper Stile Right ${label}`, material: SASH, x: [`${x1} - Stile`, x1], y: upperY, z: ['Meet', 'Top'] },
    { name: `Upper Top Rail ${label}`, material: SASH, x: innerX, y: upperY, z: ['Top - [Top Rail]', 'Top'] },
    { name: `Upper Meeting Rail ${label}`, material: SASH, x: innerX, y: upperY, z: ['Meet', 'Meet + [Meeting Rail]'] },
    { name: `Upper Glass ${label}`, material: 'glass', x: innerX, y: upperGlassY, z: ['Meet + [Meeting Rail]', 'Top - [Top Rail]'] },
    // Vertical glazing bars run the full height of the upper glass; the horizontal bar is cut
    // into one piece per lite between them, so no two bars overlap.
    {
      name: `Upper Bar Vertical ${label}`,
      material: SASH,
      x: [`${x0} + Stile + Lite`, `${x0} + Stile + Lite + Bar`],
      y: upperY,
      z: ['Meet + [Meeting Rail]', 'Top - [Top Rail]'],
      array: { axis: 'x', count: '[Lites Across] - 1', spacing: 'Lite + Bar' },
    },
    {
      name: `Upper Bar Horizontal ${label}`,
      material: SASH,
      x: [`${x0} + Stile`, `${x0} + Stile + Lite`],
      y: upperY,
      z: ['[Bar Mid] - Bar / 2', '[Bar Mid] + Bar / 2'],
      array: { axis: 'x', count: '[Lites Across]', spacing: 'Lite + Bar' },
    },
    // Lower sash (inner plane), from the bottom frame rail up to the meeting line, raised by OpenSlide.
    { name: `Lower Stile Left ${label}`, material: SASH, x: [x0, `${x0} + Stile`], y: lowerY, z: up(['[Bottom Frame]', 'Meet + [Meeting Rail]']) },
    { name: `Lower Stile Right ${label}`, material: SASH, x: [`${x1} - Stile`, x1], y: lowerY, z: up(['[Bottom Frame]', 'Meet + [Meeting Rail]']) },
    { name: `Lower Meeting Rail ${label}`, material: SASH, x: innerX, y: lowerY, z: up(['Meet', 'Meet + [Meeting Rail]']) },
    { name: `Lower Bottom Rail ${label}`, material: SASH, x: innerX, y: lowerY, z: up(['[Bottom Frame]', '[Bottom Frame] + [Bottom Rail]']) },
    { name: `Lower Glass ${label}`, material: 'glass', x: innerX, y: lowerGlassY, z: up(['[Bottom Frame] + [Bottom Rail]', 'Meet']) },
  ];
}

export default defineOpeningType({
  id: 'window-twin-double-hung',
  name: 'Window - Twin Double Hung',
  kind: 'window',
  operation: 'double-hung',
  nominal: { width: 1800, height: 1550, wallThickness: 110, sill: 900 },
  range: { width: [1200, 3200], height: [900, 2400] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Twin double-hung windows in one timber frame with a wide centre mullion: six-lite top sash over a single-pane bottom sash, timber sill.',
  },
  variables: [
    // Both lower sashes rise together and stop with their meeting rails against the head rail.
    { name: 'OpenSlide', value: 0, min: 0, max: 'Top - Meet - [Meeting Rail]' },
    { name: 'Frame', value: 110, min: 60, max: 'min(Width, Height) / 6' },
    { name: 'Head', value: 120, min: 60, max: 200 },
    { name: 'Bottom Frame', value: 80, min: 40, max: 150 },
    { name: 'Mullion', value: 180, min: 80, max: 'Width / 6' },
    { name: 'Stile', value: 45, min: 30, max: 80 },
    { name: 'Top Rail', value: 45, min: 30, max: 90 },
    { name: 'Meeting Rail', value: 40, min: 25, max: 70 },
    { name: 'Bottom Rail', value: 75, min: 40, max: 120 },
    { name: 'Bar', value: 20, min: 12, max: 35 },
    { name: 'Lites Across', value: 3, unit: 'count', min: 1, max: 5 },
    { name: 'Sash', value: 40, min: 30, max: 50 },
    { name: 'Gap', value: 10, min: 4, max: 20 },
    { name: 'Glass', value: 6, min: 3, max: 20 },
    { name: 'Nosing', value: 60, min: 0, max: 150 },
    { name: 'Sill Projection', value: 40, min: 0, max: 120 },
    { name: 'Sill Depth', value: 45, min: 20, max: 80 },
    // Calculated layout.
    { name: 'Bay', value: 0, expr: '(Width - 2 * Frame - Mullion) / 2', hidden: true },
    { name: 'Bay Pitch', value: 0, expr: 'Bay + Mullion', hidden: true },
    { name: 'Top', value: 0, expr: 'Height - Head', hidden: true },
    { name: 'Sash Opening', value: 0, expr: 'Top - [Bottom Frame]', hidden: true },
    // The lower sash takes 0.47 of the sash opening (photo), its meeting rail ending there.
    { name: 'Meet', value: 0, expr: 'round([Bottom Frame] + 0.47 * [Sash Opening] - [Meeting Rail])', hidden: true },
    { name: 'Lite', value: 0, expr: '(Bay - 2 * Stile - ([Lites Across] - 1) * Bar) / [Lites Across]', hidden: true },
    { name: 'Bar Mid', value: 0, expr: '(Meet + [Meeting Rail] + Top - [Top Rail]) / 2', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Stained hardwood frame', color: '#7a4630', roughness: 0.65 },
    { key: 'sash', name: 'Stained hardwood sash', color: '#6a3b27', roughness: 0.6 },
    { key: 'glass', name: 'Glass', color: '#b9ccd6', opacity: 0.3, roughness: 0.05 },
    { key: 'sill', name: 'Raw timber sill', color: '#c39a6c', roughness: 0.8 },
  ],
  parts: [
    // Box frame: jambs full height, head and bottom rail between them, mullion between those.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head Rail', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Top', 'Height'] },
    { name: 'Bottom Frame Rail', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, '[Bottom Frame]'] },
    { name: 'Centre Mullion', material: 'frame', x: ['Frame + Bay', 'Frame + Bay + Mullion'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['[Bottom Frame]', 'Top'] },
    ...bay('L', ''),
    ...bay('R', ' + [Bay Pitch]'),
    // Timber sill under the frame, running past both jambs and out past the exterior face.
    {
      name: 'Timber Sill',
      material: 'sill',
      x: ['-Nosing', 'Width + Nosing'],
      y: ['-WallThickness / 2', 'WallThickness / 2 + [Sill Projection]'],
      z: ['-[Sill Depth]', 0],
    },
  ],
  overhang: ['Timber Sill'],
});
