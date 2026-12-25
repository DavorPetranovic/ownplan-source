/**
 * Generate plain mesh data (positions + indices) for an extruded solid.
 *
 * Output is renderer-agnostic: the render layer turns these arrays into a
 * Three.js BufferGeometry. A closed outer profile is extruded along +Z
 * (height in model units), with any hole profiles subtracted as through-holes.
 * The result is watertight: bottom cap + top cap (triangulated with holes via
 * earcut) + outer wall + one wall per hole.
 */

import { triangulateFlat } from '../blocks/polygon-triangulation-2d';
import { type Vec2 } from '../geometry/vec2';
import { resolveHeight, resolveTiltAngle } from './height';
import {
  type SceneModel,
  type Extrusion,
  type Id,
} from '../types';
import { profileRing, baseZOfExtrusion } from '../model';
import { extrusionRegion, extrusionRegionWith, slabLayerBands, stairwellRings } from '../slabs';

export interface MeshData {
  /** Flat array of XYZ triples. */
  positions: Float32Array;
  /** Triangle indices into positions. */
  indices: Uint32Array;
}

/** Signed area of a 2D polygon (CCW positive). */
const signedArea = (pts: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

const ensureWinding = (pts: Vec2[], ccw: boolean): Vec2[] => {
  const isCcw = signedArea(pts) > 0;
  return isCcw === ccw ? pts : [...pts].reverse();
};

/**
 * Build a watertight extruded solid from a raw outer ring + hole rings (any
 * winding — normalised here) lifted from `baseZ` to `baseZ + height`. The shared
 * core of {@link buildExtrusionMesh}; walls reuse it for their derived band.
 * Returns null if the outer ring is degenerate (< 3 points).
 */
export const extrudeOutline = (
  outerRaw: Vec2[],
  holesRaw: Vec2[][],
  baseZ: number,
  height: number,
): MeshData | null => {
  if (outerRaw.length < 3) return null;

  // Outer CCW, holes CW: the standard convention for caps + outward walls.
  const outer = ensureWinding(outerRaw, true);
  const holes = holesRaw.filter((h) => h.length >= 3).map((h) => ensureWinding(h, false));

  const positions: number[] = [];
  const indices: number[] = [];

  addCaps(outer, holes, baseZ, height, positions, indices);
  addWall(outer, baseZ, height, positions, indices);
  for (const hole of holes) addWall(hole, baseZ, height, positions, indices);

  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
  };
};

/**
 * Miter-offset a closed loop by `d` toward its material side. Loops follow the
 * material-on-the-left convention (outer CCW, holes CW — see
 * {@link extrudeOutline}), so one formula serves both: a positive `d` shrinks
 * the outer ring and grows holes. Vertex count is preserved (rings stay
 * skinnable 1:1). Near-degenerate spikes fall back to a unit-bisector step so
 * the miter cannot shoot to infinity.
 */
const offsetLoop = (loop: Vec2[], d: number): Vec2[] => {
  const n = loop.length;
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const prev = loop[(i - 1 + n) % n];
    const v = loop[i];
    const next = loop[(i + 1) % n];
    const l1 = Math.hypot(v[0] - prev[0], v[1] - prev[1]) || 1;
    const l2 = Math.hypot(next[0] - v[0], next[1] - v[1]) || 1;
    // Left (material-side) unit normals of the incoming and outgoing edges.
    const n1: Vec2 = [-(v[1] - prev[1]) / l1, (v[0] - prev[0]) / l1];
    const n2: Vec2 = [-(next[1] - v[1]) / l2, (next[0] - v[0]) / l2];
    const denom = 1 + (n1[0] * n2[0] + n1[1] * n2[1]);
    let mx = n1[0] + n2[0];
    let my = n1[1] + n2[1];
    if (denom > 1e-6) {
      mx /= denom;
      my /= denom;
    } else {
      const len = Math.hypot(mx, my) || 1; // ≈180° spike: plain bisector step
      mx /= len;
      my /= len;
    }
    out.push([v[0] + mx * d, v[1] + my * d]);
  }
  return out;
};

/**
 * True if every edge of `top` still points the way its `bottom` counterpart
 * does (positive dot product). An offset ring that collapsed through its
 * centre keeps its winding but reverses (or zeroes) every edge — the skin
 * between the rings would self-intersect.
 */
const keepsEdgeDirections = (bottom: Vec2[], top: Vec2[]): boolean => {
  const n = bottom.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dot =
      (bottom[j][0] - bottom[i][0]) * (top[j][0] - top[i][0]) +
      (bottom[j][1] - bottom[i][1]) * (top[j][1] - top[i][1]);
    if (dot <= 0) return false;
  }
  return true;
};

/**
 * Build a watertight **tapered** solid: the bottom section is `outerRaw` minus
 * `holesRaw`, the top section is the same rings offset by `height·tan(taper)`
 * toward the material (draft angle — see `Extrusion.taperAngle`). Side faces
 * skin the two rings 1:1; caps are earcut per end. Returns null if the outer
 * ring is degenerate or the offset collapses/flips any ring (over-tapered —
 * v1 rejects rather than heals, per the complex-modelling plan).
 */
export const extrudeTaperedOutline = (
  outerRaw: Vec2[],
  holesRaw: Vec2[][],
  baseZ: number,
  height: number,
  taperAngle: number,
): MeshData | null => {
  if (outerRaw.length < 3) return null;

  const outer = ensureWinding(outerRaw, true);
  const holes = holesRaw.filter((h) => h.length >= 3).map((h) => ensureWinding(h, false));

  const d = height * Math.tan(taperAngle);
  const topOuter = offsetLoop(outer, d);
  const topHoles = holes.map((h) => offsetLoop(h, d));

  // Reject over-tapers. Orientation flips catch lopsided collapses; the
  // edge-direction check catches symmetric rings that collapse *through* their
  // centre (winding survives that, but every edge reverses — the skin would
  // self-intersect).
  if (signedArea(topOuter) <= 0) return null;
  if (topHoles.some((h) => signedArea(h) >= 0)) return null;
  if (!keepsEdgeDirections(outer, topOuter)) return null;
  if (holes.some((h, i) => !keepsEdgeDirections(h, topHoles[i]))) return null;

  const positions: number[] = [];
  const indices: number[] = [];

  addCap(outer, holes, baseZ, false, positions, indices);
  addCap(topOuter, topHoles, baseZ + height, true, positions, indices);
  addSkin(outer, topOuter, baseZ, baseZ + height, positions, indices);
  for (let i = 0; i < holes.length; i++) {
    addSkin(holes[i], topHoles[i], baseZ, baseZ + height, positions, indices);
  }

  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
  };
};

/**
 * Rotate one point about the horizontal hinge line described by `tilt` (v59 —
 * see {@link Extrusion.tilt}). The hinge passes through `(pivot.x, pivot.y,
 * baseZ + pivotZ)` and runs along `axisDir` (a plan direction, need not be
 * unit); the rotation is Rodrigues' formula about that axis by `angle`
 * radians. The single consumption point for the tilt transform — both
 * {@link tiltMeshInPlace} (the 3D body) and the Object Editor's elevation
 * projector (`core/view/project.ts`, for its clean-case wireframe) call this,
 * so a tilted member's 3D body and its elevation silhouette always agree.
 *
 * A degenerate `axisDir` (≈ zero length) or a zero angle is a no-op — same
 * convention as a revolve's degenerate axis being treated as "no rotation"
 * rather than throwing.
 */
export const rotateAboutHinge = (
  p: readonly [number, number, number],
  tilt: NonNullable<Extrusion['tilt']>,
  baseZ: number,
): [number, number, number] => {
  const axLen = Math.hypot(tilt.axisDir[0], tilt.axisDir[1]);
  if (axLen < 1e-9 || tilt.angle === 0) return [p[0], p[1], p[2]];
  const ux = tilt.axisDir[0] / axLen;
  const uy = tilt.axisDir[1] / axLen;
  // u.z = 0 always (the hinge is horizontal), which zeroes several Rodrigues
  // cross terms below.
  const px = tilt.pivot[0];
  const py = tilt.pivot[1];
  const pz = baseZ + tilt.pivotZ;

  const c = Math.cos(tilt.angle);
  const s = Math.sin(tilt.angle);
  const t = 1 - c;

  const vx = p[0] - px;
  const vy = p[1] - py;
  const vz = p[2] - pz;

  // Rodrigues' rotation formula, specialised for a horizontal axis (u.z = 0):
  // v' = v·cosθ + (u×v)·sinθ + u·(u·v)·(1−cosθ)
  const dot = ux * vx + uy * vy; // the u.z·vz term drops (u.z = 0)
  const crossX = uy * vz; // (u × v).x = u.y·v.z − u.z·v.y
  const crossY = -ux * vz; // (u × v).y = u.z·v.x − u.x·v.z
  const crossZ = ux * vy - uy * vx; // (u × v).z = u.x·v.y − u.y·v.x

  return [
    vx * c + crossX * s + ux * dot * t + px,
    vy * c + crossY * s + uy * dot * t + py,
    vz * c + crossZ * s + pz,
  ];
};

/**
 * Rotate every vertex of `mesh` in place about `tilt`'s hinge (see
 * {@link rotateAboutHinge}). Applied as a **final pass** over an already-built
 * canonical (plumb) mesh, so the prism/taper builders above stay pure and
 * reusable (e.g. walls reuse `extrudeOutline` and must NOT pick up tilt —
 * only `buildExtrusionMesh` calls this).
 */
export const tiltMeshInPlace = (
  mesh: MeshData,
  tilt: NonNullable<Extrusion['tilt']>,
  baseZ: number,
): void => {
  const pos = mesh.positions;
  for (let i = 0; i < pos.length; i += 3) {
    const [x, y, z] = rotateAboutHinge([pos[i], pos[i + 1], pos[i + 2]], tilt, baseZ);
    pos[i] = x;
    pos[i + 1] = y;
    pos[i + 2] = z;
  }
};

/**
 * Build a watertight extruded solid for the given extrusion definition.
 * Returns null if the outer profile is missing or degenerate.
 */
export const buildExtrusionMesh = (
  model: SceneModel,
  extrusion: Extrusion,
): MeshData | null => buildExtrusionMeshFrom(model, extrusionMeshInputs(model, extrusion));

/**
 * The resolved values an extrusion's 3D body depends on besides its record and
 * its profiles' records (incremental scale stage 7): height, base Z, tilt angle
 * and the stairwell rings cut out of it. {@link buildExtrusionMeshFrom} reads
 * these and, through the model, only the extrusion's profiles and their edges.
 */
export interface ExtrusionMeshInputs {
  ex: Extrusion;
  height: number;
  baseZ: number;
  /** The resolved lean (radians); 0 for an untilted solid. */
  tiltAngle: number;
  wells: Vec2[][];
}

export const extrusionMeshInputs = (model: SceneModel, extrusion: Extrusion): ExtrusionMeshInputs => {
  const height = resolveHeight(model, extrusion);
  return {
    ex: extrusion,
    height,
    // Base Z = the owning level's elevation (P2-T2), so solids stack per storey.
    baseZ: baseZOfExtrusion(model, extrusion.id),
    // resolveTiltAngle is the single consumption point for the angle (variable
    // > parameter > fixed) — never read extrusion.tilt.angle directly here.
    tiltAngle: resolveTiltAngle(model, extrusion),
    // A tilted or tapered solid gets none (stairwellRings answers [] for them).
    wells: stairwellRings(model, extrusion, height),
  };
};

/** The body of one extrusion from its {@link ExtrusionMeshInputs}; reads the model's profiles and edges only. */
export const buildExtrusionMeshFrom = (model: SceneModel, inputs: ExtrusionMeshInputs): MeshData | null => {
  const { ex: extrusion, height, baseZ, wells } = inputs;
  // Arc edges arrive tessellated: caps triangulate the true curved outline and
  // the per-vertex wall loop below turns each arc into a cylinder-sector strip.
  const outerRaw = profileRing(model, extrusion.outerProfileId);
  if (outerRaw.length < 3) return null;

  const holes = (extrusion.holeProfileIds ?? []).map((id) => profileRing(model, id));

  const taper = extrusion.taperAngle ?? 0;
  // Stairwells (v89): the region minus the stairs passing through, one prism per piece.
  if (taper === 0 && !extrusion.tilt && wells.length > 0) {
    return mergeMeshes(
      extrusionRegionWith(model, extrusion, wells)
        .map((p) => extrudeOutline(p.outer, p.holes, baseZ, height))
        .filter((x): x is MeshData => !!x),
    );
  }
  const mesh = taper !== 0
    ? extrudeTaperedOutline(outerRaw, holes, baseZ, height, taper)
    : extrudeOutline(outerRaw, holes, baseZ, height);

  if (mesh && extrusion.tilt) tiltMeshInPlace(mesh, { ...extrusion.tilt, angle: inputs.tiltAngle }, baseZ);
  return mesh;
};

/**
 * Triangulate the outer-minus-holes region (earcut) and emit a bottom cap
 * (facing -Z) and a top cap (facing +Z).
 */
const addCaps = (
  outer: Vec2[],
  holes: Vec2[][],
  baseZ: number,
  height: number,
  positions: number[],
  indices: number[],
): void => {
  const flat: number[] = [];
  for (const p of outer) flat.push(p[0], p[1]);

  const holeStarts: number[] = [];
  let cursor = outer.length;
  for (const hole of holes) {
    holeStarts.push(cursor);
    for (const p of hole) flat.push(p[0], p[1]);
    cursor += hole.length;
  }

  const tris = triangulateFlat(flat, holeStarts);

  const ring: Vec2[] = [outer, ...holes].flat();
  const n = ring.length;
  const base = positions.length / 3;

  for (const p of ring) positions.push(p[0], p[1], baseZ); // bottom ring
  for (const p of ring) positions.push(p[0], p[1], baseZ + height); // top ring

  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i];
    const b = tris[i + 1];
    const c = tris[i + 2];
    // Bottom cap: reversed winding so the normal points down (-Z).
    indices.push(base + a, base + c, base + b);
    // Top cap: earcut winding so the normal points up (+Z).
    indices.push(base + n + a, base + n + b, base + n + c);
  }
};

/**
 * Triangulate one outer-minus-holes section (earcut) and emit a single cap at
 * `z`, facing +Z (`facingUp`) or -Z. The tapered path uses this twice because
 * its two sections differ in plan; the prism path keeps the shared-earcut
 * {@link addCaps} fast path.
 */
const addCap = (
  outer: Vec2[],
  holes: Vec2[][],
  z: number,
  facingUp: boolean,
  positions: number[],
  indices: number[],
): void => {
  const flat: number[] = [];
  for (const p of outer) flat.push(p[0], p[1]);

  const holeStarts: number[] = [];
  let cursor = outer.length;
  for (const hole of holes) {
    holeStarts.push(cursor);
    for (const p of hole) flat.push(p[0], p[1]);
    cursor += hole.length;
  }

  const tris = triangulateFlat(flat, holeStarts);

  const ring: Vec2[] = [outer, ...holes].flat();
  const base = positions.length / 3;
  for (const p of ring) positions.push(p[0], p[1], z);

  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i];
    const b = tris[i + 1];
    const c = tris[i + 2];
    // Earcut winding faces +Z; reverse for a downward cap.
    if (facingUp) indices.push(base + a, base + b, base + c);
    else indices.push(base + a, base + c, base + b);
  }
};

/**
 * Add quad side faces (two triangles each) skinning `bottomLoop` at `z0` to
 * `topLoop` at `z1`, matched vertex-for-vertex (equal counts required — the
 * two-ring skin the loft/taper verbs share). {@link addWall} is the
 * degenerate case where both loops coincide in plan.
 */
const addSkin = (
  bottomLoop: Vec2[],
  topLoop: Vec2[],
  z0: number,
  z1: number,
  positions: number[],
  indices: number[],
): void => {
  const base = positions.length / 3;
  const n = bottomLoop.length;

  for (const p of bottomLoop) positions.push(p[0], p[1], z0);
  for (const p of topLoop) positions.push(p[0], p[1], z1);

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const b0 = base + i;
    const b1 = base + next;
    const t0 = base + n + i;
    const t1 = base + n + next;
    indices.push(b0, b1, t1);
    indices.push(b0, t1, t0);
  }
};

/** Add quad side faces (two triangles each) for a closed loop, z = baseZ..baseZ+height. */
const addWall = (
  loop: Vec2[],
  baseZ: number,
  height: number,
  positions: number[],
  indices: number[],
): void => {
  const base = positions.length / 3;
  const n = loop.length;

  // Bottom ring then top ring.
  for (const p of loop) positions.push(p[0], p[1], baseZ);
  for (const p of loop) positions.push(p[0], p[1], baseZ + height);

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const b0 = base + i;
    const b1 = base + next;
    const t0 = base + n + i;
    const t1 = base + n + next;
    indices.push(b0, b1, t1);
    indices.push(b0, t1, t0);
  }
};

/** Concatenate meshes into one (null when there are none). */
export const mergeMeshes = (meshes: MeshData[]): MeshData | null => {
  if (meshes.length === 0) return null;
  if (meshes.length === 1) return meshes[0];
  let np = 0;
  let ni = 0;
  for (const m of meshes) {
    np += m.positions.length;
    ni += m.indices.length;
  }
  const positions = new Float32Array(np);
  const indices = new Uint32Array(ni);
  let po = 0;
  let io = 0;
  for (const m of meshes) {
    positions.set(m.positions, po);
    const base = po / 3;
    for (let i = 0; i < m.indices.length; i++) indices[io + i] = m.indices[i] + base;
    po += m.positions.length;
    io += m.indices.length;
  }
  return { positions, indices };
};

/** One layer body of a typed slab (v89). */
export interface SlabLayerMesh {
  index: number;
  materialId?: Id;
  mesh: MeshData;
}

/**
 * A typed slab's body split into its layers, top to bottom, each over the
 * slab's plan region (stairwells included). Null for an untyped, tilted or
 * tapered solid: it has one body ({@link buildExtrusionMesh}).
 */
export const buildSlabLayerMeshes = (model: SceneModel, extrusion: Extrusion): SlabLayerMesh[] | null => {
  const bands = slabLayerBands(model, extrusion);
  if (!bands) return null;
  const region = extrusionRegion(model, extrusion, resolveHeight(model, extrusion));
  if (region.length === 0) return null;
  const out: SlabLayerMesh[] = [];
  for (const b of bands) {
    const mesh = mergeMeshes(
      region.map((p) => extrudeOutline(p.outer, p.holes, b.z0, b.z1 - b.z0)).filter((x): x is MeshData => !!x),
    );
    if (mesh) out.push({ index: b.index, ...(b.layer.materialId ? { materialId: b.layer.materialId } : {}), mesh });
  }
  return out;
};

export const extrusionMeshes = (model: SceneModel): Record<Id, MeshData> => {
  const out: Record<Id, MeshData> = {};
  for (const ex of Object.values(model.extrusions)) {
    const mesh = buildExtrusionMesh(model, ex);
    if (mesh) out[ex.id] = mesh;
  }
  return out;
};
