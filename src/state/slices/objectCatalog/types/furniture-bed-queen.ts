/**
 * Queen bed: a 1530 x 2030 mattress on a base 1630 x 2130 overall with a
 * headboard against the wall. Plan symbol by residential drafting
 * convention: the frame and headboard, the mattress, two pillows and the
 * turned-down sheet with a folded corner.
 */
import { defineObjectType } from '../kit';

export default defineObjectType({
  id: 'furniture-bed-queen',
  name: 'Bed - Queen',
  category: 'furniture',
  wallMount: true,
  nominal: { width: 1630, depth: 2130, height: 1100 },
  source: { page: 'Australian queen mattress size 1530 x 2030', note: 'Symbol drawn from residential plan conventions.' },
  variables: [
    { name: 'Mattress', value: 1530 },
    { name: 'Head', value: 60 },
  ],
  materials: [
    { key: 'frame', name: 'Timber', color: '#a47a52' },
    { key: 'linen', name: 'Linen', color: '#ece7df', roughness: 0.9 },
  ],
  parts: [
    { name: 'Headboard', material: 'frame', x: ['-Width / 2', 'Width / 2'], y: [0, 'Head'], z: [0, 'Height'] },
    { name: 'Base', material: 'frame', x: ['-Width / 2', 'Width / 2'], y: ['Head', 'Depth'], z: [0, 300] },
    { name: 'Mattress', material: 'linen', x: ['-Mattress / 2', 'Mattress / 2'], y: ['Head + 20', 'Head + 2050'], z: [300, 500] },
  ],
  planSymbol: [
    { rect: [['-Width / 2', 0], ['Width / 2', 'Depth']] },
    { line: [['-Width / 2', 'Head'], ['Width / 2', 'Head']] },
    { rect: [['-Mattress / 2', 'Head + 20'], ['Mattress / 2', 'Head + 2050']], radius: 40 },
    { rect: [[-700, 'Head + 80'], [-50, 'Head + 460']], radius: 80 },
    { rect: [[50, 'Head + 80'], [700, 'Head + 460']], radius: 80 },
    { line: [['-Mattress / 2', 'Head + 720'], ['Mattress / 2', 'Head + 720']] },
    { line: [[350, 'Head + 720'], ['Mattress / 2', 'Head + 1120']] },
  ],
});
