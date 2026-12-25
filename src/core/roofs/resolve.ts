/**
 * Roof resolution (v83): record in, solved roof out. `resolveRoof` is the one
 * read path for the 3D parts, the section jobs, the plan cut, the plan outline
 * and the building height. It places the plate at the home storey elevation +
 * `baseOffset` and runs the record's solver on every call; nothing is stored
 * back, and there is no cache across calls (the store clones the model on
 * every commit and tests mutate records in place), like core/stairs/resolve.ts.
 */
import { LEVEL_0_ID, type Level, type Roof, type SceneModel } from '../types';
import type { MeshData } from '../mesh/extrude';
import { ROOF_SOLVER_ID, ROOF_SOLVER_IDS, solveRoof, type RoofReason, type SolvedRoof } from './solve';
import { isRoofPitch } from './element';
import { cutRoofOpenings, type PlacedRoofOpening } from './openings';

/**
 * A roof the solver accepted. Its faces and parts carry the holes of the
 * roof's openings (v101); `openings` lists those that fit, `misfitOpenings`
 * the ids of those that did not (outside every face, or across a hip).
 */
export type SolvedRoofElement = SolvedRoof & { status: 'solved'; openings: PlacedRoofOpening[]; misfitOpenings: string[] };

/** A roof the solver refused, with its reason and a readable detail. */
export interface UnsolvedRoof {
  status: 'unsolved';
  reason: RoofReason | 'unknown-solver';
  detail?: string;
}

export type ResolvedRoof = SolvedRoofElement | UnsolvedRoof;

const finiteOr = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** The storey a roof stands on: its own, else the ground level. Null = neither exists. */
export const roofHomeLevel = (m: Pick<SceneModel, 'levels'>, r: Pick<Roof, 'levelId'>): Level | null =>
  m.levels[r.levelId ?? LEVEL_0_ID] ?? m.levels[LEVEL_0_ID] ?? null;

/** Z of the plate line: home storey elevation + base offset (mm). */
export const roofPlateZ = (m: Pick<SceneModel, 'levels'>, r: Pick<Roof, 'levelId' | 'baseOffset'>): number =>
  (roofHomeLevel(m, r)?.elevation ?? 0) + finiteOr(r.baseOffset, 0);

/** The pitch in radians: the linked parameter (degrees) while it exists, else `pitch`. */
export const roofPitch = (m: Pick<SceneModel, 'parameters'>, r: Pick<Roof, 'pitch' | 'pitchParameterId'>): number => {
  const p = r.pitchParameterId ? m.parameters?.[r.pitchParameterId] : undefined;
  if (p && Number.isFinite(p.value)) return (p.value * Math.PI) / 180;
  return r.pitch;
};

/**
 * Solve a roof in its model. Never throws. `openings: false` skips the
 * opening cut, for consumers that need the whole roof plane (a wall trimmed
 * to the roof keeps its body under a skylight).
 */
export const resolveRoof = (
  m: Pick<SceneModel, 'levels' | 'parameters'>,
  r: Roof,
  opts: { openings?: boolean } = {},
): ResolvedRoof => {
  const solver = r.solver ?? ROOF_SOLVER_ID;
  if (!ROOF_SOLVER_IDS.includes(solver))
    return { status: 'unsolved', reason: 'unknown-solver', detail: `this version does not have the roof solver "${solver}"` };
  if (!Array.isArray(r.footprint)) return { status: 'unsolved', reason: 'invalid-input', detail: 'no footprint' };
  const res = solveRoof({
    footprint: r.footprint,
    ...(r.solver ? { solver: r.solver } : {}),
    gable: Array.isArray(r.edges) ? r.edges.map((e) => !!e?.gable) : undefined,
    pitches: Array.isArray(r.edges) && r.edges.some((e) => isRoofPitch(e?.pitch))
      ? r.edges.map((e) => (isRoofPitch(e?.pitch) ? e.pitch : undefined))
      : undefined,
    pitch: roofPitch(m, r),
    plateZ: roofPlateZ(m, r),
    overhang: finiteOr(r.overhang, 0),
    vergeOverhang: r.vergeOverhang === undefined ? undefined : finiteOr(r.vergeOverhang, 0),
    thickness: finiteOr(r.thickness, NaN),
  });
  if (!res.ok) return { status: 'unsolved', reason: res.reason, detail: res.detail };
  const wanted = opts.openings !== false && Array.isArray(r.openings) ? r.openings : undefined;
  const cut = cutRoofOpenings(res.value, wanted, roofPitch(m, r), finiteOr(r.thickness, 0));
  return Object.assign(res.value, { status: 'solved' as const, openings: cut.placed, misfitOpenings: cut.misfit });
};

/** World part meshes of a resolved roof, one per plane piece; [] when unsolved. */
export const roofPartMeshes = (resolved: ResolvedRoof): MeshData[] =>
  resolved.status === 'solved'
    ? resolved.parts.map((p) => ({ positions: Float32Array.from(p.positions), indices: Uint32Array.from(p.indices) }))
    : [];
