/**
 * Ground shadows (gap G21). Every solid the plan shows (walls, roofs, slabs,
 * extrusions, revolves, sweeps, lofts, stairs, structural members, typed
 * object members, imported models) casts onto the ground plane along the sun
 * ray. Each triangle of a solid projects to a ground triangle; the shadow is
 * the union of those triangles through the `polygon-boolean-2d` slot, so an
 * L-shaped building casts an L-shaped (non-convex) shadow with any courtyard
 * left as a hole. The part of a solid at or below the ground casts nothing.
 *
 * The sun comes from `solar/position.ts` for the project's site (`site.ts`),
 * and its plan direction turns with the project's true north. The shadow of
 * the elements the view shows splits by renovation status: `base` is what
 * existing work (and work to be demolished) casts today, `added` is the extra
 * shadow proposed work casts beyond it.
 *
 * Pure module: no three.js, no React. Results are cached per model object.
 */
import type { Id, Level, SceneModel, RenovationStatus, ShadowStudyTime } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { Vec3 } from '../geometry/vec3';
import type { MultiPoly, PolyWithHoles } from '../geometry/polyTypes';
import type { MeshData } from '../mesh/extrude';
import { polyBool, polygonBoolean2D } from '../blocks/polygon-boolean-2d';
import { gatherSectionJobs } from '../view/sectionScene';
import { clipMeshToSlab, meshZRange } from '../view/planCut';
import { importedOrientedMesh } from '../mesh/imported';
import { isLayerHidden } from '../model';
import { isRenoHidden, statusOf, type RenoContext } from '../renovation';
import { projectTrueNorth } from '../doc/trueNorth';
import { solarPosition } from './position';
import { projectSite } from './site';

const rad = (d: number) => (d * Math.PI) / 180;

export interface SunDir {
  altitude: number; // degrees above horizon
  azimuth: number; // degrees clockwise from true north
}

/** Below this altitude (degrees) the sun casts no usable shadow. */
export const MIN_SHADOW_ALTITUDE = 0.5;

/**
 * The plan unit vector pointing toward the sun. The azimuth is measured from
 * true north, which lies `trueNorthDeg` clockwise from plan up (+Y).
 */
export const sunPlanDirection = (sun: SunDir, trueNorthDeg = 0): Vec2 => {
  const b = rad(sun.azimuth + trueNorthDeg);
  return [Math.sin(b), Math.cos(b)];
};

/** One solid that casts: its world-frame meshes and its renovation status. */
export interface ShadowCaster {
  id: Id;
  status: RenovationStatus;
  meshes: MeshData[];
}

/** Everything a shadow pass reads besides the model and the sun. */
export interface ShadowOptions {
  hiddenLayerIds?: Record<Id, boolean>;
  /** The view's renovation filter: hidden statuses cast nothing. */
  reno?: RenoContext | null;
  /** True north override in degrees; absent = the project's. */
  trueNorth?: number;
  /** Ground height override (mm); absent = {@link shadowGroundZ}. */
  groundZ?: number;
}

/** A filter that shows every status, so the gather tags each job with its status. */
const showAll = (m: SceneModel, hiddenIds?: ReadonlySet<Id>): RenoContext => ({
  filter: { id: 'show-all', name: 'Show all', perStatus: { existing: 'show', demolition: 'show', proposed: 'show' } },
  styles: m.renovationStyles,
  ...(hiddenIds ? { hiddenIds } : {}),
});

/** Copy of `mesh` turned by `rotation` about Z, moved by `position` and lifted by `dz`. */
const placeMesh = (mesh: MeshData, position: Vec2, rotation: number, dz: number): MeshData => {
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  const out = new Float32Array(mesh.positions.length);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i];
    const y = mesh.positions[i + 1];
    out[i] = position[0] + x * c - y * s;
    out[i + 1] = position[1] + x * s + y * c;
    out[i + 2] = mesh.positions[i + 2] + dz;
  }
  return { positions: out, indices: mesh.indices };
};

/**
 * Every solid that casts a shadow, in world frame. Terrain is the receiver
 * and casts nothing here. Layer visibility and the renovation filter apply.
 */
export const shadowCasters = (m: SceneModel, opts: ShadowOptions = {}): ShadowCaster[] => {
  const hidden = opts.hiddenLayerIds ?? {};
  const reno = opts.reno ?? showAll(m);
  const out: ShadowCaster[] = [];
  for (const j of gatherSectionJobs(m, hidden, { terrains: false, stairParts: false, openingBodies: false, slabLayers: false, imported: false, reno })) {
    if (m.terrains[j.solidId]) continue;
    out.push({ id: j.solidId, status: j.status ?? 'existing', meshes: j.meshes });
  }
  for (const im of Object.values(m.importedModels ?? {})) {
    if (isLayerHidden(im.layerId, hidden) || isRenoHidden(im, reno)) continue;
    const level = m.levels[im.levelId ?? ''] ?? Object.values(m.levels)[0];
    const baseZ = (level?.elevation ?? 0) + (im.baseOffset ?? 0);
    out.push({ id: im.id, status: statusOf(im), meshes: [placeMesh(importedOrientedMesh(m, im), im.position, im.rotation, baseZ)] });
  }
  return out;
};

/**
 * The ground storey: the level at elevation 0, else the one nearest to it
 * (the higher one on a tie). A basement sits below it and never becomes the ground.
 */
export const shadowGroundLevel = (m: Pick<SceneModel, 'levels'>): Level | null => {
  let best: Level | null = null;
  for (const l of Object.values(m.levels ?? {})) {
    if (!l || !Number.isFinite(l.elevation)) continue;
    const d = Math.abs(l.elevation);
    const bd = best ? Math.abs(best.elevation) : Infinity;
    if (d < bd || (best && d === bd && l.elevation > best.elevation)) best = l;
  }
  return best;
};

/** The ground plane the shadows fall on: the ground storey's elevation (0 with none). */
export const shadowGroundZ = (m: Pick<SceneModel, 'levels'>): number => shadowGroundLevel(m)?.elevation ?? 0;

/**
 * True when every edge of the mesh is shared by exactly two triangles (a
 * closed body). Corners at the same position count as one, so a body built
 * with split vertices (a wall's sides) is closed too.
 */
const isClosed = (mesh: MeshData): boolean => {
  const p = mesh.positions;
  const ids = new Map<string, number>();
  const weld = new Uint32Array(p.length / 3);
  for (let i = 0; i < weld.length; i++) {
    const key = `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    weld[i] = id;
  }
  const count = new Map<string, number>();
  const ix = mesh.indices;
  for (let t = 0; t < ix.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = weld[ix[t + k]];
      const b = weld[ix[t + ((k + 1) % 3)]];
      if (a === b) return false; // a collapsed triangle: not a clean body
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  for (const n of count.values()) if (n !== 2) return false;
  return count.size > 0;
};

/** Six times the signed volume of a mesh: positive when it is wound outward. */
const signedVolume6 = (mesh: MeshData): number => {
  const p = mesh.positions;
  const ix = mesh.indices;
  // Relative to the first corner, for precision far from the origin.
  const ox = p[0];
  const oy = p[1];
  const oz = p[2];
  let v = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3;
    const b = ix[t + 1] * 3;
    const c = ix[t + 2] * 3;
    const ax = p[a] - ox, ay = p[a + 1] - oy, az = p[a + 2] - oz;
    const bx = p[b] - ox, by = p[b + 1] - oy, bz = p[b + 2] - oz;
    const cx = p[c] - ox, cy = p[c + 1] - oy, cz = p[c + 2] - oz;
    v += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return v;
};

const Q = 1000; // quantise projected points to 1 µm: steadier booleans
const q = (x: number) => Math.round(x * Q) / Q;
/** Projected triangles thinner than this (mm²) are dropped: faces edge-on to the sun. */
const MIN_TRI_AREA = 1;

/** A body no higher than this above the ground (mm) is flush with it and casts nothing. */
const GROUND_TOL = 1;

/**
 * Project one mesh's triangles onto the ground plane `groundZ` along the sun
 * ray (`toSun` plan direction, `run` = horizontal run per unit height, which
 * is 1 / tan(altitude)). Only what stands above the ground casts: the mesh is
 * clipped at the ground, and one no higher than {@link GROUND_TOL} above it
 * casts nothing. Of a closed body only the faces turned to the sun project: every
 * sun ray through the body enters through one of them, and the cut at the
 * ground faces down, so a ray can only leave through it. Which way is out
 * comes from the body's signed volume, so an inside-out mesh works too.
 */
export const projectMeshShadow = (mesh: MeshData, toSun: Vec2, run: number, groundZ: number, out: PolyWithHoles[]): void => {
  const zr = meshZRange(mesh);
  if (!zr || zr.max - groundZ <= GROUND_TOL) return;
  const part = clipMeshToSlab(mesh, groundZ, Infinity);
  if (!part) return;
  // 1 = wound outward, -1 = inside out, 0 = not a closed body: every face projects.
  const vol = isClosed(mesh) ? signedVolume6(mesh) : 0;
  const facing = vol > 0 ? 1 : vol < 0 ? -1 : 0;
  // The 3D vector toward the sun, for the facing test of closed bodies.
  const alt = Math.atan2(1, run);
  const sun3: Vec3 = [toSun[0] * Math.cos(alt), toSun[1] * Math.cos(alt), Math.sin(alt)];
  const p = part.positions;
  const ix = part.indices;
  const at = (i: number): Vec3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2] - groundZ];
  const proj = (v: Vec3): Vec2 => {
    const h = Math.max(0, v[2]);
    return [q(v[0] - toSun[0] * h * run), q(v[1] - toSun[1] * h * run)];
  };
  for (let t = 0; t < ix.length; t += 3) {
    const a = at(ix[t]);
    const b = at(ix[t + 1]);
    const c = at(ix[t + 2]);
    if (Math.max(a[2], b[2], c[2]) <= GROUND_TOL) continue;
    if (facing !== 0) {
      const ux = b[0] - a[0];
      const uy = b[1] - a[1];
      const uz = b[2] - a[2];
      const vx = c[0] - a[0];
      const vy = c[1] - a[1];
      const vz = c[2] - a[2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      if (facing * (nx * sun3[0] + ny * sun3[1] + nz * sun3[2]) < 0) continue;
    }
    const [A, B, C] = [proj(a), proj(b), proj(c)];
    const area2 = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
    if (Math.abs(area2) < 2 * MIN_TRI_AREA) continue;
    out.push({ outer: area2 > 0 ? [A, B, C] : [A, C, B], holes: [] });
  }
};

/** Union pieces pairwise, halving the list each round; a failed pair keeps its larger operand. */
const pairwiseUnion = (parts: MultiPoly[]): MultiPoly => {
  let list = parts.filter((x) => x.length > 0);
  if (list.length === 0) return [];
  while (list.length > 1) {
    const next: MultiPoly[] = [];
    for (let i = 0; i < list.length; i += 2) {
      if (i + 1 >= list.length) {
        next.push(list[i]);
        continue;
      }
      const r = polyBool('union', list[i], list[i + 1]);
      next.push(r.ok ? r.value : list[i].length >= list[i + 1].length ? list[i] : list[i + 1]);
    }
    list = next;
  }
  return list[0];
};

/**
 * The union of overlapping triangle pieces as disjoint regions with holes.
 * One sweep when the slot accepts overlapping pieces; otherwise (or when that
 * fails) a pairwise reduction.
 */
export const unionShadowPieces = (pieces: PolyWithHoles[]): MultiPoly => {
  if (pieces.length === 0) return [];
  if (polygonBoolean2D.get().caps.acceptsOverlappingPieces) {
    const r = polyBool('union', pieces, []);
    if (r.ok) return r.value;
  }
  return pairwiseUnion(pieces.map((p) => [p]));
};

/** The ground shadow of a set of casters as one region set. */
export const castShadow = (casters: ShadowCaster[], sun: SunDir, trueNorthDeg: number, groundZ: number): MultiPoly => {
  if (sun.altitude <= MIN_SHADOW_ALTITUDE || casters.length === 0) return [];
  const toSun = sunPlanDirection(sun, trueNorthDeg);
  const run = 1 / Math.tan(rad(sun.altitude));
  const pieces: PolyWithHoles[] = [];
  for (const c of casters) for (const mesh of c.meshes) projectMeshShadow(mesh, toSun, run, groundZ, pieces);
  return unionShadowPieces(pieces);
};

/** Shadows at one sun position, split into today's and the extra the proposal adds. */
export interface GroundShadows {
  sun: SunDir;
  /** What existing work (and work to be demolished) casts. */
  base: MultiPoly;
  /** The extra shadow proposed work casts beyond `base`. */
  added: MultiPoly;
}

/** The ground shadows of the model's solids for a sun position. */
export const groundShadows = (m: SceneModel, sun: SunDir, opts: ShadowOptions = {}): GroundShadows => {
  const empty = { sun, base: [], added: [] };
  if (sun.altitude <= MIN_SHADOW_ALTITUDE) return empty;
  const tn = opts.trueNorth ?? projectTrueNorth(m);
  const gz = opts.groundZ ?? shadowGroundZ(m);
  const casters = shadowCasters(m, opts);
  const today = casters.filter((c) => c.status !== 'proposed');
  const proposed = casters.filter((c) => c.status === 'proposed');
  const base = castShadow(today, sun, tn, gz);
  const all = castShadow(proposed, sun, tn, gz);
  if (all.length === 0) return { sun, base, added: [] };
  if (base.length === 0) return { sun, base, added: all };
  const r = polyBool('difference', all, base);
  return { sun, base, added: r.ok ? r.value : all };
};

/** The sun at a shadow study moment for the project's site. */
export const sunAt = (m: Pick<SceneModel, 'docSettings'>, t: ShadowStudyTime): SunDir => {
  const site = projectSite(m);
  const p = solarPosition({ lat: site.lat, lon: site.lon, tzOffset: site.tzOffset, date: t.date, hour: t.hour });
  return { altitude: p.altitude, azimuth: p.azimuth };
};

/**
 * Cache per model object. An entry also holds the model's top-level field
 * references and is dropped when any of them changed, so a setter that
 * replaces `docSettings` or a collection on the same object recomputes. The
 * site, true north and ground height are part of the key. A caller that edits
 * nested data in place calls {@link clearShadowCache}.
 */
interface ShadowCacheEntry {
  fields: [string, unknown][];
  per: Map<string, GroundShadows>;
}
const cache = new WeakMap<SceneModel, ShadowCacheEntry>();

const sameFields = (a: [string, unknown][], b: [string, unknown][]): boolean =>
  a.length === b.length && a.every(([k, v], i) => b[i][0] === k && b[i][1] === v);

/** Forget the cached shadows of a model. */
export const clearShadowCache = (m: SceneModel): void => {
  cache.delete(m);
};

const optsKey = (m: SceneModel, t: ShadowStudyTime, o: ShadowOptions): string => {
  const site = projectSite(m);
  return JSON.stringify([
    t.date.year,
    t.date.month,
    t.date.day,
    t.hour,
    Object.keys(o.hiddenLayerIds ?? {})
      .filter((k) => o.hiddenLayerIds?.[k])
      .sort(),
    o.reno?.filter.id ?? null,
    o.reno?.filter.perStatus ?? null,
    o.reno?.hiddenIds ? [...o.reno.hiddenIds].sort() : null,
    o.trueNorth ?? projectTrueNorth(m),
    o.groundZ ?? shadowGroundZ(m),
    [site.lat, site.lon, site.tzOffset],
  ]);
};

/** The ground shadows at a shadow study moment (site and true north from the project), cached per model. */
export const shadowsAt = (m: SceneModel, t: ShadowStudyTime, opts: ShadowOptions = {}): GroundShadows => {
  const fields = Object.entries(m);
  let entry = cache.get(m);
  if (!entry || !sameFields(entry.fields, fields)) {
    entry = { fields, per: new Map() };
    cache.set(m, entry);
  }
  const key = optsKey(m, t, opts);
  const hit = entry.per.get(key);
  if (hit) return hit;
  const r = groundShadows(m, sunAt(m, t), opts);
  entry.per.set(key, r);
  return r;
};
