// Types for ./predicates.js (from robust-predicates 3.0.3 index.d.ts, the functions the kit re-exports).
// orient2d > 0: a, b, c clockwise; < 0: counterclockwise; 0: collinear (exact).
export function orient2d(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number;
export function orient2dfast(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number;
// incircle > 0: d inside the circle through a, b, c (a, b, c counterclockwise).
export function incircle(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number;
export function incirclefast(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number;
export function orient3d(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
): number;
export function orient3dfast(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
): number;
