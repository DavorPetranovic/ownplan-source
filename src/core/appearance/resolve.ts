/**
 * Appearance resolution (P3-T3) — the **single source** every renderer + the
 * vector emitter reads, so screen and print stay in lockstep (X-T3).
 *
 * Effective appearance resolves through four tiers, highest first:
 *   1. **view override** — a per-view `AttrDelta` (pen/weight/colour/lineType/
 *      hidden) keyed by entity id (appearance tier 3 / P4a);
 *   2. **entity assignment** — the edge's `penId`, else its profile's, else its
 *      owning extrusion's;
 *   3. **layer default** — the entity's layer's default pen (layers carry none
 *      yet, so this tier is currently a pass-through hook);
 *   4. **pen-table default** — a fixed default pen (medium), else any pen, else a
 *      hard-coded fallback so resolution never returns null.
 *
 * The `view` argument is optional (`null` = model defaults), so this is usable
 * before the paper-space `View` exists (Phase 4).
 */
import {
  type SceneModel,
  type Id,
  type DashSegment,
  type LineScale,
  type Pen,
  type Wall,
  type Terrain,
  type AttrDelta,
  type ViewOverrides,
  type RenovationStatus,
  type StairLine,
  SOLID_LINE_ID,
} from '../types';
import { type RenoContext, edgeRenoStatus, renoAction, renoStyle, statusOf } from '../renovation';
import { extrusionOwningProfile } from '../deps/lookups';

export type { AttrDelta };

/** A line type resolved for drawing: its id (for bucketing) + dash geometry. */
export interface ResolvedLine {
  id: Id;
  segments: DashSegment[];
  scale: LineScale;
  round: number;
}

/**
 * The override surface appearance resolution reads (P4a). A `View` satisfies it
 * structurally (its `overrides` is a {@link ViewOverrides}), so a view can be
 * passed straight in.
 */
export interface AppearanceView {
  overrides?: ViewOverrides;
}

/** Fully resolved edge appearance — what the renderer / emitter draws. */
export interface ResolvedAppearance {
  color: string;
  weight: number; // plotted weight in mm
  lineType: ResolvedLine;
  hidden: boolean;
}

/** The pen used when nothing else resolves (model has pens but no default). */
const DEFAULT_PEN_ID = 'pen-medium';
const SOLID_LINE: ResolvedLine = { id: SOLID_LINE_ID, segments: [], scale: 'paper', round: 0 };
const FALLBACK: ResolvedAppearance = { color: '#1e293b', weight: 0.25, lineType: SOLID_LINE, hidden: false };

const penTableDefault = (m: SceneModel): Pen | undefined =>
  m.pens[DEFAULT_PEN_ID] ?? Object.values(m.pens)[0];

/** The extrusion owning a profile (outer or hole), or undefined (through the deps index, stage 5). */
const extrusionForProfile = extrusionOwningProfile;

/**
 * The pen id an edge inherits by **entity assignment** (tier 2): its own, else
 * its profile's, else its owning extrusion's. Undefined = inherit further down.
 */
export const entityPenId = (m: SceneModel, edgeId: Id): Id | undefined => {
  const edge = m.edges[edgeId];
  if (!edge) return undefined;
  if (edge.penId) return edge.penId;
  if (edge.profileId) {
    const profile = m.profiles[edge.profileId];
    if (profile?.penId) return profile.penId;
    const ex = extrusionForProfile(m, edge.profileId);
    if (ex?.penId) return ex.penId;
  }
  return undefined;
};

/**
 * The line type id an edge inherits by **entity assignment** (its own, else its
 * profile's, else its owning extrusion's). Line type is a standalone element
 * attribute (independent of the pen) referencing `model.lineTypes`. Undefined =
 * none assigned → resolves to the solid default.
 */
export const entityLineTypeId = (m: SceneModel, edgeId: Id): Id | undefined => {
  const edge = m.edges[edgeId];
  if (!edge) return undefined;
  if (edge.lineTypeId) return edge.lineTypeId;
  if (edge.profileId) {
    const profile = m.profiles[edge.profileId];
    if (profile?.lineTypeId) return profile.lineTypeId;
    const ex = extrusionForProfile(m, edge.profileId);
    if (ex?.lineTypeId) return ex.lineTypeId;
  }
  return undefined;
};

/**
 * Resolve an edge's effective appearance through the four tiers. `view` (P4a)
 * may carry a per-entity delta (pen swap + attribute overrides + hidden); when
 * absent, resolution uses entity assignment → pen-table default.
 *
 * `reno` (the active renovation filter's context) slots between the view delta
 * and the entity assignment: an explicit per-entity override (the most specific
 * user intent) beats the category-wide renovation recolour, while a renovation
 * `'hide'` OR's with the delta's `hidden` (either reason not to draw wins).
 */
export const resolveAppearance = (
  m: SceneModel,
  edgeId: Id,
  view: AppearanceView | null = null,
  reno: RenoContext | null = null,
): ResolvedAppearance => {
  const delta = view?.overrides?.byEntity?.[edgeId];
  const status = reno ? edgeRenoStatus(m, edgeId) : 'existing';
  const rs = renoStyle(status, reno);

  // Tier 1 view override pen, else tier 2 entity assignment, else (tier 3 layer —
  // none yet), else tier 4 pen-table default.
  const penId = delta?.penId ?? entityPenId(m, edgeId);
  const pen = (penId && m.pens[penId]) || penTableDefault(m);

  // Pen drives colour + weight; line type is a separate element attribute that
  // resolves through its own entity chain (edge → profile → extrusion → solid).
  const lineTypeId = delta?.lineTypeId ?? rs?.lineTypeId ?? entityLineTypeId(m, edgeId);
  const style = (lineTypeId && m.lineTypes[lineTypeId]) || m.lineTypes[SOLID_LINE_ID];
  const lineType: ResolvedLine = style
    ? { id: style.id, segments: style.segments, scale: style.scale, round: style.round }
    : SOLID_LINE;

  return {
    color: delta?.color ?? rs?.color ?? pen?.color ?? FALLBACK.color,
    weight: delta?.weight ?? pen?.weight ?? FALLBACK.weight,
    lineType,
    hidden: (delta?.hidden ?? false) || renoAction(status, reno) === 'hide',
  };
};

/**
 * Resolve a **derived** pen-driven element (wall or terrain) whose body lives
 * outside the edge collection. It still resolves like an edge — its own pen, else
 * the pen-table default — so it always draws on screen and prints; line type
 * follows its own assignment, else solid. Screen and the SVG/PDF emitters read
 * the same helper, keeping plotted weight + colour in lockstep across surfaces
 * (X-T3).
 */
const resolvePennedElement = (
  m: SceneModel,
  penId: Id | undefined,
  lineTypeId: Id | undefined,
  status: RenovationStatus = 'existing',
  reno: RenoContext | null = null,
): ResolvedAppearance => {
  const rs = renoStyle(status, reno);
  const pen = (penId && m.pens[penId]) || penTableDefault(m);
  const ltId = rs?.lineTypeId ?? lineTypeId;
  const style = (ltId && m.lineTypes[ltId]) || m.lineTypes[SOLID_LINE_ID];
  const lineType: ResolvedLine = style
    ? { id: style.id, segments: style.segments, scale: style.scale, round: style.round }
    : SOLID_LINE;
  return {
    color: rs?.color ?? pen?.color ?? FALLBACK.color,
    weight: pen?.weight ?? FALLBACK.weight,
    lineType,
    hidden: renoAction(status, reno) === 'hide',
  };
};

/** Resolve a wall's plan-outline appearance (pen colour + plotted weight + line type). */
export const resolveWallAppearance = (
  m: SceneModel,
  wall: Wall,
  reno: RenoContext | null = null,
): ResolvedAppearance => resolvePennedElement(m, wall.penId, wall.lineTypeId, statusOf(wall), reno);

/** Resolve a terrain boundary's appearance — same pen-driven resolution as a wall. */
export const resolveTerrainAppearance = (
  m: SceneModel,
  terrain: Terrain,
  reno: RenoContext | null = null,
): ResolvedAppearance =>
  resolvePennedElement(m, terrain.penId, terrain.lineTypeId, statusOf(terrain), reno);

/**
 * Resolve one stroke of a stair plan symbol (a stair style's pen + line type):
 * absent pen = the pen-table default, absent line type = solid. Renovation
 * recolours and re-dashes it like a wall when `reno` is given.
 */
export const resolveStairStroke = (
  m: SceneModel,
  line: StairLine,
  status: RenovationStatus = 'existing',
  reno: RenoContext | null = null,
): ResolvedAppearance => resolvePennedElement(m, line.penId, line.lineTypeId, status, reno);

/** Resolve an extrusion's surface material (3D look), falling back to the default. */
export const resolveMaterial = (m: SceneModel, extrusionId: Id) => {
  const ex = m.extrusions[extrusionId];
  const id = ex?.materialId;
  return (id && m.materials[id]) || m.materials['mat-default'] || Object.values(m.materials)[0];
};
