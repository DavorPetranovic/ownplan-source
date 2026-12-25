/** Loose triangles of ground, and what is left of them where areas lie on top. */
import { clipTrianglesToRegions, insidePlantingArea, type MeshData, type PlantingArea, type Terrain } from '@core/index';
import { boxesTouch, ringBox } from './groundMesh';

export type Point = [number, number, number];
export type Tri = [Point, Point, Point];

export const trianglesOf = ({ positions: p, indices }: MeshData): Tri[] => {
  const at = (v: number): Point => [p[3 * v], p[3 * v + 1], p[3 * v + 2]];
  const out: Tri[] = [];
  for (let i = 0; i < indices.length; i += 3) out.push([at(indices[i]), at(indices[i + 1]), at(indices[i + 2])]);
  return out;
};

export const meshOf = (triangles: readonly Tri[]): MeshData => {
  const positions = triangles.flat(2);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i) };
};

/** Twice the area of a triangle in plan. */
export const doubleArea = ([a, b, c]: Tri): number => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));

/** `triangles` without what lies in the areas of `above`. */
export const cutAway = (triangles: readonly Tri[], above: readonly PlantingArea[]): readonly Tri[] => {
  let left = triangles;
  // One after the other, each on the triangles it reaches alone.
  for (const a of above) {
    const box = ringBox(a.boundary);
    const under: Tri[] = [];
    const next: Tri[] = [];
    for (const t of left) (boxesTouch(box, ringBox(t as unknown as PlantingArea['boundary'])) ? under : next).push(t);
    if (!under.length) continue;
    const regions = Object.fromEntries([a.boundary, ...(a.holes ?? [])].map((outline, i) => [`r${i}`, { id: `r${i}`, outline, materialId: '' }]));
    const { positions: p } = clipTrianglesToRegions(under, { regions } as unknown as Terrain);
    const corner = (i: number): Point => [p[i], p[i + 1], p[i + 2]];
    for (let i = 0; i < p.length; i += 9) {
      const t: Tri = [corner(i), corner(i + 3), corner(i + 6)];
      // Slivers that rounding leaves along the cut.
      if (doubleArea(t) < 1) continue;
      if (!insidePlantingArea(a, [(p[i] + p[i + 3] + p[i + 6]) / 3, (p[i + 1] + p[i + 4] + p[i + 7]) / 3])) next.push(t);
    }
    left = next;
  }
  return left;
};
