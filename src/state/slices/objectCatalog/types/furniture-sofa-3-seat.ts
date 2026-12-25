/**
 * Three-seat sofa, 2100 x 900, back at 850, arms at 620, set against a wall.
 * Plan symbol by residential drafting convention: the outline, the back
 * along the wall, the two arms and the three seat cushions.
 */
import { defineObjectType } from '../kit';

export default defineObjectType({
  id: 'furniture-sofa-3-seat',
  name: 'Sofa - 3 Seat',
  category: 'furniture',
  wallMount: true,
  nominal: { width: 2100, depth: 900, height: 850 },
  source: { page: 'Typical three-seat sofa sizes', note: 'Symbol drawn from residential plan conventions.' },
  variables: [
    { name: 'Back', value: 220 },
    { name: 'Arm', value: 180 },
  ],
  materials: [{ key: 'fabric', name: 'Upholstery', color: '#7c8a99', roughness: 0.95 }],
  parts: [
    { name: 'Back', material: 'fabric', x: ['-Width / 2', 'Width / 2'], y: [0, 'Back'], z: [0, 'Height'] },
    { name: 'Arm Left', material: 'fabric', x: ['-Width / 2', '-Width / 2 + Arm'], y: ['Back', 'Depth'], z: [0, 620] },
    { name: 'Arm Right', material: 'fabric', x: ['Width / 2 - Arm', 'Width / 2'], y: ['Back', 'Depth'], z: [0, 620] },
    { name: 'Seat', material: 'fabric', x: ['-Width / 2 + Arm', 'Width / 2 - Arm'], y: ['Back', 'Depth - 20'], z: [0, 430] },
  ],
  planSymbol: [
    { rect: [['-Width / 2', 0], ['Width / 2', 'Depth']], radius: 40 },
    { line: [['-Width / 2 + Arm', 'Back'], ['Width / 2 - Arm', 'Back']] },
    { line: [['-Width / 2 + Arm', 'Back'], ['-Width / 2 + Arm', 'Depth']] },
    { line: [['Width / 2 - Arm', 'Back'], ['Width / 2 - Arm', 'Depth']] },
    { line: [['-(Width - 2 * Arm) / 6', 'Back'], ['-(Width - 2 * Arm) / 6', 'Depth - 20']] },
    { line: [['(Width - 2 * Arm) / 6', 'Back'], ['(Width - 2 * Arm) / 6', 'Depth - 20']] },
  ],
});
