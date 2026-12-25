/**
 * Draw-call batching for the static solids of the 3D view (no React, testable
 * headless). Incremental scale stage 9: palette buckets and spatial cells.
 *
 * Every batchable solid is an entry: its body geometry, its world placement
 * matrix, its face look and its edge look. Entries share a bucket when they
 * share a **material class** (everything a material uniform holds: metalness,
 * roughness, polygon offset, shadow flags, opacity, draw order; for edges the
 * pixel width) and a **spatial cell** (a 32 m cube of the entry's world box
 * centre, 16 m for see-through faces so their per-bucket sort stays close). A
 * bucket holds up to {@link VERTEX_CAP} vertices (faces) or
 * {@link SEGMENT_CAP} segments (edges) and draws as one merged world-space
 * mesh or one merged fat line.
 *
 * A material's image (v116) is part of the class: `FaceLook.map` names it (the
 * look's texture key), so every solid of one material and mapping in a cell
 * shares a bucket, whose mesh draws the image. Such a bucket carries a `uv`
 * attribute: each body's face coordinates (projectionUv.ts), copied as they
 * are, since they are measured in the body's own frame. Textured solids never
 * instance (an instanced class shares one representative's vertices).
 *
 * Colour is not part of the class. Each entry owns a **slot** in its bucket:
 * a vertex range in the merged arrays and one texel of the bucket's palette
 * texture (linear RGB plus a flag: shown, hidden, ghost). The patched
 * materials (`batchMaterials.ts`) read the texel per vertex, so:
 * - a colour change (renovation tint, a material colour) is a texel write;
 * - a hide (a solid that leaves the batch: selection, layer and Navigator
 *   hides) **parks** the entry: its texel says hidden and its vertices stay,
 *   so showing it again is a texel write too;
 * - a ghost (member focus) is a texel flag: the main pass skips it and a
 *   second ghost pass over the same vertices draws only ghosts;
 * - a moved or reshaped entry whose vertex count is unchanged is rewritten in
 *   place (an update range of its own vertices), and a new entry appends into
 *   headroom when there is some.
 * Only a bucket that runs out of room, or whose dead and parked vertices pass
 * a share of it, is re-merged.
 *
 * The merged data is the same geometry the per-solid path drew, transformed by
 * the same matrix (position, then rotation, then scale), so the picture is the
 * same. A mirroring placement (negative determinant) reverses each triangle's
 * winding, which is what three does for a mirrored mesh when it flips the
 * front face. A face bucket's bounding box is the union of its shown entries'
 * transformed local boxes (what Box3.setFromObject saw per solid), so
 * scene-box readers (zoom extents, the sun) see the box they saw before; its
 * bounding sphere covers every slot, for frustum culling.
 *
 * Instancing (stage 16, with a policy given to the constructor): opaque
 * entries are grouped by the **shape** of their face geometry (`bodyShape.ts`:
 * the same geometry up to a proven affine map with orthogonal columns, so
 * boxes of every size share one) and their material class. A group that
 * reaches `promote` entries draws as an **instanced class**: one output per
 * group and mirror sign, the shape's representative triangles under one
 * instance matrix per entry (`placement * local`), the palette and flags per
 * instance as in a bucket, not split by cell. Below `demote` it goes back to
 * the spatial buckets. The mirroring class carries reversed winding, as the
 * merged path reverses a mirrored entry's triangles. See-through faces never
 * instance (one class would blend in instance order across the site).
 *
 * Picking (stage 1, decision 6): an entry's spec carries what a click on its
 * faces selects; a face bucket resolves a hit vertex to its entry through the
 * `batchSlot` attribute (`batchEntryAtVertex`), and `bucketPick.ts` keeps a
 * bounding volume hierarchy per bucket, refitted or rebuilt when the bucket's
 * `revision` moves.
 */
import * as THREE from 'three';
import { LineSegmentsGeometry } from 'three-stdlib';
import type { PickCandidate, SurfaceExtras } from '@core/index';
import { ShapeRep, shapeKey } from './bodyShape';

/** Vertices per face bucket (a bucket holding one larger body is allowed). */
export const VERTEX_CAP = 65_536;
/** Segments per edge bucket. */
export const SEGMENT_CAP = 65_536;
/** Cell edge of opaque faces and edges, in model units (mm). */
export const CELL_MM = 32_000;
/** Cell edge of see-through faces: smaller, so a bucket's centroid sort stays close. */
export const GLASS_CELL_MM = 16_000;
/** Palette texture width in texels (slots per row). */
export const PALETTE_WIDTH = 256;
/** A re-merge drops dead slots when they pass this share of a bucket's vertices. */
export const DEAD_SHARE = 0.25;
/** A re-merge drops parked slots too when dead and parked pass this share. */
export const PARKED_SHARE = 0.5;
/** Neither share compacts a bucket while its dead and parked vertices (segments) stay under this:
 *  in a small bucket a hide stays a palette write instead of a re-merge. */
export const COMPACT_FLOOR = 4096;

/** Palette flags (the texel's alpha). */
export const FLAG_SHOWN = 0;
export const FLAG_HIDDEN = 1;
export const FLAG_GHOST = 2;

/** Face material of a batched solid, already resolved for the face style. */
export interface FaceLook {
  color: string;
  metalness: number;
  roughness: number;
  /** Faces sit behind their outline (polygon offset) while edges are on. */
  polygonOffset: boolean;
  castShadow: boolean;
  receiveShadow: boolean;
  /** Below 1 the faces blend and skip the depth buffer (x-ray style, glass). Default 1. */
  opacity?: number;
  /** Draw order (1 for glass, drawn after other see-through faces). Default 0. */
  renderOrder?: number;
  /** The material image drawn over the faces: its look's texture key (`ResolvedTexture.key`).
   *  The geometry then carries face coordinates as `uv`. Absent: flat colour. */
  map?: string;
  /** Clear coat, glow, reflection and tint of the material (v122). Absent: none set. */
  surface?: SurfaceExtras;
}

/** Fat edge line look: colour and pixel width. */
export interface EdgeLook {
  color: string;
  width: number;
}

/** Edge segment endpoints: a list of points, or a flat x, y, z list (a store body's `edges`). */
export type EdgeSource = readonly (readonly [number, number, number])[] | Float32Array;

/**
 * What a 3D click on a batched solid's faces selects (stage 1, decision 6).
 * `candidate` null: the solid is drawn and hides what is behind it, but
 * selects nothing (outside the open editing context, on a locked layer).
 * `passThrough`: the click ray ignores the solid and takes the next hit
 * behind it. A slot that is not shown (parked, ghosted, dead) always lets the
 * ray through, whatever its pick says.
 */
export interface BatchPick {
  candidate: PickCandidate | null;
  /** When set, the candidate is read at click time instead (`candidate` is
   *  then ignored): a solid whose selectability follows the editing context
   *  (an opening) is not re-rendered when that context changes. */
  resolve?: () => PickCandidate | null;
  passThrough?: boolean;
}

/** What a click on an entry with pick `p` commits now (null: nothing). */
export const pickNow = (p: BatchPick | null | undefined): PickCandidate | null => (p ? (p.resolve ? p.resolve() : p.candidate) : null);

/** A solid's pick as a layer hands it over: a candidate, null, or a resolver read at click time. */
export type PickSource = PickCandidate | null | (() => PickCandidate | null);

/** The batch pick of a pick source. */
export const batchPickOf = (p: PickSource): BatchPick => (typeof p === 'function' ? { candidate: null, resolve: p } : { candidate: p });

/** A batched entry as a click sees it: its spec is read at click time, so a
 *  change of pick alone writes nothing into the buckets. */
export interface BatchEntryRef {
  readonly spec: BatchEntrySpec;
}

/** One batched solid (or edge-only line set). */
export interface BatchEntrySpec {
  /** Face geometry (non-indexed or indexed, with position and normal), or null for no faces. */
  geom: THREE.BufferGeometry | null;
  face: FaceLook | null;
  /** Segment endpoints, pairs of points, in the body's local frame. */
  edgePoints: EdgeSource | null;
  edge: EdgeLook | null;
  /** Local to world: translation, then rotation, then scale. */
  matrix: THREE.Matrix4;
  /** The faces draw in the ghost pass only. An `edge` given with it draws as a shown outline
   *  (the plan gives one only around a free form in edit, never in member focus). */
  ghost?: boolean;
  /** What a click on the faces selects; absent = nothing (the faces still hide what is behind them). */
  pick?: BatchPick | null;
}

/** The material class of a face bucket (the look without its colour). */
export interface FaceClass {
  metalness: number;
  roughness: number;
  polygonOffset: boolean;
  castShadow: boolean;
  receiveShadow: boolean;
  opacity: number;
  renderOrder: number;
  /** The material image of the class (a texture key); absent for flat colour. */
  map?: string;
  surface?: SurfaceExtras;
}

/** Live counts of a bucket's slots (mutated in place; the output array changes when shown or ghost goes to or from 0). */
export interface SlotCounts {
  shown: number;
  ghost: number;
  hidden: number;
  dead: number;
}

export interface FaceBucketOut {
  kind: 'face';
  id: string;
  look: FaceClass;
  /** True for a see-through class (opacity below 1). */
  glass: boolean;
  /** Position, normal and `batchSlot` (palette index per vertex); `uv` (face coordinates) when the class has a map. */
  geometry: THREE.BufferGeometry;
  /** The same attributes; its bounding box is the ghosts'. Drawn by the ghost pass. */
  ghostGeometry: THREE.BufferGeometry;
  palette: THREE.DataTexture;
  counts: SlotCounts;
  /** The entry owning palette slot `slot`, or undefined for a dead or unknown
   *  slot (read live: appends and kills change it without a new output). */
  entryAt: (slot: number) => BatchEntryRef | undefined;
  /** Bumped whenever vertices are written in place or appended (the pick
   *  tree refits or rebuilds on a change). */
  revision: number;
}

export interface EdgeBucketOut {
  kind: 'edge';
  id: string;
  look: { width: number };
  /** Instanced segments (`instanceStart`, `instanceEnd`, `instanceSlot`). */
  geometry: LineSegmentsGeometry;
  palette: THREE.DataTexture;
  counts: SlotCounts;
}

/**
 * An instanced class (stage 16): every opaque solid of one shape and one
 * material class, drawn from one geometry under one instance matrix each
 * (`placement * local`, `bodyShape.ts`). Mirroring instances form their own
 * class whose geometry has reversed winding. Not chunked: one class spans
 * the site.
 */
export interface InstBucketOut {
  kind: 'inst';
  id: string;
  look: FaceClass;
  glass: false;
  /** The class of mirroring instances (negative determinant; reversed winding). */
  mirrored: boolean;
  /** The representative's triangles (own arrays) plus `batchSlot`, one per instance. */
  geometry: THREE.BufferGeometry;
  /** Instance matrices (16 floats each), written in place. */
  instanceMatrix: THREE.InstancedBufferAttribute;
  /** Instances drawn (mutated in place on appends). */
  count: number;
  /** Box of the shown instances, box of the ghosts, sphere over every placed instance (mutated in place). */
  box: THREE.Box3;
  ghostBox: THREE.Box3;
  sphere: THREE.Sphere;
  /** World box of each instance (min x, y, z, max x, y, z), for the pick. */
  boxes: Float32Array;
  palette: THREE.DataTexture;
  counts: SlotCounts;
  entryAt: (slot: number) => BatchEntryRef | undefined;
  revision: number;
}

export type BucketOut = FaceBucketOut | EdgeBucketOut | InstBucketOut;

/** When opaque solids of one shape and class draw instanced (stage 16; design: 64 up, 32 down). */
export interface InstancingPolicy {
  /** A class with this many solids or more is instanced. */
  promote: number;
  /** An instanced class with fewer than this goes back to the spatial buckets. */
  demote: number;
}
export const DEFAULT_INSTANCING: InstancingPolicy = { promote: 64, demote: 32 };
/** Instances per instanced class (one class may hold the whole site). */
export const INSTANCE_CAP = 1 << 22;

export const faceLookKey = (l: FaceLook): string =>
  `${l.color}|${l.metalness}|${l.roughness}|${l.polygonOffset ? 1 : 0}|${l.castShadow ? 1 : 0}|${l.receiveShadow ? 1 : 0}|${l.opacity ?? 1}|${l.renderOrder ?? 0}${l.map ? `|t:${l.map}` : ''}${l.surface ? `|s:${l.surface.key}` : ''}`;
export const edgeLookKey = (l: EdgeLook): string => `${l.color}|${l.width}`;

/** The class of a face look (colour dropped, defaults filled). */
export const faceClassOf = (l: FaceLook): FaceClass => ({
  metalness: l.metalness,
  roughness: l.roughness,
  polygonOffset: l.polygonOffset,
  castShadow: l.castShadow,
  receiveShadow: l.receiveShadow,
  opacity: l.opacity ?? 1,
  renderOrder: l.renderOrder ?? 0,
  ...(l.map ? { map: l.map } : {}),
  ...(l.surface ? { surface: l.surface } : {}),
});

export const faceClassKey = (c: FaceClass): string =>
  `${c.opacity < 1 ? 'g' : 'f'}:${c.metalness}|${c.roughness}|${c.polygonOffset ? 1 : 0}|${c.castShadow ? 1 : 0}|${c.receiveShadow ? 1 : 0}|${c.opacity}|${c.renderOrder}${c.map ? `|t:${c.map}` : ''}${c.surface ? `|s:${c.surface.key}` : ''}`;

/** Placement matrix as SolidMesh draws it: group(position, rotation) holding mesh(scale). */
export const placementMatrix = (
  position?: readonly [number, number, number],
  rotation?: readonly [number, number, number],
  scale?: readonly [number, number, number],
  out: THREE.Matrix4 = new THREE.Matrix4(),
): THREE.Matrix4 => {
  const q = new THREE.Quaternion();
  if (rotation) q.setFromEuler(new THREE.Euler(rotation[0], rotation[1], rotation[2]));
  return out.compose(
    position ? new THREE.Vector3(position[0], position[1], position[2]) : new THREE.Vector3(),
    q,
    scale ? new THREE.Vector3(scale[0], scale[1], scale[2]) : new THREE.Vector3(1, 1, 1),
  );
};

/** Vertices a face geometry merges to (whole triangles of its expanded list). */
export const faceVertexCount = (geom: THREE.BufferGeometry): number => {
  const n = geom.index ? geom.index.count : geom.getAttribute('position').count;
  return n - (n % 3);
};

const _nm = new THREE.Matrix3();

/**
 * Writes `geom`'s triangles, transformed by `matrix`, into `positions` and
 * `normals` from vertex `start`; returns the vertex after the last written.
 * With `uvs`, the geometry's `uv` is copied per corner as it is (zero when the
 * geometry has none).
 */
export const writeFaces = (
  geom: THREE.BufferGeometry,
  matrix: THREE.Matrix4,
  positions: Float32Array,
  normals: Float32Array,
  start: number,
  uvs?: Float32Array | null,
): number => {
  const pos = geom.getAttribute('position');
  const nor = geom.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const uv = uvs ? (geom.getAttribute('uv') as THREE.BufferAttribute | undefined) : undefined;
  const idx = geom.index;
  const count = idx ? idx.count : pos.count;
  const m = matrix.elements;
  _nm.getNormalMatrix(matrix);
  const n = _nm.elements;
  const flip = matrix.determinant() < 0;
  let o = start * 3;
  for (let t = 0; t + 2 < count; t += 3) {
    for (let c = 0; c < 3; c++) {
      // A mirrored placement reverses the winding: corners 0, 2, 1.
      const corner = flip && c > 0 ? 3 - c : c;
      const v = idx ? idx.getX(t + corner) : t + corner;
      const x = pos.getX(v);
      const y = pos.getY(v);
      const z = pos.getZ(v);
      positions[o] = m[0] * x + m[4] * y + m[8] * z + m[12];
      positions[o + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      positions[o + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      if (nor) {
        const a = nor.getX(v);
        const b = nor.getY(v);
        const d = nor.getZ(v);
        let nx = n[0] * a + n[3] * b + n[6] * d;
        let ny = n[1] * a + n[4] * b + n[7] * d;
        let nz = n[2] * a + n[5] * b + n[8] * d;
        const len = Math.hypot(nx, ny, nz);
        if (len > 0) {
          nx /= len;
          ny /= len;
          nz /= len;
        }
        normals[o] = nx;
        normals[o + 1] = ny;
        normals[o + 2] = nz;
      } else {
        normals[o] = 0;
        normals[o + 1] = 0;
        normals[o + 2] = 0;
      }
      if (uvs) {
        const k = (o / 3) * 2;
        uvs[k] = uv ? uv.getX(v) : 0;
        uvs[k + 1] = uv ? uv.getY(v) : 0;
      }
      o += 3;
    }
  }
  return o / 3;
};

/** The world box of a face geometry as Box3.setFromObject saw it per solid: its local box, transformed. */
export const faceWorldBox = (geom: THREE.BufferGeometry, matrix: THREE.Matrix4, out = new THREE.Box3()): THREE.Box3 => {
  if (!geom.boundingBox) geom.computeBoundingBox();
  out.makeEmpty();
  if (geom.boundingBox && !geom.boundingBox.isEmpty()) out.copy(geom.boundingBox).applyMatrix4(matrix);
  return out;
};

/**
 * Merges face geometries into one world-space, non-indexed geometry with
 * position and normal. Each entry's local bounding box, transformed by its
 * matrix, joins the merged geometry's bounding box. (The reference merge the
 * bucket tests compare with.)
 */
export const mergeFaces = (entries: Iterable<{ geom: THREE.BufferGeometry; matrix: THREE.Matrix4 }>): THREE.BufferGeometry => {
  const list = [...entries];
  let total = 0;
  for (const e of list) total += faceVertexCount(e.geom);
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const box = new THREE.Box3();
  const local = new THREE.Box3();
  let o = 0;
  for (const { geom, matrix } of list) {
    o = writeFaces(geom, matrix, positions, normals, o);
    faceWorldBox(geom, matrix, local);
    if (!local.isEmpty()) box.union(local);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  out.boundingBox = box;
  out.computeBoundingSphere();
  return out;
};

/** Number of endpoints in an edge source. */
export const edgePointCount = (e: EdgeSource): number => (e instanceof Float32Array ? e.length / 3 : e.length);
/** Segments an edge source draws (pairs of endpoints). */
export const edgeSegmentCount = (e: EdgeSource): number => Math.floor(edgePointCount(e) / 2);

/**
 * Writes the world-space endpoints of `src`'s segments into `out` from
 * segment `start` (six floats per segment) and grows `box` by them; returns
 * the segment after the last written.
 */
export const writeEdges = (src: EdgeSource, matrix: THREE.Matrix4, out: Float32Array, start: number, box?: THREE.Box3): number => {
  const m = matrix.elements;
  const pts = edgeSegmentCount(src) * 2;
  let o = start * 6;
  const put = (x: number, y: number, z: number) => {
    const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
    out[o] = wx;
    out[o + 1] = wy;
    out[o + 2] = wz;
    // The box reads the stored (float32) values, as computeBoundingBox did.
    if (box) {
      const fx = out[o];
      const fy = out[o + 1];
      const fz = out[o + 2];
      if (fx < box.min.x) box.min.x = fx;
      if (fy < box.min.y) box.min.y = fy;
      if (fz < box.min.z) box.min.z = fz;
      if (fx > box.max.x) box.max.x = fx;
      if (fy > box.max.y) box.max.y = fy;
      if (fz > box.max.z) box.max.z = fz;
    }
    o += 3;
  };
  if (src instanceof Float32Array) for (let i = 0; i < pts * 3; i += 3) put(src[i], src[i + 1], src[i + 2]);
  else for (let i = 0; i < pts; i++) put(src[i][0], src[i][1], src[i][2]);
  return o / 6;
};

/** World-space flat endpoint list of every entry's edge points. */
export const mergeEdges = (entries: Iterable<{ edgePoints: EdgeSource; matrix: THREE.Matrix4 }>): number[] => {
  const out: number[] = [];
  for (const { edgePoints, matrix } of entries) {
    const m = matrix.elements;
    const n = edgePointCount(edgePoints);
    for (let i = 0; i < n; i++) {
      const x = edgePoints instanceof Float32Array ? edgePoints[i * 3] : edgePoints[i][0];
      const y = edgePoints instanceof Float32Array ? edgePoints[i * 3 + 1] : edgePoints[i][1];
      const z = edgePoints instanceof Float32Array ? edgePoints[i * 3 + 2] : edgePoints[i][2];
      out.push(
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
      );
    }
  }
  return out;
};

/** Same segment endpoints: identical arrays, or the same values in order. A
 *  wall's outline is rebuilt every commit (seam pass), so identity alone
 *  would rewrite its edge slot on every edit. */
const sameEdgePoints = (a: EdgeSource | null, b: EdgeSource | null): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const na = edgePointCount(a);
  if (na !== edgePointCount(b)) return false;
  const at = (s: EdgeSource, i: number, k: number) => (s instanceof Float32Array ? s[i * 3 + k] : s[i][k]);
  for (let i = 0; i < na; i++) for (let k = 0; k < 3; k++) if (at(a, i, k) !== at(b, i, k)) return false;
  return true;
};

const sameMatrix = (a: THREE.Matrix4, b: THREE.Matrix4): boolean => {
  const x = a.elements;
  const y = b.elements;
  for (let i = 0; i < 16; i++) if (x[i] !== y[i]) return false;
  return true;
};

/** Linear working-space RGB of a CSS colour (what a material's `color` uniform holds). */
const linearCache = new Map<string, readonly [number, number, number]>();
export const linearRgb = (css: string): readonly [number, number, number] => {
  let v = linearCache.get(css);
  if (!v) {
    const c = new THREE.Color(css);
    v = [c.r, c.g, c.b];
    linearCache.set(css, v);
  }
  return v;
};

/** The spatial cell of a world box (its centre), as a key. */
export const cellKey = (box: THREE.Box3, size: number): string => {
  if (box.isEmpty()) return '0,0,0';
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  return `${Math.floor(cx / size)},${Math.floor(cy / size)},${Math.floor(cz / size)}`;
};

/** Writes one instance: its matrix (16 floats) and its world box (6 floats). */
const writeInstance = (world: THREE.Matrix4, box: THREE.Box3, matrices: Float32Array, boxes: Float32Array, start: number): void => {
  matrices.set(world.elements, start * 16);
  const o = start * 6;
  if (box.isEmpty()) boxes.fill(0, o, o + 6);
  else {
    boxes[o] = box.min.x;
    boxes[o + 1] = box.min.y;
    boxes[o + 2] = box.min.z;
    boxes[o + 3] = box.max.x;
    boxes[o + 4] = box.max.y;
    boxes[o + 5] = box.max.z;
  }
};

const _world = new THREE.Matrix4();
/** The instance matrix of an entry in an instanced class: placement, then the class-frame-to-body map (ShapeRep.drawLocalOf). */
const instanceWorld = (spec: BatchEntrySpec, local: THREE.Matrix4, out = _world): THREE.Matrix4 => out.multiplyMatrices(spec.matrix, local);

/** One shape and material class: its solids, and whether they draw instanced. */
interface Group {
  key: string;
  shapeKey: string;
  rep: ShapeRep;
  members: Set<Entry>;
  instanced: boolean;
}

let geomIds = new WeakMap<THREE.BufferGeometry, number>();
let nextGeomId = 0;
const geomId = (g: THREE.BufferGeometry): number => {
  let id = geomIds.get(g);
  if (id === undefined) geomIds.set(g, (id = nextGeomId++));
  return id;
};
/** Tests only: forget the geometry ids. */
export const resetGeomIdsForTests = (): void => {
  geomIds = new WeakMap();
  nextGeomId = 0;
};

// ---------------------------------------------------------------- buckets

interface Slot {
  /** Owning entry; null once the entry left (a dead slot). */
  entry: Entry | null;
  /** Palette index. */
  index: number;
  /** First vertex (faces) or segment (edges); -1 until a merge places it. */
  start: number;
  /** Vertices or segments. */
  count: number;
  /** World box (faces: transformed local box; edges: tight). */
  box: THREE.Box3;
  rgb: readonly [number, number, number];
  flag: number;
}

interface Bucket {
  kind: 'face' | 'edge' | 'inst';
  id: string;
  key: string;
  look: FaceClass | { width: number };
  glass: boolean;
  /** Instanced classes: the shape's representative and the mirror sign. */
  rep: ShapeRep | null;
  mirrored: boolean;
  /** Instanced classes: world box per instance. */
  boxes: Float32Array | null;
  slots: Slot[];
  /** Vertices (or segments) of every slot, placed or not. */
  total: number;
  /** Vertices (segments) written into the arrays: the draw range. */
  used: number;
  /** Array room in vertices (segments). */
  capacity: number;
  /** Palette room in slots. */
  slotCapacity: number;
  positions: Float32Array | null;
  normals: Float32Array | null;
  /** Face coordinates per vertex: face buckets of a class with a map. */
  uvs: Float32Array | null;
  slotIdx: Float32Array | null;
  palette: Float32Array | null;
  out: BucketOut | null;
  counts: SlotCounts;
  /** Shown and dead vertices, for the compaction rule. */
  deadUnits: number;
  hiddenUnits: number;
  needsMerge: boolean;
  /** An entry that was already on screen joined it: a budgeted flush merges it at once. */
  carried: boolean;
  /** The presence (main and ghost pass) the last emitted output showed; -1 before the first. */
  emitted: number;
  /** Bounds or counts changed since the last flush. */
  boundsDirty: boolean;
  /** Palette written since the last flush. */
  paintDirty: boolean;
  /** Vertex ranges written in place since the last flush: [start, count] pairs. */
  ranges: number[];
}

interface Entry {
  spec: BatchEntrySpec;
  face: { bucket: Bucket; slot: Slot } | null;
  edge: { bucket: Bucket; slot: Slot } | null;
  parked: boolean;
  /** Some slot of this entry has been drawn (merged or appended into a bucket output). */
  drawn: boolean;
  /** The shape and class group of its faces (instancing on, opaque faces), and the map from the group's representative to its body. */
  group: Group | null;
  local: THREE.Matrix4 | null;
}

const countFor = (_counts: SlotCounts, flag: number, dead: boolean): keyof SlotCounts =>
  dead ? 'dead' : flag === FLAG_GHOST ? 'ghost' : flag === FLAG_HIDDEN ? 'hidden' : 'shown';

/** Counters of the batcher, for the drivers and tests. */
export interface BatcherStats {
  entries: number;
  faceBuckets: number;
  glassBuckets: number;
  edgeBuckets: number;
  /** Face buckets and instanced classes with at least one ghost (each draws a ghost pass). */
  ghostPasses: number;
  /** Instanced classes drawn (stage 16) and the solids they hold. */
  instBuckets: number;
  instances: number;
  /** Instanced classes split by mirror sign: the mirroring ones. */
  mirroredInstBuckets: number;
  /** Groups promoted to and demoted from instancing since the batcher was made. */
  promotions: number;
  demotions: number;
  merges: number;
  inPlace: number;
  paints: number;
  lastFlushMs: number;
  deferred: number;
}

/**
 * Keeps the batched entries and their buckets. `set`, `park` and `remove`
 * write what they can in place and mark the touched buckets; `flush` re-merges
 * the buckets that need it, settles bounds and counts, and returns whether
 * anything changed. Listeners hear only structural changes (a new bucket
 * output, a bucket gone, a pass shown or hidden); a palette or in-place write
 * calls `onPaint` (ask for a frame).
 *
 * A merged geometry that `flush` replaces may still be on screen until the
 * new output has committed, so `flush` only retires it; the owner calls
 * `releaseRetired` once the new output is drawn in its place. Disposing it
 * earlier lets a frame draw a disposed geometry, which three re-uploads and
 * never frees.
 */
export class SolidBatcher {
  private entries = new Map<object, Entry>();
  private buckets = new Map<string, Bucket[]>();
  private dirty = new Set<Bucket>();
  private nextId = 0;
  private pending = false;
  private output: readonly BucketOut[] = [];
  private listeners = new Set<() => void>();
  private retired: { dispose(): void }[] = [];
  /** Called when the first change after a flush arrives (schedules the flush). */
  onDirty: (() => void) | null = null;
  /** Called after a flush that changed only palettes or vertices in place. */
  onPaint: (() => void) | null = null;
  /** Count of bucket merges, for tests. */
  merges = 0;
  /** Count of in-place slot rewrites and appends, for tests. */
  inPlace = 0;
  /** Count of palette texel writes, for tests. */
  paints = 0;
  lastFlushMs = 0;
  /** Dead and parked vertices (segments) a bucket may hold before a share compacts it (tests lower it). */
  compactFloor = COMPACT_FLOOR;
  /** Instancing (stage 16): null draws every solid through the spatial buckets. */
  readonly instancing: InstancingPolicy | null;
  private groups = new Map<string, Group>();
  private shapes = new Map<string, { rep: ShapeRep; groups: number }>();
  promotions = 0;
  demotions = 0;

  /** `instancing`: when opaque solids of one shape and class draw instanced (off unless given). */
  constructor(opts: { instancing?: InstancingPolicy | null } = {}) {
    this.instancing = opts.instancing ?? null;
  }

  /** Adds, updates or revives the entry owned by `token`; a spec equal to the stored one is a no-op. */
  set(token: object, spec: BatchEntrySpec): void {
    let entry = this.entries.get(token);
    const fresh = !entry;
    if (!entry) {
      entry = { spec, face: null, edge: null, parked: false, drawn: false, group: null, local: null };
      this.entries.set(token, entry);
    }
    const old = entry.spec;
    entry.parked = false;
    const placed = !fresh && sameMatrix(old.matrix, spec.matrix);
    // Faces.
    const hasFaces = !!spec.geom && !!spec.face;
    if (hasFaces) {
      this.regroup(entry, spec.geom!, faceClassOf(spec.face!));
      this.placeFace(entry, spec, placed && old.geom === spec.geom);
    } else {
      if (entry.face) {
        this.kill(entry.face.bucket, entry.face.slot);
        entry.face = null;
      }
      this.leaveGroup(entry);
    }
    // Edges.
    const hasEdges = !!spec.edgePoints && edgePointCount(spec.edgePoints) > 1 && !!spec.edge;
    if (hasEdges) {
      const width = spec.edge!.width;
      const rgb = linearRgb(spec.edge!.color);
      const cur = entry.edge;
      const samePts = !!cur && placed && sameEdgePoints(old.edgePoints, spec.edgePoints);
      let box: THREE.Box3;
      if (samePts) box = cur!.slot.box;
      else {
        box = new THREE.Box3();
        writeEdges(spec.edgePoints!, spec.matrix, scratchEdges(edgeSegmentCount(spec.edgePoints!)), 0, box);
      }
      const key = `e:${width}#${cellKey(box, CELL_MM)}`;
      if (cur && cur.bucket.key === key) {
        if (!samePts) this.rewriteEdge(cur.bucket, cur.slot, spec, box);
        this.paint(cur.bucket, cur.slot, rgb, FLAG_SHOWN);
      } else {
        if (cur) this.kill(cur.bucket, cur.slot);
        entry.edge = this.join(entry, 'edge', key, { width }, false, edgeSegmentCount(spec.edgePoints!), box, rgb, FLAG_SHOWN, spec);
      }
    } else if (entry.edge) {
      this.kill(entry.edge.bucket, entry.edge.slot);
      entry.edge = null;
    }
    entry.spec = { ...spec, matrix: spec.matrix.clone() };
  }

  /**
   * Puts an entry's faces where they draw now: the instanced class of its
   * group (by mirror sign) when the group is instanced, else the spatial
   * bucket of its material class and cell. `sameBody`: body and placement are
   * those its slot already holds.
   */
  private placeFace(entry: Entry, spec: BatchEntrySpec, sameBody: boolean): void {
    const cls = faceClassOf(spec.face!);
    const glass = cls.opacity < 1;
    const flag = entry.parked ? FLAG_HIDDEN : spec.ghost ? FLAG_GHOST : FLAG_SHOWN;
    const rgb = linearRgb(spec.face!.color);
    const cur = entry.face;
    const same = !!cur && sameBody;
    const box = same ? cur!.slot.box : faceWorldBox(spec.geom!, spec.matrix);
    const g = entry.group;
    const inst = !!g && g.instanced;
    const mirrored = inst && _world.multiplyMatrices(spec.matrix, entry.local!).determinant() < 0;
    // The representative's serial: a group that empties and refills before a
    // flush has a new representative, so it never joins the old class bucket
    // (built from the old one's triangles) still waiting to be dropped.
    const key = inst ? `i:${g!.key}@${g!.rep.serial}:${mirrored ? '-' : '+'}` : `${faceClassKey(cls)}#${cellKey(box, glass ? GLASS_CELL_MM : CELL_MM)}`;
    if (cur && cur.bucket.key === key) {
      if (!same) {
        if (inst) this.rewriteInst(cur.bucket, cur.slot, spec, entry.local!, box);
        else this.rewriteFace(cur.bucket, cur.slot, spec, box);
      }
      this.paint(cur.bucket, cur.slot, rgb, flag);
    } else {
      if (cur) this.kill(cur.bucket, cur.slot);
      entry.face = inst
        ? this.join(entry, 'inst', key, cls, false, 1, box, rgb, flag, spec, g!.rep, mirrored)
        : this.join(entry, 'face', key, cls, glass, faceVertexCount(spec.geom!), box, rgb, flag, spec);
    }
  }

  /** The shape of a face geometry for this batcher: a proven affine twin of a known representative, else its own. */
  private shapeOf(geom: THREE.BufferGeometry): { key: string; rep: ShapeRep; local: THREE.Matrix4 } {
    const sk = shapeKey(geom);
    if (sk) {
      let sh = this.shapes.get(sk.key);
      if (!sh) this.shapes.set(sk.key, (sh = { rep: new ShapeRep(sk.key, sk, geom), groups: 0 }));
      const local = sh.rep.drawLocalOf(geom);
      if (local) return { key: sk.key, rep: sh.rep, local };
    }
    // Flat, too large, or not proven: only the same geometry object shares it.
    const own = `o${geomId(geom)}`;
    let sh = this.shapes.get(own);
    if (!sh) this.shapes.set(own, (sh = { rep: new ShapeRep(own, null, geom), groups: 0 }));
    return { key: own, rep: sh.rep, local: sh.rep.drawLocalOf(geom)! };
  }

  /** Moves an entry into the group of its body's shape and its face class (opaque faces with instancing on). */
  private regroup(entry: Entry, geom: THREE.BufferGeometry, cls: FaceClass): void {
    // See-through and textured faces never instance.
    if (!this.instancing || cls.opacity < 1 || cls.map) {
      this.leaveGroup(entry);
      return;
    }
    const { key: sk, rep, local } = this.shapeOf(geom);
    const gk = `${sk}|${faceClassKey(cls)}`;
    if (entry.group?.key === gk) {
      entry.local = local;
      return;
    }
    this.leaveGroup(entry);
    let g = this.groups.get(gk);
    if (!g) {
      g = { key: gk, shapeKey: sk, rep, members: new Set(), instanced: false };
      this.groups.set(gk, g);
      // Leaving the old group may have dropped the shape (its last group): keep this rep.
      let sh = this.shapes.get(sk);
      if (!sh) this.shapes.set(sk, (sh = { rep, groups: 0 }));
      sh.groups++;
    }
    g.members.add(entry);
    entry.group = g;
    entry.local = local;
    if (!g.instanced && g.members.size >= this.instancing.promote) this.setInstanced(g, true, entry);
  }

  /** Takes an entry out of its group (its slots are the caller's); a group that falls below the demote count goes back to the buckets. */
  private leaveGroup(entry: Entry): void {
    const g = entry.group;
    if (!g) return;
    g.members.delete(entry);
    entry.group = null;
    entry.local = null;
    if (g.members.size === 0) {
      this.groups.delete(g.key);
      const sh = this.shapes.get(g.shapeKey);
      if (sh && --sh.groups <= 0) this.shapes.delete(g.shapeKey);
      return;
    }
    if (g.instanced && this.instancing && g.members.size < this.instancing.demote) this.setInstanced(g, false, null);
  }

  /** Promotes or demotes a group, re-placing every member's faces but `skip` (being set by the caller). */
  private setInstanced(g: Group, on: boolean, skip: Entry | null): void {
    g.instanced = on;
    if (on) this.promotions++;
    else this.demotions++;
    for (const m of g.members) if (m !== skip && m.face) this.placeFace(m, m.spec, true);
  }

  /** Replaces only what a click on `token`'s entry selects: no bucket is touched (read at click time). */
  setPick(token: object, pick: BatchPick | null | undefined): void {
    const entry = this.entries.get(token);
    if (entry) entry.spec = { ...entry.spec, pick };
  }

  /**
   * Hides the entry owned by `token` and keeps its slots, so a later `set`
   * with the same body and placement shows it again with a texel write
   * (a selected solid, a hidden layer). Unknown tokens are ignored.
   */
  park(token: object): void {
    const entry = this.entries.get(token);
    if (!entry || entry.parked) return;
    entry.parked = true;
    if (entry.face) this.paint(entry.face.bucket, entry.face.slot, entry.face.slot.rgb, FLAG_HIDDEN);
    if (entry.edge) this.paint(entry.edge.bucket, entry.edge.slot, entry.edge.slot.rgb, FLAG_HIDDEN);
  }

  /** Takes the entry out for good (its slots die and go at the bucket's next re-merge). */
  remove(token: object): void {
    const entry = this.entries.get(token);
    if (!entry) return;
    if (entry.face) this.kill(entry.face.bucket, entry.face.slot);
    if (entry.edge) this.kill(entry.edge.bucket, entry.edge.slot);
    entry.face = null;
    entry.edge = null;
    this.entries.delete(token);
    this.leaveGroup(entry);
  }

  has(token: object): boolean {
    return this.entries.has(token);
  }

  /** Whether `token`'s entry is parked (hidden, slots kept). */
  isParked(token: object): boolean {
    return !!this.entries.get(token)?.parked;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Buckets a later flush still has to merge (a sliced load). */
  get deferred(): number {
    let n = 0;
    for (const b of this.dirty) if (b.needsMerge && !b.out && !b.carried) n++;
    return n;
  }

  /** The current merged buckets (a new array after every flush that changed them structurally). */
  snapshot = (): readonly BucketOut[] => this.output;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  stats(): BatcherStats {
    let faceBuckets = 0;
    let glassBuckets = 0;
    let edgeBuckets = 0;
    let ghostPasses = 0;
    let instBuckets = 0;
    let instances = 0;
    let mirroredInstBuckets = 0;
    for (const list of this.buckets.values())
      for (const b of list) {
        if (!b.out) continue;
        if (b.kind === 'edge') edgeBuckets++;
        else if (b.kind === 'inst') {
          instBuckets++;
          instances += b.counts.shown + b.counts.ghost + b.counts.hidden;
          if (b.mirrored) mirroredInstBuckets++;
        } else if (b.glass) glassBuckets++;
        else faceBuckets++;
        if (b.kind !== 'edge' && b.counts.ghost > 0) ghostPasses++;
      }
    return {
      entries: this.entries.size,
      faceBuckets,
      glassBuckets,
      edgeBuckets,
      ghostPasses,
      instBuckets,
      instances,
      mirroredInstBuckets,
      promotions: this.promotions,
      demotions: this.demotions,
      merges: this.merges,
      inPlace: this.inPlace,
      paints: this.paints,
      lastFlushMs: this.lastFlushMs,
      deferred: this.deferred,
    };
  }

  /**
   * Re-merges the buckets that need it, settles bounds, counts and update
   * ranges; drops empty buckets. With a budget (ms), buckets never drawn yet
   * that hold only entries never drawn (a load) are merged only while the
   * budget lasts and the rest wait for the next flush (`deferred`); a bucket
   * already on screen is always settled, and a new bucket that an entry on
   * screen moved into (a style toggle re-keys every entry) is always merged,
   * so no frame shows a stale placement or drops a solid. True when anything
   * changed.
   */
  flush(budgetMs = Infinity): boolean {
    const t0 = performance.now();
    this.pending = false;
    let structural = false;
    let paint = false;
    let mergedAny = false;
    for (const b of [...this.dirty]) {
      const live = b.counts.shown + b.counts.ghost + b.counts.hidden;
      if (live === 0) {
        this.dropBucket(b);
        this.dirty.delete(b);
        structural = true;
        continue;
      }
      const waste = b.deadUnits + b.hiddenUnits;
      const dropParked = waste >= this.compactFloor && waste > PARKED_SHARE * b.total;
      const compact = waste >= this.compactFloor && (b.deadUnits > DEAD_SHARE * b.total || dropParked);
      if (b.needsMerge || compact) {
        // Only a load waits: a bucket that holds an entry already on screen
        // (a style change re-keys every entry into buckets never drawn) merges
        // in this flush, so no frame drops what the last one drew.
        if (!b.out && !b.carried && mergedAny && performance.now() - t0 > budgetMs) continue; // deferred to the next slice
        this.merge(b, dropParked);
        mergedAny = true;
        structural = true;
        this.dirty.delete(b);
        continue;
      }
      this.settle(b);
      // Compare with what the last emitted output showed: paint and kill have
      // already moved the counts, so the counts before settle say nothing.
      if (presence(b) !== b.emitted) structural = true;
      paint = true;
      this.dirty.delete(b);
    }
    if (structural) {
      const out: BucketOut[] = [];
      for (const list of this.buckets.values())
        for (const b of list)
          if (b.out) {
            out.push(b.out);
            b.emitted = presence(b);
          }
      this.output = out;
      this.listeners.forEach((fn) => fn());
    } else if (paint) this.onPaint?.();
    this.lastFlushMs = performance.now() - t0;
    return structural || paint;
  }

  /** Merged geometries and palettes replaced by a flush and not yet released. */
  get retiredCount(): number {
    return this.retired.length;
  }

  /** Disposes the geometries earlier flushes replaced. Call it after the
   *  output that replaced them has committed. */
  releaseRetired(): void {
    for (const g of this.retired) g.dispose();
    this.retired = [];
  }

  /** Disposes every merged geometry (the owner unmounts). */
  dispose(): void {
    this.releaseRetired();
    for (const list of this.buckets.values()) for (const b of list) disposeOut(b.out);
    this.buckets.clear();
    this.entries.clear();
    this.groups.clear();
    this.shapes.clear();
    this.dirty.clear();
    this.pending = false;
    if (this.output.length > 0) {
      this.output = [];
      this.listeners.forEach((fn) => fn());
    }
  }

  // ------------------------------------------------------------ internals

  private mark(b: Bucket): void {
    this.dirty.add(b);
    if (!this.pending) {
      this.pending = true;
      this.onDirty?.();
    }
  }

  private join(
    entry: Entry,
    kind: 'face' | 'edge' | 'inst',
    key: string,
    look: FaceClass | { width: number },
    glass: boolean,
    count: number,
    box: THREE.Box3,
    rgb: readonly [number, number, number],
    flag: number,
    spec: BatchEntrySpec,
    rep: ShapeRep | null = null,
    mirrored = false,
  ): { bucket: Bucket; slot: Slot } {
    let list = this.buckets.get(key);
    if (!list) {
      list = [];
      this.buckets.set(key, list);
    }
    const cap = kind === 'face' ? VERTEX_CAP : kind === 'inst' ? INSTANCE_CAP : SEGMENT_CAP;
    let b = list.find((x) => x.total + count <= cap);
    if (!b) {
      b = {
        kind,
        id: `${kind}${this.nextId++}`,
        key,
        look,
        glass,
        rep,
        mirrored,
        boxes: null,
        slots: [],
        total: 0,
        used: 0,
        capacity: 0,
        slotCapacity: 0,
        positions: null,
        normals: null,
        uvs: null,
        slotIdx: null,
        palette: null,
        out: null,
        counts: { shown: 0, ghost: 0, hidden: 0, dead: 0 },
        deadUnits: 0,
        hiddenUnits: 0,
        needsMerge: true,
        carried: false,
        emitted: -1,
        boundsDirty: false,
        paintDirty: false,
        ranges: [],
      };
      list.push(b);
    }
    const slot: Slot = { entry, index: b.slots.length, start: -1, count, box: box.clone(), rgb, flag };
    b.slots.push(slot);
    b.total += count;
    b.counts[countFor(b.counts, flag, false)]++;
    if (flag === FLAG_HIDDEN) b.hiddenUnits += count;
    if (entry.drawn) b.carried = true;
    // Append in place when the arrays and the palette have room.
    if (!b.needsMerge && b.used + count <= b.capacity && slot.index < b.slotCapacity) {
      slot.start = b.used;
      b.used += count;
      if (kind === 'face') writeFaces(spec.geom!, spec.matrix, b.positions!, b.normals!, slot.start, b.uvs);
      else if (kind === 'inst') writeInstance(instanceWorld(spec, entry.local!), slot.box, b.positions!, b.boxes!, slot.start);
      else writeEdges(spec.edgePoints!, spec.matrix, b.positions!, slot.start);
      if (b.out && b.out.kind !== 'edge') b.out.revision++;
      b.slotIdx!.fill(slot.index, slot.start, slot.start + count);
      b.ranges.push(slot.start, count);
      this.writeTexel(b, slot);
      b.boundsDirty = true;
      entry.drawn = true;
      this.inPlace++;
    } else b.needsMerge = true;
    this.mark(b);
    return { bucket: b, slot };
  }

  /** Same instanced class, new body or placement: one instance matrix rewritten in place. */
  private rewriteInst(b: Bucket, slot: Slot, spec: BatchEntrySpec, local: THREE.Matrix4, box: THREE.Box3): void {
    slot.box = box.clone();
    if (slot.start >= 0 && !b.needsMerge) {
      writeInstance(instanceWorld(spec, local), slot.box, b.positions!, b.boxes!, slot.start);
      if (b.out && b.out.kind !== 'edge') b.out.revision++;
      b.ranges.push(slot.start, 1);
      b.boundsDirty = true;
      this.inPlace++;
    }
    this.mark(b);
  }

  /** Same bucket, new body or placement: rewrite in place when the vertex count holds, else re-place the slot. */
  private rewriteFace(b: Bucket, slot: Slot, spec: BatchEntrySpec, box: THREE.Box3): void {
    const count = faceVertexCount(spec.geom!);
    slot.box = box.clone();
    if (count === slot.count && slot.start >= 0 && !b.needsMerge) {
      writeFaces(spec.geom!, spec.matrix, b.positions!, b.normals!, slot.start, b.uvs);
      if (b.out?.kind === 'face') b.out.revision++;
      b.ranges.push(slot.start, count);
      b.boundsDirty = true;
      this.inPlace++;
      this.mark(b);
      return;
    }
    b.total += count - slot.count;
    if (slot.flag === FLAG_HIDDEN) b.hiddenUnits += count - slot.count;
    slot.count = count;
    slot.start = -1;
    b.needsMerge = true;
    this.mark(b);
  }

  private rewriteEdge(b: Bucket, slot: Slot, spec: BatchEntrySpec, box: THREE.Box3): void {
    const count = edgeSegmentCount(spec.edgePoints!);
    slot.box = box.clone();
    if (count === slot.count && slot.start >= 0 && !b.needsMerge) {
      writeEdges(spec.edgePoints!, spec.matrix, b.positions!, slot.start);
      b.ranges.push(slot.start, count);
      b.boundsDirty = true;
      this.inPlace++;
      this.mark(b);
      return;
    }
    b.total += count - slot.count;
    if (slot.flag === FLAG_HIDDEN) b.hiddenUnits += count - slot.count;
    slot.count = count;
    slot.start = -1;
    b.needsMerge = true;
    this.mark(b);
  }

  /** Colour and flag of a slot: a texel write when either changed. */
  private paint(b: Bucket, slot: Slot, rgb: readonly [number, number, number], flag: number): void {
    if (slot.rgb === rgb && slot.flag === flag) return;
    if (slot.flag !== flag) {
      b.counts[countFor(b.counts, slot.flag, false)]--;
      b.counts[countFor(b.counts, flag, false)]++;
      if (slot.flag === FLAG_HIDDEN) b.hiddenUnits -= slot.count;
      if (flag === FLAG_HIDDEN) b.hiddenUnits += slot.count;
      b.boundsDirty = true;
    }
    slot.rgb = rgb;
    slot.flag = flag;
    if (slot.start >= 0 && !b.needsMerge && slot.index < b.slotCapacity) this.writeTexel(b, slot);
    this.mark(b);
  }

  private writeTexel(b: Bucket, slot: Slot): void {
    const p = b.palette!;
    const o = slot.index * 4;
    p[o] = slot.rgb[0];
    p[o + 1] = slot.rgb[1];
    p[o + 2] = slot.rgb[2];
    p[o + 3] = slot.flag;
    b.paintDirty = true;
    this.paints++;
  }

  /** The slot's entry left: hide it and count it dead. */
  private kill(b: Bucket, slot: Slot): void {
    if (!slot.entry) return;
    b.counts[countFor(b.counts, slot.flag, false)]--;
    b.counts.dead++;
    if (slot.flag === FLAG_HIDDEN) b.hiddenUnits -= slot.count;
    b.deadUnits += slot.count;
    slot.entry = null;
    slot.flag = FLAG_HIDDEN;
    if (slot.start >= 0 && !b.needsMerge && slot.index < b.slotCapacity) this.writeTexel(b, slot);
    b.boundsDirty = true;
    this.mark(b);
  }

  private dropBucket(b: Bucket): void {
    const list = this.buckets.get(b.key);
    if (list) {
      const i = list.indexOf(b);
      if (i >= 0) list.splice(i, 1);
      if (list.length === 0) this.buckets.delete(b.key);
    }
    for (const s of b.slots) if (s.entry) detach(s.entry, b);
    if (b.out) this.retireOut(b.out);
    b.out = null;
  }

  private retireOut(out: BucketOut): void {
    if (out.kind === 'face') this.retired.push(out.geometry, out.ghostGeometry, out.palette);
    else this.retired.push(out.geometry, out.palette);
  }

  /** Rebuilds a bucket's arrays from its entries' specs (drops dead slots, and parked ones when asked). */
  private merge(b: Bucket, dropParked: boolean): void {
    this.merges++;
    const keep: Slot[] = [];
    for (const s of b.slots) {
      if (!s.entry) continue;
      if (dropParked && s.entry.parked) {
        detach(s.entry, b);
        continue;
      }
      keep.push(s);
      s.entry.drawn = true;
    }
    let total = 0;
    for (const s of keep) total += s.count;
    const capacity = Math.ceil(total * 1.25) + 64;
    const slotCapacity = Math.ceil((keep.length * 1.25 + 16) / PALETTE_WIDTH) * PALETTE_WIDTH;
    const face = b.kind === 'face';
    const inst = b.kind === 'inst';
    const positions = new Float32Array(capacity * (face ? 3 : inst ? 16 : 6));
    const normals = face ? new Float32Array(capacity * 3) : null;
    const uvs = face && (b.look as FaceClass).map ? new Float32Array(capacity * 2) : null;
    const boxes = inst ? new Float32Array(capacity * 6) : null;
    const slotIdx = new Float32Array(capacity);
    const palette = new Float32Array(slotCapacity * 4);
    let o = 0;
    const counts: SlotCounts = { shown: 0, ghost: 0, hidden: 0, dead: 0 };
    let hiddenUnits = 0;
    keep.forEach((s, i) => {
      const spec = s.entry!.spec;
      s.index = i;
      s.start = o;
      if (face) o = writeFaces(spec.geom!, spec.matrix, positions, normals!, o, uvs);
      else if (inst) {
        writeInstance(instanceWorld(spec, s.entry!.local!), s.box, positions, boxes!, o);
        o++;
      } else o = writeEdges(spec.edgePoints!, spec.matrix, positions, o);
      slotIdx.fill(i, s.start, o);
      palette[i * 4] = s.rgb[0];
      palette[i * 4 + 1] = s.rgb[1];
      palette[i * 4 + 2] = s.rgb[2];
      palette[i * 4 + 3] = s.flag;
      counts[countFor(counts, s.flag, false)]++;
      if (s.flag === FLAG_HIDDEN) hiddenUnits += s.count;
    });
    b.slots = keep;
    b.total = total;
    b.used = o;
    b.capacity = capacity;
    b.slotCapacity = slotCapacity;
    b.positions = positions;
    b.normals = normals;
    b.uvs = uvs;
    b.boxes = boxes;
    b.slotIdx = slotIdx;
    b.palette = palette;
    b.counts = counts;
    b.deadUnits = 0;
    b.hiddenUnits = hiddenUnits;
    b.needsMerge = false;
    b.carried = false;
    b.ranges = [];
    b.paintDirty = false;
    b.boundsDirty = false;
    if (b.out) this.retireOut(b.out);
    const tex = new THREE.DataTexture(palette, PALETTE_WIDTH, slotCapacity / PALETTE_WIDTH, THREE.RGBAFormat, THREE.FloatType);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    if (face) {
      const geometry = new THREE.BufferGeometry();
      const pos = new THREE.BufferAttribute(positions, 3);
      const nor = new THREE.BufferAttribute(normals!, 3);
      const sl = new THREE.BufferAttribute(slotIdx, 1);
      geometry.setAttribute('position', pos);
      geometry.setAttribute('normal', nor);
      geometry.setAttribute('batchSlot', sl);
      if (uvs) geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geometry.setDrawRange(0, o);
      const ghostGeometry = new THREE.BufferGeometry();
      ghostGeometry.setAttribute('position', pos);
      ghostGeometry.setAttribute('normal', nor);
      ghostGeometry.setAttribute('batchSlot', sl);
      ghostGeometry.setDrawRange(0, o);
      // The bucket's live slot list (a merge replaces it, an append grows it).
      const entryAt = (slot: number): BatchEntryRef | undefined => b.slots[slot]?.entry ?? undefined;
      b.out = { kind: 'face', id: b.id, look: b.look as FaceClass, glass: b.glass, geometry, ghostGeometry, palette: tex, counts: { ...counts }, entryAt, revision: 0 };
    } else if (inst) {
      // The representative's triangles (reversed for the mirroring class), one batchSlot per instance.
      const geometry = b.rep!.buildGeometry(b.mirrored);
      geometry.setAttribute('batchSlot', new THREE.InstancedBufferAttribute(slotIdx, 1));
      const instanceMatrix = new THREE.InstancedBufferAttribute(positions, 16);
      const entryAt = (slot: number): BatchEntryRef | undefined => b.slots[slot]?.entry ?? undefined;
      b.out = {
        kind: 'inst',
        id: b.id,
        look: b.look as FaceClass,
        glass: false,
        mirrored: b.mirrored,
        geometry,
        instanceMatrix,
        count: o,
        box: new THREE.Box3(),
        ghostBox: new THREE.Box3(),
        sphere: new THREE.Sphere(),
        boxes: boxes!,
        palette: tex,
        counts: { ...counts },
        entryAt,
        revision: 0,
      };
    } else {
      const geometry = new LineSegmentsGeometry();
      const ib = new THREE.InstancedInterleavedBuffer(positions, 6, 1);
      geometry.setAttribute('instanceStart', new THREE.InterleavedBufferAttribute(ib, 3, 0));
      geometry.setAttribute('instanceEnd', new THREE.InterleavedBufferAttribute(ib, 3, 3));
      geometry.setAttribute('instanceSlot', new THREE.InstancedBufferAttribute(slotIdx, 1));
      geometry.instanceCount = o;
      b.out = { kind: 'edge', id: b.id, look: b.look as { width: number }, geometry, palette: tex, counts: { ...counts } };
    }
    this.bounds(b);
  }

  /** Uploads ranges and palette written in place, and recomputes bounds. */
  private settle(b: Bucket): void {
    const out = b.out;
    if (!out) return;
    if (b.ranges.length > 0) {
      if (out.kind === 'face') {
        const pos = out.geometry.getAttribute('position') as THREE.BufferAttribute;
        const nor = out.geometry.getAttribute('normal') as THREE.BufferAttribute;
        const sl = out.geometry.getAttribute('batchSlot') as THREE.BufferAttribute;
        const uv = out.geometry.getAttribute('uv') as THREE.BufferAttribute | undefined;
        for (let i = 0; i < b.ranges.length; i += 2) {
          pos.addUpdateRange(b.ranges[i] * 3, b.ranges[i + 1] * 3);
          nor.addUpdateRange(b.ranges[i] * 3, b.ranges[i + 1] * 3);
          sl.addUpdateRange(b.ranges[i], b.ranges[i + 1]);
          uv?.addUpdateRange(b.ranges[i] * 2, b.ranges[i + 1] * 2);
        }
        if (uv) uv.needsUpdate = true;
        pos.needsUpdate = true;
        nor.needsUpdate = true;
        sl.needsUpdate = true;
        out.geometry.setDrawRange(0, b.used);
        out.ghostGeometry.setDrawRange(0, b.used);
      } else if (out.kind === 'inst') {
        const sl = out.geometry.getAttribute('batchSlot') as THREE.InstancedBufferAttribute;
        for (let i = 0; i < b.ranges.length; i += 2) {
          out.instanceMatrix.addUpdateRange(b.ranges[i] * 16, b.ranges[i + 1] * 16);
          sl.addUpdateRange(b.ranges[i], b.ranges[i + 1]);
        }
        out.instanceMatrix.needsUpdate = true;
        sl.needsUpdate = true;
        out.count = b.used;
      } else {
        const ib = (out.geometry.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute).data;
        const sl = out.geometry.getAttribute('instanceSlot') as THREE.InstancedBufferAttribute;
        for (let i = 0; i < b.ranges.length; i += 2) {
          ib.addUpdateRange(b.ranges[i] * 6, b.ranges[i + 1] * 6);
          sl.addUpdateRange(b.ranges[i], b.ranges[i + 1]);
        }
        ib.needsUpdate = true;
        sl.needsUpdate = true;
        out.geometry.instanceCount = b.used;
      }
      b.ranges = [];
    }
    if (b.paintDirty) {
      out.palette.needsUpdate = true;
      b.paintDirty = false;
    }
    if (b.boundsDirty) {
      this.bounds(b);
      b.boundsDirty = false;
    }
    out.counts.shown = b.counts.shown;
    out.counts.ghost = b.counts.ghost;
    out.counts.hidden = b.counts.hidden;
    out.counts.dead = b.counts.dead;
  }

  /** Box of the shown slots (ghosts for the ghost geometry); sphere over every placed slot. */
  private bounds(b: Bucket): void {
    const out = b.out;
    if (!out) return;
    const shown = new THREE.Box3();
    const ghost = new THREE.Box3();
    const all = new THREE.Box3();
    for (const s of b.slots) {
      if (s.start < 0 || s.box.isEmpty()) continue;
      all.union(s.box);
      if (!s.entry) continue;
      if (s.flag === FLAG_SHOWN) shown.union(s.box);
      else if (s.flag === FLAG_GHOST) ghost.union(s.box);
    }
    const sphere = all.isEmpty() ? new THREE.Sphere() : all.getBoundingSphere(new THREE.Sphere());
    if (out.kind === 'inst') {
      // Object-level bounds (three reads an InstancedMesh's own box and sphere); the geometry keeps its local ones.
      out.box.copy(shown);
      out.ghostBox.copy(ghost);
      out.sphere.copy(sphere);
      out.counts.shown = b.counts.shown;
      out.counts.ghost = b.counts.ghost;
      out.counts.hidden = b.counts.hidden;
      out.counts.dead = b.counts.dead;
      return;
    }
    out.geometry.boundingBox = shown;
    out.geometry.boundingSphere = sphere;
    if (out.kind === 'face') {
      out.ghostGeometry.boundingBox = ghost;
      out.ghostGeometry.boundingSphere = sphere;
    }
    out.counts.shown = b.counts.shown;
    out.counts.ghost = b.counts.ghost;
    out.counts.hidden = b.counts.hidden;
    out.counts.dead = b.counts.dead;
  }
}

/**
 * The entry a merged vertex of face bucket `out` belongs to (its `batchSlot`),
 * or undefined outside the draw range or on a dead slot.
 */
export const batchEntryAtVertex = (out: FaceBucketOut, vertex: number): BatchEntryRef | undefined => {
  if (vertex < 0 || vertex >= out.geometry.drawRange.count) return undefined;
  const slots = out.geometry.getAttribute('batchSlot');
  if (!slots || vertex >= slots.count) return undefined;
  return out.entryAt(slots.getX(vertex));
};

/** Whether the palette slot of a merged vertex is shown (not parked, ghosted or dead). */
export const vertexShown = (out: FaceBucketOut, vertex: number): boolean => {
  const slots = out.geometry.getAttribute('batchSlot').array as Float32Array;
  const pal = out.palette.image.data as unknown as Float32Array;
  return pal[slots[vertex] * 4 + 3] === FLAG_SHOWN;
};

/** Whether a bucket's main pass and ghost pass draw (a change re-renders the layer). */
const presence = (b: Bucket): number => (b.counts.shown > 0 ? 1 : 0) + (b.counts.ghost > 0 ? 2 : 0);

const detach = (e: Entry, b: Bucket): void => {
  if (e.face?.bucket === b) e.face = null;
  if (e.edge?.bucket === b) e.edge = null;
};

const disposeOut = (out: BucketOut | null): void => {
  if (!out) return;
  out.geometry.dispose();
  if (out.kind === 'face') out.ghostGeometry.dispose();
  out.palette.dispose();
};

let scratch = new Float32Array(0);
const scratchEdges = (segments: number): Float32Array => {
  if (scratch.length < segments * 6) scratch = new Float32Array(segments * 6);
  return scratch;
};

/** Where `decodeBucket` reads a buffer's data: the CPU array, or a copy (a test's model of what was uploaded). */
export type BufferRead = (buf: THREE.BufferAttribute | THREE.InterleavedBuffer | THREE.DataTexture) => Float32Array;
const cpuRead: BufferRead = (buf) => ((buf as THREE.DataTexture).isDataTexture ? (buf as THREE.DataTexture).image.data : (buf as THREE.BufferAttribute).array) as Float32Array;

/**
 * Decodes a bucket output back into its entries' world data, per palette
 * index: the triangles (position, normal per vertex) or segments its slot
 * draws, its colour and flag, within the draw range. For the oracle tests.
 */
export const decodeBucket = (
  out: BucketOut,
  read: BufferRead = cpuRead,
): { index: number; flag: number; rgb: [number, number, number]; data: number[] }[] => {
  const pal = read(out.palette);
  const res = new Map<number, { index: number; flag: number; rgb: [number, number, number]; data: number[] }>();
  const at = (i: number) => {
    let r = res.get(i);
    if (!r) {
      r = { index: i, flag: pal[i * 4 + 3], rgb: [pal[i * 4], pal[i * 4 + 1], pal[i * 4 + 2]], data: [] };
      res.set(i, r);
    }
    return r;
  };
  if (out.kind === 'inst') {
    // What three's instancing shader draws: each instance's matrix over the
    // class geometry; normals by the matrix divided by its squared column
    // lengths (defaultnormal_vertex), then normalised.
    const pos = read(out.geometry.getAttribute('position') as THREE.BufferAttribute);
    const nor = read(out.geometry.getAttribute('normal') as THREE.BufferAttribute);
    const sl = read(out.geometry.getAttribute('batchSlot') as unknown as THREE.BufferAttribute);
    const mats = read(out.instanceMatrix);
    const nv = (out.geometry.getAttribute('position') as THREE.BufferAttribute).count;
    for (let k = 0; k < out.count; k++) {
      const r = at(sl[k]);
      const m = mats.subarray(k * 16, k * 16 + 16);
      const c0 = m[0] * m[0] + m[1] * m[1] + m[2] * m[2];
      const c1 = m[4] * m[4] + m[5] * m[5] + m[6] * m[6];
      const c2 = m[8] * m[8] + m[9] * m[9] + m[10] * m[10];
      for (let v = 0; v < nv; v++) {
        const x = pos[v * 3];
        const y = pos[v * 3 + 1];
        const z = pos[v * 3 + 2];
        const a = nor[v * 3] / c0;
        const b = nor[v * 3 + 1] / c1;
        const d = nor[v * 3 + 2] / c2;
        let nx = m[0] * a + m[4] * b + m[8] * d;
        let ny = m[1] * a + m[5] * b + m[9] * d;
        let nz = m[2] * a + m[6] * b + m[10] * d;
        const len = Math.hypot(nx, ny, nz);
        if (len > 0) {
          nx /= len;
          ny /= len;
          nz /= len;
        }
        r.data.push(
          Math.fround(m[0] * x + m[4] * y + m[8] * z + m[12]),
          Math.fround(m[1] * x + m[5] * y + m[9] * z + m[13]),
          Math.fround(m[2] * x + m[6] * y + m[10] * z + m[14]),
          Math.fround(nx),
          Math.fround(ny),
          Math.fround(nz),
        );
      }
    }
  } else if (out.kind === 'face') {
    const pos = read(out.geometry.getAttribute('position') as THREE.BufferAttribute);
    const nor = read(out.geometry.getAttribute('normal') as THREE.BufferAttribute);
    const sl = read(out.geometry.getAttribute('batchSlot') as THREE.BufferAttribute);
    const n = out.geometry.drawRange.count;
    for (let v = 0; v < n; v++) {
      const r = at(sl[v]);
      r.data.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]);
    }
  } else {
    const arr = read((out.geometry.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute).data);
    const sl = read(out.geometry.getAttribute('instanceSlot') as THREE.InstancedBufferAttribute);
    const n = out.geometry.instanceCount;
    for (let s = 0; s < n; s++) {
      const r = at(sl[s]);
      for (let k = 0; k < 6; k++) r.data.push(arr[s * 6 + k]);
    }
  }
  return [...res.values()];
};
