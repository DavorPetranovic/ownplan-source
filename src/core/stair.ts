/**
 * Stairs: pure model layer (v67; builder registry since v78). A stair record
 * stores its placement plus its SEED, the builder id and that builder's
 * parameters; `createStair` writes that record. All drawn geometry is derived
 * on read by `core/stairs/resolve.ts` (`resolveStair`); the two plan helpers
 * below are thin wrappers over it, kept for tests.
 */
import { cloneData } from './cloneData';
import { makeId } from './model';
import type { Id, SceneModel, Stair, StairParams } from './types';
import type { Vec2 } from './geometry/vec2';
import { definedParams } from './stairs/edit';
import { DEFAULT_STAIR_BUILDER, stairBuilder } from './stairs/registry';
import { cleanStairMaterials } from './stairs/materials';
import { resolveStairIn, stairSite } from './stairs/resolve';
import type { StairSite } from './stairs/types';

export { BASIC_STAIR_DEFAULTS as DEFAULT_STAIR } from './stairs/basic';

export interface StairSpec {
  position: Vec2;
  rotation?: number;
  name?: string;
  levelId?: Id;
  /** Stair builder registry id; default {@link DEFAULT_STAIR_BUILDER}. An unregistered id throws. */
  builder?: string;
  /** Builder parameters, merged over the builder's `defaults()`. */
  params?: StairParams;
  /** Sugar for builder 'basic' (v67 callers): same as `params.width` / `.going` / `.risers`. */
  width?: number;
  going?: number;
  risers?: number;
  layerId?: Id;
  /** Material of each part; a link the model cannot follow is left out. */
  materials?: Stair['materials'];
  /** A StairStyle resource id; absent = the default style. Written as given: the caller checks it exists. */
  styleId?: Id;
  /** Height relations (v80), see {@link Stair}: absent = foot on the home storey, top linked to the next storey above. */
  baseOffset?: number;
  topLinked?: boolean;
  topLevelId?: Id;
  topOffset?: number;
  height?: number;
}

/** The v80 height fields of a spec, as a record stores them (a default is stored as absent). */
const heightFields = (spec: StairSpec): Partial<Stair> => {
  const out: Partial<Stair> = {};
  const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (fin(spec.baseOffset) && spec.baseOffset !== 0) out.baseOffset = spec.baseOffset;
  if (spec.topLinked === false) out.topLinked = false;
  if (spec.topLevelId) out.topLevelId = spec.topLevelId;
  if (fin(spec.topOffset) && spec.topOffset !== 0) out.topOffset = spec.topOffset;
  if (fin(spec.height) && spec.height > 0) out.height = spec.height;
  return out;
};

export const createStair = (m: SceneModel, spec: StairSpec): Id => {
  const builderId = spec.builder ?? DEFAULT_STAIR_BUILDER;
  const b = stairBuilder(builderId);
  if (!b) throw new Error(`createStair: unknown stair builder "${builderId}"`);
  const sugar: StairParams = {};
  if (b.id === 'basic') {
    for (const k of ['width', 'going', 'risers'] as const) {
      if (spec[k] != null) sugar[k] = spec[k];
    }
    // A riser count given is a count picked (v80): it stops the automatic count,
    // unless the params say otherwise.
    if (spec.risers != null || (spec.params?.risers != null && spec.params.risersAuto === undefined)) sugar.risersAuto = false;
  }
  // An `undefined` option keeps the default. Cloned, so the record owns its seed all
  // the way down: nothing nested is shared with the caller's `spec.params` (the Stair
  // tool passes its own seed) or with the builder's defaults.
  const params: StairParams = cloneData({ ...b.defaults(), ...definedParams(spec.params), ...sugar });
  const seed = b.parse(params);
  // Stored, such params would draw a placeholder; the defaults in their place would be another stair.
  if (!seed) throw new Error(`createStair: stair builder "${builderId}" cannot read these params`);
  const materials = cleanStairMaterials(spec.materials, m.materials);
  const id = makeId('stair');
  const count = Object.keys(m.stairs ?? {}).length + 1;
  if (!m.stairs) m.stairs = {};
  m.stairs[id] = {
    id,
    name: spec.name ?? `Stair ${count}`,
    position: [spec.position[0], spec.position[1]],
    rotation: spec.rotation ?? 0,
    builder: b.id,
    params,
    ...(spec.levelId ? { levelId: spec.levelId } : {}),
    ...(spec.layerId ? { layerId: spec.layerId } : {}),
    ...(spec.styleId ? { styleId: spec.styleId } : {}),
    ...(materials ? { materials } : {}),
    ...heightFields(spec),
  };
  // An automatic riser count is counted on placement (scripts never commit).
  const fit = b.fitToSite?.(seed, stairSite(m, m.stairs[id]));
  if (fit && b.valid(fit)) m.stairs[id].params = { ...m.stairs[id].params, ...fit };
  return id;
};

/** Angle lock of the stair tool (radians): within this of a quarter turn, the flight runs on the axis. */
const STAIR_AXIS_LOCK = (4 * Math.PI) / 180;

/**
 * The climb direction (radians) of a stair based at `base` for the tool's
 * second click at `point`: towards the point, to the whole degree, locked to an
 * axis when within a few degrees of it. A click on the base keeps 0 (+X).
 */
export const stairRotationAt = (base: Vec2, point: Vec2): number => {
  const dx = point[0] - base[0];
  const dy = point[1] - base[1];
  if (Math.hypot(dx, dy) < 1) return 0;
  const a = Math.atan2(dy, dx);
  const quarter = Math.round(a / (Math.PI / 2)) * (Math.PI / 2);
  if (Math.abs(a - quarter) <= STAIR_AXIS_LOCK) return quarter;
  return (Math.round((a * 180) / Math.PI) * Math.PI) / 180;
};

/** A site with no storeys: enough for the plan, which never reads the levels. */
const NEUTRAL: StairSite = { baseZ: 0, storeyRise: null };

/**
 * Plan run length (mm).
 * @deprecated Tests only; src reads `resolveStair(m, s).metrics.runLength`.
 */
export const stairRunLength = (s: Stair): number => resolveStairIn(NEUTRAL, s).metrics.runLength;

/** The stair's anchor in plan (world): the point Move holds it by and a turn pivots on. */
export const stairAnchorPoint = (s: Stair): Vec2 => {
  const [al, ac] = s.anchor ?? [0, 0];
  const c = Math.cos(s.rotation);
  const n = Math.sin(s.rotation);
  return [s.position[0] + c * al - n * ac, s.position[1] + n * al + c * ac];
};

/** World point `p` in the stair's own frame (`[along, across]`): the `anchor` value that puts the anchor at `p`. */
export const stairLocalPoint = (s: Stair, p: Vec2): Vec2 => {
  const dx = p[0] - s.position[0];
  const dy = p[1] - s.position[1];
  const c = Math.cos(s.rotation);
  const n = Math.sin(s.rotation);
  return [c * dx + n * dy, -n * dx + c * dy];
};

/** The `position` that keeps the stair's anchor where it is when the stair turns to `rotation`. */
export const stairPositionTurnedTo = (s: Stair, rotation: number): Vec2 => {
  const [al, ac] = s.anchor ?? [0, 0];
  if (al === 0 && ac === 0) return [s.position[0], s.position[1]];
  const a = stairAnchorPoint(s);
  const c = Math.cos(rotation);
  const n = Math.sin(rotation);
  return [a[0] - (c * al - n * ac), a[1] - (n * al + c * ac)];
};

export interface StairPlanGeometry {
  /** Closed outline of the stair footprint (builder 'basic': 4 corners). */
  outline: Vec2[];
  /** One line per tread nosing, across the width. */
  treads: [Vec2, Vec2][];
  /** UP arrow: shaft along the centreline + two head strokes. */
  arrow: [Vec2, Vec2][];
}

/**
 * World-space plan symbology for a stair (its first outline ring only).
 * @deprecated Tests only; src reads `resolveStair(m, s).plan`.
 */
export const stairPlanGeometry = (s: Stair): StairPlanGeometry => {
  const { plan } = resolveStairIn(NEUTRAL, s);
  return { outline: plan.outlines[0] ?? [], treads: plan.treads, arrow: plan.arrow };
};

/**
 * A stair's snap geometry: every side of its footprint (all outline rings of
 * its resolved plan, whichever builder made it) and every tread line, so each
 * tread / riser node on both strings is a point to land on.
 */
export const stairSnapSegments = (s: Stair): [Vec2, Vec2][] => {
  const { plan } = resolveStairIn(NEUTRAL, s);
  const out: [Vec2, Vec2][] = [];
  for (const ring of plan.outlines) {
    for (let i = 0; i < ring.length; i++) out.push([ring[i], ring[(i + 1) % ring.length]]);
  }
  out.push(...plan.treads);
  return out;
};

export const stairsOf = (m: SceneModel): Stair[] => Object.values(m.stairs ?? {});
