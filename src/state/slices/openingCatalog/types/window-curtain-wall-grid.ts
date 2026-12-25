import { defineOpeningType } from '../kit';

// Curtain wall (gap G11, AI-authored starter type): a stick system of aluminium
// mullions and transoms on a regular grid with one glass panel per cell. It is
// hosted on a wall run like any window: the Curtain Wall command places it over
// the whole run (Width = the run's length, Height = the wall's height, sill 0),
// so the grid follows the host. The bay and row counts come from the target
// spacings, rounded to whole cells; the panels share out what is left between
// the bars. Rows stop at six (one glass part per row).
export default defineOpeningType({
  id: 'window-curtain-wall-grid',
  name: 'Window - Curtain Wall Grid',
  kind: 'window',
  operation: 'fixed',
  nominal: { width: 3600, height: 2700, wallThickness: 200, sill: 0 },
  range: { width: [1200, 60000], height: [1200, 12000] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Stick curtain wall: mullions and transoms at regular spacing, one fixed light per cell.',
  },
  variables: [
    { name: 'Mullion Spacing', value: 1200, min: 400, max: 3000, card: true },
    { name: 'Transom Spacing', value: 1500, min: 400, max: 4000, card: true },
    { name: 'Bar', value: 50, min: 30, max: 120 },
    { name: 'Bar Depth', value: 150, min: 50, max: 300 },
    { name: 'Glass', value: 24, min: 6, max: 40 },
    { name: 'Bays', value: 0, unit: 'count', expr: 'clamp(floor(Width / [Mullion Spacing] + 0.5), 1, 400)', hidden: true },
    { name: 'Rows', value: 0, unit: 'count', expr: 'clamp(floor(Height / [Transom Spacing] + 0.5), 1, 6)', hidden: true },
    { name: 'Depth', value: 0, expr: 'min([Bar Depth], WallThickness)', hidden: true },
    { name: 'Glass T', value: 0, expr: 'min(Glass, [Depth] - 10)', hidden: true },
    { name: 'Bay', value: 0, expr: '(Width - (Bays + 1) * Bar) / Bays', hidden: true },
    { name: 'Row', value: 0, expr: '(Height - (Rows + 1) * Bar) / Rows', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Powder coated aluminium', color: '#5d6166', roughness: 0.45, metalness: 0.5 },
    { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3, roughness: 0.05 },
  ],
  parts: [
    // Mullions: one at each end and one between every two bays, full height.
    {
      name: 'Mullion',
      material: 'frame',
      x: [0, 'Bar'],
      y: ['-[Depth] / 2', '[Depth] / 2'],
      z: [0, 'Height'],
      array: { axis: 'x', count: 'Bays + 1', spacing: 'Bay + Bar' },
    },
    // Transoms: sill, head and one between every two rows, one bar per bay
    // fitted between the mullions (a part per transom line, copied along the bays).
    ...[0, 1, 2, 3, 4, 5, 6].map((k) => ({
      name: `Transom ${k + 1}`,
      material: 'frame',
      x: ['Bar', 'Bar + Bay'] as [string, string],
      y: ['-[Depth] / 2', '[Depth] / 2'] as [string, string],
      z: [`${k} * (Row + Bar)`, `${k} * (Row + Bar) + Bar`] as [string, string],
      array: { axis: 'x' as const, count: `Bays * clamp(Rows + 1 - ${k}, 0, 1)`, spacing: 'Bay + Bar' },
    })),
    // One glass panel per cell: a part per row, each copied along the bays.
    ...[1, 2, 3, 4, 5, 6].map((k) => ({
      name: `Glass Row ${k}`,
      material: 'glass',
      x: ['Bar', 'Bar + Bay'] as [string, string],
      y: ['-[Glass T] / 2', '[Glass T] / 2'] as [string, string],
      z: [`Bar + ${k - 1} * (Row + Bar)`, `Bar + ${k - 1} * (Row + Bar) + Row`] as [string, string],
      array: { axis: 'x' as const, count: `Bays * clamp(Rows - ${k - 1}, 0, 1)`, spacing: 'Bay + Bar' },
    })),
  ],
  overhang: [],
});
