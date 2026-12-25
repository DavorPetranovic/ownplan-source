/**
 * Door and window marks (D1, W2 ...): the one rule that numbers openings, read
 * by the plan tag ({@link openingMarks}) and by the door and window schedule
 * (`openingDocRows` in docTables.ts), so a tag and its schedule row always
 * carry the same mark. Pure.
 */
import type { Id, OpeningGlazing, OpeningKind, OpeningScheduleSpec, SceneModel, WallOpening } from '../types';
import { isFreeOpening } from '../types';
import { openingHeadHeight } from '../wall/openings';
import { isSealedTable } from '../deps/depsIndex';

/** An opening's schedule data: its type's, with the opening's own fields on top. */
export const effectiveOpeningSpec = (m: SceneModel, o: WallOpening): OpeningScheduleSpec => {
  const t = o.typeId ? m.openingTypes?.[o.typeId]?.spec : undefined;
  const own = o.spec;
  const glazing: OpeningGlazing = { ...(t?.glazing ?? {}), ...(own?.glazing ?? {}) };
  const frame = own?.frame ?? t?.frame;
  return {
    ...(frame !== undefined ? { frame } : {}),
    ...(Object.keys(glazing).length > 0 ? { glazing } : {}),
  };
};

/** The fields openings must share to share a mark, resolved on this model. */
export interface OpeningMarkFields {
  typeName: string;
  sill: number;
  head: number;
  spec: OpeningScheduleSpec;
  remarks: string;
}

/** Openings with one mark, in table order. */
export interface OpeningMarkGroup {
  mark: string;
  kind: OpeningKind;
  fields: OpeningMarkFields;
  openings: WallOpening[];
}

/**
 * Every opening in a wall, and every free one (v118), grouped by mark: kind, type, size, frame, glazing
 * and remarks all match. Marks run D1.../W1... in first-appearance order.
 */
export const openingMarkGroups = (m: SceneModel): OpeningMarkGroup[] => {
  const groups = new Map<string, OpeningMarkGroup>();
  const counters: Record<OpeningKind, number> = { door: 0, window: 0 };
  for (const o of Object.values(m.openings ?? {})) {
    // A hosted opening needs its wall; a free one (v118) carries its own head.
    if (!isFreeOpening(o) && !m.walls[o.wallId]) continue;
    const head = openingHeadHeight(m, o);
    if (head === null) continue;
    const sill = o.sillHeight ?? 0;
    const spec = effectiveOpeningSpec(m, o);
    const typeName = (o.typeId && m.openingTypes?.[o.typeId]?.name) || '';
    const remarks = o.remarks?.trim() ?? '';
    const key = [o.kind, o.typeId ?? '', typeName, o.width, sill, head, spec.frame ?? '', JSON.stringify(spec.glazing ?? {}), remarks].join('|');
    const hit = groups.get(key);
    if (hit) {
      hit.openings.push(o);
      continue;
    }
    counters[o.kind] += 1;
    groups.set(key, {
      mark: `${o.kind === 'door' ? 'D' : 'W'}${counters[o.kind]}`,
      kind: o.kind,
      fields: { typeName, sill, head, spec, remarks },
      openings: [o],
    });
  }
  return [...groups.values()];
};

/** The tables {@link openingMarkGroups} reads. */
export const OPENING_MARK_READS = ['openings', 'walls', 'openingTypes', 'levels', 'parameters'] as const;

/** The last count per openings table, with the other tables it read, and the count per model. */
const byTable = new WeakMap<object, { deps: unknown[]; out: Record<Id, string> }>();
const byModel = new WeakMap<SceneModel, Record<Id, string>>();

/**
 * Every opening's mark, by opening id. Counted once per published model state
 * (stage 17: a tag asks for one mark and every tag of the plan asks again); a
 * table the store has not sealed may still change, so it is counted afresh. An
 * equal recount keeps the old object, so a step that changes no mark is told
 * by identity.
 */
export const openingMarks = (m: SceneModel): Record<Id, string> => {
  const table = m.openings;
  if (!table) return {};
  const deps = OPENING_MARK_READS.map((k) => m[k]);
  const sealed = deps.every((t) => t === undefined || isSealedTable(t));
  if (sealed) {
    const own = byModel.get(m);
    if (own) return own;
    const hit = byTable.get(table);
    if (hit && hit.deps.every((t, i) => t === deps[i])) {
      byModel.set(m, hit.out);
      return hit.out;
    }
  }
  let out: Record<Id, string> = {};
  for (const g of openingMarkGroups(m)) for (const o of g.openings) out[o.id] = g.mark;
  if (sealed) {
    const was = byTable.get(table)?.out;
    if (was && sameMarks(was, out)) out = was;
    byTable.set(table, { deps, out });
    byModel.set(m, out);
  }
  return out;
};

const sameMarks = (a: Record<Id, string>, b: Record<Id, string>): boolean => {
  const ids = Object.keys(b);
  return ids.length === Object.keys(a).length && ids.every((id) => a[id] === b[id]);
};
