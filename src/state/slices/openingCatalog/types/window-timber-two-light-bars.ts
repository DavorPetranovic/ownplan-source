/**
 * Timber two-light casement window: two side-hung sashes meeting at the centre
 * (no fixed mullion), each sash divided 2 columns x 4 rows by glazing bars, and a
 * projecting timber sill. Golden oak stained timber.
 *
 * Read from the photo (overall frame about 1 : 1.25, W : H):
 * - outer frame face about 4.5 % of the width; sash stiles and top rail about 5 %;
 *   bottom rail a little deeper (about 6.5 %);
 * - each sash 2 lites wide and 4 lites high, lites tall (about 1 : 1.5);
 * - sill board projects about 45 mm past the outer face and runs past the jambs.
 *
 * Scaling: frame, stiles, rails and bars keep their section; the lites stretch.
 * The lite layout (2 columns fixed, Rows a count variable) is chosen with the order,
 * so it does not multiply with size.
 *
 * Grid: vertical bars run the full glass height; horizontal bars are split into one
 * arrayed segment per lite column so no two bar boxes overlap.
 */
import { defineOpeningType } from '../kit';

const LEFT: { about: [string, string]; angle: string } = { about: ['Frame', '[Sash Depth] / 2'], angle: 'OpenAngle' };
const RIGHT: { about: [string, string]; angle: string } = { about: ['Width - Frame', '[Sash Depth] / 2'], angle: '-OpenAngle' };
const SASH_Y = ['-[Sash Depth] / 2', '[Sash Depth] / 2'] as [string, string];
const GLASS_Y = ['-Glass / 2', 'Glass / 2'] as [string, string];
const BAR_Y = ['-[Bar Depth] / 2', '[Bar Depth] / 2'] as [string, string];
const FRAME_Y = ['-[Frame Depth] / 2', '[Frame Depth] / 2'] as [string, string];

export default defineOpeningType({
  id: 'window-timber-two-light-bars',
  name: 'Window - Timber Two-Light Casement with Glazing Bars',
  kind: 'window',
  operation: 'casement',
  nominal: { width: 1100, height: 1400, wallThickness: 110, sill: 900 },
  range: { width: [700, 2400], height: [700, 2100] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Timber two-light casement, each light divided 2 x 4 by glazing bars, projecting timber sill.',
  },
  variables: [
    { name: 'Frame', value: 50, min: 30, max: 'min(Width, Height) / 8' },
    { name: 'Stile', value: 55, min: 35, max: 'min(100, Width / 10)' },
    { name: 'Top Rail', value: 55, min: 35, max: 'min(120, Height / 10)' },
    { name: 'Bottom Rail', value: 75, min: 35, max: 'min(150, Height / 8)' },
    { name: 'Bar', value: 22, min: 12, max: 40 },
    { name: 'Rows', value: 4, unit: 'count', min: 1, max: 8 },
    { name: 'Sash Depth', value: 50, min: 35, max: 70 },
    { name: 'Glass', value: 20, min: 4, max: 30 },
    { name: 'Nosing', value: 45, min: 0, max: 120 },
    { name: 'Sill Board', value: 45, min: 20, max: 80 },
    { name: 'Horn', value: 40, min: 0, max: 150 },
    { name: 'OpenAngle', value: 0, unit: 'deg', min: 0, max: 90 },
    { name: 'Frame Depth', value: 0, expr: 'clamp(WallThickness, [Sash Depth] + 10, 90)', hidden: true },
    { name: 'Bar Depth', value: 0, expr: '[Sash Depth] - 20', hidden: true },
    { name: 'L Glass X0', value: 0, expr: 'Frame + Stile', hidden: true },
    { name: 'L Glass X1', value: 0, expr: 'Width / 2 - Stile', hidden: true },
    { name: 'R Glass X0', value: 0, expr: 'Width / 2 + Stile', hidden: true },
    { name: 'R Glass X1', value: 0, expr: 'Width - Frame - Stile', hidden: true },
    { name: 'Lite Width', value: 0, expr: '([L Glass X1] - [L Glass X0] - Bar) / 2', hidden: true },
    { name: 'Glass Z0', value: 0, expr: 'Frame + [Bottom Rail]', hidden: true },
    { name: 'Glass Z1', value: 0, expr: 'Height - Frame - [Top Rail]', hidden: true },
    { name: 'Lite Height', value: 0, expr: '([Glass Z1] - [Glass Z0] - (Rows - 1) * Bar) / Rows', hidden: true },
    { name: 'Row Pitch', value: 0, expr: '[Lite Height] + Bar', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Oak stained timber frame', color: '#a8743a', roughness: 0.6 },
    { key: 'sash', name: 'Oak stained timber sash', color: '#b07c40', roughness: 0.55 },
    { key: 'bar', name: 'Oak stained glazing bar', color: '#b5834a', roughness: 0.55 },
    { key: 'glass', name: 'Glass', color: '#8fb3c8', opacity: 0.3, roughness: 0.05 },
    { key: 'sill', name: 'Oak sill board', color: '#b98a52', roughness: 0.65 },
  ],
  parts: [
    // Outer frame: jambs full height, head and bottom member between them.
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: FRAME_Y, z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: FRAME_Y, z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: FRAME_Y, z: ['Height - Frame', 'Height'] },
    { name: 'Frame Sill', material: 'frame', x: ['Frame', 'Width - Frame'], y: FRAME_Y, z: [0, 'Frame'] },

    // Left sash, hinged on the left jamb.
    { name: 'L Hinge Stile', material: 'sash', x: ['Frame', '[L Glass X0]'], y: SASH_Y, z: ['Frame', 'Height - Frame'], hinge: LEFT },
    { name: 'L Meeting Stile', material: 'sash', x: ['[L Glass X1]', 'Width / 2'], y: SASH_Y, z: ['Frame', 'Height - Frame'], hinge: LEFT },
    { name: 'L Top Rail', material: 'sash', x: ['[L Glass X0]', '[L Glass X1]'], y: SASH_Y, z: ['[Glass Z1]', 'Height - Frame'], hinge: LEFT },
    { name: 'L Bottom Rail', material: 'sash', x: ['[L Glass X0]', '[L Glass X1]'], y: SASH_Y, z: ['Frame', '[Glass Z0]'], hinge: LEFT },
    { name: 'L Glass', material: 'glass', x: ['[L Glass X0]', '[L Glass X1]'], y: GLASS_Y, z: ['[Glass Z0]', '[Glass Z1]'], hinge: LEFT },
    { name: 'L Vertical Bar', material: 'bar', x: ['[L Glass X0] + [Lite Width]', '[L Glass X0] + [Lite Width] + Bar'], y: BAR_Y, z: ['[Glass Z0]', '[Glass Z1]'], hinge: LEFT },
    {
      name: 'L Bars Col A', material: 'bar',
      x: ['[L Glass X0]', '[L Glass X0] + [Lite Width]'], y: BAR_Y,
      z: ['[Glass Z0] + [Lite Height]', '[Glass Z0] + [Lite Height] + Bar'],
      array: { axis: 'z', count: 'Rows - 1', spacing: '[Row Pitch]' }, hinge: LEFT,
    },
    {
      name: 'L Bars Col B', material: 'bar',
      x: ['[L Glass X0] + [Lite Width] + Bar', '[L Glass X1]'], y: BAR_Y,
      z: ['[Glass Z0] + [Lite Height]', '[Glass Z0] + [Lite Height] + Bar'],
      array: { axis: 'z', count: 'Rows - 1', spacing: '[Row Pitch]' }, hinge: LEFT,
    },

    // Right sash, hinged on the right jamb (mirror of the left).
    { name: 'R Meeting Stile', material: 'sash', x: ['Width / 2', '[R Glass X0]'], y: SASH_Y, z: ['Frame', 'Height - Frame'], hinge: RIGHT },
    { name: 'R Hinge Stile', material: 'sash', x: ['[R Glass X1]', 'Width - Frame'], y: SASH_Y, z: ['Frame', 'Height - Frame'], hinge: RIGHT },
    { name: 'R Top Rail', material: 'sash', x: ['[R Glass X0]', '[R Glass X1]'], y: SASH_Y, z: ['[Glass Z1]', 'Height - Frame'], hinge: RIGHT },
    { name: 'R Bottom Rail', material: 'sash', x: ['[R Glass X0]', '[R Glass X1]'], y: SASH_Y, z: ['Frame', '[Glass Z0]'], hinge: RIGHT },
    { name: 'R Glass', material: 'glass', x: ['[R Glass X0]', '[R Glass X1]'], y: GLASS_Y, z: ['[Glass Z0]', '[Glass Z1]'], hinge: RIGHT },
    { name: 'R Vertical Bar', material: 'bar', x: ['[R Glass X0] + [Lite Width]', '[R Glass X0] + [Lite Width] + Bar'], y: BAR_Y, z: ['[Glass Z0]', '[Glass Z1]'], hinge: RIGHT },
    {
      name: 'R Bars Col A', material: 'bar',
      x: ['[R Glass X0]', '[R Glass X0] + [Lite Width]'], y: BAR_Y,
      z: ['[Glass Z0] + [Lite Height]', '[Glass Z0] + [Lite Height] + Bar'],
      array: { axis: 'z', count: 'Rows - 1', spacing: '[Row Pitch]' }, hinge: RIGHT,
    },
    {
      name: 'R Bars Col B', material: 'bar',
      x: ['[R Glass X0] + [Lite Width] + Bar', '[R Glass X1]'], y: BAR_Y,
      z: ['[Glass Z0] + [Lite Height]', '[Glass Z0] + [Lite Height] + Bar'],
      array: { axis: 'z', count: 'Rows - 1', spacing: '[Row Pitch]' }, hinge: RIGHT,
    },

    // Projecting timber sill board under the frame, past the exterior face and the jambs.
    {
      name: 'Sill Board', material: 'sill',
      x: ['-Horn', 'Width + Horn'], y: ['-[Frame Depth] / 2', 'WallThickness / 2 + Nosing'], z: ['-[Sill Board]', 0],
    },
  ],
  overhang: ['Sill Board'],
});
