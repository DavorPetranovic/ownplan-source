/**
 * Properties of a placed schedule (v103): its title, and "Edit schedule",
 * which opens the table in the schedule builder (v114) as a project schedule:
 * the one of the same name, or a new one started from this table and its
 * columns. Columns, filters and sort are edited there, in the builder's
 * Properties cards, never in a picker of this card. Each change is one undo step.
 */
import {
  DOC_TABLE_TITLES,
  SCHEDULE_REPORTS,
  SCHEDULE_TABLE_LABELS,
  definitionForTable,
  isDocTable,
  type Id,
  type ScheduleReport,
  type ScheduleTable,
} from '@core/index';
import { hostModel, useStore } from '@state/store';
import { openTarget } from '@ui/navigator/navActions';
import { PropCard } from '../PropCard';

/** Open (or start) the project schedule that edits a placed table; returns its id. */
export const editPlacedSchedule = (table: ScheduleTable, name: string, columns?: readonly string[]): Id | null => {
  const s = useStore.getState();
  s.ensureHostActive();
  const existing = Object.values(hostModel(useStore.getState()).schedules ?? {}).find((x) => x.name === name);
  let id = existing?.id ?? null;
  if (!id) {
    const start = (SCHEDULE_REPORTS as readonly string[]).includes(table) ? (table as ScheduleReport) : definitionForTable(table, columns);
    id = useStore.getState().addProjectSchedule(start ?? undefined, name);
  }
  if (id) openTarget({ t: 'schedule', id });
  return id;
};

export const ScheduleCard = ({ id }: { id: Id }) => {
  const anno = useStore((s) => s.model.annotations[id]);
  const setScheduleTitle = useStore((s) => s.setScheduleTitle);
  if (!anno || anno.kind !== 'schedule') return null;
  const table: ScheduleTable = anno.table ?? 'area';
  const fallback = isDocTable(table) ? DOC_TABLE_TITLES[table] : SCHEDULE_TABLE_LABELS[table];
  const name = anno.title?.trim() || fallback;
  return (
    <PropCard title="Schedule" icon="labels">
      <label className="settings-field">
        <span>Title</span>
        <input
          type="text"
          key={`${anno.id}-${anno.title ?? ''}`}
          defaultValue={anno.title ?? ''}
          placeholder={fallback}
          aria-label="Title"
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v !== (anno.title ?? '')) setScheduleTitle(anno.id, v);
          }}
        />
      </label>
      <button
        type="button"
        className="settings-subaction"
        title={`Opens "${name}" in the schedule builder: columns, filters and sort`}
        onClick={() => editPlacedSchedule(table, name, anno.columns)}
      >
        Edit schedule
      </button>
    </PropCard>
  );
};
