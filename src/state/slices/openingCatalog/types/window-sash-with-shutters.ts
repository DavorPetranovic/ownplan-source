import { defineOpeningType } from '../kit';

/**
 * Nine-over-nine double hung sash window in white painted timber, with a
 * stained board-and-batten shutter fixed to the exterior wall face each side.
 *
 * Read from the photo (ratios against the casing-to-casing width Wc and the
 * window height Hw):
 * - unit about 0.45 Wc : Hw (tall and narrow); two equal sashes, the meeting
 *   rail at half the sash height; each sash 3 lites across by 3 high.
 * - white casing about 0.07 Wc on the face, a projecting white sill below.
 * - each shutter about half the casing width, as tall as casing plus sill,
 *   a small gap off the casing; vertical boards with two horizontal battens
 *   near the top (about 4 % and 22 % down) and two near the bottom (about
 *   5 % and 16 % up), each pair joined by two short vertical battens at the
 *   shutter's third points.
 *
 * Scaling: frame, stiles, rails and bars keep their section; the lites stretch
 * (three across stays fixed, the rows per sash are a count variable); the
 * shutters follow the width (half the casing width each) and their board
 * count follows the shutter width.
 *
 * The lower sash slides up by OpenSlide (mm, per opening; sections and
 * elevations draw it at 0) on the room side of the upper one, until it meets
 * the head.
 */

const half = 'WallThickness / 2';
const sashY = { upper: ['[Track Gap] / 2', '[Track Gap] / 2 + [Sash Depth]'], lower: ['-[Track Gap] / 2 - [Sash Depth]', '-[Track Gap] / 2'] } as const;

type Part = Parameters<typeof defineOpeningType>[0]['parts'][number];

/** One sash: stiles full height, top or bottom rail, meeting rail, glass, 3 x Rows lites. */
function sash(label: 'Upper' | 'Lower'): Part[] {
  const [y0, y1] = sashY[label === 'Upper' ? 'upper' : 'lower'];
  const yc = `(${y0} + ${y1}) / 2`;
  const g0 = `[${label} Glass Bottom]`;
  const g1 = `[${label} Glass Top]`;
  const liteH = `[${label} Lite H]`;
  const s0 = label === 'Upper' ? 'Mid - [Meeting Rail] / 2' : 'Frame';
  const s1 = label === 'Upper' ? 'Height - Frame' : 'Mid + [Meeting Rail] / 2';
  const y: [string, string] = [y0, y1];
  const yBar: [string, string] = [`${yc} - [Bar Depth] / 2`, `${yc} + [Bar Depth] / 2`];
  const parts: Part[] = [
    { name: `${label} Sash Stile Left`, material: 'frame', x: ['Frame', 'Frame + Stile'], y, z: [s0, s1] },
    { name: `${label} Sash Stile Right`, material: 'frame', x: ['Width - Frame - Stile', 'Width - Frame'], y, z: [s0, s1] },
    label === 'Upper'
      ? { name: 'Upper Sash Top Rail', material: 'frame', x: ['[Glass X0]', '[Glass X1]'], y, z: [g1, 'Height - Frame'] }
      : { name: 'Lower Sash Bottom Rail', material: 'frame', x: ['[Glass X0]', '[Glass X1]'], y, z: ['Frame', g0] },
    label === 'Upper'
      ? { name: 'Upper Sash Meeting Rail', material: 'frame', x: ['[Glass X0]', '[Glass X1]'], y, z: ['Mid - [Meeting Rail] / 2', g0] }
      : { name: 'Lower Sash Meeting Rail', material: 'frame', x: ['[Glass X0]', '[Glass X1]'], y, z: [g1, 'Mid + [Meeting Rail] / 2'] },
    { name: `${label} Glass`, material: 'glass', x: ['[Glass X0]', '[Glass X1]'], y: [`${yc} - Glass / 2`, `${yc} + Glass / 2`], z: [g0, g1] },
    // Horizontal bars run the full glass width; the vertical bars are cut into one segment per lite row.
    {
      name: `${label} Bar Horizontal`, material: 'frame', x: ['[Glass X0]', '[Glass X1]'], y: yBar,
      z: [`${g0} + ${liteH}`, `${g0} + ${liteH} + Bar`],
      array: { axis: 'z', count: '[Lites High] - 1', spacing: `${liteH} + Bar` },
    },
  ];
  for (const k of [1, 2]) {
    parts.push({
      name: `${label} Bar Vertical ${k}`, material: 'frame',
      x: [`[Glass X0] + ${k} * [Lite W] + ${k - 1} * Bar`, `[Glass X0] + ${k} * [Lite W] + ${k} * Bar`], y: yBar,
      z: [g0, `${g0} + ${liteH}`],
      array: { axis: 'z', count: '[Lites High]', spacing: `${liteH} + Bar` },
    });
  }
  // The lower sash rides up by OpenSlide.
  if (label === 'Lower') return parts.map((p) => ({ ...p, z: [`${p.z![0]} + OpenSlide`, `${p.z![1]} + OpenSlide`] }) as Part);
  return parts;
}

/** One shutter: vertical boards on the wall face, two pairs of battens, short vertical battens between each pair. */
function shutter(side: 'Left' | 'Right'): Part[] {
  const x0 = `[${side} Shutter X]`;
  const x1 = `${x0} + [Shutter Width]`;
  const yb: [string, string] = [half, `${half} + [Shutter Thickness]`];
  const ya: [string, string] = [`${half} + [Shutter Thickness]`, `${half} + [Shutter Thickness] + [Batten Depth]`];
  const pairs: { name: string; lo: string; hi: string }[] = [
    { name: 'Top', lo: '[Top Batten Low]', hi: '[Top Batten High]' },
    { name: 'Bottom', lo: '[Bottom Batten Low]', hi: '[Bottom Batten High]' },
  ];
  const parts: Part[] = [
    {
      name: `${side} Shutter Board`, material: 'shutter',
      x: [x0, `${x0} + [Board W]`], y: yb, z: ['[Shutter Bottom]', '[Shutter Top]'],
      array: { axis: 'x', count: 'Boards', spacing: '[Board W] + [Board Gap]' },
    },
  ];
  for (const p of pairs) {
    parts.push(
      { name: `${side} Shutter ${p.name} Batten Lower`, material: 'batten', x: [x0, x1], y: ya, z: [p.lo, `${p.lo} + Batten`] },
      { name: `${side} Shutter ${p.name} Batten Upper`, material: 'batten', x: [x0, x1], y: ya, z: [`${p.hi} - Batten`, p.hi] },
      {
        name: `${side} Shutter ${p.name} Batten Vertical`, material: 'batten',
        x: [`${x0} + [Shutter Width] / 3 - Batten / 2`, `${x0} + [Shutter Width] / 3 + Batten / 2`], y: ya,
        z: [`${p.lo} + Batten`, `${p.hi} - Batten`],
        array: { axis: 'x', count: 2, spacing: '[Shutter Width] / 3' },
      },
    );
  }
  return parts;
}

const shutterParts = [...shutter('Left'), ...shutter('Right')];

export default defineOpeningType({
  id: 'window-sash-with-shutters',
  name: 'Window - Sash 9/9 with Shutters',
  kind: 'window',
  operation: 'double-hung',
  nominal: { width: 900, height: 2000, wallThickness: 140, sill: 800 },
  range: { width: [500, 1600], height: [1000, 2800] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Nine-over-nine double hung sash window, white timber, with a stained board-and-batten shutter fixed to the wall face each side.',
  },
  variables: [
    // The lower sash stops with its meeting rail against the head.
    { name: 'OpenSlide', value: 0, min: 0, max: 'Height - Frame - Mid - [Meeting Rail] / 2' },
    { name: 'Frame', value: 50, min: 30, max: 'min(Width, Height) / 8' },
    { name: 'Stile', value: 45, min: 30, max: 80 },
    { name: 'Top Rail', value: 50, min: 30, max: 100 },
    { name: 'Bottom Rail', value: 75, min: 40, max: 150 },
    { name: 'Meeting Rail', value: 35, min: 20, max: 60 },
    { name: 'Bar', value: 20, min: 12, max: 35 },
    { name: 'Lites High', value: 3, unit: 'count', min: 1, max: 5 },
    { name: 'Sash Depth', value: 42, min: 30, max: 50 },
    { name: 'Track Gap', value: 6, min: 2, max: 10, hidden: true },
    { name: 'Bar Depth', value: 30, hidden: true },
    { name: 'Glass', value: 6, hidden: true },
    { name: 'Casing', value: 70, min: 40, max: 150 },
    { name: 'Casing Depth', value: 20, hidden: true },
    { name: 'Sill Depth', value: 40, min: 25, max: 80 },
    { name: 'Sill Projection', value: 35, min: 10, max: 80 },
    { name: 'Shutter Gap', value: 20, min: 5, max: 100 },
    { name: 'Shutter Thickness', value: 25, min: 15, max: 45 },
    { name: 'Board', value: 150, min: 80, max: 300 },
    { name: 'Board Gap', value: 4, min: 1, max: 10, hidden: true },
    { name: 'Batten', value: 60, min: 30, max: 120 },
    { name: 'Batten Depth', value: 15, hidden: true },
    // Window layout.
    { name: 'Mid', value: 0, expr: 'Height / 2', hidden: true },
    { name: 'Glass X0', value: 0, expr: 'Frame + Stile', hidden: true },
    { name: 'Glass X1', value: 0, expr: 'Width - Frame - Stile', hidden: true },
    { name: 'Lite W', value: 0, expr: '([Glass X1] - [Glass X0] - 2 * Bar) / 3', hidden: true },
    { name: 'Upper Glass Bottom', value: 0, expr: 'Mid + [Meeting Rail] / 2', hidden: true },
    { name: 'Upper Glass Top', value: 0, expr: 'Height - Frame - [Top Rail]', hidden: true },
    { name: 'Upper Lite H', value: 0, expr: '([Upper Glass Top] - [Upper Glass Bottom] - ([Lites High] - 1) * Bar) / [Lites High]', hidden: true },
    { name: 'Lower Glass Bottom', value: 0, expr: 'Frame + [Bottom Rail]', hidden: true },
    { name: 'Lower Glass Top', value: 0, expr: 'Mid - [Meeting Rail] / 2', hidden: true },
    { name: 'Lower Lite H', value: 0, expr: '([Lower Glass Top] - [Lower Glass Bottom] - ([Lites High] - 1) * Bar) / [Lites High]', hidden: true },
    { name: 'Horn', value: 0, expr: 'min(15, [Shutter Gap] - 2)', hidden: true },
    // Shutters: each about half the casing-to-casing width, from the underside of the sill to the top of the casing.
    { name: 'Shutter Width', value: 0, expr: 'clamp((Width + 2 * Casing) / 2, 200, 900)', hidden: true },
    { name: 'Left Shutter X', value: 0, expr: '-Casing - [Shutter Gap] - [Shutter Width]', hidden: true },
    { name: 'Right Shutter X', value: 0, expr: 'Width + Casing + [Shutter Gap]', hidden: true },
    { name: 'Shutter Bottom', value: 0, expr: '-[Sill Depth]', hidden: true },
    { name: 'Shutter Top', value: 0, expr: 'Height + Casing', hidden: true },
    { name: 'Shutter H', value: 0, expr: '[Shutter Top] - [Shutter Bottom]', hidden: true },
    { name: 'Boards', value: 0, unit: 'count', expr: 'max(2, round([Shutter Width] / Board))', hidden: true },
    { name: 'Board W', value: 0, expr: '([Shutter Width] - (Boards - 1) * [Board Gap]) / Boards', hidden: true },
    { name: 'Top Batten High', value: 0, expr: '[Shutter Top] - 0.04 * [Shutter H]', hidden: true },
    { name: 'Top Batten Low', value: 0, expr: '[Shutter Top] - max(0.22 * [Shutter H], 0.04 * [Shutter H] + 3 * Batten)', hidden: true },
    { name: 'Bottom Batten Low', value: 0, expr: '[Shutter Bottom] + 0.05 * [Shutter H]', hidden: true },
    { name: 'Bottom Batten High', value: 0, expr: '[Shutter Bottom] + max(0.16 * [Shutter H], 0.05 * [Shutter H] + 3 * Batten)', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'White painted timber', color: '#f1efe8', roughness: 0.6 },
    { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
    { key: 'trim', name: 'White trim', color: '#ecebe4', roughness: 0.65 },
    { key: 'shutter', name: 'Stained cedar boards', color: '#8a4f27', roughness: 0.75 },
    { key: 'batten', name: 'Stained cedar battens', color: '#74401d', roughness: 0.75 },
  ],
  parts: [
    // Box frame: jambs full height, head and sill between them, full wall depth.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: [`-${half}`, half], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: [`-${half}`, half], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: [`-${half}`, half], z: ['Height - Frame', 'Height'] },
    { name: 'Sill', material: 'frame', x: ['Frame', 'Width - Frame'], y: [`-${half}`, half], z: [0, 'Frame'] },
    ...sash('Upper'),
    ...sash('Lower'),
    // Exterior casing on the wall face and the projecting sill.
    { name: 'Casing Left', material: 'trim', x: ['-Casing', 0], y: [half, `${half} + [Casing Depth]`], z: [0, 'Height + Casing'] },
    { name: 'Casing Right', material: 'trim', x: ['Width', 'Width + Casing'], y: [half, `${half} + [Casing Depth]`], z: [0, 'Height + Casing'] },
    { name: 'Casing Head', material: 'trim', x: [0, 'Width'], y: [half, `${half} + [Casing Depth]`], z: ['Height', 'Height + Casing'] },
    {
      name: 'Sill Nosing', material: 'trim', x: ['-Casing - Horn', 'Width + Casing + Horn'],
      y: [0, `${half} + [Sill Projection]`], z: ['-[Sill Depth]', 0],
    },
    ...shutterParts,
  ],
  overhang: ['Casing Left', 'Casing Right', 'Casing Head', 'Sill Nosing', ...shutterParts.map((p) => p.name)],
});
