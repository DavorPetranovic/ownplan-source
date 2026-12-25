/**
 * Opening object resolver (v81, doors and windows as object types). Pure.
 *
 * An opening type is a snapshot model holding one placed object (see
 * {@link OpeningObjectType}). Evaluating it for an opening clones the snapshot,
 * writes the reserved host variables (Width, Height, WallThickness from the
 * opening, OpenAngle in degrees and OpenSlide in mm per instance) and the
 * opening's own overrides into the group's variable table, and runs the member
 * pipeline in the order the store's commit runs it (propagate, solve, reposition; glue skipped). Each member then
 * yields LOCAL parts (the object frame: origin at the hinge jamb, mid wall,
 * sill level) from the ordinary extrusion and revolve mesh builders. Local
 * parts are cached per type revision, size, overrides and the values of the
 * parameters the evaluation read (recorded, paramReads.ts; incremental scale
 * stage 6), so a parameter edit re-evaluates only the types that read it;
 * world parts are those placed by the opening's host frame.
 */
import { cloneData } from '../cloneData';
import type { Id, OpeningObjectType, Parameter, SceneModel, Variable, WallOpening } from '../types';
import { LEVEL_0_ID } from '../types';
import { LOOK_BASE, resolveLook, type ResolvedTexture } from '../appearance/look';
import type { SurfaceExtras } from '../appearance/surface';
import type { MeshData } from '../mesh/extrude';
import { buildExtrusionMesh } from '../mesh/extrude';
import { revolveSectionMeshes } from '../mesh/revolve';
import { baseZOfExtrusion } from '../model';
import { memberArrayOffsets, propagateMemberVariables, repositionMembers } from '../objectMembers';
import { resolveModel } from '../solver/resolve';
import { hostFramePoint, openingHostFrame, type OpeningHostFrame } from './hostFrame';
import { recordingParameters, traceParameterReads, TracedCache, type ParamReads } from './paramReads';
import { paintOpeningParts } from './typeMaterials';

/** What a part draws when the type's snapshot has neither its material nor a default one. */
const OPENING_LOOK = { ...LOOK_BASE, color: '#cccccc' };

/** The reserved object-variable names, normalised (lowercase, no spaces). */
export const OPENING_RESERVED = {
  width: 'width',
  height: 'height',
  thickness: 'wallthickness',
  openAngle: 'openangle',
  openSlide: 'openslide',
} as const;

/** A variable name normalised for the reserved-name match. */
export const reservedKey = (name: string): string => name.toLowerCase().replace(/\s+/g, '');

/** The size an opening hands its type. */
export interface OpeningHostSize {
  width: number;
  height: number;
  thickness: number;
}

/** One body of an evaluated opening type. */
export interface OpeningPart {
  /** Stable within a type revision: `<member id>` or `<member id>:<section>`,
   *  plus `#<copy>` for a member array copy after the first. */
  key: string;
  mesh: MeshData;
  materialId?: Id;
  color: string;
  metalness: number;
  roughness: number;
  /** 0..1; 1 = opaque. */
  opacity: number;
  /** The project material's image (v120, {@link paintOpeningParts}); the evaluation itself sets none. */
  texture?: ResolvedTexture;
  /** The project material's clear coat, glow, reflection and tint (v122), set like the image. */
  surface?: SurfaceExtras;
}

export interface OpeningResolveOptions {
  /** Draw closed (OpenAngle and OpenSlide forced to 0): sections and elevations. */
  closed?: boolean;
  /**
   * Draw at this OpenAngle (degrees) whatever the opening says: the motion
   * analysis evaluates every type at 90 to find its moving panels (motion.ts).
   * Ignored when `closed` is set. The variable's own limits still apply.
   */
  openAngle?: number;
  /**
   * Draw at this OpenSlide (mm) whatever the opening says: the motion analysis
   * slides every sliding panel by a probe. Ignored when `closed` is set. The
   * variable's own limits still apply.
   */
  openSlide?: number;
}

/** The single placed object of a type snapshot, if any. */
const typeGroup = (def: SceneModel) => Object.values(def.groups)[0];

/** Write a value into a plain (non-calculated) variable. */
const writeValue = (v: Variable | undefined, value: number | undefined): void => {
  if (!v || v.expr || value === undefined || !Number.isFinite(value)) return;
  v.value = value;
};

/** Evaluate the type snapshot into local parts (uncached). */
const evaluate = (
  type: OpeningObjectType,
  host: OpeningHostSize,
  values: Record<Id, number> | undefined,
  parameters: Record<Id, Parameter>,
  closed: boolean,
  openAngle?: number,
  openSlide?: number,
): OpeningPart[] => {
  let m = cloneData(type.def);
  // Every parameter read below is recorded: the cache keys on those values only.
  m.parameters = recordingParameters(cloneData(parameters));
  const g = typeGroup(m);
  if (!g) return [];
  const table = g.variables ?? {};
  for (const [id, val] of Object.entries(values ?? {})) writeValue(table[id], val);
  for (const v of Object.values(table)) {
    const k = reservedKey(v.name);
    if (k === OPENING_RESERVED.width) writeValue(v, host.width);
    else if (k === OPENING_RESERVED.height) writeValue(v, host.height);
    else if (k === OPENING_RESERVED.thickness) writeValue(v, host.thickness);
    else if (k === OPENING_RESERVED.openAngle && closed) writeValue(v, 0);
    else if (k === OPENING_RESERVED.openAngle && openAngle !== undefined) writeValue(v, openAngle);
    else if (k === OPENING_RESERVED.openSlide && closed) writeValue(v, 0);
    else if (k === OPENING_RESERVED.openSlide && openSlide !== undefined) writeValue(v, openSlide);
  }
  m = repositionMembers(resolveModel(propagateMemberVariables(m)));

  const parts: OpeningPart[] = [];
  const look = (materialId: Id | undefined): Pick<OpeningPart, 'color' | 'metalness' | 'roughness' | 'opacity'> => {
    const { color, metalness, roughness, opacity } = resolveLook(m, materialId, OPENING_LOOK);
    return { color, metalness, roughness, opacity };
  };
  /** Drop the scratch model's level elevation so Z = 0 is the sill. */
  const lower = (mesh: MeshData, dz: number): MeshData => {
    if (dz !== 0) for (let i = 2; i < mesh.positions.length; i += 3) mesh.positions[i] -= dz;
    return mesh;
  };
  /** A copy of `mesh` shifted by a member array offset (copy 0 is the mesh itself). */
  const shifted = (mesh: MeshData, [dx, dy, dz]: [number, number, number]): MeshData => {
    if (dx === 0 && dy === 0 && dz === 0) return mesh;
    const positions = new Float32Array(mesh.positions);
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] += dx;
      positions[i + 1] += dy;
      positions[i + 2] += dz;
    }
    return { positions, indices: mesh.indices };
  };
  /** Part key of array copy `c`: copy 0 keeps the plain key. */
  const copyKey = (key: string, c: number): string => (c === 0 ? key : `${key}#${c}`);
  for (const id of m.componentDefs[g.defId]?.memberIds ?? []) {
    // A member array (v81): one part per copy; a count of 0 drops the member.
    const offsets = memberArrayOffsets(m, id, g.variables);
    // Nothing drawn: build nothing, so the member's own parameters are not read (stage 6 review).
    if (offsets.length === 0) continue;
    const ex = m.extrusions[id];
    if (ex) {
      const mesh = buildExtrusionMesh(m, ex);
      if (!mesh) continue;
      const elevation = baseZOfExtrusion(m, id) - (ex.baseOffset ?? 0);
      const local = lower(mesh, elevation);
      offsets.forEach((d, c) =>
        parts.push({ key: copyKey(id, c), mesh: shifted(local, d), materialId: ex.materialId, ...look(ex.materialId) }),
      );
      continue;
    }
    const rev = m.revolves[id];
    if (rev) {
      const elevation = m.levels[rev.levelId ?? LEVEL_0_ID]?.elevation ?? 0;
      const sections = revolveSectionMeshes(m, rev).map((s) => ({ ...s, mesh: lower(s.mesh, elevation) }));
      offsets.forEach((d, c) =>
        sections.forEach((s, i) => {
          parts.push({ key: copyKey(`${id}:${i}`, c), mesh: shifted(s.mesh, d), materialId: s.materialId, ...look(s.materialId) });
        }),
      );
    }
    // Filled regions and open paths are 2D: no body.
  }
  return parts;
};

// --- Local-part cache (LRU) ------------------------------------------------

/**
 * The cache holds every opening of a large model, open and closed (sections
 * and elevations draw closed), so a commit re-evaluates only the openings it
 * changed: up to {@link CACHE_MAX} evaluations, evicted oldest first once
 * their vertices pass {@link CACHE_VERTEX_BUDGET}. An entry keys on the
 * parameters its evaluation read (paramReads.ts), so an edit of a parameter
 * no type reads keeps every entry.
 */
export const CACHE_MAX = 4096;
/** Vertices (all parts of all entries) the cache keeps before it evicts: about 50 MB of positions and indices. */
export const CACHE_VERTEX_BUDGET = 2_000_000;
const cache = new TracedCache<OpeningPart[]>(
  CACHE_MAX,
  (parts) => parts.reduce((n, p) => n + p.mesh.positions.length / 3, 0),
  CACHE_VERTEX_BUDGET,
);
let evaluations = 0;

/** Drop every cached evaluation (tests). */
export const clearOpeningTypeCache = (): void => cache.clear();

/** How many uncached evaluations have run since load (tests: a warm pass adds none). */
export const openingTypeEvaluationCount = (): number => evaluations;

const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** An opening's own values as a key part, sorted by variable id. */
export const openingValuesKey = (values: Record<Id, number> | undefined): string =>
  Object.entries(values ?? {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${r6(v)}`)
    .join(',');

/** An evaluation's key without the parameters: type, revision, size, mode and the opening's own values. */
const baseKey = (
  type: OpeningObjectType,
  host: OpeningHostSize,
  values: Record<Id, number> | undefined,
  closed: boolean,
  openAngle: number | undefined,
  openSlide: number | undefined,
): string => {
  const forced = `${openAngle !== undefined ? `a${r6(openAngle)}` : ''}${openSlide !== undefined ? `s${r6(openSlide)}` : ''}`;
  const mode = closed ? 1 : forced || 0;
  return [type.id, type.rev, r6(host.width), r6(host.height), r6(host.thickness), mode, openingValuesKey(values)].join('|');
};

/**
 * Evaluate an opening type at a host size: LOCAL parts in the object frame
 * (X along the opening from the hinge jamb, Y toward the swing side, Z up from
 * the sill). Cached; the returned parts are shared, so callers must not mutate
 * their meshes.
 */
export const evaluateOpeningType = (
  type: OpeningObjectType,
  host: OpeningHostSize,
  values: Record<Id, number> | undefined,
  parameters: Record<Id, Parameter>,
  opts: OpeningResolveOptions = {},
): OpeningPart[] => {
  const closed = opts.closed ?? false;
  const openAngle = closed ? undefined : opts.openAngle;
  const openSlide = closed ? undefined : opts.openSlide;
  return cache.getOrCompute(baseKey(type, host, values, closed, openAngle, openSlide), parameters, () => {
    evaluations++;
    return evaluate(type, host, values, parameters, closed, openAngle, openSlide);
  });
};

/**
 * {@link evaluateOpeningType} plus the parameter ids its result depends on
 * (the cache entry's, or the ones the run recorded): the 3D body key hashes
 * only those parameters' values.
 */
export const evaluateOpeningTypeTraced = (
  type: OpeningObjectType,
  host: OpeningHostSize,
  values: Record<Id, number> | undefined,
  parameters: Record<Id, Parameter>,
  opts: OpeningResolveOptions = {},
): { parts: OpeningPart[]; reads: ParamReads } => {
  const { result, reads } = traceParameterReads(() => evaluateOpeningType(type, host, values, parameters, opts));
  return { parts: result, reads };
};

/** Place a local mesh by the host frame; a single mirror reverses the winding
 *  so faces still point outward. */
export const placeOpeningMesh = (mesh: MeshData, f: OpeningHostFrame): MeshData => {
  const src = mesh.positions;
  const positions = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const [x, y, z] = hostFramePoint(f, src[i], src[i + 1], src[i + 2]);
    positions[i] = x;
    positions[i + 1] = y;
    positions[i + 2] = z;
  }
  const indices = new Uint32Array(mesh.indices);
  if (f.scale[0] * f.scale[1] < 0) {
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const t = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = t;
    }
  }
  return { positions, indices };
};

/**
 * The world parts of a typed opening, or null when the opening is untyped, its
 * type is missing, or its wall span is invalid.
 */
export const resolveOpeningObject = (
  m: SceneModel,
  o: WallOpening,
  opts: OpeningResolveOptions = {},
  place: (mesh: MeshData, f: OpeningHostFrame) => MeshData = placeOpeningMesh,
): OpeningPart[] | null => {
  if (!o.typeId) return null;
  const type = m.openingTypes?.[o.typeId];
  if (!type) return null;
  const f = openingHostFrame(m, o);
  if (!f) return null;
  const local = evaluateOpeningType(type, { width: f.width, height: f.height, thickness: f.thickness }, o.values, m.parameters, opts);
  return paintOpeningParts(m, type, local).map((p) => ({ ...p, mesh: place(p.mesh, f) }));
};

/**
 * {@link placeOpeningMesh} kept per local mesh and host frame (incremental
 * scale stage 15): the evaluator's cache hands back the same local part
 * meshes for the same inputs, so an opening whose type, size, values and
 * frame are unchanged gets the same placed meshes (a section re-slices
 * nothing for it). Equal in value to a fresh placement.
 */
const placedOpeningMeshes = new WeakMap<MeshData, Map<string, MeshData>>();
export const placeOpeningMeshCached = (mesh: MeshData, f: OpeningHostFrame): MeshData => {
  let byFrame = placedOpeningMeshes.get(mesh);
  if (!byFrame) placedOpeningMeshes.set(mesh, (byFrame = new Map()));
  const key = JSON.stringify(f);
  let out = byFrame.get(key);
  if (!out) {
    out = placeOpeningMesh(mesh, f);
    byFrame.set(key, out);
    // One local part mesh serves every opening of the same type and size (one frame each).
    if (byFrame.size > 1024) byFrame.delete(byFrame.keys().next().value as string);
  }
  return out;
};
