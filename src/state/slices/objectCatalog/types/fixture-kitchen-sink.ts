/**
 * Kitchen sink in a 900 base cabinet: 600 deep bench at 900, a 400 x 400
 * bowl with a ribbed drainer. Plan symbol by residential drafting convention:
 * the bench, the bowl with its waste, the drainer ribs and the tap.
 */
import { defineObjectType } from '../kit';

export default defineObjectType({
  id: 'fixture-kitchen-sink',
  name: 'Kitchen Sink - Bowl and Drainer',
  category: 'fixture',
  wallMount: true,
  nominal: { width: 900, depth: 600, height: 900 },
  source: { page: 'Typical kitchen base cabinet and sink sizes', note: 'Symbol drawn from residential plan conventions.' },
  variables: [{ name: 'Top', value: 40 }],
  materials: [
    { key: 'carcass', name: 'Cabinet', color: '#d9d4cc' },
    { key: 'top', name: 'Benchtop', color: '#8d8a85', roughness: 0.5 },
    { key: 'steel', name: 'Stainless steel', color: '#c9cdd1', metalness: 0.8, roughness: 0.3 },
  ],
  parts: [
    { name: 'Kick', material: 'carcass', x: ['-Width / 2', 'Width / 2'], y: [0, 'Depth - 70'], z: [0, 100] },
    { name: 'Cabinet', material: 'carcass', x: ['-Width / 2', 'Width / 2'], y: [0, 'Depth - 20'], z: [100, 'Height - Top'] },
    { name: 'Benchtop', material: 'top', x: ['-Width / 2', 'Width / 2'], y: [0, 'Depth'], z: ['Height - Top', 'Height'] },
    { name: 'Sink Rim', material: 'steel', x: [-410, 420], y: [90, 530], z: ['Height', 'Height + 2'] },
    { name: 'Tap', material: 'steel', x: [-205, -175], y: [45, 75], z: ['Height', 'Height + 300'] },
  ],
  planSymbol: [
    { rect: [['-Width / 2', 0], ['Width / 2', 'Depth']] },
    { rect: [[-410, 90], [420, 530]], radius: 20 },
    { rect: [[-390, 110], [10, 510]], radius: 40 },
    { circle: { center: [-190, 310], radius: 25 } },
    { line: [[80, 180], [380, 180]] },
    { line: [[80, 260], [380, 260]] },
    { line: [[80, 340], [380, 340]] },
    { line: [[80, 420], [380, 420]] },
    { circle: { center: [-190, 60], radius: 18 } },
  ],
});
