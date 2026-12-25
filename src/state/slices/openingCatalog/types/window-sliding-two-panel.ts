/**
 * Two-panel aluminium sliding window (grey powder coat). An outer frame, two
 * equal sashes on offset tracks that overlap at the meeting stiles, one pane
 * each, and a small pull handle on each outer stile.
 *
 * Read from the photo (unit about square, 250 x 248 px):
 * - frame plus sash band on every side is about 7 % of the width (18 px);
 *   the frame face alone is about a third of that band, the sash two thirds;
 * - the meeting zone (glass edge to glass edge across the middle) is about the
 *   same 7 %: two meeting stiles that overlap a little;
 * - the bottom rail reads slightly heavier than the top rail and stiles;
 * - handles are short vertical pulls, about 2 % wide and 12 % of the height,
 *   centred on the outer stiles at mid height.
 *
 * Tracks: the left sash runs on the inner (-Y) track, the right sash on the
 * outer (+Y) track, so the two overlap in X at the middle without touching.
 * The left sash slides: OpenSlide (mm, per opening) moves it and its handle
 * along +X behind the right sash until its meeting stile reaches the right
 * sash's outer stile. Sections and elevations draw it at 0.
 */
import { defineOpeningType } from '../kit';

const HALF = '[Depth] / 2';
// Inner track (left sash) and outer track (right sash).
const IN_Y: [string, string] = ['-Gap / 2 - Sash', '-Gap / 2'];
const OUT_Y: [string, string] = ['Gap / 2', 'Gap / 2 + Sash'];
// Glass centred in each sash.
const IN_GLASS_Y: [string, string] = ['-Gap / 2 - Sash / 2 - Glass / 2', '-Gap / 2 - Sash / 2 + Glass / 2'];
const OUT_GLASS_Y: [string, string] = ['Gap / 2 + Sash / 2 - Glass / 2', 'Gap / 2 + Sash / 2 + Glass / 2'];
// Sash height: inside head and sill of the frame.
const SASH_Z: [string, string] = ['Frame', 'Height - Frame'];
const GLASS_Z: [string, string] = ['Frame + [Bottom Rail]', 'Height - Frame - [Top Rail]'];
const HANDLE_Z: [string, string] = ['Height / 2 - [Handle Height] / 2', 'Height / 2 + [Handle Height] / 2'];

// Left sash (slides by OpenSlide): x from Frame to Frame + [Sash Width]. Right sash (fixed): x from Width - Frame - [Sash Width] to Width - Frame.
const L0 = 'Frame + OpenSlide';
const L1 = 'Frame + [Sash Width] + OpenSlide';
const R0 = 'Width - Frame - [Sash Width]';
const R1 = 'Width - Frame';

export default defineOpeningType({
  id: 'window-sliding-two-panel',
  name: 'Window - Aluminium Sliding Two Panel',
  kind: 'window',
  operation: 'sliding',
  nominal: { width: 1500, height: 1500, wallThickness: 110, sill: 900 },
  range: { width: [800, 3000], height: [500, 2400] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Two-panel aluminium sliding window, grey frame, panels on offset tracks, small vertical handles on the outer stiles.',
  },
  variables: [
    // The left sash stops with its meeting stile against the right sash's outer stile.
    { name: 'OpenSlide', value: 0, min: 0, max: '[Sash Width] - Overlap - Stile' },
    { name: 'Frame', value: 40, min: 25, max: 'min(Width, Height) / 10' },
    { name: 'Frame Depth', value: 80, min: 70, max: 200 },
    { name: 'Stile', value: 65, min: 40, max: 'Width / 10' },
    { name: 'Meeting Stile', value: 65, min: 40, max: 'Width / 10' },
    { name: 'Overlap', value: 22, min: 0, max: 40 },
    { name: 'Top Rail', value: 65, min: 40, max: 'Height / 8' },
    { name: 'Bottom Rail', value: 72, min: 40, max: 'Height / 8' },
    { name: 'Sash', value: 30, min: 20, max: 34 },
    { name: 'Gap', value: 10, hidden: true },
    { name: 'Glass', value: 6, min: 4, max: 12 },
    { name: 'Handle Height', value: 120, min: 60, max: 'Height / 3' },
    { name: 'Handle Width', value: 22, min: 12, max: 30 },
    { name: 'Grip', value: 18, min: 10, max: 20, hidden: true },
    // Frame depth never exceeds the wall.
    { name: 'Depth', value: 0, expr: 'min([Frame Depth], WallThickness)', hidden: true },
    // Each sash spans half the clear width plus half the overlap at the meeting stiles.
    { name: 'Sash Width', value: 0, expr: '(Width - 2 * Frame + Overlap) / 2', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Grey aluminium frame', color: '#6f777c', roughness: 0.45, metalness: 0.5 },
    { key: 'sash', name: 'Grey aluminium sash', color: '#656d72', roughness: 0.45, metalness: 0.5 },
    { key: 'glass', name: 'Glass', color: '#c9dbe6', opacity: 0.3, roughness: 0.05 },
    { key: 'handle', name: 'Black handle', color: '#1e2022', roughness: 0.5, metalness: 0.3 },
  ],
  parts: [
    // Outer frame: jambs full height, head and sill between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: [`-${HALF}`, HALF], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: [`-${HALF}`, HALF], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: [`-${HALF}`, HALF], z: ['Height - Frame', 'Height'] },
    { name: 'Sill', material: 'frame', x: ['Frame', 'Width - Frame'], y: [`-${HALF}`, HALF], z: [0, 'Frame'] },

    // Left sash, inner track.
    { name: 'Left Sash Stile Outer', material: 'sash', x: [L0, `${L0} + Stile`], y: IN_Y, z: SASH_Z },
    { name: 'Left Sash Meeting Stile', material: 'sash', x: [`${L1} - [Meeting Stile]`, L1], y: IN_Y, z: SASH_Z },
    { name: 'Left Sash Top Rail', material: 'sash', x: [`${L0} + Stile`, `${L1} - [Meeting Stile]`], y: IN_Y, z: ['Height - Frame - [Top Rail]', 'Height - Frame'] },
    { name: 'Left Sash Bottom Rail', material: 'sash', x: [`${L0} + Stile`, `${L1} - [Meeting Stile]`], y: IN_Y, z: ['Frame', 'Frame + [Bottom Rail]'] },
    { name: 'Left Pane', material: 'glass', x: [`${L0} + Stile`, `${L1} - [Meeting Stile]`], y: IN_GLASS_Y, z: GLASS_Z },

    // Right sash, outer track.
    { name: 'Right Sash Meeting Stile', material: 'sash', x: [R0, `${R0} + [Meeting Stile]`], y: OUT_Y, z: SASH_Z },
    { name: 'Right Sash Stile Outer', material: 'sash', x: [`${R1} - Stile`, R1], y: OUT_Y, z: SASH_Z },
    { name: 'Right Sash Top Rail', material: 'sash', x: [`${R0} + [Meeting Stile]`, `${R1} - Stile`], y: OUT_Y, z: ['Height - Frame - [Top Rail]', 'Height - Frame'] },
    { name: 'Right Sash Bottom Rail', material: 'sash', x: [`${R0} + [Meeting Stile]`, `${R1} - Stile`], y: OUT_Y, z: ['Frame', 'Frame + [Bottom Rail]'] },
    { name: 'Right Pane', material: 'glass', x: [`${R0} + [Meeting Stile]`, `${R1} - Stile`], y: OUT_GLASS_Y, z: GLASS_Z },

    // Pull handles on the room (-Y) face of each outer stile, at mid height.
    {
      name: 'Left Handle',
      material: 'handle',
      x: [`${L0} + Stile / 2 - [Handle Width] / 2`, `${L0} + Stile / 2 + [Handle Width] / 2`],
      y: ['-Gap / 2 - Sash - Grip', '-Gap / 2 - Sash'],
      z: HANDLE_Z,
    },
    {
      name: 'Right Handle',
      material: 'handle',
      x: [`${R1} - Stile / 2 - [Handle Width] / 2`, `${R1} - Stile / 2 + [Handle Width] / 2`],
      y: ['Gap / 2 - Grip', 'Gap / 2'],
      z: HANDLE_Z,
    },
  ],
  // At Sash 34 the room-side pull stands 2 mm proud of a 110 mm wall.
  overhang: ['Left Handle'],
});
