declare module 'cdt2d' {
  /**
   * Constrained Delaunay triangulation.
   * @param points flat list of `[x, y]` vertices.
   * @param edges constraint edges as index pairs `[i, j]` into `points`
   *   (honoured as break-lines; must not cross one another).
   * @param options `delaunay` (refine, default true), `interior`/`exterior`
   *   (keep triangles inside/outside the constraint loops, default true) — set
   *   `exterior:false` to clip to the outermost constrained boundary.
   * @returns triangles as index triples `[i, j, k]` into `points`. No Steiner
   *   points are added, so every output index refers to an input vertex.
   */
  export default function cdt2d(
    points: [number, number][],
    edges?: [number, number][],
    options?: { delaunay?: boolean; interior?: boolean; exterior?: boolean; infinity?: boolean },
  ): [number, number, number][];
}
