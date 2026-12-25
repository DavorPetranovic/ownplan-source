/**
 * Shower base 900 x 900 with a frameless glass screen on its open side.
 * Plan symbol by residential drafting convention: the tray with its
 * diagonals crossing at the centre waste, and the screen line.
 */
import { defineObjectType } from '../kit';

export default defineObjectType({
  id: 'fixture-shower-base',
  name: 'Shower Base - 900',
  category: 'fixture',
  wallMount: true,
  nominal: { width: 900, depth: 900, height: 2000 },
  source: { page: 'Typical shower base and screen sizes', note: 'Symbol drawn from residential plan conventions.' },
  variables: [{ name: 'Tray', value: 40 }],
  materials: [
    { key: 'tray', name: 'Shower tray', color: '#efefec', roughness: 0.4 },
    { key: 'glass', name: 'Glass', color: '#bcd7e0', opacity: 0.3, roughness: 0.05 },
  ],
  parts: [
    { name: 'Tray', material: 'tray', x: ['-Width / 2', 'Width / 2'], y: [0, 'Depth'], z: [0, 'Tray'] },
    { name: 'Screen', material: 'glass', x: ['-Width / 2', 'Width / 2'], y: ['Depth - 10', 'Depth'], z: ['Tray', 'Height'] },
  ],
  planSymbol: [
    { rect: [['-Width / 2', 0], ['Width / 2', 'Depth']] },
    { line: [['-Width / 2', 0], ['Width / 2', 'Depth']] },
    { line: [['Width / 2', 0], ['-Width / 2', 'Depth']] },
    { circle: { center: [0, 'Depth / 2'], radius: 45 } },
    { rect: [['-Width / 2', 'Depth - 10'], ['Width / 2', 'Depth']] },
  ],
});
