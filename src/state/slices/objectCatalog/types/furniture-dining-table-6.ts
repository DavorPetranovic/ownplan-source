/**
 * Dining table 1800 x 900 at 750 with six chairs (three a side), the chairs
 * tucked 75 under the top. Free-standing: its frame's back edge is the far
 * side of the near chairs. Plan symbol by residential drafting convention:
 * the table top and each chair's seat and back.
 */
import { defineObjectType } from '../kit';

export default defineObjectType({
  id: 'furniture-dining-table-6',
  name: 'Dining Table - 6 Seat',
  category: 'furniture',
  nominal: { width: 1800, depth: 1850, height: 900 },
  source: { page: 'Typical six-seat dining table 1800 x 900', note: 'Symbol drawn from residential plan conventions.' },
  variables: [
    { name: 'TableDepth', value: 900 },
    { name: 'Pitch', value: 600 },
  ],
  materials: [
    { key: 'timber', name: 'Timber', color: '#a47a52' },
    { key: 'seat', name: 'Chair', color: '#5f564d' },
  ],
  parts: [
    { name: 'Top', material: 'timber', x: ['-Width / 2', 'Width / 2'], y: ['Depth / 2 - TableDepth / 2', 'Depth / 2 + TableDepth / 2'], z: [715, 750] },
    { name: 'Legs Near', material: 'timber', x: ['-Width / 2 + 40', '-Width / 2 + 100'], y: ['Depth / 2 - TableDepth / 2 + 40', 'Depth / 2 - TableDepth / 2 + 100'], z: [0, 715], array: { axis: 'x', count: 2, spacing: 'Width - 140' } },
    { name: 'Legs Far', material: 'timber', x: ['-Width / 2 + 40', '-Width / 2 + 100'], y: ['Depth / 2 + TableDepth / 2 - 100', 'Depth / 2 + TableDepth / 2 - 40'], z: [0, 715], array: { axis: 'x', count: 2, spacing: 'Width - 140' } },
    { name: 'Seats Near', material: 'seat', x: ['-Pitch - 225', '-Pitch + 225'], y: [100, 550], z: [420, 460], array: { axis: 'x', count: 3, spacing: 'Pitch' } },
    { name: 'Backs Near', material: 'seat', x: ['-Pitch - 225', '-Pitch + 225'], y: [50, 100], z: [0, 900], array: { axis: 'x', count: 3, spacing: 'Pitch' } },
    { name: 'Bases Near', material: 'seat', x: ['-Pitch - 180', '-Pitch + 180'], y: [130, 520], z: [0, 420], array: { axis: 'x', count: 3, spacing: 'Pitch' } },
    { name: 'Seats Far', material: 'seat', x: ['-Pitch - 225', '-Pitch + 225'], y: ['Depth - 550', 'Depth - 100'], z: [420, 460], array: { axis: 'x', count: 3, spacing: 'Pitch' } },
    { name: 'Backs Far', material: 'seat', x: ['-Pitch - 225', '-Pitch + 225'], y: ['Depth - 100', 'Depth - 50'], z: [0, 900], array: { axis: 'x', count: 3, spacing: 'Pitch' } },
    { name: 'Bases Far', material: 'seat', x: ['-Pitch - 180', '-Pitch + 180'], y: ['Depth - 520', 'Depth - 130'], z: [0, 420], array: { axis: 'x', count: 3, spacing: 'Pitch' } },
  ],
  planSymbol: [
    { rect: [['-Width / 2', 'Depth / 2 - TableDepth / 2'], ['Width / 2', 'Depth / 2 + TableDepth / 2']] },
    // Near chairs: each seat drawn up to the table edge, then its back.
    { line: [['-Pitch - 225', 'Depth / 2 - TableDepth / 2'], ['-Pitch - 225', 100], ['-Pitch + 225', 100], ['-Pitch + 225', 'Depth / 2 - TableDepth / 2']] },
    { line: [[-225, 'Depth / 2 - TableDepth / 2'], [-225, 100], [225, 100], [225, 'Depth / 2 - TableDepth / 2']] },
    { line: [['Pitch - 225', 'Depth / 2 - TableDepth / 2'], ['Pitch - 225', 100], ['Pitch + 225', 100], ['Pitch + 225', 'Depth / 2 - TableDepth / 2']] },
    { rect: [['-Pitch - 225', 50], ['-Pitch + 225', 100]] },
    { rect: [[-225, 50], [225, 100]] },
    { rect: [['Pitch - 225', 50], ['Pitch + 225', 100]] },
    // Far chairs.
    { line: [['-Pitch - 225', 'Depth / 2 + TableDepth / 2'], ['-Pitch - 225', 'Depth - 100'], ['-Pitch + 225', 'Depth - 100'], ['-Pitch + 225', 'Depth / 2 + TableDepth / 2']] },
    { line: [[-225, 'Depth / 2 + TableDepth / 2'], [-225, 'Depth - 100'], [225, 'Depth - 100'], [225, 'Depth / 2 + TableDepth / 2']] },
    { line: [['Pitch - 225', 'Depth / 2 + TableDepth / 2'], ['Pitch - 225', 'Depth - 100'], ['Pitch + 225', 'Depth - 100'], ['Pitch + 225', 'Depth / 2 + TableDepth / 2']] },
    { rect: [['-Pitch - 225', 'Depth - 100'], ['-Pitch + 225', 'Depth - 50']] },
    { rect: [[-225, 'Depth - 100'], [225, 'Depth - 50']] },
    { rect: [['Pitch - 225', 'Depth - 100'], ['Pitch + 225', 'Depth - 50']] },
  ],
});
