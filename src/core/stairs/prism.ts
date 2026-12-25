/**
 * Prisms across the flight: a stair part is a ring in the flight's side view
 * (x up the flight, z up) pushed across the width (y). The ring's own vertices
 * are the only vertices, so a ring triangulated on its vertices alone gives a
 * closed mesh: every edge is shared by exactly two triangles.
 *
 * Pure core: imports only `../geometry/vec2` and the stair types.
 */
import type { Vec2 } from '../geometry/vec2';
import type { StairLocalMesh } from './types';

/** Cap triangles of a four-point ring. */
export const BOX_TRIS: readonly number[] = [0, 1, 2, 0, 2, 3];

/**
 * Append the prism of `ring` (counter-clockwise in (x, z)) between `y0` and
 * `y1` (y0 < y1) to `into`. `tris` are the cap triangles as ring vertex
 * indices, counter-clockwise, using ring vertices only.
 *
 * Vertices: ring point k at `base + k` on y0 and `base + n + k` on y1. The y0
 * cap takes `tris` as given, the y1 cap takes them reversed, and each ring edge
 * i -> j gives (i0, i1, j1), (i0, j1, j0): all faces wind outward.
 */
export const appendPrismAcrossY = (into: StairLocalMesh, ring: readonly Vec2[], tris: readonly number[], y0: number, y1: number): void => {
  const n = ring.length;
  const base = into.positions.length / 3;
  for (const [x, z] of ring) into.positions.push(x, y0, z);
  for (const [x, z] of ring) into.positions.push(x, y1, z);
  for (let t = 0; t + 2 < tris.length; t += 3) {
    into.indices.push(base + tris[t], base + tris[t + 1], base + tris[t + 2]);
    into.indices.push(base + n + tris[t + 2], base + n + tris[t + 1], base + n + tris[t]);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    into.indices.push(base + i, base + n + i, base + n + j);
    into.indices.push(base + i, base + n + j, base + j);
  }
};

/**
 * Append a T across the flight as one closed solid: the web `web` (a ring whose
 * last two points are its top edge, back then front, with cap triangles `tris`)
 * from -`webHalf` to +`webHalf`, and on it the plate `plate` (a four-point ring
 * from its lower front corner) from -`plateHalf` to +`plateHalf`. The web's top
 * edge lies on the plate's underside, inside it on every side. The web has no
 * top face and the plate's underside is a frame around it, so every edge is
 * shared by exactly two triangles.
 */
export const appendTeeAcrossY = (
  into: StairLocalMesh,
  web: readonly Vec2[],
  tris: readonly number[],
  webHalf: number,
  plate: readonly Vec2[],
  plateHalf: number,
): void => {
  const n = web.length;
  const w = into.positions.length / 3;
  for (const y of [-webHalf, webHalf]) for (const [x, z] of web) into.positions.push(x, y, z);
  const p = into.positions.length / 3;
  for (const y of [-plateHalf, plateHalf]) for (const [x, z] of plate) into.positions.push(x, y, z);
  const out = into.indices;
  /** A quad, counter-clockwise from outside. */
  const quad = (a: number, b: number, c: number, d: number): void => void out.push(a, b, c, a, c, d);
  for (let t = 0; t + 2 < tris.length; t += 3) {
    out.push(w + tris[t], w + tris[t + 1], w + tris[t + 2]);
    out.push(w + n + tris[t + 2], w + n + tris[t + 1], w + n + tris[t]);
  }
  for (let i = 0; i < n; i++) {
    if (i === n - 2) continue; // the top edge: open into the plate
    const j = (i + 1) % n;
    quad(w + i, w + n + i, w + n + j, w + j);
  }
  quad(p, p + 1, p + 2, p + 3);
  quad(p + 7, p + 6, p + 5, p + 4);
  for (let i = 1; i < 4; i++) {
    const j = (i + 1) % 4;
    quad(p + i, p + 4 + i, p + 4 + j, p + j);
  }
  // The underside around the web: outer and inner corners in step.
  const outer = [p, p + 4, p + 5, p + 1];
  const inner = [w + n - 1, w + 2 * n - 1, w + 2 * n - 2, w + n - 2];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    quad(outer[i], outer[j], inner[j], inner[i]);
  }
};
