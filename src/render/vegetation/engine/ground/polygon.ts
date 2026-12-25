/** Outlines in world mm: a list of points, not closed, either winding. */
export type Pt = readonly [number, number];
export type Polygon = readonly Pt[];
export interface Rect {
  min: Pt;
  max: Pt;
}
export type Area = Polygon | Rect;

export function toPolygon(a: Area): Polygon {
  if (!('min' in a)) return a;
  return [a.min, [a.max[0], a.min[1]], a.max, [a.min[0], a.max[1]]];
}

/** One outline or a list of them. */
export type Areas = Area | readonly Area[];

export function toPolygons(a: Areas): Polygon[] {
  if ('min' in a) return [toPolygon(a)];
  if (!a.length) return [];
  // A polygon's first item is a point: two numbers.
  return typeof (a[0] as Pt)[0] === 'number' ? [a as Polygon] : (a as readonly Area[]).map(toPolygon);
}

/** Even-odd test; used for tiles and tests, the shader has its own exact form. */
export function insidePolygon(p: Polygon, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i];
    const [xj, yj] = p[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Inside the area and outside every hole. */
export function insideRegion(area: Polygon, holes: readonly Polygon[], x: number, y: number): boolean {
  return insidePolygon(area, x, y) && !holes.some((h) => insidePolygon(h, x, y));
}

export function boundsOf(p: Polygon): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of p) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}
