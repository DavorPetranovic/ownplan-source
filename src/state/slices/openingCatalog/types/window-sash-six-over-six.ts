import { defineOpeningType } from '../kit';

// Double-hung timber sash window, six over six. Read from the photo (unit about 190 x 297 px):
// frame about 5 % of the width at jambs and head, two sashes of equal height meeting at mid height,
// each sash 3 lites wide and 2 lites high, slender glazing bars (about 2 % of the width),
// a bottom rail a little deeper than the top rail, two sash catches on the meeting rail at
// about one quarter and three quarters of the width. The top sash sits on the exterior (+Y) side,
// behind the bottom sash seen from the room. The bottom sash (with its catches) slides up by
// OpenSlide (mm, per opening; sections and elevations draw it at 0) until it meets the head.

const T = 'WallThickness / 2';
// Each sash: upper on the exterior side, lower on the interior side, separated by Gap.
const UY: [string, string] = ['Gap / 2', 'Gap / 2 + Sash'];
const LY: [string, string] = ['-Gap / 2 - Sash', '-Gap / 2'];
// Glazing bars a little shallower than the sash, glass thin and centred in it.
const UBarY: [string, string] = ['Gap / 2 + [Bar Inset]', 'Gap / 2 + Sash - [Bar Inset]'];
const LBarY: [string, string] = ['-Gap / 2 - Sash + [Bar Inset]', '-Gap / 2 - [Bar Inset]'];
const UGlassY: [string, string] = ['Gap / 2 + Sash / 2 - Glass / 2', 'Gap / 2 + Sash / 2 + Glass / 2'];
const LGlassY: [string, string] = ['-Gap / 2 - Sash / 2 - Glass / 2', '-Gap / 2 - Sash / 2 + Glass / 2'];

// x of the first lite and of the first vertical bar
const LITE_X: [string, string] = ['Frame + Stile', 'Frame + Stile + [Lite Width]'];
const VBAR_X: [string, string] = ['Frame + Stile + [Lite Width]', 'Frame + Stile + [Lite Width] + Bar'];
const LITES = { axis: 'x' as const, count: 'Columns', spacing: '[Lite Pitch]' };
// The lower sash rides up by OpenSlide.
const up = (z: [string, string]): [string, string] => [`${z[0]} + OpenSlide`, `${z[1]} + OpenSlide`];
const VBARS = { axis: 'x' as const, count: 'Columns - 1', spacing: '[Lite Pitch]' };

export default defineOpeningType({
  id: 'window-sash-six-over-six',
  name: 'Window - Sash Six over Six',
  kind: 'window',
  operation: 'double-hung',
  nominal: { width: 900, height: 1400, wallThickness: 110, sill: 900 },
  range: { width: [500, 1800], height: [800, 2400] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Double-hung timber sash window, six over six, top sash set behind the bottom sash.',
  },
  variables: [
    // The lower sash stops with its catches against the head.
    { name: 'OpenSlide', value: 0, min: 0, max: '[Head Z] - [Meet High] - 12' },
    { name: 'Frame', value: 50, min: 30, max: 'min(Width, Height) / 8' },
    { name: 'Sill Frame', value: 60, min: 30, max: 120 },
    { name: 'Sash', value: 40, min: 30, max: 50 },
    { name: 'Gap', value: 10, min: 4, max: 20 },
    { name: 'Stile', value: 45, min: 30, max: 'Width / 8' },
    { name: 'Top Rail', value: 50, min: 30, max: 'Height / 10' },
    { name: 'Meeting Rail', value: 40, min: 25, max: 60 },
    { name: 'Bottom Rail', value: 65, min: 40, max: 'Height / 8' },
    { name: 'Bar', value: 20, min: 12, max: 40 },
    { name: 'Glass', value: 6, min: 3, max: 20 },
    { name: 'Columns', value: 3, unit: 'count', min: 1, max: 6 },
    { name: 'Bar Inset', value: 0, expr: 'Sash * 0.15', hidden: true },
    { name: 'Lite Width', value: 0, expr: '(Width - 2 * Frame - 2 * Stile - (Columns - 1) * Bar) / Columns', hidden: true },
    { name: 'Lite Pitch', value: 0, expr: '[Lite Width] + Bar', hidden: true },
    { name: 'Head Z', value: 0, expr: 'Height - Frame', hidden: true },
    { name: 'Mid', value: 0, expr: '[Sill Frame] + (Height - Frame - [Sill Frame]) / 2', hidden: true },
    { name: 'Meet Low', value: 0, expr: 'Mid - [Meeting Rail] / 2', hidden: true },
    { name: 'Meet High', value: 0, expr: 'Mid + [Meeting Rail] / 2', hidden: true },
    { name: 'Upper Lite', value: 0, expr: '([Head Z] - [Top Rail] - [Meet High] - Bar) / 2', hidden: true },
    { name: 'Lower Lite', value: 0, expr: '([Meet Low] - [Sill Frame] - [Bottom Rail] - Bar) / 2', hidden: true },
    { name: 'Upper Bar Z', value: 0, expr: '[Meet High] + [Upper Lite]', hidden: true },
    { name: 'Lower Bar Z', value: 0, expr: '[Sill Frame] + [Bottom Rail] + [Lower Lite]', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Stained timber frame', color: '#a0482a', roughness: 0.6 },
    { key: 'sash', name: 'Stained timber sash', color: '#b4532f', roughness: 0.55 },
    { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
    { key: 'brass', name: 'Brass hardware', color: '#7a6a4a', roughness: 0.35, metalness: 0.8 },
  ],
  parts: [
    // Box frame: jambs full height, head and sill between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: [`-${T}`, T], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: [`-${T}`, T], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: [`-${T}`, T], z: ['[Head Z]', 'Height'] },
    { name: 'Sill', material: 'frame', x: ['Frame', 'Width - Frame'], y: [`-${T}`, T], z: [0, '[Sill Frame]'] },

    // Upper sash (exterior side): stiles full sash height, rails between them.
    { name: 'Upper Stile Left', material: 'sash', x: ['Frame', 'Frame + Stile'], y: UY, z: ['[Meet Low]', '[Head Z]'] },
    { name: 'Upper Stile Right', material: 'sash', x: ['Width - Frame - Stile', 'Width - Frame'], y: UY, z: ['[Meet Low]', '[Head Z]'] },
    { name: 'Upper Top Rail', material: 'sash', x: ['Frame + Stile', 'Width - Frame - Stile'], y: UY, z: ['[Head Z] - [Top Rail]', '[Head Z]'] },
    { name: 'Upper Meeting Rail', material: 'sash', x: ['Frame + Stile', 'Width - Frame - Stile'], y: UY, z: ['[Meet Low]', '[Meet High]'] },
    { name: 'Upper Bar Vertical', material: 'sash', x: VBAR_X, y: UBarY, z: ['[Meet High]', '[Head Z] - [Top Rail]'], array: VBARS },
    { name: 'Upper Bar Horizontal', material: 'sash', x: LITE_X, y: UBarY, z: ['[Upper Bar Z]', '[Upper Bar Z] + Bar'], array: LITES },
    { name: 'Upper Lite Low', material: 'glass', x: LITE_X, y: UGlassY, z: ['[Meet High]', '[Upper Bar Z]'], array: LITES },
    { name: 'Upper Lite High', material: 'glass', x: LITE_X, y: UGlassY, z: ['[Upper Bar Z] + Bar', '[Head Z] - [Top Rail]'], array: LITES },

    // Lower sash (interior side), raised by OpenSlide.
    { name: 'Lower Stile Left', material: 'sash', x: ['Frame', 'Frame + Stile'], y: LY, z: up(['[Sill Frame]', '[Meet High]']) },
    { name: 'Lower Stile Right', material: 'sash', x: ['Width - Frame - Stile', 'Width - Frame'], y: LY, z: up(['[Sill Frame]', '[Meet High]']) },
    { name: 'Lower Meeting Rail', material: 'sash', x: ['Frame + Stile', 'Width - Frame - Stile'], y: LY, z: up(['[Meet Low]', '[Meet High]']) },
    { name: 'Lower Bottom Rail', material: 'sash', x: ['Frame + Stile', 'Width - Frame - Stile'], y: LY, z: up(['[Sill Frame]', '[Sill Frame] + [Bottom Rail]']) },
    { name: 'Lower Bar Vertical', material: 'sash', x: VBAR_X, y: LBarY, z: up(['[Sill Frame] + [Bottom Rail]', '[Meet Low]']), array: VBARS },
    { name: 'Lower Bar Horizontal', material: 'sash', x: LITE_X, y: LBarY, z: up(['[Lower Bar Z]', '[Lower Bar Z] + Bar']), array: LITES },
    { name: 'Lower Lite Low', material: 'glass', x: LITE_X, y: LGlassY, z: up(['[Sill Frame] + [Bottom Rail]', '[Lower Bar Z]']), array: LITES },
    { name: 'Lower Lite High', material: 'glass', x: LITE_X, y: LGlassY, z: up(['[Lower Bar Z] + Bar', '[Meet Low]']), array: LITES },

    // Two sash catches on top of the lower meeting rail, at a quarter and three quarters of the width (they ride with the sash).
    {
      name: 'Sash Catch',
      material: 'brass',
      x: ['Width / 4 - 30', 'Width / 4 + 30'],
      y: ['-Gap / 2 - Sash + 5', '-Gap / 2 - 2'],
      z: up(['[Meet High]', '[Meet High] + 12']),
      array: { axis: 'x', count: 2, spacing: 'Width / 2' },
    },
  ],
});
