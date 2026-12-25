/**
 * Roof-hosted openings (v101, gap G04): skylights and roof windows.
 *
 * A `RoofOpening` sits on the face under its plan point `at`. Its size is
 * `width` along the eave and `length` up the slope (on the slope). The face
 * part gets a plumb hole of the opening's plan rectangle, so the 3D view, the
 * sections, the elevations and the roof plan all show the cut with no 3D
 * boolean. A typed opening also draws the object type's parts
 * (`OpeningObjectType` of kind 'skylight'), evaluated like a window: Width =
 * width, Height = length, WallThickness = the roof thickness, placed by the
 * opening's frame (X along the eave, Z up the slope, +Y out of the roof, origin
 * at the low left corner on the roof's mid plane).
 *
 * Pure core. Openings that do not fit inside one face are skipped (reported as
 * `misfit`), never drawn wrong.
 */
import type { Id, Parameter, Roof, RoofOpening, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { Vec3 } from '../geometry/vec3';
import type { MeshData } from '../mesh/extrude';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { polygonTriangulation2D } from '../blocks/polygon-triangulation-2d';
import { evaluateOpeningType, type OpeningPart } from '../openingObjects/resolve';
import { paintOpeningParts, type TypeMaterialModel } from '../openingObjects/typeMaterials';
import type { RoofFace, RoofPart, SolvedRoof } from './solve';

/** Frame of a placed roof opening: world = origin + x * u + y * n + z * s. Right-handed (u = n x s). */
export interface RoofOpeningFrame {
  origin: Vec3;
  /** Along the eave (horizontal). */
  u: Vec3;
  /** Out of the roof, square to the slope. */
  n: Vec3;
  /** Up the slope. */
  s: Vec3;
}

/** A roof opening placed on its face. */
export interface PlacedRoofOpening {
  id: Id;
  /** Index into the solved roof's faces (and parts). */
  face: number;
  /** Plan rectangle of the hole (world mm), counter-clockwise. */
  ring: Vec2[];
  width: number;
  length: number;
  frame: RoofOpeningFrame;
}

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const signedArea = (r: readonly Vec2[]): number => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return s / 2;
};

/** The plane z = ax x + ay y + b through a face's lifted outer ring. */
export const facePlane = (f: Pick<RoofFace, 'outer3'>): { ax: number; ay: number; b: number } | null => {
  const p = f.outer3;
  for (let i = 0; i < p.length; i++)
    for (let j = i + 1; j < p.length; j++)
      for (let k = j + 1; k < p.length; k++) {
        const nrm = cross3(sub3(p[j], p[i]), sub3(p[k], p[i]));
        if (Math.abs(nrm[2]) < 1e-6 * Math.hypot(nrm[0], nrm[1], nrm[2]) || Math.abs(nrm[2]) < 1e-9) continue;
        const ax = -nrm[0] / nrm[2];
        const ay = -nrm[1] / nrm[2];
        return { ax, ay, b: p[i][2] - ax * p[i][0] - ay * p[i][1] };
      }
  return null;
};

/** The face whose outline holds a plan point (holes ignored), or -1. */
export const faceAtPoint = (faces: readonly Pick<RoofFace, 'outer'>[], q: Vec2): number => faces.findIndex((f) => pointInPolygon(q, f.outer));

/**
 * A closed prism under plan rings (outer counter-clockwise, holes clockwise):
 * top on z(p), bottom `vertical` lower, plumb sides. Null when the rings do
 * not triangulate. The same construction as the solver's parts.
 */
export const planPrism = (rings: Vec2[][], z: (p: Vec2) => number, vertical: number): { positions: number[]; indices: number[] } | null => {
  const flat: number[] = [];
  const holeStarts: number[] = [];
  rings.forEach((r, k) => {
    if (k > 0) holeStarts.push(flat.length / 2);
    for (const p of r) flat.push(p[0], p[1]);
  });
  const tri = polygonTriangulation2D.get().triangulate(flat, holeStarts);
  if (!tri.ok) return null;
  const nv = flat.length / 2;
  const positions: number[] = [];
  for (let k = 0; k < nv; k++) positions.push(flat[2 * k], flat[2 * k + 1], z([flat[2 * k], flat[2 * k + 1]]));
  for (let k = 0; k < nv; k++) positions.push(positions[3 * k], positions[3 * k + 1], positions[3 * k + 2] - vertical);
  const indices: number[] = [];
  const ids = tri.value;
  for (let k = 0; k + 2 < ids.length; k += 3) {
    let [i0, i1, i2] = [ids[k], ids[k + 1], ids[k + 2]];
    const c =
      (flat[2 * i1] - flat[2 * i0]) * (flat[2 * i2 + 1] - flat[2 * i0 + 1]) -
      (flat[2 * i1 + 1] - flat[2 * i0 + 1]) * (flat[2 * i2] - flat[2 * i0]);
    if (c < 0) [i1, i2] = [i2, i1];
    indices.push(i0, i1, i2, i0 + nv, i2 + nv, i1 + nv);
  }
  let base = 0;
  for (const r of rings) {
    for (let k = 0; k < r.length; k++) {
      const a = base + k;
      const b = base + ((k + 1) % r.length);
      indices.push(a, a + nv, b + nv, a, b + nv, b);
    }
    base += r.length;
  }
  return { positions, indices };
};

/** Plan rectangle and frame of one opening on face `f` at `pitch`; null when the face is flat or has no plane. */
const placeOn = (o: RoofOpening, f: RoofFace, pitch: number, thickness: number): Omit<PlacedRoofOpening, 'id' | 'face'> | null => {
  const pl = facePlane(f);
  const fl = Math.hypot(f.fall[0], f.fall[1]);
  if (!pl || !(fl > 0)) return null;
  const fall: Vec2 = [f.fall[0] / fl, f.fall[1] / fl];
  const along: Vec2 = [-fall[1], fall[0]];
  const c = Math.cos(pitch);
  const sn = Math.sin(pitch);
  const hw = o.width / 2;
  const hl = (o.length * c) / 2;
  const at = o.at;
  const corner = (a: number, b: number): Vec2 => [at[0] + along[0] * a + fall[0] * b, at[1] + along[1] * a + fall[1] * b];
  let ring = [corner(-hw, hl), corner(hw, hl), corner(hw, -hl), corner(-hw, -hl)];
  if (signedArea(ring) < 0) ring = ring.reverse();
  // Up the slope (against the fall) and out of the roof.
  const s: Vec3 = [-fall[0] * c, -fall[1] * c, sn];
  const n: Vec3 = [fall[0] * sn, fall[1] * sn, c];
  const u = cross3(n, s);
  const zTop = pl.ax * at[0] + pl.ay * at[1] + pl.b;
  const mid: Vec3 = [at[0], at[1], zTop - thickness / (2 * c)];
  const origin: Vec3 = [
    mid[0] - (u[0] * o.width) / 2 - (s[0] * o.length) / 2,
    mid[1] - (u[1] * o.width) / 2 - (s[1] * o.length) / 2,
    mid[2] - (u[2] * o.width) / 2 - (s[2] * o.length) / 2,
  ];
  return { ring, width: o.width, length: o.length, frame: { origin, u, n, s } };
};

const ringArea = (r: readonly Vec2[]): number => Math.abs(signedArea(r));

/**
 * Cut the roof's openings into its faces and parts, in place on a fresh
 * solve. Returns the openings that fit (their face, hole and frame) and the
 * ids of those that did not (outside every face, across a hip or valley, or
 * overlapping another opening).
 */
export const cutRoofOpenings = (
  solved: Pick<SolvedRoof, 'faces' | 'parts'>,
  openings: readonly RoofOpening[] | undefined,
  pitch: number,
  thickness: number,
): { placed: PlacedRoofOpening[]; misfit: Id[] } => {
  const placed: PlacedRoofOpening[] = [];
  const misfit: Id[] = [];
  if (!openings?.length) return { placed, misfit };
  const vertical = thickness / Math.cos(pitch);
  for (const o of openings) {
    const fi = faceAtPoint(solved.faces, o.at);
    const f = fi >= 0 ? solved.faces[fi] : undefined;
    const p = f ? placeOn(o, f, pitch, thickness) : null;
    if (!f || !p) {
      misfit.push(o.id);
      continue;
    }
    // The hole must lie inside the face, clear of its other holes.
    const r = polyBool('difference', [{ outer: f.outer, holes: f.holes }], [{ outer: p.ring, holes: [] }]);
    const before = ringArea(f.outer) - f.holes.reduce((a, h) => a + ringArea(h), 0);
    const cut = r.ok && r.value.length === 1 ? r.value[0] : null;
    const after = cut ? ringArea(cut.outer) - cut.holes.reduce((a, h) => a + ringArea(h), 0) : NaN;
    if (!cut || Math.abs(before - after - ringArea(p.ring)) > 1 || Math.abs(ringArea(cut.outer) - ringArea(f.outer)) > 1) {
      misfit.push(o.id);
      continue;
    }
    const pl = facePlane(f)!;
    const zAt = (q: Vec2): number => pl.ax * q[0] + pl.ay * q[1] + pl.b;
    const outer = signedArea(cut.outer) < 0 ? [...cut.outer].reverse() : cut.outer;
    const holes = cut.holes.map((h) => (signedArea(h) > 0 ? [...h].reverse() : h));
    const prism = planPrism([outer, ...holes], zAt, vertical);
    if (!prism) {
      misfit.push(o.id);
      continue;
    }
    f.outer = outer;
    f.holes = holes;
    f.outer3 = outer.map((q) => [q[0], q[1], zAt(q)] as Vec3);
    f.holes3 = holes.map((h) => h.map((q) => [q[0], q[1], zAt(q)] as Vec3));
    f.area = after;
    const part: RoofPart = { edge: solved.parts[fi].edge, positions: prism.positions, indices: prism.indices };
    solved.parts[fi] = part;
    placed.push({ id: o.id, face: fi, ...p });
  }
  return { placed, misfit };
};

/** Place a local (object-frame) mesh by a roof opening's frame. */
export const placeRoofOpeningMesh = (mesh: MeshData, f: RoofOpeningFrame): MeshData => {
  const src = mesh.positions;
  const positions = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i];
    const y = src[i + 1];
    const z = src[i + 2];
    positions[i] = f.origin[0] + x * f.u[0] + y * f.n[0] + z * f.s[0];
    positions[i + 1] = f.origin[1] + x * f.u[1] + y * f.n[1] + z * f.s[1];
    positions[i + 2] = f.origin[2] + x * f.u[2] + y * f.n[2] + z * f.s[2];
  }
  return { positions, indices: new Uint32Array(mesh.indices) };
};

type RoofOpeningModel = Pick<SceneModel, 'openingTypes'> & TypeMaterialModel & { parameters: Record<Id, Parameter> };

/** The parts of a roof opening's type in the object frame (cached, never mutate); [] when untyped or the type is not a skylight. */
export const roofOpeningLocalParts = (m: RoofOpeningModel, roof: Pick<Roof, 'thickness'>, o: RoofOpening): OpeningPart[] => {
  const type = o.typeId ? m.openingTypes?.[o.typeId] : undefined;
  if (!type || type.kind !== 'skylight') return [];
  const local = evaluateOpeningType(type, { width: o.width, height: o.length, thickness: roof.thickness }, o.values, m.parameters ?? {}, {
    closed: true,
  });
  return paintOpeningParts(m, type, local);
};

/** The same parts in world space, for one placed roof opening. */
export const roofOpeningTypeParts = (m: RoofOpeningModel, roof: Pick<Roof, 'thickness'>, o: RoofOpening, placed: PlacedRoofOpening): OpeningPart[] =>
  roofOpeningLocalParts(m, roof, o).map((p) => ({ ...p, mesh: placeRoofOpeningMesh(p.mesh, placed.frame) }));

/** Every opening type id the model's roofs reference. */
export const roofOpeningTypeIds = (m: Pick<SceneModel, 'roofs'>): Set<Id> => {
  const out = new Set<Id>();
  for (const r of Object.values(m.roofs ?? {})) for (const o of r.openings ?? []) if (o.typeId) out.add(o.typeId);
  return out;
};
