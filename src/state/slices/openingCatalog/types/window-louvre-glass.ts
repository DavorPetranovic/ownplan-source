import { defineOpeningType } from '../kit';

// Glass louvre (jalousie) window in an aluminium frame.
// Photo: square-ish unit (about 1 : 1.05 W : H), slim silver frame, dark weather seal under
// the head, six glass blades held by clips on both jambs, blade pitch about 1/6 of the clear
// height, the blades turned open.
// Each blade row is one tilted, arrayed part: copy i turns about its own long centre line,
// shifted i * Pitch up, so all blades open together. The clips name the same line and angle.
// Blades are Pitch + Lap high, so when shut they lap over the blade below, as real jalousie
// glass does. A floor on the angle (Shut Angle) keeps neighbouring blades and clips apart at
// that lap, so the blades can never be turned flat into each other.
// Blade Angle is the type's own variable: the blades keep it in 3D, sections and elevations.
// A positive angle tips the top edge in (-Y) and the bottom edge out (+Y, the drip side),
// so rain on the outer face runs outward.
export default defineOpeningType({
  id: 'window-louvre-glass',
  name: 'Window - Glass Louvre',
  kind: 'window',
  operation: 'louvre',
  nominal: { width: 800, height: 900, wallThickness: 110, sill: 1000 },
  range: { width: [300, 1200], height: [400, 2400] },
  source: { page: 'generic type, proportions read from a public product photo', note: 'jalousie window; blades shown turned open' },
  variables: [
    { name: 'Blade Angle', value: 45, unit: 'deg', min: 0, max: 85 },
    { name: 'Frame', value: 40, min: 25, max: 'min(Width, Height) / 6' },
    { name: 'Frame Depth', value: 100, min: 50, max: 200 },
    { name: 'Seal', value: 10, min: 2, max: 30 },
    { name: 'Blade Pitch', value: 140, min: 80, max: 200 },
    { name: 'Lap', value: 12, min: 0, max: 30 },
    { name: 'Glass', value: 5, min: 3, max: 8 },
    { name: 'Clip', value: 15, min: 8, max: 40 },
    { name: 'Clip Height', value: 50, min: 20, max: 120 },
    { name: 'Drip', value: 30, min: 0, max: 80 },
    { name: 'FD', value: 0, expr: 'min([Frame Depth], WallThickness)', hidden: true },
    { name: 'Clear Height', value: 0, expr: 'Height - 2 * Frame - Seal', hidden: true },
    { name: 'Blades', value: 0, unit: 'count', expr: 'clamp(round([Clear Height] / [Blade Pitch]), 2, 24)', hidden: true },
    { name: 'Pitch', value: 0, expr: '([Clear Height] - Lap) / Blades', hidden: true },
    { name: 'Blade H', value: 0, expr: 'Pitch + Lap', hidden: true },
    { name: 'Clip H', value: 0, expr: 'min([Clip Height], Pitch)', hidden: true },
    // Clip thickness across the blade: the glass plus a 3 mm channel wall each side.
    { name: 'Clip T', value: 0, expr: 'Glass + 6', hidden: true },
    // Smallest angle at which neighbouring clips (the thickest tilted part) clear each other:
    // Pitch * sin(a) >= Clip T, with asin(t) taken as 60 * t degrees (a safe upper bound for small t).
    { name: 'Shut Angle', value: 0, unit: 'deg', expr: 'min(60, 60 * ([Clip T] + 1) / Pitch)', hidden: true },
    { name: 'Tilt', value: 0, unit: 'deg', expr: 'max([Blade Angle], [Shut Angle])', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Anodised aluminium', color: '#c9cdd1', roughness: 0.35, metalness: 0.6 },
    { key: 'clip', name: 'Blade clip', color: '#9ba1a7', roughness: 0.4, metalness: 0.5 },
    { key: 'seal', name: 'Weather seal', color: '#2a2a2a', roughness: 0.8 },
    { key: 'glass', name: 'Louvre glass', color: '#a8cfc4', opacity: 0.3, roughness: 0.05 },
  ],
  parts: [
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-FD / 2', 'FD / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-FD / 2', 'FD / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-FD / 2', 'FD / 2'], z: ['Height - Frame', 'Height'] },
    { name: 'Sill', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-FD / 2', 'FD / 2'], z: [0, 'Frame'] },
    { name: 'Drip Sill', material: 'frame', x: [0, 'Width'], y: ['FD / 2', 'WallThickness / 2 + Drip'], z: [0, 15] },
    { name: 'Head Seal', material: 'seal', x: ['Frame', 'Width - Frame'], y: ['-FD / 2', 'FD / 2'], z: ['Height - Frame - Seal', 'Height - Frame'] },
    // Copy 0 is the lowest blade, [Blade H] high, centred on y = 0 and turned about its centre line.
    {
      name: 'Blade', material: 'glass',
      x: ['Frame + Clip', 'Width - Frame - Clip'], y: ['-Glass / 2', 'Glass / 2'],
      z: ['Frame', 'Frame + [Blade H]'],
      tilt: { axis: 'x', at: [0, 'Frame + [Blade H] / 2'], angle: 'Tilt' },
      array: { axis: 'z', count: 'Blades', spacing: 'Pitch' },
    },
    {
      name: 'Clip Left', material: 'clip',
      x: ['Frame', 'Frame + Clip'], y: ['-[Clip T] / 2', '[Clip T] / 2'],
      z: ['Frame + [Blade H] / 2 - [Clip H] / 2', 'Frame + [Blade H] / 2 + [Clip H] / 2'],
      tilt: { axis: 'x', at: [0, 'Frame + [Blade H] / 2'], angle: 'Tilt' },
      array: { axis: 'z', count: 'Blades', spacing: 'Pitch' },
    },
    {
      name: 'Clip Right', material: 'clip',
      x: ['Width - Frame - Clip', 'Width - Frame'], y: ['-[Clip T] / 2', '[Clip T] / 2'],
      z: ['Frame + [Blade H] / 2 - [Clip H] / 2', 'Frame + [Blade H] / 2 + [Clip H] / 2'],
      tilt: { axis: 'x', at: [0, 'Frame + [Blade H] / 2'], angle: 'Tilt' },
      array: { axis: 'z', count: 'Blades', spacing: 'Pitch' },
    },
  ],
  overhang: ['Drip Sill'],
});
