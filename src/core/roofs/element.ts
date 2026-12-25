/**
 * Roof records (v83): create and patch. Both mutate the model in place (the
 * store's `commit` hands them a clone); derived geometry is never written.
 */
import type { Id, Roof, RoofEdge, RoofFascia, RoofGutter, RoofOpening, RoofSoffit, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { makeId } from '../model';
import { cleanDownpipe } from './parts';

export const DEFAULT_ROOF_PITCH = (22.5 * Math.PI) / 180;
export const DEFAULT_ROOF_OVERHANG = 450;
export const DEFAULT_ROOF_THICKNESS = 250;
/** The solver's pitch range (solve.ts): above 0 and below 80 degrees. */
export const MAX_ROOF_PITCH = (80 * Math.PI) / 180;
/** A pitch the solver accepts; create and patch refuse any other. */
export const isRoofPitch = (v: unknown): v is number => typeof v === 'number' && v > 0 && v < MAX_ROOF_PITCH;

export interface RoofSpec {
  footprint: Vec2[];
  name?: string;
  levelId?: Id;
  baseOffset?: number;
  edges?: RoofEdge[];
  pitch?: number;
  pitchParameterId?: Id;
  overhang?: number;
  vergeOverhang?: number;
  thickness?: number;
  materialId?: Id;
  layerId?: Id;
}

/** The fields a patch may change (id and solver stay). */
export type RoofPatch = Partial<Omit<Roof, 'id' | 'solver'>>;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ring = (pts: Vec2[]): Vec2[] => pts.map((p) => [p[0], p[1]] as Vec2);
/**
 * Edge records as stored: a gable flag, a valid own pitch (v98), else {};
 * trailing empty records dropped.
 */
const edgesOf = (edges: RoofEdge[]): RoofEdge[] | undefined => {
  const out: RoofEdge[] = edges.map((e) => ({
    ...(e?.gable ? { gable: true } : {}),
    ...(isRoofPitch(e?.pitch) ? { pitch: e.pitch } : {}),
  }));
  while (out.length && !out[out.length - 1].gable && out[out.length - 1].pitch === undefined) out.pop();
  return out.length ? out : undefined;
};

const positive = (v: unknown): v is number => finite(v) && v > 0;

/** A fascia as stored, or undefined (v101). */
export const cleanFascia = (v: unknown): RoofFascia | undefined => {
  const x = v as Partial<RoofFascia> | null;
  return x && positive(x.depth) && positive(x.thickness) ? { depth: x.depth, thickness: x.thickness } : undefined;
};
/** A gutter as stored, or undefined (v101). */
export const cleanGutter = (v: unknown): RoofGutter | undefined => {
  const x = v as Partial<RoofGutter> | null;
  if (!x || (x.profile !== 'quad' && x.profile !== 'half-round') || !positive(x.size)) return undefined;
  return { profile: x.profile, size: x.size, ...(positive(x.fall) ? { fall: x.fall } : {}) };
};
/** A lining as stored, or undefined (v101). */
export const cleanSoffit = (v: unknown): RoofSoffit | undefined => {
  const x = v as Partial<RoofSoffit> | null;
  return x && positive(x.thickness) ? { thickness: x.thickness } : undefined;
};
/** A roof opening as stored, or null (v101). */
export const cleanRoofOpening = (v: unknown): RoofOpening | null => {
  const x = v as Partial<RoofOpening> | null;
  if (!x || typeof x.id !== 'string' || !x.id || !Array.isArray(x.at) || !finite(x.at[0]) || !finite(x.at[1])) return null;
  if (!positive(x.width) || !positive(x.length)) return null;
  const values =
    x.values && typeof x.values === 'object'
      ? Object.fromEntries(Object.entries(x.values).filter(([, n]) => finite(n)))
      : undefined;
  return {
    id: x.id,
    at: [x.at[0], x.at[1]],
    width: x.width,
    length: x.length,
    ...(typeof x.typeId === 'string' && x.typeId ? { typeId: x.typeId } : {}),
    ...(values && Object.keys(values).length ? { values } : {}),
  };
};

/**
 * The v101 part fields of a roof record cleaned: a malformed fascia, gutter,
 * lining, downpipe or opening is dropped (the load and every patch run this).
 */
export const cleanRoofParts = (r: Roof): Roof => {
  const next: Roof = { ...r };
  const fascia = cleanFascia(r.fascia);
  const gutter = cleanGutter(r.gutter);
  const soffit = cleanSoffit(r.soffit);
  if (fascia) next.fascia = fascia;
  else delete next.fascia;
  if (gutter) next.gutter = gutter;
  else delete next.gutter;
  if (soffit) next.soffit = soffit;
  else delete next.soffit;
  const pipes = Array.isArray(r.downpipes) ? r.downpipes.map(cleanDownpipe).filter((d): d is NonNullable<typeof d> => !!d) : [];
  if (pipes.length) next.downpipes = pipes;
  else delete next.downpipes;
  const openings = Array.isArray(r.openings) ? r.openings.map(cleanRoofOpening).filter((o): o is RoofOpening => !!o) : [];
  if (openings.length) next.openings = openings;
  else delete next.openings;
  return next;
};

/**
 * The roof's edges with edge `index`'s own pitch set (radians) or cleared
 * (undefined); null = no such edge, or a pitch out of range (only undefined clears).
 */
export const roofEdgesWithPitch = (r: Pick<Roof, 'footprint' | 'edges'>, index: number, pitch: number | undefined): RoofEdge[] | null => {
  if (!Number.isInteger(index) || index < 0 || index >= r.footprint.length) return null;
  if (pitch !== undefined && !isRoofPitch(pitch)) return null;
  const out: RoofEdge[] = r.footprint.map((_, i) => ({ ...(r.edges?.[i] ?? {}) }));
  if (isRoofPitch(pitch)) out[index].pitch = pitch;
  else delete out[index].pitch;
  return out;
};

/** Add a roof; returns its id. */
export const createRoof = (m: SceneModel, spec: RoofSpec): Id => {
  const id = makeId('roof');
  if (!m.roofs) m.roofs = {};
  const count = Object.keys(m.roofs).length + 1;
  const edges = spec.edges ? edgesOf(spec.edges) : undefined;
  m.roofs[id] = {
    id,
    name: spec.name ?? `Roof ${count}`,
    ...(spec.levelId && m.levels[spec.levelId] ? { levelId: spec.levelId } : {}),
    baseOffset: finite(spec.baseOffset) ? spec.baseOffset : 0,
    footprint: ring(spec.footprint),
    ...(edges ? { edges } : {}),
    pitch: isRoofPitch(spec.pitch) ? spec.pitch : DEFAULT_ROOF_PITCH,
    ...(spec.pitchParameterId ? { pitchParameterId: spec.pitchParameterId } : {}),
    overhang: finite(spec.overhang) ? Math.max(0, spec.overhang) : DEFAULT_ROOF_OVERHANG,
    ...(finite(spec.vergeOverhang) && spec.vergeOverhang > 0 ? { vergeOverhang: spec.vergeOverhang } : {}),
    thickness: finite(spec.thickness) && spec.thickness > 0 ? spec.thickness : DEFAULT_ROOF_THICKNESS,
    ...(spec.materialId ? { materialId: spec.materialId } : {}),
    ...(spec.layerId ? { layerId: spec.layerId } : {}),
  };
  return id;
};

/**
 * Apply a patch to a stored roof. A value of the wrong type leaves its field
 * as it was; optional fields set to undefined (or an empty id) are removed.
 */
export const patchRoof = (m: SceneModel, id: Id, patch: RoofPatch): boolean => {
  const r = m.roofs?.[id];
  if (!r || !patch) return false;
  const next: Roof = { ...r };
  if (typeof patch.name === 'string') next.name = patch.name;
  if (finite(patch.baseOffset)) next.baseOffset = patch.baseOffset;
  if (isRoofPitch(patch.pitch)) next.pitch = patch.pitch;
  if (finite(patch.overhang)) next.overhang = Math.max(0, patch.overhang);
  if (finite(patch.thickness) && patch.thickness > 0) next.thickness = patch.thickness;
  if (Array.isArray(patch.footprint) && patch.footprint.length >= 3) next.footprint = ring(patch.footprint);
  if ('edges' in patch) {
    const e = Array.isArray(patch.edges) ? edgesOf(patch.edges) : undefined;
    if (e) next.edges = e;
    else delete next.edges;
  }
  if ('vergeOverhang' in patch) {
    if (finite(patch.vergeOverhang) && patch.vergeOverhang > 0) next.vergeOverhang = patch.vergeOverhang;
    else delete next.vergeOverhang;
  }
  for (const k of ['levelId', 'pitchParameterId', 'materialId', 'layerId'] as const) {
    if (!(k in patch)) continue;
    const v = patch[k];
    if (k === 'levelId' && typeof v === 'string' && v && !m.levels[v]) continue; // no such storey: keep the current one
    if (typeof v === 'string' && v) next[k] = v;
    else delete next[k];
  }
  for (const k of ['fascia', 'gutter', 'soffit', 'downpipes', 'openings'] as const) {
    if (!(k in patch)) continue;
    (next as unknown as Record<string, unknown>)[k] = patch[k];
  }
  if ('renovation' in patch) {
    if (patch.renovation === 'demolition' || patch.renovation === 'proposed') next.renovation = patch.renovation;
    else delete next.renovation;
  }
  m.roofs![id] = cleanRoofParts(next);
  return true;
};
