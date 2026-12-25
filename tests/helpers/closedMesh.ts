/**
 * Closed-mesh checks for stair bodies: every part of a stair is one closed,
 * outward-wound solid. Shared by the body tests of builder 'basic'.
 */

export interface Tris {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}

/**
 * What keeps a mesh from being a closed, consistently wound solid. Every edge
 * must be used once in each direction: that is exactly two triangles per edge,
 * no open edge, no T-junction. `weld` matches vertices by position (0.1 nm)
 * instead of by index, so a seam between coincident but separate vertices
 * counts as closed and an edge split on one side only does not.
 */
export const closedFaults = (mesh: Tris, weld: boolean): string[] => {
  const { positions: p, indices: t } = mesh;
  const key = (v: number): string =>
    weld ? `${Math.round(p[v * 3] * 1e7)},${Math.round(p[v * 3 + 1] * 1e7)},${Math.round(p[v * 3 + 2] * 1e7)}` : String(v);
  const faults: string[] = [];
  if (t.length === 0 || t.length % 3 !== 0) faults.push(`index count ${t.length}`);
  const edges = new Map<string, number>();
  for (let i = 0; i + 2 < t.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const u = t[i + e];
      const v = t[i + ((e + 1) % 3)];
      if (!(u < p.length / 3)) faults.push(`index ${u} out of range`);
      const k = `${key(u)}>${key(v)}`;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  }
  for (const [k, n] of edges) {
    const [u, v] = k.split('>');
    if (n !== 1) faults.push(`edge ${k} runs ${n} times the same way`);
    if (edges.get(`${v}>${u}`) !== 1) faults.push(`edge ${k} has no single opposite`);
  }
  return faults;
};

/** Smallest triangle area of a mesh (0 = a degenerate triangle). */
export const minTriangleArea = (mesh: Tris): number => {
  const { positions: p, indices: t } = mesh;
  let min = Infinity;
  for (let i = 0; i + 2 < t.length; i += 3) {
    const [a, b, c] = [t[i], t[i + 1], t[i + 2]].map((v) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    min = Math.min(min, Math.hypot(n[0], n[1], n[2]) / 2);
  }
  return min;
};

/** Signed volume: positive when the faces wind outward. */
export const volume = (mesh: Tris): number => {
  const { positions: p, indices: t } = mesh;
  let six = 0;
  for (let i = 0; i + 2 < t.length; i += 3) {
    const [a, b, c] = [t[i], t[i + 1], t[i + 2]].map((v) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]);
    six += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return six / 6;
};
