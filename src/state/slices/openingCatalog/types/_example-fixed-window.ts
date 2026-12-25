/**
 * Worked example for the opening catalog (not registered: the file name starts
 * with an underscore). A white timber fixed window: four-bar frame as deep as
 * the wall, one pane, vertical glazing bars as an array, and a sill nosing
 * projecting past the +Y face.
 */
import { defineOpeningType } from '../kit';

export default defineOpeningType({
  id: 'example-fixed-window',
  name: 'Example - Fixed Window',
  kind: 'window',
  operation: 'fixed',
  nominal: { width: 1200, height: 1200, wallThickness: 110, sill: 900 },
  range: { width: [500, 3000], height: [400, 2400] },
  source: { page: 'none (worked example)', note: 'A plain fixed window with two glazing bars.' },
  variables: [
    { name: 'Frame', value: 60, min: 30, max: 'min(Width, Height) / 4' },
    { name: 'Glass', value: 10, min: 4, max: 24 },
    { name: 'Bars', value: 2, unit: 'count', min: 0, max: 8 },
    { name: 'Bar', value: 20, min: 10, max: 40 },
    { name: 'Nosing', value: 30, min: 0, max: 100 },
    { name: 'Pane Width', value: 0, expr: 'Width - 2 * Frame', hidden: true },
    { name: 'Bar Spacing', value: 0, expr: '[Pane Width] / (Bars + 1)', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'White timber', color: '#efece4', roughness: 0.6 },
    { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
    { key: 'sill', name: 'Stone sill', color: '#cfc9bd', roughness: 0.8 },
  ],
  parts: [
    // Jambs run the full height; head and sill fit between them (abutting, never overlapping).
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    { name: 'Sill', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Frame'] },
    // The pane, thinner than the frame, centred in the wall.
    { name: 'Pane', material: 'glass', x: ['Frame', 'Width - Frame'], y: ['-Glass / 2', 'Glass / 2'], z: ['Frame', 'Height - Frame'] },
    // Bars: copy 0 at the first division, the rest one Bar Spacing apart.
    {
      name: 'Glazing Bar',
      material: 'frame',
      x: ['Frame + [Bar Spacing] - Bar / 2', 'Frame + [Bar Spacing] + Bar / 2'],
      y: [-20, 20],
      z: ['Frame', 'Height - Frame'],
      array: { axis: 'x', count: 'Bars', spacing: '[Bar Spacing]' },
    },
    // Below the sill level and past the +Y face: listed in overhang.
    { name: 'Sill Nosing', material: 'sill', x: ['-Nosing', 'Width + Nosing'], y: [0, 'WallThickness / 2 + Nosing'], z: [-25, 0] },
  ],
  overhang: ['Sill Nosing'],
});
