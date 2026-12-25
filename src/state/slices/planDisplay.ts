/**
 * Per-element plan display (v105, Dev Note 54795db2): one setter for every
 * kind that carries it (revolves, sweeps, lofts, imported models and, since
 * v108, placed objects), and one for its per-storey rules (v108). One undo
 * step for the whole id list; ids of other kinds are skipped.
 */
import { cleanPlanDisplayRules, PLAN_DISPLAY_KINDS, type Id, type PlanDisplay, type PlanDisplayRule, type SceneModel } from '@core/index';
import type { AppState, ToolDefaults } from '../store';
import { toolDefaultsOf } from './toolDefaults';
import type { StoreSlice } from './types';

type PlanDisplaySlice = Pick<AppState, 'setPlanDisplay' | 'setPlanDisplayRules'>;

type Carrier = { planDisplay?: PlanDisplay; planDisplayRules?: PlanDisplayRule[] };

const carriersOf = (m: SceneModel, ids: Id[]): Carrier[] => {
  const out: Carrier[] = [];
  for (const id of ids)
    for (const k of PLAN_DISPLAY_KINDS) {
      const el = (m[k] as Record<string, Carrier> | undefined)?.[id];
      if (el) out.push(el);
    }
  return out;
};

/**
 * The plan display a new revolve, sweep, loft, imported model or placed object
 * starts with (Dev Note 54795db2): the tools' value (`toolDefaults.common.planDisplay`,
 * 'projection' unless set otherwise on the Object tool card) in a model space,
 * so a tree or a chair reads whole on a cut plan; nothing inside an editor,
 * whose solids become members that follow their object.
 */
export const newPlanDisplay = (s: Pick<AppState, 'spaces' | 'activeSpaceId'> & { toolDefaults?: ToolDefaults }): { planDisplay?: PlanDisplay } => {
  const sp = s.spaces[s.activeSpaceId];
  if (sp?.revolve || sp?.object || sp?.profile) return {};
  const v = toolDefaultsOf(s).common.planDisplay;
  return v === 'cut' || v === 'projection' ? { planDisplay: v } : {};
};

export const createPlanDisplaySlice: StoreSlice<PlanDisplaySlice> = (_set, get, commit) => ({
  setPlanDisplay: (ids, value) => {
    const want: PlanDisplay | undefined = value ?? undefined;
    if (!carriersOf(get().model, ids).some((el) => el.planDisplay !== want)) return;
    commit(
      (m) => {
        for (const el of carriersOf(m, ids)) {
          if (want) el.planDisplay = want;
          else delete el.planDisplay; // absent = follow the plan
        }
        return m;
      },
      'setPlanDisplay',
    );
  },

  setPlanDisplayRules: (ids, rules) => {
    const m0 = get().model;
    const want = cleanPlanDisplayRules(m0, rules ?? []);
    const same = (el: Carrier) => JSON.stringify(el.planDisplayRules ?? null) === JSON.stringify(want ?? null);
    if (carriersOf(m0, ids).every(same)) return;
    commit(
      (m) => {
        for (const el of carriersOf(m, ids)) {
          if (want) el.planDisplayRules = want.map((r) => ({ ...r }));
          else delete el.planDisplayRules;
        }
        return m;
      },
      'setPlanDisplayRules',
    );
  },
});
