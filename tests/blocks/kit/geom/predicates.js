// Robust geometric predicates for the conformance kit (design section 5.4, D26).
// Re-exports the vendored, unmodified robust-predicates 3.0.3 ESM files
// (Unlicense; see ./vendor/robust-predicates@3.0.3/README-VENDOR.md).
//
// Sign convention (robust-predicates, the opposite of Shewchuk's paper):
// orient2d(a, b, c) > 0 when a, b, c are CLOCKWISE, < 0 when counterclockwise.
// Kit code uses ./segments.ts `orient()` which flips it to "positive = left turn".
export { orient2d, orient2dfast } from './vendor/robust-predicates@3.0.3/orient2d.js';
export { orient3d, orient3dfast } from './vendor/robust-predicates@3.0.3/orient3d.js';
export { incircle, incirclefast } from './vendor/robust-predicates@3.0.3/incircle.js';
