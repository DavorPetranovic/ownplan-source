/**
 * Starter skylight (v101, roof-hosted): a fixed glazed skylight on an
 * aluminium kerb. The kerb lines the hole through the roof and stands
 * `Upstand` above the roof's top face; the glass sits in its top; a flashing
 * apron lies on the roofing round the kerb. Frame: X along the eave, Z up the
 * slope, +Y out of the roof (the roof's top face at y = WallThickness / 2).
 */
import { defineOpeningType } from '../kit';

export default defineOpeningType({
  id: 'skylight-flat-glazed',
  name: 'Skylight - Fixed Glazed',
  kind: 'skylight',
  operation: 'fixed',
  nominal: { width: 780, height: 980, wallThickness: 250 },
  range: { width: [400, 1800], height: [400, 2400] },
  source: { page: 'none (starter type)', note: 'A fixed glazed skylight on a kerb, after common residential roof windows.' },
  variables: [
    { name: 'Frame', value: 55, min: 30, max: 'min(Width, Height) / 4', card: true },
    { name: 'Upstand', value: 110, min: 20, max: 300, card: true },
    { name: 'Glass', value: 10, min: 4, max: 30 },
    { name: 'Flashing', value: 120, min: 20, max: 300 },
    { name: 'Kerb Top', value: 0, expr: 'WallThickness / 2 + Upstand', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Aluminium', color: '#4a4f55', roughness: 0.45, metalness: 0.5 },
    { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
    { key: 'flashing', name: 'Flashing', color: '#8f9396', roughness: 0.6, metalness: 0.3 },
  ],
  parts: [
    // The kerb lines the hole and rises Upstand above the roof.
    { name: 'Kerb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', '[Kerb Top]'], z: [0, 'Height'] },
    { name: 'Kerb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', '[Kerb Top]'], z: [0, 'Height'] },
    { name: 'Kerb Low', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', '[Kerb Top]'], z: [0, 'Frame'] },
    { name: 'Kerb High', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', '[Kerb Top]'], z: ['Height - Frame', 'Height'] },
    // The glass, just under the kerb's top.
    { name: 'Pane', material: 'glass', x: ['Frame', 'Width - Frame'], y: ['[Kerb Top] - Glass - 10', '[Kerb Top] - 10'], z: ['Frame', 'Height - Frame'] },
    // The flashing apron on the roofing round the kerb (outside the hole: listed in overhang).
    { name: 'Flashing Left', material: 'flashing', x: ['-Flashing', 0], y: ['WallThickness / 2', 'WallThickness / 2 + 4'], z: ['-Flashing', 'Height + Flashing'] },
    { name: 'Flashing Right', material: 'flashing', x: ['Width', 'Width + Flashing'], y: ['WallThickness / 2', 'WallThickness / 2 + 4'], z: ['-Flashing', 'Height + Flashing'] },
    { name: 'Flashing Low', material: 'flashing', x: [0, 'Width'], y: ['WallThickness / 2', 'WallThickness / 2 + 4'], z: ['-Flashing', 0] },
    { name: 'Flashing High', material: 'flashing', x: [0, 'Width'], y: ['WallThickness / 2', 'WallThickness / 2 + 4'], z: ['Height', 'Height + Flashing'] },
  ],
  overhang: ['Flashing Left', 'Flashing Right', 'Flashing Low', 'Flashing High'],
});
