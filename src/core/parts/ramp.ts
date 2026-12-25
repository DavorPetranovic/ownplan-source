/**
 * Ramps (v99, gap G11): a sloped slab between two heights. The record
 * (`Extrusion.ramp`) holds the run direction in plan and the walking surface
 * heights at the start (`from`) and the end (`to`) of the run, above the
 * storey. {@link applyRampGeometry} derives the tilt: the hinge runs square to
 * the direction through the outline's start edge, at the top surface, so the
 * top meets `from` there and `to` at the far end. Every consumer of a tilted
 * extrusion (3D, sections, plan projection) then draws the slope unchanged.
 *
 * Gradient checks follow the NCC references to AS 1428.1: steeper than 1:14
 * is over the ramp limit, between 1:14 and 1:20 is a ramp (landings and
 * handrails), 1:20 or flatter is a walkway.
 */
import type { Extrusion, Id, SceneModel } from '../types';
import { LEVEL_0_ID } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { profileRing } from '../model';
import { createPartExtrusion } from './common';

/** Thickness of a new ramp slab (mm). */
export const DEFAULT_RAMP_THICKNESS = 150;
/** The steepest accessible ramp, 1:N. */
export const RAMP_LIMIT = 14;
/** Flatter than 1:N is a walkway. */
export const WALKWAY_LIMIT = 20;

export type RampStatus = 'level' | 'walkway' | 'ramp' | 'steep';

export interface RampGrade {
  /** Horizontal run (mm). */
  run: number;
  /** Signed rise (mm), `to - from`. */
  rise: number;
  /** The gradient as 1:n (n = run / |rise|); Infinity when level. */
  n: number;
  status: RampStatus;
  /** "1:14", "1:12.5"; "Level" when there is no rise. */
  label: string;
  /** The compliance note for the panel; null when there is nothing to say. */
  warning: string | null;
}

const unit = (v: Vec2): Vec2 | null => {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-9 ? [v[0] / l, v[1] / l] : null;
};

/** The outline's extent along `dir`: the lowest and highest projections and the vertex at the lowest. */
export const runExtent = (ring: Vec2[], dir: Vec2): { min: number; max: number; start: Vec2 } | null => {
  const d = unit(dir);
  if (!d || ring.length < 3) return null;
  let min = Infinity;
  let max = -Infinity;
  let start: Vec2 = ring[0];
  for (const p of ring) {
    const t = p[0] * d[0] + p[1] * d[1];
    if (t < min) {
      min = t;
      start = p;
    }
    if (t > max) max = t;
  }
  return { min, max, start };
};

/** A gradient 1:n as text (one decimal when it is not whole). */
export const gradientLabel = (n: number): string => {
  if (!Number.isFinite(n)) return 'Level';
  const r = Math.round(n * 10) / 10;
  return `1:${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}`;
};

/** Classify a run and rise against the 1:14 and 1:20 limits. */
export const rampGrade = (run: number, rise: number): RampGrade => {
  const n = Math.abs(rise) < 1e-6 ? Infinity : Math.max(0, run) / Math.abs(rise);
  const status: RampStatus = !Number.isFinite(n) ? 'level' : n >= WALKWAY_LIMIT - 1e-9 ? 'walkway' : n >= RAMP_LIMIT - 1e-9 ? 'ramp' : 'steep';
  const warning =
    status === 'steep'
      ? `Steeper than 1:${RAMP_LIMIT}, the NCC accessible ramp limit.`
      : status === 'ramp'
        ? `Between 1:${RAMP_LIMIT} and 1:${WALKWAY_LIMIT}: an accessible ramp needs landings and handrails.`
        : null;
  return { run, rise, n, status, label: gradientLabel(n), warning };
};

/** The tilt angle that lifts a run of plan length `length` by `rise`. */
const rampAngle = (length: number, rise: number): number => Math.asin(Math.max(-0.99, Math.min(0.99, rise / Math.max(length, 1e-6))));

/**
 * The whole-mm rise a sloped length `length` takes at 1:14 or flatter: the
 * tilt shortens the plan run to sqrt(length² - rise²), which must stay at
 * least 14 times the rise.
 */
export const limitRise = (length: number): number => Math.floor(length / Math.hypot(1, RAMP_LIMIT));

/** A ramp's gradient as built: the tilted run and the rise. Null for a solid that is not a ramp. */
export const rampGradeOf = (m: SceneModel, ex: Extrusion): RampGrade | null => {
  if (ex.part !== 'ramp' || !ex.ramp) return null;
  const ext = runExtent(profileRing(m, ex.outerProfileId), ex.ramp.dir);
  if (!ext) return null;
  const rise = ex.ramp.to - ex.ramp.from;
  const run = (ext.max - ext.min) * Math.cos(rampAngle(ext.max - ext.min, rise));
  return rampGrade(run, rise);
};

/**
 * Write the tilt and base offset a ramp's record asks for (idempotent). The
 * hinge sits at the top surface over the start edge: `baseOffset` puts the top
 * at `from` there and the lean lifts the far end by `to - from`.
 */
export const applyRampGeometry = (m: SceneModel, exId: Id): boolean => {
  const ex = m.extrusions[exId];
  if (!ex || ex.part !== 'ramp' || !ex.ramp) return false;
  const d = unit(ex.ramp.dir);
  const ext = d ? runExtent(profileRing(m, ex.outerProfileId), d) : null;
  if (!d || !ext) return false;
  const t = ex.height;
  ex.baseOffset = ex.ramp.from - t;
  const angle = rampAngle(ext.max - ext.min, ex.ramp.to - ex.ramp.from);
  // Right-hand rule about (d.y, -d.x): a positive angle lifts the +d side.
  ex.tilt = { pivot: [ext.start[0], ext.start[1]], pivotZ: t, axisDir: [d[1], -d[0]], angle };
  return true;
};

/** The longest edge's direction of a ring: the default run of a drawn outline. */
export const longestEdgeDir = (ring: Vec2[]): Vec2 => {
  let best: Vec2 = [1, 0];
  let len = -1;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > len + 1e-6) {
      len = l;
      best = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    }
  }
  // Prefer the +X / +Y half so a rectangle runs left to right or bottom to top.
  return best[0] < -1e-9 || (Math.abs(best[0]) <= 1e-9 && best[1] < 0) ? [-best[0], -best[1]] : best;
};

export interface RampSpec {
  outline: Vec2[];
  levelId?: Id;
  /** Run direction; absent = along the outline's longest edge. */
  dir?: Vec2;
  from?: number;
  /** Absent = a 1:14 rise over the run. */
  to?: number;
  thickness?: number;
  name?: string;
}

/** Create a ramp; returns its id, or null for an outline with fewer than 3 points. */
export const createRamp = (m: SceneModel, spec: RampSpec): Id | null => {
  if (spec.outline.length < 3) return null;
  const levelId = spec.levelId && m.levels[spec.levelId] ? spec.levelId : LEVEL_0_ID;
  const dir = unit(spec.dir ?? longestEdgeDir(spec.outline)) ?? [1, 0];
  const ext = runExtent(spec.outline, dir)!;
  const from = spec.from ?? 0;
  const to = spec.to ?? from + limitRise(ext.max - ext.min);
  const id = createPartExtrusion(m, {
    name: spec.name ?? 'Ramp',
    outline: spec.outline,
    levelId,
    height: Math.max(1, spec.thickness ?? DEFAULT_RAMP_THICKNESS),
    baseOffset: 0,
    part: 'ramp',
    ramp: { dir, from, to },
  });
  applyRampGeometry(m, id);
  return id;
};

/** Turn a plain solid into a ramp along its longest edge, rising at 1:14 (its thickness kept when sensible). */
export const makeRamp = (m: SceneModel, exId: Id): boolean => {
  const ex = m.extrusions[exId];
  if (!ex) return false;
  const ring = profileRing(m, ex.outerProfileId);
  if (ring.length < 3) return false;
  const dir = longestEdgeDir(ring);
  const ext = runExtent(ring, dir)!;
  ex.part = 'ramp';
  delete ex.footing;
  delete ex.slabTypeId;
  if (!(ex.height > 0) || ex.height > 1000) ex.height = DEFAULT_RAMP_THICKNESS;
  ex.ramp = { dir, from: 0, to: limitRise(ext.max - ext.min) };
  return applyRampGeometry(m, exId);
};

/** Patch a ramp's heights or turn its run around; re-derives the tilt. */
export const patchRamp = (m: SceneModel, exId: Id, patch: { from?: number; to?: number; reverse?: boolean; thickness?: number }): boolean => {
  const ex = m.extrusions[exId];
  if (!ex?.ramp) return false;
  const r = { ...ex.ramp };
  if (patch.from !== undefined && Number.isFinite(patch.from)) r.from = patch.from;
  if (patch.to !== undefined && Number.isFinite(patch.to)) r.to = patch.to;
  // Reversed: the run starts from the other end, so the high end changes sides.
  if (patch.reverse) r.dir = [-r.dir[0], -r.dir[1]];
  if (patch.thickness !== undefined && patch.thickness > 0) ex.height = patch.thickness;
  ex.ramp = r;
  return applyRampGeometry(m, exId);
};
