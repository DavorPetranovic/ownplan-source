import { defineOpeningType } from '../kit';

// Two-panel aluminium sliding patio door (72 x 80 in class, about 1830 x 2030 mm).
// Read from the photo (taken from outside, the +Y side, so it reads right to left: photo-left
// is x = Width): white frame of even width on three sides with a low track sill, two equal
// panels of about half the clear width each, overlapping at the centre by one meeting stile.
// The photo-left panel slides on the interior track and carries the pull handle near its
// outer stile: here it is the panel at the far jamb (x near Width). The photo-right panel sits
// on the exterior track at x = 0 and has a mid rail at about 0.44 of the height. This is also
// how the sliding plan symbol draws it (the x = 0 leaf on the +Y side). Bottom rails read
// about 1.5 times the top rails. White casing trim surrounds the unit on the outside face.
//
// Sliding is driven by OpenSlide (mm, set per opening; sections and elevations draw it at 0):
// the sliding panel and its handle move along -X on their own track, over the fixed panel,
// and stop when the meeting stile reaches the fixed panel's outer stile. OpenAngle has no
// effect, since nothing on this door swings. The plan draws the sliding arrow from that motion.

const IN_TRACK = ['-[Track Gap] - Sash', '-[Track Gap]'] as const; // interior track (sliding panel)
const OUT_TRACK = ['[Track Gap]', '[Track Gap] + Sash'] as const; // exterior track (fixed panel)
const IN_GLASS = ['-[Track Gap] - Sash / 2 - Glass / 2', '-[Track Gap] - Sash / 2 + Glass / 2'] as const;
const OUT_GLASS = ['[Track Gap] + Sash / 2 - Glass / 2', '[Track Gap] + Sash / 2 + Glass / 2'] as const;

export default defineOpeningType({
  id: 'door-sliding-patio',
  name: 'Door - Sliding Patio (2 panel)',
  kind: 'door',
  operation: 'sliding',
  nominal: { width: 1830, height: 2030, wallThickness: 110 },
  range: { width: [1500, 3600], height: [1900, 2700] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: '72 x 80 in two-panel aluminium sliding patio door, white, mid rail on one panel.',
  },
  variables: [
    { name: 'Frame', value: 45, min: 30, max: 80 },
    { name: 'Sill Height', value: 25, min: 10, max: 60 },
    { name: 'Stile', value: 60, min: 40, max: 120 },
    { name: 'Top Rail', value: 60, min: 40, max: 150 },
    { name: 'Bottom Rail', value: 95, min: 50, max: 200 },
    { name: 'Mid Rail', value: 45, min: 25, max: 120 },
    { name: 'Sash', value: 40, min: 30, max: 45 },
    { name: 'Glass', value: 20, min: 6, max: 28 },
    { name: 'Track Gap', value: 5, min: 2, max: 10 },
    { name: 'Trim', value: 1, unit: 'count', min: 0, max: 1 },
    { name: 'Trim Width', value: 90, min: 40, max: 200 },
    { name: 'Handle Height', value: 1050, min: 800, max: 1300 },
    { name: 'OpenSlide', value: 0, min: 0, max: '[Panel Width] - 2 * Stile' },
    // Calculated
    { name: 'Panel Width', value: 0, expr: '(Width - 2 * Frame + Stile) / 2', hidden: true },
    { name: 'Panel Top', value: 0, expr: 'Height - Frame', hidden: true },
    { name: 'Mid Rail Centre', value: 0, expr: 'round(Height * 0.44)', hidden: true },
    { name: 'Slide X', value: 0, expr: 'Width - Frame - [Panel Width] - OpenSlide', hidden: true },
    { name: 'Fixed X', value: 0, expr: 'Frame', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'White aluminium frame', color: '#f2f2ee', roughness: 0.45, metalness: 0.2 },
    { key: 'sash', name: 'White aluminium sash', color: '#f6f6f3', roughness: 0.45, metalness: 0.2 },
    { key: 'track', name: 'Mill aluminium track', color: '#c4c7c9', roughness: 0.35, metalness: 0.6 },
    { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
    { key: 'handle', name: 'Satin handle', color: '#d9d9d6', roughness: 0.3, metalness: 0.7 },
    { key: 'trim', name: 'White casing', color: '#f4f3ee', roughness: 0.6 },
  ],
  parts: [
    // Outer frame: jambs full height, head between them, low track sill between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['[Panel Top]', 'Height'] },
    { name: 'Sill Track', material: 'track', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, '[Sill Height]'] },

    // Sliding panel (photo-left): interior track, at the far jamb, moves toward x = 0 by OpenSlide.
    { name: 'Sliding Stile Meeting', material: 'sash', x: ['[Slide X]', '[Slide X] + Stile'], y: [...IN_TRACK], z: ['[Sill Height]', '[Panel Top]'] },
    { name: 'Sliding Stile Outer', material: 'sash', x: ['[Slide X] + [Panel Width] - Stile', '[Slide X] + [Panel Width]'], y: [...IN_TRACK], z: ['[Sill Height]', '[Panel Top]'] },
    { name: 'Sliding Rail Top', material: 'sash', x: ['[Slide X] + Stile', '[Slide X] + [Panel Width] - Stile'], y: [...IN_TRACK], z: ['[Panel Top] - [Top Rail]', '[Panel Top]'] },
    { name: 'Sliding Rail Bottom', material: 'sash', x: ['[Slide X] + Stile', '[Slide X] + [Panel Width] - Stile'], y: [...IN_TRACK], z: ['[Sill Height]', '[Sill Height] + [Bottom Rail]'] },
    { name: 'Sliding Glass', material: 'glass', x: ['[Slide X] + Stile', '[Slide X] + [Panel Width] - Stile'], y: [...IN_GLASS], z: ['[Sill Height] + [Bottom Rail]', '[Panel Top] - [Top Rail]'] },
    // Pull handle on the interior face of the outer stile.
    { name: 'Handle', material: 'handle', x: ['[Slide X] + [Panel Width] - Stile / 2 - 10', '[Slide X] + [Panel Width] - Stile / 2 + 10'], y: ['-[Track Gap] - Sash - 30', '-[Track Gap] - Sash'], z: ['[Handle Height] - 200', '[Handle Height] + 200'] },

    // Fixed panel (photo-right): exterior track, at x = 0, with a mid rail.
    { name: 'Fixed Stile Outer', material: 'sash', x: ['[Fixed X]', '[Fixed X] + Stile'], y: [...OUT_TRACK], z: ['[Sill Height]', '[Panel Top]'] },
    { name: 'Fixed Stile Meeting', material: 'sash', x: ['[Fixed X] + [Panel Width] - Stile', '[Fixed X] + [Panel Width]'], y: [...OUT_TRACK], z: ['[Sill Height]', '[Panel Top]'] },
    { name: 'Fixed Rail Top', material: 'sash', x: ['[Fixed X] + Stile', '[Fixed X] + [Panel Width] - Stile'], y: [...OUT_TRACK], z: ['[Panel Top] - [Top Rail]', '[Panel Top]'] },
    { name: 'Fixed Rail Mid', material: 'sash', x: ['[Fixed X] + Stile', '[Fixed X] + [Panel Width] - Stile'], y: [...OUT_TRACK], z: ['[Mid Rail Centre] - [Mid Rail] / 2', '[Mid Rail Centre] + [Mid Rail] / 2'] },
    { name: 'Fixed Rail Bottom', material: 'sash', x: ['[Fixed X] + Stile', '[Fixed X] + [Panel Width] - Stile'], y: [...OUT_TRACK], z: ['[Sill Height]', '[Sill Height] + [Bottom Rail]'] },
    { name: 'Fixed Glass Lower', material: 'glass', x: ['[Fixed X] + Stile', '[Fixed X] + [Panel Width] - Stile'], y: [...OUT_GLASS], z: ['[Sill Height] + [Bottom Rail]', '[Mid Rail Centre] - [Mid Rail] / 2'] },
    { name: 'Fixed Glass Upper', material: 'glass', x: ['[Fixed X] + Stile', '[Fixed X] + [Panel Width] - Stile'], y: [...OUT_GLASS], z: ['[Mid Rail Centre] + [Mid Rail] / 2', '[Panel Top] - [Top Rail]'] },

    // Exterior casing trim (on/off with Trim), outside the hole: overhang.
    { name: 'Trim Left', material: 'trim', x: ['-[Trim Width]', 0], y: ['WallThickness / 2', 'WallThickness / 2 + 20'], z: [0, 'Height'], array: { axis: 'x', count: 'Trim', spacing: 1 } },
    { name: 'Trim Right', material: 'trim', x: ['Width', 'Width + [Trim Width]'], y: ['WallThickness / 2', 'WallThickness / 2 + 20'], z: [0, 'Height'], array: { axis: 'x', count: 'Trim', spacing: 1 } },
    { name: 'Trim Head', material: 'trim', x: ['-[Trim Width]', 'Width + [Trim Width]'], y: ['WallThickness / 2', 'WallThickness / 2 + 20'], z: ['Height', 'Height + [Trim Width]'], array: { axis: 'x', count: 'Trim', spacing: 1 } },
  ],
  // The pull handle stands proud of the interior wall face on a thin wall: the plan cut shows it there.
  overhang: ['Trim Left', 'Trim Right', 'Trim Head', 'Handle'],
});
