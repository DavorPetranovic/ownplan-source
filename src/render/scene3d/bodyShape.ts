/**
 * Shapes of batched face geometries, for instancing (incremental scale stage
 * 16, design section 5 cache 2). No React.
 *
 * Two face geometries have the same **shape** when one is the other under an
 * affine map whose linear part has orthogonal columns (a rotation, a mirror,
 * an axis scale and a translation), vertex for vertex in the same order, with
 * normals that follow the map. Then the scene can draw both from one
 * geometry, each under its own instance matrix: the batcher's instanced
 * classes (`solidBatch.ts`) hold one representative geometry per shape and
 * face class, and every member draws it under `placement * local`, where
 * `local` maps the class frame (the representative's box, centred and of unit
 * half extents, `ShapeRep.norm`) to the member's local frame.
 *
 * Opening parts are the case this is for: every part of a typed door or
 * window is a box of its own size, so on the stress model no two parts of
 * different openings share a geometry (37 at most), while about 12,000 share
 * a handful of shapes.
 *
 * The match is decided in two steps.
 * - **Key** (`shapeKey`, cached per geometry): four affinely independent
 *   vertices chosen by a fixed rule (the first vertex, the farthest from it,
 *   the one spanning the largest triangle with those, the one spanning the
 *   largest volume) give the geometry an affine frame; every vertex's
 *   coordinates in that frame, rounded, are hashed with the vertex count and
 *   the four indices. A flat geometry (no volume) has no key.
 * - **Proof** (`ShapeRep.localOf`, cached per geometry and representative):
 *   the local map is solved from the two frames, its columns must be
 *   orthogonal (three's instancing shader transforms normals by the instance
 *   matrix divided by its squared column lengths, which is the inverse
 *   transpose only then), and every vertex and every normal of the member
 *   must equal the representative's under the map, within float tolerance.
 *   A key collision or a rounding coincidence therefore never draws one
 *   geometry for another; the geometry is drawn on its own instead.
 */
import * as THREE from 'three';

/** Vertices a face geometry draws (whole triangles of its expanded list; solidBatch's faceVertexCount). */
const faceVertexCount = (geom: THREE.BufferGeometry): number => {
  const n = geom.index ? geom.index.count : geom.getAttribute('position').count;
  return n - (n % 3);
};

/** Geometries with more face vertices than this are not analysed (each is its own shape). */
export const SHAPE_MAX_VERTICES = 20_000;
/** Rounding of the frame coordinates in the key. */
const KEY_SCALE = 1e5;
/** A frame vertex must span at least this share of the full measure (conditioning). */
const SPAN_MIN = 1e-4;

/** The affine frame of a geometry: canonical coordinates to local. */
export interface ShapeKey {
  key: string;
  /** Local = frame * canonical (columns: the three spanning edges, then the first vertex). */
  frame: THREE.Matrix4;
  /** Largest absolute coordinate and the box diagonal (tolerances). */
  maxAbs: number;
  extent: number;
}

const keys = new WeakMap<THREE.BufferGeometry, ShapeKey | null>();

/** Expanded (triangle list) vertex `i`'s position into `out`. */
const vertexAt = (geom: THREE.BufferGeometry, i: number, out: THREE.Vector3): THREE.Vector3 => {
  const pos = geom.getAttribute('position');
  const v = geom.index ? geom.index.getX(i) : i;
  return out.set(pos.getX(v), pos.getY(v), pos.getZ(v));
};
const normalAt = (geom: THREE.BufferGeometry, i: number, out: THREE.Vector3): THREE.Vector3 => {
  const nor = geom.getAttribute('normal');
  if (!nor) return out.set(0, 0, 0);
  const v = geom.index ? geom.index.getX(i) : i;
  return out.set(nor.getX(v), nor.getY(v), nor.getZ(v));
};

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _p = new THREE.Vector3();
const _q = new THREE.Vector3();
const _x = new THREE.Vector3();

/** Counts of the analysis, for the driver and tests. */
export const shapeStats = { keyed: 0, flat: 0, proofs: 0, refused: 0, ms: 0 };

/**
 * The shape key of a face geometry (cached on the geometry object; geometries
 * are never mutated once built). Null: flat, empty or too large.
 */
export const shapeKey = (geom: THREE.BufferGeometry): ShapeKey | null => {
  const hit = keys.get(geom);
  if (hit !== undefined) return hit;
  const t0 = performance.now();
  const k = computeKey(geom);
  keys.set(geom, k);
  if (k) shapeStats.keyed++;
  else shapeStats.flat++;
  shapeStats.ms += performance.now() - t0;
  return k;
};

const computeKey = (geom: THREE.BufferGeometry): ShapeKey | null => {
  if (!geom.getAttribute('position')) return null;
  const n = faceVertexCount(geom);
  if (n < 4 || n > SHAPE_MAX_VERTICES) return null;
  const p0 = vertexAt(geom, 0, new THREE.Vector3());
  // Box and largest coordinate (tolerances).
  const box = new THREE.Box3();
  let maxAbs = 0;
  for (let i = 0; i < n; i++) {
    vertexAt(geom, i, _p);
    box.expandByPoint(_p);
    maxAbs = Math.max(maxAbs, Math.abs(_p.x), Math.abs(_p.y), Math.abs(_p.z));
  }
  const extent = box.isEmpty() ? 0 : box.min.distanceTo(box.max);
  if (extent === 0) return null;
  // The frame vertices are chosen by vertex order (the first that leaves the
  // point, the line, the plane), which an affine map keeps; a choice by
  // distance or area would depend on the proportions.
  const span = SPAN_MIN * extent;
  let i1 = -1;
  for (let i = 1; i < n && i1 < 0; i++) if (vertexAt(geom, i, _p).distanceTo(p0) > span) i1 = i;
  if (i1 < 0) return null;
  const a = vertexAt(geom, i1, new THREE.Vector3()).sub(p0);
  let i2 = -1;
  for (let i = i1 + 1; i < n && i2 < 0; i++) if (_q.crossVectors(a, vertexAt(geom, i, _p).sub(p0)).length() > span * a.length()) i2 = i;
  if (i2 < 0) return null;
  const b = vertexAt(geom, i2, new THREE.Vector3()).sub(p0);
  const ab = new THREE.Vector3().crossVectors(a, b);
  let i3 = -1;
  for (let i = i2 + 1; i < n && i3 < 0; i++) if (Math.abs(ab.dot(vertexAt(geom, i, _p).sub(p0))) > span * ab.length()) i3 = i;
  if (i3 < 0) return null;
  const c = vertexAt(geom, i3, new THREE.Vector3()).sub(p0);
  const frame = new THREE.Matrix4().set(a.x, b.x, c.x, p0.x, a.y, b.y, c.y, p0.y, a.z, b.z, c.z, p0.z, 0, 0, 0, 1);
  const inv = frame.clone().invert();
  // Hash of the rounded canonical coordinates (two independent 32-bit lanes).
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const word = (w: number) => {
    h1 = Math.imul(h1 ^ w, 0x01000193);
    h2 = Math.imul(h2 ^ w, 0x5bd1e995);
    h2 ^= h2 >>> 15;
  };
  for (let i = 0; i < n; i++) {
    vertexAt(geom, i, _p).applyMatrix4(inv);
    word(Math.round(_p.x * KEY_SCALE) | 0);
    word(Math.round(_p.y * KEY_SCALE) | 0);
    word(Math.round(_p.z * KEY_SCALE) | 0);
  }
  return { key: `${n}:${i1}:${i2}:${i3}:${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}`, frame, maxAbs, extent };
};

/**
 * The representative of a shape: the first geometry seen with that key (read,
 * never copied or mutated: a body's arrays are immutable once built), and the
 * proven local map of each member geometry. A shape without a key (`sk`
 * null: flat, too large, or refused by a proof) is shared only by its own
 * geometry object.
 */
let nextRepSerial = 0;

export class ShapeRep {
  readonly count: number;
  /**
   * Unique per representative object: a shape dropped and seen again gets a
   * new representative (its first geometry then), and an instanced class
   * keyed by it never draws one representative's triangles under another's
   * instance matrices.
   */
  readonly serial = nextRepSerial++;
  /**
   * The class frame: the representative's local box centre and half extents
   * (canonical = norm^-1 * local). The class geometry is drawn in it, so an
   * instance matrix (`placement * drawLocalOf(geom)`) carries the member's own
   * scale and position, as the merged path does: a small world-space
   * representative far from the origin never needs a large scale cancelled by
   * a large translation, which float32 would round off.
   */
  readonly norm: THREE.Matrix4;
  private readonly normInv: THREE.Matrix4;
  private locals = new WeakMap<THREE.BufferGeometry, THREE.Matrix4 | null>();
  private draws = new WeakMap<THREE.BufferGeometry, THREE.Matrix4 | null>();

  constructor(
    readonly key: string,
    private readonly sk: ShapeKey | null,
    readonly source: THREE.BufferGeometry,
  ) {
    this.count = faceVertexCount(source);
    this.locals.set(source, new THREE.Matrix4());
    const box = new THREE.Box3();
    for (let i = 0; i < this.count; i++) box.expandByPoint(vertexAt(source, i, _p));
    const c = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    const h = box.isEmpty() ? new THREE.Vector3(1, 1, 1) : box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    // A flat axis (an own-shape plane) keeps unit scale there.
    const hs = (v: number) => (v > 1e-9 * Math.max(1, h.length()) ? v : 1);
    this.norm = new THREE.Matrix4().makeScale(hs(h.x), hs(h.y), hs(h.z)).setPosition(c);
    this.normInv = this.norm.clone().invert();
  }

  /**
   * The instance-local matrix of `geom` (`localOf(geom) * norm`): the class
   * frame to `geom`'s local frame. Null when `geom` is not proven this shape.
   */
  drawLocalOf(geom: THREE.BufferGeometry): THREE.Matrix4 | null {
    const hit = this.draws.get(geom);
    if (hit !== undefined) return hit;
    const m = this.localOf(geom);
    const d = m ? m.clone().multiply(this.norm) : null;
    this.draws.set(geom, d);
    return d;
  }

  /**
   * The map from the representative's local frame to `geom`'s, or null when
   * `geom` is not proven to be this shape (then it draws on its own).
   */
  localOf(geom: THREE.BufferGeometry): THREE.Matrix4 | null {
    const hit = this.locals.get(geom);
    if (hit !== undefined) return hit;
    const m = this.prove(geom);
    this.locals.set(geom, m);
    return m;
  }

  private prove(geom: THREE.BufferGeometry): THREE.Matrix4 | null {
    const t0 = performance.now();
    shapeStats.proofs++;
    const sk = shapeKey(geom);
    const ok = (m: THREE.Matrix4 | null) => {
      if (!m) shapeStats.refused++;
      shapeStats.ms += performance.now() - t0;
      return m;
    };
    if (!this.sk || !sk || sk.key !== this.key || faceVertexCount(geom) !== this.count) return ok(null);
    const m = sk.frame.clone().multiply(this.sk.frame.clone().invert());
    const e = m.elements;
    // Orthogonal columns: the instancing shader's normal transform is exact only then.
    _a.set(e[0], e[1], e[2]);
    _b.set(e[4], e[5], e[6]);
    _c.set(e[8], e[9], e[10]);
    const la = _a.length();
    const lb = _b.length();
    const lc = _c.length();
    if (la === 0 || lb === 0 || lc === 0) return ok(null);
    const ORTHO = 1e-5;
    if (Math.abs(_a.dot(_b)) > ORTHO * la * lb || Math.abs(_a.dot(_c)) > ORTHO * la * lc || Math.abs(_b.dot(_c)) > ORTHO * lb * lc) return ok(null);
    // Positions within float32 tolerance of both arrays' magnitudes.
    const tol = 2e-6 * Math.max(sk.maxAbs, this.sk.maxAbs * Math.max(la, lb, lc)) + 1e-6 * sk.extent + 1e-9;
    const nm = new THREE.Matrix3().getNormalMatrix(m);
    for (let i = 0; i < this.count; i++) {
      vertexAt(this.source, i, _p).applyMatrix4(m);
      vertexAt(geom, i, _q);
      if (_p.distanceTo(_q) > tol) return ok(null);
      normalAt(this.source, i, _p);
      normalAt(geom, i, _q);
      const lp = _p.length();
      const lq = _q.length();
      if (lp === 0 || lq === 0) {
        if (lp !== lq) return ok(null);
        continue;
      }
      _x.copy(_p).applyMatrix3(nm).normalize();
      if (_x.dot(_q) / lq < 1 - 1e-6) return ok(null);
    }
    return ok(m);
  }

  /**
   * A new geometry holding the representative's triangles in the class frame
   * (`norm`: centred, unit half extents; normals by norm's inverse transpose,
   * which is norm's own linear part, then normalised), reversed in
   * winding for the class of mirroring instances (`mirrored`), so a mirrored
   * instance faces the way the merged path made it face (three flips the
   * front face per object, never per instance). Each output gets its own
   * arrays: two geometries sharing an attribute would delete each other's
   * GPU buffer on dispose.
   */
  buildGeometry(mirrored: boolean): THREE.BufferGeometry {
    const n = this.count;
    const pos = new Float32Array(n * 3);
    const nor = new Float32Array(n * 3);
    const ne = this.norm.elements;
    for (let t = 0; t + 2 < n; t += 3)
      for (let c = 0; c < 3; c++) {
        const src = t + (mirrored && c > 0 ? 3 - c : c);
        vertexAt(this.source, src, _p).applyMatrix4(this.normInv).toArray(pos, (t + c) * 3);
        normalAt(this.source, src, _p);
        const len = _p.length();
        _p.x *= ne[0];
        _p.y *= ne[5];
        _p.z *= ne[10];
        if (len > 0) _p.setLength(len);
        _p.toArray(nor, (t + c) * 3);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}
