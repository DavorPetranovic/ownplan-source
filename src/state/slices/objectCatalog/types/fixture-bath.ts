/**
 * Built-in bath, 1675 x 760, rim at 550, set along a wall. Plan symbol by
 * residential drafting convention: the outer rim, the tub inside it with
 * rounded corners, and the waste at the tap end.
 */
import { defineObjectType } from '../kit';

export default defineObjectType({
  id: 'fixture-bath',
  name: 'Bath - 1675',
  category: 'fixture',
  wallMount: true,
  nominal: { width: 1675, depth: 760, height: 550 },
  source: { page: 'Typical built-in bath sizes', note: 'Symbol drawn from residential plan conventions.' },
  variables: [{ name: 'Rim', value: 70 }],
  materials: [{ key: 'acrylic', name: 'Acrylic', color: '#f6f6f4', roughness: 0.25 }],
  parts: [{ name: 'Bath', material: 'acrylic', x: ['-Width / 2', 'Width / 2'], y: [0, 'Depth'], z: [0, 'Height'] }],
  planSymbol: [
    { rect: [['-Width / 2', 0], ['Width / 2', 'Depth']] },
    { rect: [['-Width / 2 + Rim', 'Rim'], ['Width / 2 - Rim', 'Depth - Rim']], radius: 220 },
    { circle: { center: ['Width / 2 - 200', 'Depth / 2'], radius: 30 } },
  ],
});
