import { defineOpeningType } from '../kit';

// Flush veneer door with a band of vertical grooves near the hinge stile and one
// horizontal groove across the lower third, lever handle on the lock side.
// Read from the photo (frame outer 148 x 295 px, about 1 : 2):
// - frame face about 4 % of the width (40 mm on a 1000 mm unit);
// - five vertical grooves, the band starting about 16 % of the leaf width from the
//   hinge edge, pitch about 30 mm, groove about 8 mm wide;
// - one horizontal groove about 37 % of the leaf height above the floor (780 mm);
// - lever handle about 1000 mm above the floor, rose 70 mm from the lock edge,
//   lever pointing toward the hinge.
// Grooves are real recesses: the veneer faces are separate boxes with gaps between
// them, and the dark core shows in the gaps. Both faces carry the grooves.

const HINGE = { about: ['[Leaf X0]', 'Leaf / 2'] as [string, string], angle: 'OpenAngle' };
const FACE_BACK: [string, string] = ['-Leaf / 2', '-Leaf / 2 + [Groove Depth]'];
const FACE_FRONT: [string, string] = ['Leaf / 2 - [Groove Depth]', 'Leaf / 2'];
const FACE_PAIR = { axis: 'y' as const, count: 2, spacing: 'Leaf - [Groove Depth]' };

export default defineOpeningType({
  id: 'door-flush-grooved',
  name: 'Door - Flush Veneer Grooved',
  kind: 'door',
  operation: 'hinged',
  nominal: { width: 1000, height: 2100, wallThickness: 110 },
  range: { width: [650, 1300], height: [1900, 2700] },
  source: {
    page: 'generic type, proportions read from a public product photo',
    note: 'Flush veneer door, five vertical grooves near the hinge stile, one horizontal groove, lever handle.',
  },
  variables: [
    { name: 'OpenAngle', value: 0, unit: 'deg', min: 0, max: 100 },
    { name: 'Frame', value: 40, min: 25, max: 90 },
    { name: 'Leaf', value: 40, min: 32, max: 60 },
    { name: 'Gap', value: 3, min: 1, max: 6 },
    { name: 'Undercut', value: 10, min: 0, max: 25 },
    { name: 'Lipping', value: 10, min: 5, max: 20 },
    { name: 'Grooves', value: 5, unit: 'count', min: 1, max: 9 },
    { name: 'Groove Width', value: 8, min: 4, max: 20 },
    { name: 'Groove Pitch', value: 30, min: '[Groove Width] + 6', max: 'min(120, ([Leaf Width] - Lipping - 170 - [Groove Width]) / max(1, Grooves - 1))' }, // the band leaves Groove Offset its floor
    { name: 'Groove Depth', value: 3, min: 2, max: 6 },
    { name: 'Groove Offset', value: 150, min: '[Lipping] + 20', max: '[Leaf Width] - [Groove Band] - 150' },
    { name: 'Cross Groove Height', value: 780, min: 300, max: 'Height - 600' },
    { name: 'Handle Height', value: 1000, min: 850, max: 1100 },
    { name: 'Leaf X0', value: 0, expr: 'Frame + Gap', hidden: true },
    { name: 'Leaf X1', value: 0, expr: 'Width - Frame - Gap', hidden: true },
    { name: 'Leaf Top', value: 0, expr: 'Height - Frame - Gap', hidden: true },
    { name: 'Leaf Width', value: 0, expr: '[Leaf X1] - [Leaf X0]', hidden: true },
    { name: 'Groove Band', value: 0, expr: '(Grooves - 1) * [Groove Pitch] + [Groove Width]', hidden: true },
    { name: 'Band X0', value: 0, expr: '[Leaf X0] + [Groove Offset]', hidden: true },
    { name: 'Band X1', value: 0, expr: '[Band X0] + [Groove Band]', hidden: true },
    { name: 'Cross Z0', value: 0, expr: '[Cross Groove Height]', hidden: true },
    { name: 'Cross Z1', value: 0, expr: '[Cross Groove Height] + [Groove Width]', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Walnut frame', color: '#7a4b24', roughness: 0.55 },
    { key: 'veneer', name: 'Walnut veneer', color: '#946232', roughness: 0.5 },
    { key: 'core', name: 'Groove (dark core)', color: '#4a2d15', roughness: 0.8 },
    { key: 'brass', name: 'Satin brass', color: '#c9a440', roughness: 0.3, metalness: 0.85 },
  ],
  parts: [
    // Frame (lining) through the full wall
    { name: 'Jamb Hinge', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Lock', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },

    // Leaf: dark core between the two grooved veneer faces, veneer lipping on three edges
    { name: 'Core', material: 'core', x: ['[Leaf X0] + Lipping', '[Leaf X1] - Lipping'], y: ['-Leaf / 2 + [Groove Depth]', 'Leaf / 2 - [Groove Depth]'],
      z: ['Undercut', '[Leaf Top] - Lipping'], hinge: HINGE },
    { name: 'Lipping Hinge', material: 'veneer', x: ['[Leaf X0]', '[Leaf X0] + Lipping'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['Undercut', '[Leaf Top] - Lipping'], hinge: HINGE },
    { name: 'Lipping Lock', material: 'veneer', x: ['[Leaf X1] - Lipping', '[Leaf X1]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['Undercut', '[Leaf Top] - Lipping'], hinge: HINGE },
    { name: 'Lipping Top', material: 'veneer', x: ['[Leaf X0]', '[Leaf X1]'], y: ['-Leaf / 2', 'Leaf / 2'], z: ['[Leaf Top] - Lipping', '[Leaf Top]'], hinge: HINGE },

    // Veneer faces (copy 0 = back face, copy 1 = front face), split by the grooves
    { name: 'Face Hinge Side Low', material: 'veneer', x: ['[Leaf X0] + Lipping', '[Band X0]'], y: FACE_BACK, z: ['Undercut', '[Cross Z0]'], array: FACE_PAIR, hinge: HINGE },
    { name: 'Face Hinge Side High', material: 'veneer', x: ['[Leaf X0] + Lipping', '[Band X0]'], y: FACE_BACK, z: ['[Cross Z1]', '[Leaf Top] - Lipping'], array: FACE_PAIR, hinge: HINGE },
    { name: 'Face Lock Side Low', material: 'veneer', x: ['[Band X1]', '[Leaf X1] - Lipping'], y: FACE_BACK, z: ['Undercut', '[Cross Z0]'], array: FACE_PAIR, hinge: HINGE },
    { name: 'Face Lock Side High', material: 'veneer', x: ['[Band X1]', '[Leaf X1] - Lipping'], y: FACE_BACK, z: ['[Cross Z1]', '[Leaf Top] - Lipping'], array: FACE_PAIR, hinge: HINGE },
    // Veneer strips between the vertical grooves (Grooves - 1 of them), each face separately
    { name: 'Strip Back Low', material: 'veneer', x: ['[Band X0] + [Groove Width]', '[Band X0] + [Groove Pitch]'], y: FACE_BACK, z: ['Undercut', '[Cross Z0]'],
      array: { axis: 'x', count: 'Grooves - 1', spacing: '[Groove Pitch]' }, hinge: HINGE },
    { name: 'Strip Back High', material: 'veneer', x: ['[Band X0] + [Groove Width]', '[Band X0] + [Groove Pitch]'], y: FACE_BACK, z: ['[Cross Z1]', '[Leaf Top] - Lipping'],
      array: { axis: 'x', count: 'Grooves - 1', spacing: '[Groove Pitch]' }, hinge: HINGE },
    { name: 'Strip Front Low', material: 'veneer', x: ['[Band X0] + [Groove Width]', '[Band X0] + [Groove Pitch]'], y: FACE_FRONT, z: ['Undercut', '[Cross Z0]'],
      array: { axis: 'x', count: 'Grooves - 1', spacing: '[Groove Pitch]' }, hinge: HINGE },
    { name: 'Strip Front High', material: 'veneer', x: ['[Band X0] + [Groove Width]', '[Band X0] + [Groove Pitch]'], y: FACE_FRONT, z: ['[Cross Z1]', '[Leaf Top] - Lipping'],
      array: { axis: 'x', count: 'Grooves - 1', spacing: '[Groove Pitch]' }, hinge: HINGE },

    // Lever handle on both faces (copy 0 = back, copy 1 = front), rose 70 mm from the lock edge
    { name: 'Rose', material: 'brass', x: ['[Leaf X1] - 90', '[Leaf X1] - 50'], y: ['-Leaf / 2 - 8', '-Leaf / 2'], z: ['[Handle Height] - 25', '[Handle Height] + 25'],
      array: { axis: 'y', count: 2, spacing: 'Leaf + 8' }, hinge: HINGE },
    { name: 'Lever Neck', material: 'brass', x: ['[Leaf X1] - 80', '[Leaf X1] - 60'], y: ['-Leaf / 2 - 40', '-Leaf / 2 - 8'], z: ['[Handle Height] - 9', '[Handle Height] + 9'],
      array: { axis: 'y', count: 2, spacing: 'Leaf + 48' }, hinge: HINGE },
    { name: 'Lever', material: 'brass', x: ['[Leaf X1] - 200', '[Leaf X1] - 60'], y: ['-Leaf / 2 - 56', '-Leaf / 2 - 40'], z: ['[Handle Height] - 9', '[Handle Height] + 9'],
      array: { axis: 'y', count: 2, spacing: 'Leaf + 96' }, hinge: HINGE },
  ],
});
