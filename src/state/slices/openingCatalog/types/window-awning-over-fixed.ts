import { defineOpeningType } from '../kit';

// Aluminium window in two bays: an awning sash over a fixed pane in each bay.
// Each sash hangs from a line along the outer face of its head rail and swings
// its bottom out toward +Y by OpenAngle (25 degrees, as in the photo). Every
// sash part (stiles, rails, glass, beads) names that same line and angle, so
// the sash turns as one. A chain winder sits on the transom inside the sash;
// its arm runs from the winder to the bottom rail and follows the sash open.
// Bays repeat along X (array), so a wider unit can take a third bay.

const BX0 = 'Frame';
const BX1 = 'Frame + [Bay Width]';
const SASH_Y: [string, string] = ['-[Sash Depth] / 2', '[Sash Depth] / 2'];
const FRAME_Y: [string, string] = ['-[Depth] / 2', '[Depth] / 2'];
const BEAD_Y: [string, string] = ['Glass / 2', 'Glass / 2 + 8'];
const BAYS = { axis: 'x' as const, count: 'Bays', spacing: '[Bay Pitch]' };
// Hinge line of the awning sash: outer face of the sash, under the head.
const SASH_TILT = { axis: 'x' as const, at: ['[Sash Depth] / 2', 'Height - Frame'] as [string, string], angle: 'OpenAngle' };
// Winder centre along X within copy 0 of the bays.
const WX = BX0 + ' + [Bay Width] / 2';

export default defineOpeningType({
  id: 'window-awning-over-fixed',
  name: 'Window - Awning over Fixed, Aluminium',
  kind: 'window',
  operation: 'awning',
  nominal: { width: 1810, height: 1800, wallThickness: 110, sill: 900 },
  range: { width: [600, 3600], height: [700, 2400] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Aluminium window 1800 h x 1810 w, two bays: a top-hung awning sash over a fixed pane in each bay, sashes open about 25 degrees on chain winders.',
  },
  variables: [
    // Sections and elevations draw the sashes shut (OpenAngle 0); 3D shows them open.
    { name: 'OpenAngle', value: 25, unit: 'deg', min: 0, max: 45 },
    { name: 'Frame', value: 50, min: 30, max: 80 },
    { name: 'Frame Depth', value: 100, min: 60, max: 150 },
    { name: 'Mullion', value: 50, min: 30, max: 100 },
    { name: 'Transom', value: 50, min: 30, max: 100 },
    { name: 'Sash', value: 45, min: 30, max: 80 },
    { name: 'Sash Depth', value: 40, min: 25, max: 50 },
    { name: 'Glass', value: 6, min: 4, max: 12 },
    { name: 'Bead', value: 12, min: 6, max: 20 },
    { name: 'Bays', value: 2, unit: 'count', min: 1, max: 'min(4, max(1, floor((Width - 2 * Frame + Mullion) / (Mullion + 2 * Sash + 100))))' }, // a bay keeps 100 of glass
    { name: 'Awning Share', value: 50, unit: 'count', min: 25, max: 75 },
    { name: 'Depth', value: 0, expr: 'min([Frame Depth], WallThickness)', hidden: true },
    { name: 'Bay Width', value: 0, expr: '(Width - 2 * Frame - (Bays - 1) * Mullion) / Bays', hidden: true },
    { name: 'Bay Pitch', value: 0, expr: '[Bay Width] + Mullion', hidden: true },
    { name: 'Awning Height', value: 0, expr: '(Height - 2 * Frame - Transom) * [Awning Share] / 100', hidden: true },
    { name: 'Transom Bottom', value: 0, expr: 'Height - Frame - [Awning Height] - Transom', hidden: true },
    { name: 'Transom Top', value: 0, expr: '[Transom Bottom] + Transom', hidden: true },
    // Chain winder: body on the transom inside the sash, arm to the bottom rail at the height of the winder top.
    { name: 'Winder', value: 30, hidden: true },
    { name: 'Arm', value: 8, hidden: true },
    { name: 'Arm Reach', value: 0, expr: '[Awning Height] - Winder', hidden: true },
    { name: 'Arm Start Y', value: 0, expr: '-[Sash Depth] / 2 - 12', hidden: true },
    { name: 'Arm Start Z', value: 0, expr: '[Transom Top] + Winder', hidden: true },
    // The inner face of the bottom rail, Winder above its foot, turned with the sash about its hinge line.
    {
      name: 'Arm End Y', value: 0, hidden: true,
      expr: '[Sash Depth] / 2 - [Sash Depth] * cos(OpenAngle) + [Arm Reach] * sin(OpenAngle)',
    },
    {
      name: 'Arm End Z', value: 0, hidden: true,
      expr: 'Height - Frame - [Sash Depth] * sin(OpenAngle) - [Arm Reach] * cos(OpenAngle)',
    },
  ],
  materials: [
    { key: 'frame', name: 'Aluminium frame, silver', color: '#c8ccd0', roughness: 0.35, metalness: 0.6 },
    { key: 'sash', name: 'Aluminium sash, silver', color: '#bfc4c8', roughness: 0.35, metalness: 0.6 },
    { key: 'gasket', name: 'Glazing bead, dark grey', color: '#2e3235', roughness: 0.6 },
    { key: 'glass', name: 'Glass', color: '#a9d3d6', opacity: 0.3, roughness: 0.05 },
    { key: 'hardware', name: 'Winder, grey', color: '#8a8f94', roughness: 0.4, metalness: 0.5 },
  ],
  parts: [
    // Outer frame: jambs full height, head and sill between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: FRAME_Y, z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: FRAME_Y, z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: FRAME_Y, z: ['Height - Frame', 'Height'] },
    { name: 'Sill', material: 'frame', x: ['Frame', 'Width - Frame'], y: FRAME_Y, z: [0, 'Frame'] },
    // Mullions between bays, full inner height.
    {
      name: 'Mullion', material: 'frame', x: [BX1, BX1 + ' + Mullion'], y: FRAME_Y, z: ['Frame', 'Height - Frame'],
      array: { axis: 'x', count: 'Bays - 1', spacing: '[Bay Pitch]' },
    },
    // Transom in each bay, between the mullions.
    { name: 'Transom', material: 'frame', x: [BX0, BX1], y: FRAME_Y, z: ['[Transom Bottom]', '[Transom Top]'], array: BAYS },

    // Lower fixed pane, glazed into the frame, with a dark bead on the outside face.
    { name: 'Fixed Glass', material: 'glass', x: [BX0, BX1], y: ['-Glass / 2', 'Glass / 2'], z: ['Frame', '[Transom Bottom]'], array: BAYS },
    { name: 'Fixed Bead Left', material: 'gasket', x: [BX0, BX0 + ' + Bead'], y: BEAD_Y, z: ['Frame', '[Transom Bottom]'], array: BAYS },
    { name: 'Fixed Bead Right', material: 'gasket', x: [BX1 + ' - Bead', BX1], y: BEAD_Y, z: ['Frame', '[Transom Bottom]'], array: BAYS },
    { name: 'Fixed Bead Bottom', material: 'gasket', x: [BX0 + ' + Bead', BX1 + ' - Bead'], y: BEAD_Y, z: ['Frame', 'Frame + Bead'], array: BAYS },
    { name: 'Fixed Bead Top', material: 'gasket', x: [BX0 + ' + Bead', BX1 + ' - Bead'], y: BEAD_Y, z: ['[Transom Bottom] - Bead', '[Transom Bottom]'], array: BAYS },

    // Upper awning sash: stiles full sash height, rails between them, all turned about the head line.
    { name: 'Sash Stile Left', material: 'sash', x: [BX0, BX0 + ' + Sash'], y: SASH_Y, z: ['[Transom Top]', 'Height - Frame'], tilt: SASH_TILT, array: BAYS },
    { name: 'Sash Stile Right', material: 'sash', x: [BX1 + ' - Sash', BX1], y: SASH_Y, z: ['[Transom Top]', 'Height - Frame'], tilt: SASH_TILT, array: BAYS },
    {
      name: 'Sash Rail Bottom', material: 'sash', x: [BX0 + ' + Sash', BX1 + ' - Sash'], y: SASH_Y,
      z: ['[Transom Top]', '[Transom Top] + Sash'], tilt: SASH_TILT, array: BAYS,
    },
    {
      name: 'Sash Rail Top', material: 'sash', x: [BX0 + ' + Sash', BX1 + ' - Sash'], y: SASH_Y,
      z: ['Height - Frame - Sash', 'Height - Frame'], tilt: SASH_TILT, array: BAYS,
    },
    {
      name: 'Sash Glass', material: 'glass', x: [BX0 + ' + Sash', BX1 + ' - Sash'], y: ['-Glass / 2', 'Glass / 2'],
      z: ['[Transom Top] + Sash', 'Height - Frame - Sash'], tilt: SASH_TILT, array: BAYS,
    },
    {
      name: 'Sash Bead Left', material: 'gasket', x: [BX0 + ' + Sash', BX0 + ' + Sash + Bead'], y: BEAD_Y,
      z: ['[Transom Top] + Sash', 'Height - Frame - Sash'], tilt: SASH_TILT, array: BAYS,
    },
    {
      name: 'Sash Bead Right', material: 'gasket', x: [BX1 + ' - Sash - Bead', BX1 + ' - Sash'], y: BEAD_Y,
      z: ['[Transom Top] + Sash', 'Height - Frame - Sash'], tilt: SASH_TILT, array: BAYS,
    },
    {
      name: 'Sash Bead Bottom', material: 'gasket', x: [BX0 + ' + Sash + Bead', BX1 + ' - Sash - Bead'], y: BEAD_Y,
      z: ['[Transom Top] + Sash', '[Transom Top] + Sash + Bead'], tilt: SASH_TILT, array: BAYS,
    },
    {
      name: 'Sash Bead Top', material: 'gasket', x: [BX0 + ' + Sash + Bead', BX1 + ' - Sash - Bead'], y: BEAD_Y,
      z: ['Height - Frame - Sash - Bead', 'Height - Frame - Sash'], tilt: SASH_TILT, array: BAYS,
    },

    // Chain winder on the transom, inside the sash, centred in the bay.
    {
      name: 'Winder', material: 'hardware', x: [WX + ' - 40', WX + ' + 40'], y: ['[Arm Start Y] - 14', '[Arm Start Y] + 6'],
      z: ['[Transom Top]', '[Arm Start Z]'], array: BAYS,
    },
    // Arm from the top of the winder to the inner face of the bottom rail (plumb ends, Arm thick).
    {
      name: 'Winder Arm', material: 'hardware',
      section: {
        along: 'x',
        points: [
          ['[Arm Start Y]', '[Arm Start Z]'],
          ['[Arm End Y]', '[Arm End Z]'],
          ['[Arm End Y]', '[Arm End Z] + Arm'],
          ['[Arm Start Y]', '[Arm Start Z] + Arm'],
        ],
      },
      x: [WX + ' - 5', WX + ' + 5'], array: BAYS,
    },
  ],
});
