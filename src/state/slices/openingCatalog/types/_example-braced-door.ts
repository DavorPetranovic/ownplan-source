import { defineOpeningType } from '../kit';

/**
 * Worked example (not registered): a ledged and braced boarded door. Each
 * brace is one slope part running from the hinge side of one ledge up to the
 * lock side of the next, its ends cut level so it sits flat on both ledges;
 * it follows Width and Height and swings with the leaf.
 */
export default defineOpeningType({
  id: 'example-braced-door',
  name: 'Example - Ledged and Braced Door',
  kind: 'door',
  operation: 'hinged',
  nominal: { width: 860, height: 2040, wallThickness: 110 },
  range: { width: [600, 1200], height: [1800, 2400] },
  source: { page: 'none (worked example)', note: 'A boarded door on three ledges with two braces, hinged on the left.' },
  variables: [
    { name: 'Frame', value: 40, min: 25, max: 80 },
    { name: 'Board', value: 20, min: 15, max: 40 },
    { name: 'Ledge', value: 25, min: 18, max: 40 },
    { name: 'Ledge Height', value: 150, min: 100, max: 250 },
    { name: 'Brace', value: 95, min: 40, max: 200 },
    { name: 'Inset', value: 40, min: 20, max: 100 },
    { name: 'Boards', value: 6, unit: 'count', min: 3, max: 12 },
    { name: 'Leaf Left', value: 0, expr: 'Frame + 2', hidden: true },
    { name: 'Leaf Right', value: 0, expr: 'Width - Frame - 2', hidden: true },
    { name: 'Leaf Top', value: 0, expr: 'Height - Frame - 2', hidden: true },
    { name: 'Board Width', value: 0, expr: '([Leaf Right] - [Leaf Left]) / Boards', hidden: true },
    { name: 'Low', value: 0, expr: '150 + [Ledge Height]', hidden: true },
    { name: 'Middle', value: 0, expr: '([Leaf Top] - [Ledge Height]) / 2', hidden: true },
    { name: 'High', value: 0, expr: '[Leaf Top] - 150 - [Ledge Height]', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Painted frame', color: '#e8e4da', roughness: 0.6 },
    { key: 'board', name: 'Boards', color: '#6f8a6a', roughness: 0.7 },
    { key: 'ledge', name: 'Ledges and braces', color: '#5f7a5a', roughness: 0.7 },
  ],
  parts: [
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    // The leaf: boards face +Y, ledges and braces on the -Y face; every part hinges at the leaf's +Y edge.
    {
      name: 'Board',
      material: 'board',
      x: ['[Leaf Left]', '[Leaf Left] + [Board Width]'],
      y: ['-Board / 2', 'Board / 2'],
      z: [10, '[Leaf Top]'],
      array: { axis: 'x', count: 'Boards', spacing: '[Board Width]' },
      hinge: { about: ['[Leaf Left]', 'Board / 2'], angle: 'OpenAngle' },
    },
    {
      name: 'Ledge Bottom',
      material: 'ledge',
      x: ['[Leaf Left] + Inset', '[Leaf Right] - Inset'],
      y: ['-Board / 2 - Ledge', '-Board / 2'],
      z: [150, 'Low'],
      hinge: { about: ['[Leaf Left]', 'Board / 2'], angle: 'OpenAngle' },
    },
    {
      name: 'Ledge Middle',
      material: 'ledge',
      x: ['[Leaf Left] + Inset', '[Leaf Right] - Inset'],
      y: ['-Board / 2 - Ledge', '-Board / 2'],
      z: ['Middle', 'Middle + [Ledge Height]'],
      hinge: { about: ['[Leaf Left]', 'Board / 2'], angle: 'OpenAngle' },
    },
    {
      name: 'Ledge Top',
      material: 'ledge',
      x: ['[Leaf Left] + Inset', '[Leaf Right] - Inset'],
      y: ['-Board / 2 - Ledge', '-Board / 2'],
      z: ['High', 'High + [Ledge Height]'],
      hinge: { about: ['[Leaf Left]', 'Board / 2'], angle: 'OpenAngle' },
    },
    // Lower end on the hinge side, level cuts on the top of one ledge and the bottom of the next.
    {
      name: 'Brace Lower',
      material: 'ledge',
      slope: { from: ['[Leaf Left] + Inset + Brace', 'Low'], to: ['[Leaf Right] - Inset - Brace', 'Middle'], width: 'Brace' },
      y: ['-Board / 2 - Ledge', '-Board / 2'],
      hinge: { about: ['[Leaf Left]', 'Board / 2'], angle: 'OpenAngle' },
    },
    {
      name: 'Brace Upper',
      material: 'ledge',
      slope: { from: ['[Leaf Left] + Inset + Brace', 'Middle + [Ledge Height]'], to: ['[Leaf Right] - Inset - Brace', 'High'], width: 'Brace' },
      y: ['-Board / 2 - Ledge', '-Board / 2'],
      hinge: { about: ['[Leaf Left]', 'Board / 2'], angle: 'OpenAngle' },
    },
  ],
});
