/**
 * Wall-hung basin. Sizes: 500 wide, 420 projection, rim at 850. Plan symbol
 * by residential drafting convention: the basin outline with rounded corners,
 * the oval bowl and the tap hole.
 */
import { defineObjectType } from '../kit';

export default defineObjectType({
  id: 'fixture-basin',
  name: 'Basin - Wall Hung',
  category: 'fixture',
  wallMount: true,
  nominal: { width: 500, depth: 420, height: 850 },
  source: { page: 'Typical wall-hung basin sizes', note: 'Symbol drawn from residential plan conventions.' },
  materials: [
    { key: 'ceramic', name: 'Vitreous china', color: '#f3f3f0', roughness: 0.3 },
    { key: 'chrome', name: 'Chrome', color: '#b8bec4', metalness: 0.9, roughness: 0.2 },
  ],
  parts: [
    { name: 'Basin', material: 'ceramic', x: ['-Width / 2', 'Width / 2'], y: [0, 'Depth'], z: ['Height - 150', 'Height'] },
    { name: 'Trap', material: 'chrome', x: [-25, 25], y: [40, 90], z: [450, 'Height - 150'] },
    { name: 'Tap', material: 'chrome', x: [-15, 15], y: [30, 70], z: ['Height', 'Height + 120'] },
  ],
  planSymbol: [
    { rect: [['-Width / 2', 0], ['Width / 2', 'Depth']], radius: 40 },
    { ellipse: { center: [0, 'Depth * 0.56'], rx: 'Width / 2 - 60', ry: 'Depth * 0.32' } },
    { circle: { center: [0, 50], radius: 18 } },
  ],
});
