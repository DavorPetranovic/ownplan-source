/**
 * Close-coupled WC suite against a wall. Sizes: 400 wide, 700 projection from
 * the wall, cistern lid at 800, seat at 400. Plan symbol by Australian
 * residential drafting convention: the cistern as a rectangle on the wall,
 * the pan as an outer oval with the bowl inside.
 */
import { defineObjectType } from '../kit';

export default defineObjectType({
  id: 'fixture-wc',
  name: 'WC - Close Coupled',
  category: 'fixture',
  wallMount: true,
  nominal: { width: 400, depth: 700, height: 800 },
  source: { page: 'Typical close-coupled suite sizes', note: 'Symbol drawn from residential plan conventions.' },
  variables: [{ name: 'Cistern', value: 180 }],
  materials: [{ key: 'ceramic', name: 'Vitreous china', color: '#f3f3f0', roughness: 0.3 }],
  parts: [
    { name: 'Cistern', material: 'ceramic', x: ['-Width / 2', 'Width / 2'], y: [0, 'Cistern'], z: [380, 'Height'] },
    { name: 'Pan', material: 'ceramic', x: [-170, 170], y: ['Cistern', 'Depth - 60'], z: [0, 370] },
    { name: 'Seat', material: 'ceramic', x: [-180, 180], y: ['Cistern - 10', 'Depth'], z: [370, 400] },
  ],
  planSymbol: [
    { rect: [['-Width / 2', 0], ['Width / 2', 'Cistern']], radius: 20 },
    { ellipse: { center: [0, 'Depth - 255'], rx: 175, ry: 250 } },
    { ellipse: { center: [0, 'Depth - 240'], rx: 115, ry: 165 } },
  ],
});
