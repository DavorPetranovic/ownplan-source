/**
 * Per-element plan display (v105, Dev Note 54795db2): whether a revolve,
 * sweep, loft, imported model or placed object draws on a floor plan through
 * the plan cut or as its whole hidden-line projection. Both representations
 * are computed once and cached (the HLR cache keys them apart: `<id>` for the
 * projection, `<id>~cut~<area>` for the cut), so switching costs one first
 * compute each.
 *
 * 'projection' is honoured with the plan cut on: planCutJobs leaves the
 * element out (screen, sheet, SVG, PDF and DXF all read it) and the canvas
 * draws its projection beside the cut. A placed object (a group) carries the
 * setting for all its members (v108); a member's own value is not read.
 *
 * v108 adds per-storey rules ({@link PlanDisplayRule}): on a plan of storey S
 * the first rule whose storey range holds S wins, otherwise the element's
 * plain `planDisplay`, otherwise the plan decides.
 *
 * Pure module: no three.js, no React.
 */
import type { Id, PlanDisplay, PlanDisplayRule, SceneModel } from '../types';
import { buildLevelIndex } from '../model';
import { groupOfMember } from '../group';
import { drawsPlanSymbol } from '../objectTypes/planSymbol';

/** The element kinds that carry a plan display (groups: placed objects, v108). */
export const PLAN_DISPLAY_KINDS = ['revolves', 'sweeps', 'lofts', 'importedModels', 'groups'] as const;

/** What a plan display reads off an element. */
export interface PlanDisplayCarrier {
  planDisplay?: PlanDisplay;
  planDisplayRules?: PlanDisplayRule[];
}

/** The element `id` of a kind that carries a plan display, if any. */
export const planDisplayCarrierOf = (model: SceneModel, id: Id): PlanDisplayCarrier | undefined => {
  for (const k of PLAN_DISPLAY_KINDS) {
    const el = (model[k] as Record<Id, PlanDisplayCarrier> | undefined)?.[id];
    if (el) return el;
  }
  return undefined;
};

/**
 * Whether the plan reads the plan display of `id`: a carrier that is not a
 * group member (members follow their group) and not an object that draws its
 * own plan symbol (v90: the symbol stands in for it, cut or not). What
 * Properties offers the field on, and what a new element gets the default on.
 */
export const planDisplaySettable = (model: SceneModel, id: Id): boolean => {
  if (!planDisplayCarrierOf(model, id) || groupOfMember(model, id)) return false;
  return !drawsPlanSymbol(model.groups[id]);
};

/** True for the two stored values; anything else reads as absent. */
export const isPlanDisplay = (v: unknown): v is PlanDisplay => v === 'cut' || v === 'projection';

/** Whether `rule` holds storey `levelId` (storey order from `index`; a missing storey holds nothing). */
export const planDisplayRuleHolds = (rule: PlanDisplayRule, levelId: Id, index: Map<Id, number>): boolean => {
  const s = index.get(levelId);
  const a = index.get(rule.fromLevelId);
  const b = index.get(rule.toLevelId ?? rule.fromLevelId);
  if (s === undefined || a === undefined || b === undefined) return false;
  return s >= Math.min(a, b) && s <= Math.max(a, b);
};

/**
 * A resolver for the plans of storey `levelId` (null = no storey: the rules
 * are skipped and the plain value applies). The storey order is built once,
 * on the first element that has rules.
 */
export const planDisplayResolver = (model: SceneModel, levelId: Id | null | undefined) => {
  let index: Map<Id, number> | null = null;
  return (el: PlanDisplayCarrier | undefined): PlanDisplay | undefined => {
    if (!el) return undefined;
    if (levelId && el.planDisplayRules?.length) {
      index ??= buildLevelIndex(model);
      for (const r of el.planDisplayRules) if (planDisplayRuleHolds(r, levelId, index)) return r.display;
    }
    return el.planDisplay;
  };
};

/**
 * The plan display of the selectable element `id` on storey `levelId`
 * (undefined = follow the plan). Without a storey only the plain value is read.
 */
export const planDisplayOf = (model: SceneModel, id: Id, levelId?: Id | null): PlanDisplay | undefined =>
  planDisplayResolver(model, levelId)(planDisplayCarrierOf(model, id));

/**
 * A rule list cleaned against `model`: malformed rules and rules naming a
 * storey the model does not have are dropped, a range to its own storey is a
 * single storey. Undefined when nothing is left.
 */
export const cleanPlanDisplayRules = (model: SceneModel, rules: unknown): PlanDisplayRule[] | undefined => {
  if (!Array.isArray(rules)) return undefined;
  const out: PlanDisplayRule[] = [];
  for (const r of rules as unknown[]) {
    if (!r || typeof r !== 'object') continue;
    const { fromLevelId, toLevelId, display } = r as Record<string, unknown>;
    if (typeof fromLevelId !== 'string' || !model.levels[fromLevelId] || !isPlanDisplay(display)) continue;
    const to = typeof toLevelId === 'string' && model.levels[toLevelId] && toLevelId !== fromLevelId ? toLevelId : undefined;
    // A range whose far end is gone (or malformed) is dropped whole, never narrowed.
    if (toLevelId !== undefined && toLevelId !== fromLevelId && to === undefined) continue;
    out.push({ fromLevelId, ...(to ? { toLevelId: to } : {}), display });
  }
  return out.length ? out : undefined;
};

/**
 * Load clean-up (v105, v108): a plan display that is not one of the two
 * values is dropped; rules are cleaned ({@link cleanPlanDisplayRules}). Also
 * run when a storey is deleted. Idempotent.
 */
export const normalizePlanDisplay = (model: SceneModel): void => {
  for (const k of PLAN_DISPLAY_KINDS) {
    const table = model[k] as Record<Id, { planDisplay?: unknown; planDisplayRules?: unknown }> | undefined;
    for (const el of Object.values(table ?? {})) {
      if (el.planDisplay !== undefined && !isPlanDisplay(el.planDisplay)) delete el.planDisplay;
      if (el.planDisplayRules === undefined) continue;
      const rules = cleanPlanDisplayRules(model, el.planDisplayRules);
      if (rules) el.planDisplayRules = rules;
      else delete el.planDisplayRules;
    }
  }
};

/** A one-line summary of a rule list ("Level 1: Projection; Level 2 to Level 4: Cut"). */
export const planDisplayRulesSummary = (model: SceneModel, rules: readonly PlanDisplayRule[] | undefined): string =>
  (rules ?? [])
    .map((r) => {
      const from = model.levels[r.fromLevelId]?.name ?? '?';
      const to = r.toLevelId ? model.levels[r.toLevelId]?.name ?? '?' : null;
      return `${to ? `${from} to ${to}` : from}: ${r.display === 'cut' ? 'Cut' : 'Projection'}`;
    })
    .join('; ');
