/**
 * The schedule types a new schedule starts from (v114 builder): each a
 * definition (or a calculated report) and the name it takes, grouped as the
 * New schedule menu lists them. The old fixed tables come back here under
 * their old names. Pure.
 */
import type { SceneModel, ScheduleDefinition, ScheduleReport, ScheduleSource } from '../types';
import { kindDefaults, openingKindCounts, scheduleRows, scheduleSourceCounts } from './builder';
import { definitionForTable } from './fixedTables';
import { SCHEDULE_REPORT_LABELS, SCHEDULE_TABLE_LABELS } from './project';

/** One entry of the New schedule menu. */
export interface SchedulePreset {
  id: string;
  /** The menu label. */
  label: string;
  /** The name the new schedule takes. */
  name: string;
  /** Menu group; a separator falls between groups. */
  group: 'model' | 'records' | 'reports' | 'custom';
  /** Hover text, where the label alone does not say enough. */
  title?: string;
  /** How many rows it would list in `m` (absent for reports and Custom). */
  count?(m: SceneModel): number;
  /** What the new schedule starts as: a definition, or a report id. */
  start(): ScheduleDefinition | ScheduleReport;
}

const tableDef = (t: Parameters<typeof definitionForTable>[0]): ScheduleDefinition => definitionForTable(t)!;

const ofSource =
  (s: ScheduleSource) =>
  (m: SceneModel): number =>
    scheduleSourceCounts(m)[s];

/** The tables whose definition carries a filter: their count is the rows it keeps. */
const FILTERED_TABLES = ['finishes', 'materials', 'planting'] as const;
const filteredCount = (t: (typeof FILTERED_TABLES)[number], m: SceneModel): number => scheduleRows(m, tableDef(t)).length;
const countOf = (t: string, s: ScheduleSource) =>
  (FILTERED_TABLES as readonly string[]).includes(t) ? (m: SceneModel) => filteredCount(t as (typeof FILTERED_TABLES)[number], m) : ofSource(s);

const openingOf = (element: 'Door' | 'Window'): ScheduleDefinition => ({
  ...kindDefaults('opening'),
  conditions: [{ field: 'element', op: 'is', value: element }],
});

/** Every preset, in menu order. */
export const SCHEDULE_PRESETS: readonly SchedulePreset[] = [
  { id: 'door', label: 'Door schedule', name: 'Door schedule', group: 'model', count: (m) => openingKindCounts(m).door, start: () => openingOf('Door') },
  { id: 'window', label: 'Window schedule', name: 'Window schedule', group: 'model', count: (m) => openingKindCounts(m).window, start: () => openingOf('Window') },
  ...(
    [
      ['openings', 'opening'],
      ['rooms', 'room'],
      ['finishes', 'room'],
    ] as const
  ).map(
    ([t, s]): SchedulePreset => ({ id: t, label: SCHEDULE_TABLE_LABELS[t], name: SCHEDULE_TABLE_LABELS[t], group: 'model', count: countOf(t, s), start: () => tableDef(t) }),
  ),
  { id: 'walls', label: 'Wall schedule', name: 'Wall schedule', group: 'model', count: ofSource('wall'), start: () => kindDefaults('wall') },
  { id: 'slabs', label: 'Slab schedule', name: 'Slab schedule', group: 'model', count: ofSource('slab'), start: () => kindDefaults('slab') },
  ...(
    [
      ['wallTypes', 'wallType'],
      ['materials', 'material'],
      ['planting', 'surface'],
      ['drawings', 'sheet'],
      ['keynotes', 'keynote'],
    ] as const
  ).map(
    ([t, s]): SchedulePreset => ({ id: t, label: SCHEDULE_TABLE_LABELS[t], name: SCHEDULE_TABLE_LABELS[t], group: 'records', count: countOf(t, s), start: () => tableDef(t) }),
  ),
  ...(['area', 'roofCatchment', 'cutFill'] as const).map(
    (r): SchedulePreset => ({ id: r, label: SCHEDULE_REPORT_LABELS[r], name: SCHEDULE_REPORT_LABELS[r], group: 'reports', start: () => r }),
  ),
  { id: 'custom', label: 'Custom…', name: 'Schedule', group: 'custom', title: 'Pick what it lists in Properties', start: () => kindDefaults('wall') },
];

/**
 * Every preset's count in `m`, by preset id, from one pass over the sources
 * and one over the openings (a menu builds them all at once); a preset with a
 * filter counts the rows it keeps.
 */
export const schedulePresetCounts = (m: SceneModel): Record<string, number> => {
  const by = scheduleSourceCounts(m);
  const openings = openingKindCounts(m);
  const source: Record<string, ScheduleSource> = {
    openings: 'opening',
    rooms: 'room',
    finishes: 'room',
    walls: 'wall',
    slabs: 'slab',
    wallTypes: 'wallType',
    materials: 'material',
    planting: 'surface',
    drawings: 'sheet',
    keynotes: 'keynote',
  };
  const out: Record<string, number> = { door: openings.door, window: openings.window };
  for (const [id, s] of Object.entries(source)) out[id] = by[s];
  for (const t of FILTERED_TABLES) if (out[t] > 0) out[t] = filteredCount(t, m);
  return out;
};
