/**
 * Switching what a built schedule lists (v114 builder): the one path every
 * kind change takes, so columns, itemize and the filter follow the new kinds
 * predictably. Pure.
 */
import type { ScheduleCondition, ScheduleDefinition, ScheduleSource } from '../types';
import { SCHEDULE_ELEMENT_LABELS, defaultColumns, defaultItemize, isConditionGroup, meetsCondition, newScheduleDefinition, opTakesValue, scheduleField } from './builder';

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * `d` switched to list `sources`, and how many of its filter, sort and group
 * keys were dropped because no new source fills them. With `reseed` (one kind
 * picked) it starts over from that kind's defaults, headings included;
 * without (kinds ticked on a checklist) untouched columns re-default,
 * customised ones keep what still fills and gain the new kinds' defaults.
 * Either way a condition carries over when a new source fills its field and
 * every added kind can meet it (an added kind it would keep out entirely, such
 * as Walls under "Element is Door" or "Floor finish is not empty", drops it). Pure.
 */
export const retargetDefinition = (
  d: ScheduleDefinition,
  sources: ScheduleSource[],
  opts: { reseed: boolean },
): { def: ScheduleDefinition; dropped: number } => {
  const fills = (key: string): boolean => !!scheduleField(key)?.sources.some((s) => sources.includes(s));
  const added = sources.filter((s) => !d.sources.includes(s));
  /** Whether rows of kind `s` can meet `c` at all. */
  const canMeet = (s: ScheduleSource, c: ScheduleCondition): boolean => {
    if (!scheduleField(c.field)?.sources.includes(s)) return false;
    if (c.field !== 'element' || (opTakesValue(c.op) && !(c.value ?? '').trim())) return true;
    return (SCHEDULE_ELEMENT_LABELS[s] ?? []).some((element) => meetsCondition({ element }, c));
  };
  let dropped = 0;
  const keepCond = (c: ScheduleCondition): boolean => {
    if (fills(c.field) && added.every((s) => canMeet(s, c))) return true;
    dropped++;
    return false;
  };
  const conditions: ScheduleDefinition['conditions'] = [];
  for (const c of d.conditions) {
    if (!isConditionGroup(c)) {
      if (keepCond(c)) conditions.push({ ...c });
      continue;
    }
    const inner = c.conditions.filter(keepCond).map((x) => ({ ...x }));
    if (inner.length) conditions.push({ match: c.match, conditions: inner });
  }
  let out: ScheduleDefinition;
  if (opts.reseed) {
    out = { ...newScheduleDefinition([...sources]), match: d.match, conditions };
  } else {
    let columns: string[];
    if (sameList(d.columns, defaultColumns(d.sources))) columns = defaultColumns(sources);
    else {
      columns = d.columns.filter(fills);
      if (columns.length) {
        for (const s of added) for (const k of defaultColumns([s])) if (!columns.includes(k)) columns.push(k);
      } else columns = defaultColumns(sources);
    }
    out = { sources: [...sources], match: d.match, conditions, columns };
    const sort = (d.sort ?? []).filter((k) => (fills(k.field) ? true : (dropped++, false))).map((k) => ({ ...k }));
    if (sort.length) out.sort = sort;
    if (d.groupBy) {
      if (fills(d.groupBy)) {
        out.groupBy = d.groupBy;
        if (d.subtotals) out.subtotals = true;
      } else dropped++;
    }
    const itemize = (d.itemize === false) === (defaultItemize(d.sources) === false) ? defaultItemize(sources) : d.itemize;
    if (itemize === false) out.itemize = false;
    if (d.totals) out.totals = true;
    // Headings printed for these columns carry over; a reseed starts without them.
    const headings = Object.entries(d.headings ?? {}).filter(([k]) => out.columns.includes(k));
    if (headings.length) out.headings = Object.fromEntries(headings);
  }
  if (out.itemize === false && !out.columns.some((k) => scheduleField(k)?.agg === 'sum')) out.columns = [...out.columns, 'count'];
  return { def: out, dropped };
};
