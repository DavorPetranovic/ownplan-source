import { defineOpeningType } from '../kit';

/**
 * Worked example (not registered): a timber frame rebated for its glass on
 * the +Y (exterior) side, a weathered sill sloping out past the wall face and
 * a bevelled glazing bead under the head. Jambs are plan sections (along z),
 * head, sill and bead are sections along x; corners are [y, z] for those.
 * The joints are butt joints: each jamb's rebate leaves a Rebate square notch
 * at the corners where a joiner would scribe or mitre.
 */
export default defineOpeningType({
  id: 'example-rebated-window',
  name: 'Example - Rebated Frame Window',
  kind: 'window',
  operation: 'fixed',
  nominal: { width: 1200, height: 1200, wallThickness: 110, sill: 900 },
  range: { width: [500, 2400], height: [500, 2100] },
  source: { page: 'none (worked example)', note: 'A fixed light in a rebated timber frame with a sloped sill.' },
  variables: [
    { name: 'Frame', value: 70, min: 40, max: 'min(Width, Height) / 4' },
    { name: 'Rebate', value: 15, min: 8, max: 'Frame - 20' },
    { name: 'Rebate Width', value: 40, min: 'Glass + 10', max: 'WallThickness / 2' },
    { name: 'Glass', value: 10, min: 4, max: 24 },
    { name: 'Sill', value: 60, min: 40, max: 120 },
    { name: 'Sill Edge', value: 25, min: 10, max: 'Sill - 10' },
    { name: 'Nosing', value: 40, min: 0, max: 100 },
    // Where the rebate starts across the wall: the glass sits on +Y of this line.
    { name: 'Stop', value: 0, expr: 'WallThickness / 2 - [Rebate Width]', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Painted timber', color: '#efece4', roughness: 0.6 },
    { key: 'sill', name: 'Hardwood sill', color: '#8b5a2b', roughness: 0.7 },
    { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
  ],
  parts: [
    // Plan sections [x, y], running sill to head.
    {
      name: 'Jamb Left',
      material: 'frame',
      section: {
        along: 'z',
        points: [
          [0, '-WallThickness / 2'],
          ['Frame', '-WallThickness / 2'],
          ['Frame', 'Stop'],
          ['Frame - Rebate', 'Stop'],
          ['Frame - Rebate', 'WallThickness / 2'],
          [0, 'WallThickness / 2'],
        ],
      },
      z: [0, 'Height'],
    },
    {
      name: 'Jamb Right',
      material: 'frame',
      section: {
        along: 'z',
        points: [
          ['Width - Frame', '-WallThickness / 2'],
          ['Width', '-WallThickness / 2'],
          ['Width', 'WallThickness / 2'],
          ['Width - Frame + Rebate', 'WallThickness / 2'],
          ['Width - Frame + Rebate', 'Stop'],
          ['Width - Frame', 'Stop'],
        ],
      },
      z: [0, 'Height'],
    },
    // Sections [y, z] between the jambs.
    {
      name: 'Head',
      material: 'frame',
      section: {
        along: 'x',
        points: [
          ['-WallThickness / 2', 'Height - Frame'],
          ['Stop', 'Height - Frame'],
          ['Stop', 'Height - Frame + Rebate'],
          ['WallThickness / 2', 'Height - Frame + Rebate'],
          ['WallThickness / 2', 'Height'],
          ['-WallThickness / 2', 'Height'],
        ],
      },
      x: ['Frame', 'Width - Frame'],
    },
    // Flat inside, then weathered down and out past the wall face to a Sill Edge nosing.
    {
      name: 'Sill',
      material: 'sill',
      section: {
        along: 'x',
        points: [
          ['-WallThickness / 2', 0],
          ['WallThickness / 2 + Nosing', 0],
          ['WallThickness / 2 + Nosing', '[Sill Edge]'],
          ['Stop', 'Sill'],
          ['-WallThickness / 2', 'Sill'],
        ],
      },
      x: ['Frame', 'Width - Frame'],
    },
    {
      name: 'Pane',
      material: 'glass',
      x: ['Frame - Rebate + 3', 'Width - Frame + Rebate - 3'],
      y: ['Stop + 4', 'Stop + 4 + Glass'],
      z: ['Sill', 'Height - Frame + Rebate - 3'],
    },
    // A bead with a bevelled underside, in the head rebate outside the glass.
    {
      name: 'Bead Head',
      material: 'frame',
      section: {
        along: 'x',
        points: [
          ['Stop + 5 + Glass', 'Height - Frame + Rebate'],
          ['WallThickness / 2', 'Height - Frame + Rebate'],
          ['WallThickness / 2', 'Height - Frame + Rebate - 8'],
          ['Stop + 5 + Glass', 'Height - Frame + Rebate - 22'],
        ],
      },
      x: ['Frame - Rebate', 'Width - Frame + Rebate'],
    },
  ],
});
