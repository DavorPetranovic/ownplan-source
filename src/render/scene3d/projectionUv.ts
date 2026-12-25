/**
 * Where a material's image lies on a native body (material textures, v116).
 *
 * Native bodies carry no texture coordinates: one body is shared by every
 * placement and every material that draws it. So the coordinates stored on a
 * geometry are not image coordinates but **face coordinates in mm**, a
 * function of the geometry alone ({@link projectionUvs}), and the material's
 * mapping (the size one repeat covers, its turn and shift) is a matrix on the
 * texture ({@link textureMatrix}). One geometry then serves any material.
 *
 * Face coordinates, per triangle, from its own plane (so a face never
 * stretches, whatever its angle in plan):
 * - a flat face (within {@link FLAT_COS} of horizontal): u = x, v = y seen
 *   from above, mirrored in y for a face that looks down, so the image is
 *   never mirrored from where it is seen;
 * - any other face: u runs along the face's horizontal direction (to the
 *   right, seen from outside), v up the face. A wall's bricks run level; a
 *   roof's tiles run up the slope.
 * Triangles of one plane share their axes, so the image is continuous across
 * a face; it breaks at a crease, where the body has an edge anyway. "One
 * plane" is decided on the normals within {@link PLANE_TOLERANCE}: the
 * triangles of a face take the axes of the first of them, exactly, because
 * the rounding noise of each triangle's own normal times a site coordinate
 * (a kilometre from the origin) would shift the image between them. The
 * facets of a curved face each take their own axes (a limit of this
 * projection: the image steps at every facet of a round wall).
 *
 * Coordinates are in the body's own frame: the image moves and turns with a
 * placed solid; a wall's body is in world coordinates, so its image is
 * anchored to the site.
 */
import * as THREE from 'three';

/** |normal.z| at or above this is a flat face (about 10 degrees off horizontal). */
export const FLAT_COS = 0.985;

/** Unit normals closer than this (component-wise distance) are one plane's (about 0.01 degrees). */
export const PLANE_TOLERANCE = 2e-4;

type Numbers = ArrayLike<number>;

/** The axes of a face: its unit normal as first seen, t to the right and b up, seen from outside. */
interface Axes {
  nx: number;
  ny: number;
  nz: number;
  tx: number;
  ty: number;
  bx: number;
  by: number;
  bz: number;
}

const axesOf = (nx: number, ny: number, nz: number): Axes => {
  if (Math.abs(nz) >= FLAT_COS) return { nx, ny, nz, tx: 1, ty: 0, bx: 0, by: nz < 0 ? -1 : 1, bz: 0 };
  const h = Math.hypot(nx, ny);
  const tx = -ny / h;
  const ty = nx / h;
  // b = n x t (t has no z).
  return { nx, ny, nz, tx, ty, bx: -nz * ty, by: nz * tx, bz: nx * ty - ny * tx };
};

/** Cells of the normal sphere, coarser than the tolerance: a normal's plane is in its cell or a neighbour. */
const CELL = 1e3;

/** The axes per plane of one geometry: a normal within the tolerance of one seen before takes that one's axes. */
class PlaneAxes {
  private cells = new Map<number, Axes[]>();
  /** Every plane's axes, in the order first seen. */
  readonly all: Axes[] = [];
  last: Axes | null = null;

  private static near(a: Axes, nx: number, ny: number, nz: number): boolean {
    return Math.abs(a.nx - nx) < PLANE_TOLERANCE && Math.abs(a.ny - ny) < PLANE_TOLERANCE && Math.abs(a.nz - nz) < PLANE_TOLERANCE;
  }

  private static key(i: number, j: number, k: number): number {
    // i, j, k in [-CELL - 1, CELL + 1]: a collision-free integer.
    const w = 2 * CELL + 3;
    return ((i + CELL + 1) * w + (j + CELL + 1)) * w + (k + CELL + 1);
  }

  get(nx: number, ny: number, nz: number): Axes {
    // Consecutive triangles are mostly of one face.
    if (this.last && PlaneAxes.near(this.last, nx, ny, nz)) return this.last;
    const i = Math.round(nx * CELL);
    const j = Math.round(ny * CELL);
    const k = Math.round(nz * CELL);
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++)
        for (let dk = -1; dk <= 1; dk++) {
          const list = this.cells.get(PlaneAxes.key(i + di, j + dj, k + dk));
          if (!list) continue;
          for (const a of list) if (PlaneAxes.near(a, nx, ny, nz)) return (this.last = a);
        }
    const a = axesOf(nx, ny, nz);
    const key = PlaneAxes.key(i, j, k);
    const list = this.cells.get(key);
    if (list) list.push(a);
    else this.cells.set(key, [a]);
    this.all.push(a);
    return (this.last = a);
  }
}

/** Relative rounding of a stored (float32) coordinate, doubled. */
const FLOAT32_NOISE = 1.2e-7;

/**
 * The face coordinates (mm) of every vertex, two per vertex. `index` null: the
 * positions are a triangle soup (the creased bodies), each triangle taking its
 * own plane. With an index, or with `planar`, every vertex takes the flat rule
 * (u = x, v = y): a shared vertex cannot hold two planes (terrain surfaces).
 *
 * Two passes. First the triangles whose own normal is trustworthy find or
 * found their plane's axes. Then the others (narrow or small triangles far
 * from the origin, whose normal is mostly the rounding of their corners) take
 * the axes of a plane they lie parallel to within that rounding, so a sliver
 * beside an opening draws with its face.
 */
export const projectionUvs = (position: Numbers, index: Numbers | null = null, planar = false): Float32Array => {
  const n = Math.floor(position.length / 3);
  const uv = new Float32Array(n * 2);
  if (planar || index) {
    for (let i = 0; i < n; i++) {
      uv[2 * i] = position[3 * i];
      uv[2 * i + 1] = position[3 * i + 1];
    }
    return uv;
  }
  const planes = new PlaneAxes();
  const write = (i: number, a: Axes): void => {
    for (let k = 0; k < 3; k++) {
      const j = i + k;
      const x = position[3 * j];
      const y = position[3 * j + 1];
      const z = position[3 * j + 2];
      uv[2 * j] = x * a.tx + y * a.ty;
      uv[2 * j + 1] = x * a.bx + y * a.by + z * a.bz;
    }
  };
  /** Whether the triangle at `i` lies parallel to the plane of `a` within `eps` (mm). */
  const parallel = (i: number, a: Axes, eps: number): boolean => {
    const d0 = position[3 * i] * a.nx + position[3 * i + 1] * a.ny + position[3 * i + 2] * a.nz;
    const d1 = position[3 * i + 3] * a.nx + position[3 * i + 4] * a.ny + position[3 * i + 5] * a.nz;
    const d2 = position[3 * i + 6] * a.nx + position[3 * i + 7] * a.ny + position[3 * i + 8] * a.nz;
    return Math.max(d0, d1, d2) - Math.min(d0, d1, d2) <= eps;
  };
  /** Triangles left for the second pass: index, the rounding of their corners (mm), and their own normal. */
  const weak: { i: number; eps: number; nx: number; ny: number; nz: number; sure: boolean }[] = [];
  for (let i = 0; i + 2 < n; i += 3) {
    const ax = position[3 * i];
    const ay = position[3 * i + 1];
    const az = position[3 * i + 2];
    const e1x = position[3 * i + 3] - ax;
    const e1y = position[3 * i + 4] - ay;
    const e1z = position[3 * i + 5] - az;
    const e2x = position[3 * i + 6] - ax;
    const e2y = position[3 * i + 7] - ay;
    const e2z = position[3 * i + 8] - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    let far = 0;
    for (let k = 0; k < 9; k++) far = Math.max(far, Math.abs(position[3 * i + k]));
    const noise = far * FLOAT32_NOISE;
    // The triangle's least height: twice its area over its longest edge.
    const longest = Math.max(Math.hypot(e1x, e1y, e1z), Math.hypot(e2x, e2y, e2z), Math.hypot(e2x - e1x, e2y - e1y, e2z - e1z));
    const height = longest > 0 ? len / longest : 0;
    if (len > 0) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 0;
      nz = 1;
    }
    // The normal is off by about noise / height: trust it while that is well inside the tolerance.
    if (height > 0 && noise / height <= PLANE_TOLERANCE / 4) write(i, planes.get(nx, ny, nz));
    else weak.push({ i, eps: 4 * noise + 1e-4, nx, ny, nz, sure: height > 0 && noise / height < 0.25 });
  }
  for (const w of weak) {
    const at = (k: number): number => position[3 * w.i + k];
    const e1x = at(3) - at(0);
    const e1y = at(4) - at(1);
    const e1z = at(5) - at(2);
    // Most planes are ruled out by one edge alone (its own rounding allowed for).
    const most = w.eps * 1.0001 + 1e-6;
    // A normal that is roughly right still tells a face from the one behind it.
    const fits = (a: Axes): boolean => parallel(w.i, a, w.eps) && (!w.sure || a.nx * w.nx + a.ny * w.ny + a.nz * w.nz > 0);
    let axes = planes.last && fits(planes.last) ? planes.last : null;
    if (!axes) for (const a of planes.all) {
      const along = e1x * a.nx + e1y * a.ny + e1z * a.nz;
      if (along > most || along < -most || !fits(a)) continue;
      axes = a;
      break;
    }
    // No plane yet (every triangle of its face is weak): it founds one, and the rest of the face joins it here.
    if (!axes) axes = planes.get(w.nx, w.ny, w.nz);
    planes.last = axes;
    write(w.i, axes);
  }
  return uv;
};

/**
 * Give `geom` its face coordinates as the `uv` attribute, once. A geometry
 * that already has one (an imported part's own mapping) is left alone.
 */
export const ensureProjectionUv = (geom: THREE.BufferGeometry, planar = false): void => {
  if (geom.getAttribute('uv')) return;
  const pos = geom.getAttribute('position');
  if (!pos) return;
  // Interleaved positions are never made by the body builders; read them generally.
  const flat = pos instanceof THREE.BufferAttribute && pos.itemSize === 3 ? (pos.array as Numbers) : null;
  let position: Numbers;
  if (flat) position = flat;
  else {
    const copy = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      copy[3 * i] = pos.getX(i);
      copy[3 * i + 1] = pos.getY(i);
      copy[3 * i + 2] = pos.getZ(i);
    }
    position = copy;
  }
  const index = geom.getIndex();
  geom.setAttribute('uv', new THREE.BufferAttribute(projectionUvs(position, index ? (index.array as Numbers) : null, planar), 2));
};

/** A material's mapping (core `ResolvedTexture`). */
export interface TextureMapping {
  /** What one repeat covers, width then height (mm). */
  size: readonly [number, number];
  /** Turn of the image on the face (radians, anticlockwise). */
  rotation: number;
  /** Shift of the image on the face, along its width then its height (mm). */
  offset: readonly [number, number];
}

/**
 * The matrix taking face coordinates (mm) to image coordinates, row-major
 * (the argument order of `THREE.Matrix3.set`). The image is turned by
 * `rotation` about the face origin, shifted by `offset` along its own axes,
 * and one repeat covers `size`. Image v runs down (the store's textures are
 * top-origin, `flipY` false), face v runs up: the v row is negated.
 */
export const textureMatrix = ({ size, rotation, offset }: TextureMapping): [number, number, number, number, number, number, number, number, number] => {
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  const [w, h] = size;
  // Image-frame coordinates q = R(-rotation) p - offset; uv = (q.x / w, -q.y / h).
  return [c / w, s / w, -offset[0] / w, s / h, -c / h, offset[1] / h, 0, 0, 1];
};

/** Set `tex` to draw with `mapping` over face coordinates. */
export const applyTextureMapping = (tex: THREE.Texture, mapping: TextureMapping): void => {
  tex.matrixAutoUpdate = false;
  tex.matrix.set(...textureMatrix(mapping));
};
