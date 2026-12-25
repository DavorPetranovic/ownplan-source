import { defineOpeningType } from '../kit';

// Dutch (stable) door read from the photo (door 152 px wide, 273 px high):
// - split between the leaves at 0.49 of the height (135 px of 273 from the floor);
// - top leaf: a six-lite window (3 x 2) centred in the leaf, lites 0.53 of the door width
//   and 0.47 of the top leaf height, with a timber trim about 13 px (90 mm) wide around it;
// - both leaves carry a face frame (stiles about 100, rails about 110) with black strap
//   hinges along the rails on the hinge side and latches on the far side at the split;
// - an exterior casing about 100 mm wide runs round the jambs and head;
// - the bottom leaf's panel (inside its stiles and rails) carries an X brace about 95 mm
//   wide, corner to corner. Each brace is one slope with level end cuts that sit on the
//   rails and touch the stiles at the panel corners. [Brace Cut] is the run of one end cut,
//   solved from the panel size so the corners land exactly: with run D, rise R and brace
//   width w, the cut s obeys s * R = w * sqrt((D - s)^2 + R^2), the quadratic below.
//   The two braces cross in a half-lap, so they may share the crossing (allowOverlap in the test).

const TOP: { about: [string, string]; angle: string } = { about: ['Frame', 'Leaf / 2'], angle: 'OpenAngle + [Top Open]' };
const BOT: { about: [string, string]; angle: string } = { about: ['Frame', 'Leaf / 2'], angle: 'OpenAngle' };
const FACE = ['Leaf / 2', 'Leaf / 2 + Face'] as [string, string];
const IRON = ['Leaf / 2 + Face', 'Leaf / 2 + Face + 6'] as [string, string];
const FULL = ['-Leaf / 2', 'Leaf / 2'] as [string, string];

export default defineOpeningType({
  id: 'door-dutch-stable',
  name: 'Door - Dutch Stable',
  kind: 'door',
  operation: 'hinged',
  nominal: { width: 1100, height: 2050, wallThickness: 110 },
  range: { width: [800, 1400], height: [1800, 2700] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Dutch (stable) door: top leaf with a six-lite window, bottom leaf with an X cross brace, strap hinges.',
  },
  variables: [
    { name: 'Frame', value: 40, min: 20, max: 80 },
    { name: 'Leaf', value: 45, min: 35, max: 60 },
    { name: 'Face', value: 20, min: 10, max: 30 },
    { name: 'Stile', value: 100, min: 60, max: 150 },
    { name: 'Rail', value: 110, min: 60, max: 160 },
    { name: 'Casing', value: 100, min: 0, max: 200 },
    { name: 'Win Trim', value: 80, min: 40, max: 120 },
    { name: 'Sash', value: 30, min: 20, max: 50 },
    { name: 'Bar', value: 22, min: 15, max: 40 },
    { name: 'Glass', value: 6, min: 4, max: 12 },
    { name: 'Brace', value: 95, min: 50, max: 150 },
    { name: 'Top Open', value: 0, unit: 'deg', min: 0, max: 180 },
    { name: 'Leaf Width', value: 0, expr: 'Width - 2 * Frame', hidden: true },
    { name: 'Split', value: 0, expr: 'clamp(round(0.49 * Height), 700, Height - 800)', hidden: true },
    { name: 'Bot Z1', value: 0, expr: 'Split - 1.5', hidden: true },
    { name: 'Top Z0', value: 0, expr: 'Split + 1.5', hidden: true },
    { name: 'Top Z1', value: 0, expr: 'Height - Frame - 3', hidden: true },
    { name: 'Top H', value: 0, expr: '[Top Z1] - [Top Z0]', hidden: true },
    { name: 'Win W', value: 0, expr: 'clamp(0.57 * [Leaf Width], 300, [Leaf Width] - 2 * (Stile + [Win Trim] + 20))', hidden: true },
    { name: 'Win H', value: 0, expr: 'clamp(0.53 * [Top H], 250, [Top H] - 2 * (Rail + [Win Trim] + 20))', hidden: true },
    { name: 'Win X0', value: 0, expr: 'Frame + ([Leaf Width] - [Win W]) / 2', hidden: true },
    { name: 'Win X1', value: 0, expr: '[Win X0] + [Win W]', hidden: true },
    { name: 'Win Z0', value: 0, expr: '[Top Z0] + ([Top H] - [Win H]) / 2', hidden: true },
    { name: 'Win Z1', value: 0, expr: '[Win Z0] + [Win H]', hidden: true },
    { name: 'Lite W', value: 0, expr: '([Win W] - 2 * Sash - 2 * Bar) / 3', hidden: true },
    { name: 'Lite H', value: 0, expr: '([Win H] - 2 * Sash - Bar) / 2', hidden: true },
    { name: 'Strap Len', value: 0, expr: 'clamp(0.42 * [Leaf Width], 250, [Leaf Width] - 300)', hidden: true },
    // Bottom panel inside the face frame, and the X brace end cut.
    { name: 'Panel X0', value: 0, expr: 'Frame + Stile', hidden: true },
    { name: 'Panel X1', value: 0, expr: 'Width - Frame - Stile', hidden: true },
    { name: 'Panel Z0', value: 0, expr: '10 + Rail', hidden: true },
    { name: 'Panel Z1', value: 0, expr: '[Bot Z1] - Rail', hidden: true },
    { name: 'Panel D', value: 0, expr: '[Panel X1] - [Panel X0]', hidden: true },
    { name: 'Panel R', value: 0, expr: '[Panel Z1] - [Panel Z0]', hidden: true },
    {
      name: 'Brace Cut', value: 0, hidden: true,
      expr: '(sqrt(Brace * Brace * Brace * Brace * [Panel D] * [Panel D] + ([Panel R] * [Panel R] - Brace * Brace) * Brace * Brace * ([Panel D] * [Panel D] + [Panel R] * [Panel R])) - Brace * Brace * [Panel D]) / ([Panel R] * [Panel R] - Brace * Brace)',
    },
  ],
  materials: [
    { key: 'frame', name: 'Pine jamb', color: '#cdb48c', roughness: 0.8 },
    { key: 'leaf', name: 'Pine leaf', color: '#d8c3a0', roughness: 0.8 },
    { key: 'trim', name: 'Pine trim', color: '#e2cfae', roughness: 0.8 },
    { key: 'sash', name: 'White sash', color: '#ece9e2', roughness: 0.6 },
    { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
    { key: 'iron', name: 'Black iron', color: '#1e1e1e', roughness: 0.5, metalness: 0.6 },
  ],
  parts: [
    // Frame: jambs full height, head between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head Jamb', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
    // Exterior casing on the wall face.
    { name: 'Casing Left', material: 'trim', x: ['-max(Casing, 1)', 0], y: ['WallThickness / 2', 'WallThickness / 2 + 20'], z: [0, 'Height'] },
    { name: 'Casing Right', material: 'trim', x: ['Width', 'Width + max(Casing, 1)'], y: ['WallThickness / 2', 'WallThickness / 2 + 20'], z: [0, 'Height'] },
    { name: 'Casing Head', material: 'trim', x: ['-max(Casing, 1)', 'Width + max(Casing, 1)'], y: ['WallThickness / 2', 'WallThickness / 2 + 20'], z: ['Height', 'Height + max(Casing, 1)'] },

    // Bottom leaf: slab and face frame.
    { name: 'Bottom Slab', material: 'leaf', x: ['Frame', 'Width - Frame'], y: FULL, z: [10, '[Bot Z1]'], hinge: BOT },
    { name: 'Bottom Stile Left', material: 'trim', x: ['Frame', 'Frame + Stile'], y: FACE, z: [10, '[Bot Z1]'], hinge: BOT },
    { name: 'Bottom Stile Right', material: 'trim', x: ['Width - Frame - Stile', 'Width - Frame'], y: FACE, z: [10, '[Bot Z1]'], hinge: BOT },
    { name: 'Bottom Rail Lower', material: 'trim', x: ['Frame + Stile', 'Width - Frame - Stile'], y: FACE, z: [10, '10 + Rail'], hinge: BOT },
    { name: 'Bottom Rail Upper', material: 'trim', x: ['Frame + Stile', 'Width - Frame - Stile'], y: FACE, z: ['[Bot Z1] - Rail', '[Bot Z1]'], hinge: BOT },
    // X brace in the panel: level ends on the rails, outer corners at the stiles.
    {
      name: 'Bottom Brace Rising', material: 'trim',
      slope: { from: ['[Panel X0] + [Brace Cut] / 2', '[Panel Z0]'], to: ['[Panel X1] - [Brace Cut] / 2', '[Panel Z1]'], width: 'Brace' },
      y: FACE, hinge: BOT,
    },
    {
      name: 'Bottom Brace Falling', material: 'trim',
      slope: { from: ['[Panel X1] - [Brace Cut] / 2', '[Panel Z0]'], to: ['[Panel X0] + [Brace Cut] / 2', '[Panel Z1]'], width: 'Brace' },
      y: FACE, hinge: BOT,
    },
    { name: 'Bottom Strap Lower', material: 'iron', x: ['Frame + 20', 'Frame + 20 + [Strap Len]'], y: IRON, z: ['10 + Rail / 2 - 15', '10 + Rail / 2 + 15'], hinge: BOT },
    { name: 'Bottom Strap Upper', material: 'iron', x: ['Frame + 20', 'Frame + 20 + [Strap Len]'], y: IRON, z: ['[Bot Z1] - Rail / 2 - 15', '[Bot Z1] - Rail / 2 + 15'], hinge: BOT },
    { name: 'Bottom Latch', material: 'iron', x: ['Width - Frame - 150', 'Width - Frame - 30'], y: ['Leaf / 2 + Face', 'Leaf / 2 + Face + 15'], z: ['[Bot Z1] - Rail / 2 - 20', '[Bot Z1] - Rail / 2 + 20'], hinge: BOT },

    // Top leaf: slab round the window opening.
    { name: 'Top Slab Left', material: 'leaf', x: ['Frame', '[Win X0]'], y: FULL, z: ['[Top Z0]', '[Top Z1]'], hinge: TOP },
    { name: 'Top Slab Right', material: 'leaf', x: ['[Win X1]', 'Width - Frame'], y: FULL, z: ['[Top Z0]', '[Top Z1]'], hinge: TOP },
    { name: 'Top Slab Below', material: 'leaf', x: ['[Win X0]', '[Win X1]'], y: FULL, z: ['[Top Z0]', '[Win Z0]'], hinge: TOP },
    { name: 'Top Slab Above', material: 'leaf', x: ['[Win X0]', '[Win X1]'], y: FULL, z: ['[Win Z1]', '[Top Z1]'], hinge: TOP },
    // Top leaf face frame.
    { name: 'Top Stile Left', material: 'trim', x: ['Frame', 'Frame + Stile'], y: FACE, z: ['[Top Z0]', '[Top Z1]'], hinge: TOP },
    { name: 'Top Stile Right', material: 'trim', x: ['Width - Frame - Stile', 'Width - Frame'], y: FACE, z: ['[Top Z0]', '[Top Z1]'], hinge: TOP },
    { name: 'Top Rail Lower', material: 'trim', x: ['Frame + Stile', 'Width - Frame - Stile'], y: FACE, z: ['[Top Z0]', '[Top Z0] + Rail'], hinge: TOP },
    { name: 'Top Rail Upper', material: 'trim', x: ['Frame + Stile', 'Width - Frame - Stile'], y: FACE, z: ['[Top Z1] - Rail', '[Top Z1]'], hinge: TOP },
    // Window trim on the face, round the opening.
    { name: 'Window Trim Left', material: 'trim', x: ['[Win X0] - [Win Trim]', '[Win X0]'], y: FACE, z: ['[Win Z0] - [Win Trim]', '[Win Z1] + [Win Trim]'], hinge: TOP },
    { name: 'Window Trim Right', material: 'trim', x: ['[Win X1]', '[Win X1] + [Win Trim]'], y: FACE, z: ['[Win Z0] - [Win Trim]', '[Win Z1] + [Win Trim]'], hinge: TOP },
    { name: 'Window Trim Below', material: 'trim', x: ['[Win X0]', '[Win X1]'], y: FACE, z: ['[Win Z0] - [Win Trim]', '[Win Z0]'], hinge: TOP },
    { name: 'Window Trim Above', material: 'trim', x: ['[Win X0]', '[Win X1]'], y: FACE, z: ['[Win Z1]', '[Win Z1] + [Win Trim]'], hinge: TOP },
    // Six-lite sash in the opening.
    { name: 'Sash Left', material: 'sash', x: ['[Win X0]', '[Win X0] + Sash'], y: FULL, z: ['[Win Z0]', '[Win Z1]'], hinge: TOP },
    { name: 'Sash Right', material: 'sash', x: ['[Win X1] - Sash', '[Win X1]'], y: FULL, z: ['[Win Z0]', '[Win Z1]'], hinge: TOP },
    { name: 'Sash Bottom', material: 'sash', x: ['[Win X0] + Sash', '[Win X1] - Sash'], y: FULL, z: ['[Win Z0]', '[Win Z0] + Sash'], hinge: TOP },
    { name: 'Sash Top', material: 'sash', x: ['[Win X0] + Sash', '[Win X1] - Sash'], y: FULL, z: ['[Win Z1] - Sash', '[Win Z1]'], hinge: TOP },
    { name: 'Glass', material: 'glass', x: ['[Win X0] + Sash', '[Win X1] - Sash'], y: ['-Glass / 2', 'Glass / 2'], z: ['[Win Z0] + Sash', '[Win Z1] - Sash'], hinge: TOP },
    {
      name: 'Glazing Bar Vertical', material: 'sash',
      x: ['[Win X0] + Sash + [Lite W]', '[Win X0] + Sash + [Lite W] + Bar'], y: [-12, 12], z: ['[Win Z0] + Sash', '[Win Z1] - Sash'],
      array: { axis: 'x', count: 2, spacing: '[Lite W] + Bar' }, hinge: TOP,
    },
    {
      name: 'Glazing Bar Horizontal', material: 'sash',
      x: ['[Win X0] + Sash', '[Win X0] + Sash + [Lite W]'], y: [-12, 12], z: ['[Win Z0] + Sash + [Lite H]', '[Win Z0] + Sash + [Lite H] + Bar'],
      array: { axis: 'x', count: 3, spacing: '[Lite W] + Bar' }, hinge: TOP,
    },
    // Top leaf hardware.
    { name: 'Top Strap Upper', material: 'iron', x: ['Frame + 20', 'Frame + 20 + [Strap Len]'], y: IRON, z: ['[Top Z1] - Rail / 2 - 15', '[Top Z1] - Rail / 2 + 15'], hinge: TOP },
    { name: 'Top Strap Lower', material: 'iron', x: ['Frame + 20', 'Frame + 20 + [Strap Len]'], y: IRON, z: ['[Top Z0] + Rail / 2 - 15', '[Top Z0] + Rail / 2 + 15'], hinge: TOP },
    { name: 'Top Latch', material: 'iron', x: ['Width - Frame - 150', 'Width - Frame - 30'], y: ['Leaf / 2 + Face', 'Leaf / 2 + Face + 15'], z: ['[Top Z0] + Rail / 2 - 20', '[Top Z0] + Rail / 2 + 20'], hinge: TOP },
  ],
  overhang: ['Casing Left', 'Casing Right', 'Casing Head'],
});
