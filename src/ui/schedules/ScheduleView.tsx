/**
 * A schedule's own display space (v111, Dev Note 2726109b), shown in a tile of
 * kind `schedule`: the table as a spreadsheet, with a row-number gutter,
 * column letters over the heads, ruled cells and a frozen header. The cells
 * are the ones the sheet drawing and the SVG and PDF prints draw
 * (`projectScheduleData`), so the three always agree. The table, its name and
 * its columns are set in Properties: a click on a built schedule's header
 * points the Columns card at that column, and a right-click offers the
 * column's verbs (sort, group, remove).
 */
import { useMemo, useState } from 'react';
import { definitionColumns, draftIssueContexts, projectScheduleData, type Id, type ScheduleDefinition } from '@core/index';
import { hostModel, useStore } from '@state/store';
import { MenuItem, MenuSep, Popover, type PopAnchor } from '@ui/navigator/Popover';
import { columnLetter } from './columnLetter';
import { setScheduleColumnFocus, useScheduleColumnFocus } from './scheduleFocus';
import './schedules.css';

/** The look of a built schedule's group heading and subtotal rows (v114). */
const KIND_CLASS = { row: '', group: 'sv-group', subtotal: 'sv-subtotal' } as const;

export const ScheduleView = ({ scheduleId }: { scheduleId: Id }) => {
  const model = useStore(hostModel);
  const issues = useStore((s) => s.issues);
  const issueBySheet = useMemo(() => draftIssueContexts(issues), [issues]);
  const schedule = model.schedules?.[scheduleId];
  const data = useMemo(
    () => (schedule ? projectScheduleData(model, schedule, issueBySheet) : null),
    [model, schedule, issueBySheet],
  );
  const focused = useScheduleColumnFocus(scheduleId);
  const [menu, setMenu] = useState<{ key: string; anchor: PopAnchor } | null>(null);
  if (!schedule || !data) return <div className="sv-gone">This schedule was deleted.</div>;
  const cols = data.columns;
  // A built schedule's columns by key, in the order the table prints them; a report has none.
  const def = !schedule.report ? schedule.definition : undefined;
  const keys = def ? definitionColumns(def).map((f) => f.key) : [];
  const style = { gridTemplateColumns: `40px ${cols.map((c) => `minmax(${Math.max(64, c.width * 4)}px, auto)`).join(' ')}` };
  const cell = (text: string, i: number, cls: string) => (
    <div key={i} className={`sv-c ${cls}${cols[i]?.align === 'end' ? ' end' : ''}`} title={text.length > 24 ? text : undefined}>
      {text}
    </div>
  );
  const head = (text: string, i: number) => {
    const key = keys[i];
    if (!key) return cell(text, i, 'sv-head');
    const on = focused === key;
    return (
      <div
        key={i}
        role="columnheader"
        aria-selected={on}
        className={`sv-c sv-head sv-head-link${on ? ' on' : ''}${cols[i]?.align === 'end' ? ' end' : ''}`}
        onClick={() => setScheduleColumnFocus(on ? null : { scheduleId, key })}
        onContextMenu={(e) => {
          e.preventDefault();
          setScheduleColumnFocus({ scheduleId, key });
          setMenu({ key, anchor: { x: e.clientX, y: e.clientY } });
        }}
      >
        {text}
      </div>
    );
  };
  return (
    <div className="sv" role="table" aria-label={schedule.name}>
      <div className="sv-grid" style={style}>
        <div className="sv-c sv-corner" />
        {cols.map((_, i) => (
          <div key={`l${i}`} className="sv-c sv-letter">
            {columnLetter(i)}
          </div>
        ))}
        <div className="sv-c sv-num">1</div>
        {cols.map((c, i) => head(c.head, i))}
        {data.rows.map((r, ri) => (
          <RowCells key={ri} n={ri + 2} cells={r} cell={cell} cls={KIND_CLASS[data.rowKinds?.[ri] ?? 'row']} />
        ))}
        {data.rows.length === 0 && (
          <>
            <div className="sv-c sv-num">2</div>
            <div className="sv-c sv-empty" style={{ gridColumn: `span ${cols.length}` }}>
              {data.empty}
            </div>
          </>
        )}
        {data.total && <RowCells n={Math.max(1, data.rows.length) + 2} cells={data.total} cell={cell} cls="sv-total" />}
      </div>
      {menu && def && <ColumnMenu scheduleId={scheduleId} def={def} colKey={menu.key} anchor={menu.anchor} onClose={() => setMenu(null)} />}
    </div>
  );
};

/** A header's verbs: each is one undo step on the definition; values stay in Properties. */
const ColumnMenu = ({
  scheduleId,
  def,
  colKey,
  anchor,
  onClose,
}: {
  scheduleId: Id;
  def: ScheduleDefinition;
  colKey: string;
  anchor: PopAnchor;
  onClose: () => void;
}) => {
  const run = (next: ScheduleDefinition) => {
    const s = useStore.getState();
    s.ensureHostActive();
    s.setProjectScheduleDefinition(scheduleId, next);
    onClose();
  };
  const first = def.sort?.[0];
  const sortBy = (desc: boolean) => {
    const rest = (def.sort ?? []).filter((x) => x.field !== colKey);
    run({ ...def, sort: [desc ? { field: colKey, desc: true } : { field: colKey }, ...rest].slice(0, 3) });
  };
  const grouped = def.groupBy === colKey;
  const toggleGroup = () => {
    const d: ScheduleDefinition = { ...def };
    if (grouped) {
      delete d.groupBy;
      delete d.subtotals;
    } else d.groupBy = colKey;
    run(d);
  };
  const last = def.columns.length <= 1;
  return (
    <Popover anchor={anchor} onClose={onClose} label="Column">
      <MenuItem label="Sort ascending" checked={first?.field === colKey && !first.desc} onClick={() => sortBy(false)} />
      <MenuItem label="Sort descending" checked={first?.field === colKey && !!first.desc} onClick={() => sortBy(true)} />
      <MenuItem label="Group by this column" checked={grouped} onClick={toggleGroup} />
      <MenuSep />
      <MenuItem
        label="Remove column"
        danger
        disabled={last}
        title={last ? 'A schedule keeps one column' : undefined}
        onClick={() => {
          setScheduleColumnFocus(null);
          run({ ...def, columns: def.columns.filter((k) => k !== colKey) });
        }}
      />
    </Popover>
  );
};

const RowCells = ({
  n,
  cells,
  cell,
  cls = '',
}: {
  n: number;
  cells: string[];
  cell: (text: string, i: number, cls: string) => JSX.Element;
  cls?: string;
}) => (
  <>
    <div className={`sv-c sv-num ${cls}`}>{n}</div>
    {cells.map((t, i) => cell(t, i, cls))}
  </>
);
