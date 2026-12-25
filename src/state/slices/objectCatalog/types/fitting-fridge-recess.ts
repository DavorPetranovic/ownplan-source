/**
 * Fridge recess, 900 wide x 700 deep x 1800 high, for a double-door
 * refrigerator. Plan symbol by residential drafting convention: the recess
 * outlined with dashed diagonals, since the appliance is supplied by others.
 */
import { defineObjectType } from '../kit';

export default defineObjectType({
  id: 'fitting-fridge-recess',
  name: 'Fridge Recess - 900',
  category: 'fitting',
  wallMount: true,
  nominal: { width: 900, depth: 700, height: 1800 },
  source: { page: 'Typical fridge recess allowances', note: 'Symbol drawn from residential plan conventions.' },
  materials: [{ key: 'steel', name: 'Stainless steel', color: '#c9cdd1', metalness: 0.7, roughness: 0.35 }],
  parts: [{ name: 'Fridge', material: 'steel', x: ['-Width / 2 + 20', 'Width / 2 - 20'], y: [0, 'Depth - 20'], z: [0, 'Height'] }],
  planSymbol: [
    { rect: [['-Width / 2', 0], ['Width / 2', 'Depth']] },
    { line: [['-Width / 2', 0], ['Width / 2', 'Depth']], dashed: true },
    { line: [['Width / 2', 0], ['-Width / 2', 'Depth']], dashed: true },
  ],
});
