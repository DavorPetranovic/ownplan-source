/**
 * 600 cooktop in a 600 base cabinet: bench at 900, a four-burner glass
 * cooktop. Plan symbol by residential drafting convention: the bench, the
 * cooktop outline and its four burners (two large, two small, diagonally).
 */
import { defineObjectType } from '../kit';

export default defineObjectType({
  id: 'fitting-cooktop',
  name: 'Cooktop - 600',
  category: 'fitting',
  wallMount: true,
  nominal: { width: 600, depth: 600, height: 900 },
  source: { page: 'Typical 600 cooktop and base cabinet sizes', note: 'Symbol drawn from residential plan conventions.' },
  variables: [{ name: 'Top', value: 40 }],
  materials: [
    { key: 'carcass', name: 'Cabinet', color: '#d9d4cc' },
    { key: 'top', name: 'Benchtop', color: '#8d8a85', roughness: 0.5 },
    { key: 'glass', name: 'Ceramic glass', color: '#202326', roughness: 0.1 },
  ],
  parts: [
    { name: 'Kick', material: 'carcass', x: ['-Width / 2', 'Width / 2'], y: [0, 'Depth - 70'], z: [0, 100] },
    { name: 'Cabinet', material: 'carcass', x: ['-Width / 2', 'Width / 2'], y: [0, 'Depth - 20'], z: [100, 'Height - Top'] },
    { name: 'Benchtop', material: 'top', x: ['-Width / 2', 'Width / 2'], y: [0, 'Depth'], z: ['Height - Top', 'Height'] },
    { name: 'Cooktop', material: 'glass', x: [-290, 290], y: [30, 540], z: ['Height', 'Height + 5'] },
  ],
  planSymbol: [
    { rect: [['-Width / 2', 0], ['Width / 2', 'Depth']] },
    { rect: [[-290, 30], [290, 540]], radius: 10 },
    { circle: { center: [-140, 160], radius: 95 } },
    { circle: { center: [140, 160], radius: 70 } },
    { circle: { center: [-140, 410], radius: 70 } },
    { circle: { center: [140, 410], radius: 95 } },
  ],
});
