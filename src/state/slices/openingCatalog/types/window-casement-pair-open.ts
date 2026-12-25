/**
 * Pair of timber casements in a rebated frame with a centre mullion and a
 * face casing. Each sash has two horizontal glazing bars (three equal lites,
 * stretched as the height changes). The left sash hinges on the left jamb, the
 * right sash on the right jamb; both swing out toward +Y with OpenAngle, which
 * defaults to 45 degrees as in the photo (sections and elevations draw them shut).
 *
 * Frame: jambs and mullion are plan sections (along z) and head and sill are
 * sections along x, each rebated on the +Y side from the sash's back face
 * (y = -Sash / 2) out to the wall face, so a closed sash laps Rebate into the
 * frame on all four sides and sits behind its front edge. Small filler blocks
 * close the notches butt joints leave where the rebates meet.
 *
 * Read from the photo (unit about 250 x 298 px, ratio H/W about 1.19):
 * frame face about 5 % of the width, mullion about 8 %, head about 1.4 x the
 * jamb face, a casing about as wide as the frame face around the outside,
 * sash stiles about 8 % of a sash opening, two bars dividing each sash into
 * three near-equal lites, sashes open about 45 degrees.
 */
import { defineOpeningType, type CatalogPart } from '../kit';

type Side = 'Left' | 'Right';

/** Sash x extents per side (lapping Rebate into jamb and mullion), as formula strings. */
const sashX = {
  Left: { a: 'Frame - Rebate', b: 'Frame + Opening + Rebate' },
  Right: { a: 'Width - Frame - Opening - Rebate', b: 'Width - Frame + Rebate' },
} as const;

/** Each sash turns about the front corner of its outer stile, in its jamb's rebate. */
const hinges = {
  Left: { about: ['Frame - Rebate', 'Sash / 2'] as [string, string], angle: 'OpenAngle' },
  Right: { about: ['Width - Frame + Rebate', 'Sash / 2'] as [string, string], angle: '-OpenAngle' },
} as const;

const REBATE_Y: [string, string] = ['-Sash / 2', 'WallThickness / 2'];
const SASH_Y: [string, string] = ['-Sash / 2', 'Sash / 2'];
const SASH_BOTTOM = '[Sill Rail] - Rebate';
const SASH_TOP = 'Height - Head + Rebate';
const LITE_BOTTOM = '[Sill Rail] - Rebate + [Bottom Rail]';
const MULL_A = 'Frame + Opening';
const MULL_B = 'Frame + Opening + Mullion';

function sashParts(side: Side): CatalogPart[] {
  const { a, b } = sashX[side];
  const hinge = hinges[side];
  const innerA = `${a} + Stile`;
  const innerB = `${b} - Stile`;
  // The hinge stile is on the jamb side: x = a for the left sash, x = b for the right.
  const [hingeX, meetX]: [string, string][] =
    side === 'Left' ? [[a, innerA], [innerB, b]] : [[innerB, b], [a, innerA]];
  return [
    { name: `${side} Sash Stile Hinge`, material: 'sash', x: hingeX, y: SASH_Y, z: [SASH_BOTTOM, SASH_TOP], hinge },
    { name: `${side} Sash Stile Meeting`, material: 'sash', x: meetX, y: SASH_Y, z: [SASH_BOTTOM, SASH_TOP], hinge },
    { name: `${side} Sash Bottom Rail`, material: 'sash', x: [innerA, innerB], y: SASH_Y, z: [SASH_BOTTOM, LITE_BOTTOM], hinge },
    { name: `${side} Sash Top Rail`, material: 'sash', x: [innerA, innerB], y: SASH_Y, z: [`${SASH_TOP} - [Top Rail]`, SASH_TOP], hinge },
    {
      name: `${side} Glazing Bar`,
      material: 'sash',
      x: [innerA, innerB],
      y: ['-Sash / 2 + 5', 'Sash / 2 - 5'],
      z: [`${LITE_BOTTOM} + Lite`, `${LITE_BOTTOM} + Lite + Bar`],
      array: { axis: 'z' as const, count: 'Bars', spacing: '[Lite Pitch]' },
      hinge,
    },
    {
      name: `${side} Lite`,
      material: 'glass',
      x: [innerA, innerB],
      y: ['-Glass / 2', 'Glass / 2'],
      z: [LITE_BOTTOM, `${LITE_BOTTOM} + Lite`],
      array: { axis: 'z' as const, count: 'Bars + 1', spacing: '[Lite Pitch]' },
      hinge,
    },
  ];
}

export default defineOpeningType({
  id: 'window-casement-pair-open',
  name: 'Window - Casement Pair, Timber with Barred Sashes',
  kind: 'window',
  operation: 'casement',
  nominal: { width: 1500, height: 1800, wallThickness: 110, sill: 800 },
  range: { width: [900, 2600], height: [900, 2400] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Pair of timber casements with a centre mullion and a face casing, each sash with two horizontal bars, shown open.',
  },
  variables: [
    { name: 'Frame', value: 70, min: 40, max: 'min(Width, Height) / 8' },
    { name: 'Head', value: 100, min: 40, max: 'Height / 8' },
    { name: 'Sill Rail', value: 90, min: 40, max: 'Height / 8' },
    { name: 'Mullion', value: 110, min: 50, max: 'Width / 6' },
    { name: 'Rebate', value: 15, min: 5, max: 'min(Frame, Head, [Sill Rail], Mullion / 2, Stile) - 20' },
    { name: 'Sash', value: 45, min: 30, max: 'WallThickness - 10' },
    { name: 'Stile', value: 55, min: 30, max: 'Width / 10' },
    { name: 'Top Rail', value: 55, min: 30, max: 'Height / 10' },
    { name: 'Bottom Rail', value: 75, min: 30, max: 'Height / 10' },
    { name: 'Bars', value: 2, unit: 'count', min: 0, max: 5 },
    { name: 'Bar', value: 35, min: 15, max: 80 },
    { name: 'Glass', value: 6, min: 4, max: 24 },
    { name: 'Casing', value: 70, min: 20, max: 200 },
    { name: 'Casing Depth', value: 20, min: 10, max: 60 },
    { name: 'Nosing', value: 30, min: 0, max: 80 },
    { name: 'OpenAngle', value: 45, unit: 'deg', min: 0, max: 90 },
    { name: 'Opening', value: 0, expr: '(Width - 2 * Frame - Mullion) / 2', hidden: true },
    {
      name: 'Lite',
      value: 0,
      expr: '(Height - Head - [Sill Rail] + 2 * Rebate - [Top Rail] - [Bottom Rail] - Bars * Bar) / (Bars + 1)',
      hidden: true,
    },
    { name: 'Lite Pitch', value: 0, expr: 'Lite + Bar', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Stained timber frame', color: '#a36a3a', roughness: 0.6 },
    { key: 'sash', name: 'Stained timber sash', color: '#b67c47', roughness: 0.55 },
    { key: 'glass', name: 'Glass', color: '#a9c8d8', opacity: 0.3, roughness: 0.05 },
    { key: 'sill', name: 'Timber sill nosing', color: '#93602f', roughness: 0.65 },
  ],
  parts: [
    // Plan sections [x, y], sill to head, rebated on +Y from the sash's back face.
    {
      name: 'Jamb Left',
      material: 'frame',
      section: {
        along: 'z',
        points: [
          [0, '-WallThickness / 2'],
          ['Frame', '-WallThickness / 2'],
          ['Frame', '-Sash / 2'],
          ['Frame - Rebate', '-Sash / 2'],
          ['Frame - Rebate', 'WallThickness / 2'],
          [0, 'WallThickness / 2'],
        ],
      },
      z: [0, 'Height'],
    },
    {
      name: 'Jamb Right',
      material: 'frame',
      section: {
        along: 'z',
        points: [
          ['Width - Frame', '-WallThickness / 2'],
          ['Width', '-WallThickness / 2'],
          ['Width', 'WallThickness / 2'],
          ['Width - Frame + Rebate', 'WallThickness / 2'],
          ['Width - Frame + Rebate', '-Sash / 2'],
          ['Width - Frame', '-Sash / 2'],
        ],
      },
      z: [0, 'Height'],
    },
    // Sections [y, z] between the jambs.
    {
      name: 'Head Frame',
      material: 'frame',
      section: {
        along: 'x',
        points: [
          ['-WallThickness / 2', 'Height - Head'],
          ['-Sash / 2', 'Height - Head'],
          ['-Sash / 2', 'Height - Head + Rebate'],
          ['WallThickness / 2', 'Height - Head + Rebate'],
          ['WallThickness / 2', 'Height'],
          ['-WallThickness / 2', 'Height'],
        ],
      },
      x: ['Frame', 'Width - Frame'],
    },
    {
      name: 'Sill Frame',
      material: 'frame',
      section: {
        along: 'x',
        points: [
          ['-WallThickness / 2', 0],
          ['WallThickness / 2', 0],
          ['WallThickness / 2', '[Sill Rail] - Rebate'],
          ['-Sash / 2', '[Sill Rail] - Rebate'],
          ['-Sash / 2', '[Sill Rail]'],
          ['-WallThickness / 2', '[Sill Rail]'],
        ],
      },
      x: ['Frame', 'Width - Frame'],
    },
    // Rebated on both sides; its core runs on as caps through the head and sill rebates.
    {
      name: 'Mullion Post',
      material: 'frame',
      section: {
        along: 'z',
        points: [
          [MULL_A, '-WallThickness / 2'],
          [MULL_B, '-WallThickness / 2'],
          [MULL_B, '-Sash / 2'],
          [`${MULL_B} - Rebate`, '-Sash / 2'],
          [`${MULL_B} - Rebate`, 'WallThickness / 2'],
          [`${MULL_A} + Rebate`, 'WallThickness / 2'],
          [`${MULL_A} + Rebate`, '-Sash / 2'],
          [MULL_A, '-Sash / 2'],
        ],
      },
      z: ['[Sill Rail]', 'Height - Head'],
    },
    { name: 'Mullion Cap Head', material: 'frame', x: [`${MULL_A} + Rebate`, `${MULL_B} - Rebate`], y: REBATE_Y, z: ['Height - Head', 'Height - Head + Rebate'] },
    { name: 'Mullion Cap Sill', material: 'frame', x: [`${MULL_A} + Rebate`, `${MULL_B} - Rebate`], y: REBATE_Y, z: ['[Sill Rail] - Rebate', '[Sill Rail]'] },
    // Fill the jamb rebate beside the solid part of the head and sill (left copy, right copy).
    {
      name: 'Corner Fill Head',
      material: 'frame',
      x: ['Frame - Rebate', 'Frame'],
      y: REBATE_Y,
      z: ['Height - Head + Rebate', 'Height'],
      array: { axis: 'x' as const, count: 2, spacing: 'Width - 2 * Frame + Rebate' },
    },
    {
      name: 'Corner Fill Sill',
      material: 'frame',
      x: ['Frame - Rebate', 'Frame'],
      y: REBATE_Y,
      z: [0, '[Sill Rail] - Rebate'],
      array: { axis: 'x' as const, count: 2, spacing: 'Width - 2 * Frame + Rebate' },
    },
    ...sashParts('Left'),
    ...sashParts('Right'),
    // Face casing on the +Y wall face, around the hole.
    { name: 'Casing Left', material: 'frame', x: ['-Casing', 0], y: ['WallThickness / 2', 'WallThickness / 2 + [Casing Depth]'], z: [0, 'Height'] },
    { name: 'Casing Right', material: 'frame', x: ['Width', 'Width + Casing'], y: ['WallThickness / 2', 'WallThickness / 2 + [Casing Depth]'], z: [0, 'Height'] },
    {
      name: 'Casing Head',
      material: 'frame',
      x: ['-Casing', 'Width + Casing'],
      y: ['WallThickness / 2', 'WallThickness / 2 + [Casing Depth]'],
      z: ['Height', 'Height + Casing'],
    },
    { name: 'Sill Nosing', material: 'sill', x: ['-Nosing', 'Width + Nosing'], y: [0, 'WallThickness / 2 + Nosing'], z: [-25, 0] },
  ],
  overhang: ['Sill Nosing', 'Casing Left', 'Casing Right', 'Casing Head'],
});
