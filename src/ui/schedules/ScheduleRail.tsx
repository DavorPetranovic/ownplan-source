/**
 * Properties of a project schedule (v111; v114 the builder, Dev Note
 * 2726109b), as four cards: what it lists (one kind, several kinds, a record
 * or a calculated report), the filter its rows meet (field / operator / value
 * rows, combined by All or Any, with bracketed groups), the columns in order
 * with their printed headings, and the sort, grouping, rows and totals. The
 * name is renamed in the Navigator, like every other project item. Each
 * change is one undo step.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  SCHEDULE_MODEL_SOURCES,
  SCHEDULE_OP_LABELS,
  SCHEDULE_RECORD_SOURCES,
  SCHEDULE_REPORTS,
  SCHEDULE_REPORT_LABELS,
  SCHEDULE_SOURCES,
  SCHEDULE_SOURCE_NOUNS,
  SCHEDULE_SOURCE_SHORT_LABELS,
  fieldPickLabel,
  fieldValueChoices,
  fieldsForSources,
  isConditionGroup,
  newScheduleDefinition,
  opTakesValue,
  opsForField,
  parseScheduleNumber,
  retargetDefinition,
  scheduleField,
  scheduleSourceCounts,
  type Id,
  type ScheduleCondition,
  type ScheduleConditionGroup,
  type ScheduleDefinition,
  type ScheduleField,
  type ScheduleOp,
  type ScheduleReport,
  type ScheduleSource,
} from '@core/index';
import { hostModel, useStore } from '@state/store';
import { PropCard } from '@ui/panels/PropCard';
import { columnLetter } from './columnLetter';
import { setScheduleColumnFocus, useScheduleColumnFocus } from './scheduleFocus';
import './schedules.css';

const st = () => useStore.getState();

const LISTS_TITLE = "Picking a kind resets columns and sort to that kind's defaults";
const OTHER = '__other__';

const RowDel = ({ label, title, disabled, onClick }: { label: string; title?: string; disabled?: boolean; onClick: () => void }) => (
  <button type="button" className="param-del danger" aria-label={label} title={title ?? label} disabled={disabled} onClick={onClick}>
    ×
  </button>
);

const ArrowBtn = ({ label, title, disabled, onClick }: { label: string; title: string; disabled?: boolean; onClick: () => void }) => (
  <button type="button" className="param-del" aria-label={title} title={title} disabled={disabled} onClick={onClick}>
    {label}
  </button>
);

const sameSources = (a: readonly ScheduleSource[], b: readonly ScheduleSource[]): boolean =>
  a.length === b.length && a.every((x) => b.includes(x));

/**
 * The options of a field picker: plain for one kind; for several, the fields
 * every kind fills, then those some fill, then each kind's own.
 */
const fieldOptions = (fields: ScheduleField[], sources: readonly ScheduleSource[]) => {
  const opt = (f: ScheduleField) => (
    <option key={f.key} value={f.key}>
      {fieldPickLabel(f)}
    </option>
  );
  if (sources.length < 2) return fields.map(opt);
  const filling = (f: ScheduleField) => sources.filter((s) => f.sources.includes(s));
  const all = fields.filter((f) => filling(f).length === sources.length);
  const some = fields.filter((f) => filling(f).length > 1 && filling(f).length < sources.length);
  const own = SCHEDULE_SOURCES.filter((s) => sources.includes(s)).map((s) => [s, fields.filter((f) => filling(f).length === 1 && f.sources.includes(s))] as const);
  return (
    <>
      {all.length > 0 && <optgroup label="All kinds">{all.map(opt)}</optgroup>}
      {some.length > 0 && <optgroup label="Some kinds">{some.map(opt)}</optgroup>}
      {own.map(([s, fs]) => fs.length > 0 && <optgroup key={s} label={SCHEDULE_SOURCE_SHORT_LABELS[s]}>{fs.map(opt)}</optgroup>)}
    </>
  );
};

/** A field picker over `fields`; a stored key this build no longer lists still shows. */
const FieldSelect = ({
  value,
  fields,
  sources,
  label,
  onChange,
  none,
}: {
  value: string;
  fields: ScheduleField[];
  sources: readonly ScheduleSource[];
  label: string;
  onChange: (key: string) => void;
  none?: string;
}) => {
  const stray = value && !fields.some((f) => f.key === value) ? scheduleField(value) : undefined;
  return (
    <select value={value} aria-label={label} title={label} onChange={(e) => onChange(e.target.value)}>
      {none !== undefined && <option value="">{none}</option>}
      {value && !fields.some((f) => f.key === value) && <option value={value}>{stray ? fieldPickLabel(stray) : value}</option>}
      {fieldOptions(fields, sources)}
    </select>
  );
};

/** A condition's value: a pick list for a text field with a few values, else a typed value (numbers parsed in the field's unit). */
const ValueControl = ({
  field,
  op,
  value,
  choices,
  label,
  onCommit,
}: {
  field: ScheduleField | undefined;
  op: ScheduleOp;
  value: string;
  choices: string[];
  label: string;
  onCommit: (v: string) => void;
}) => {
  const [other, setOther] = useState(false);
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [value]);
  const [listId] = useState(() => `sbv-${Math.random().toString(36).slice(2, 9)}`);
  const number = field?.type === 'number';
  const pickList = !number && (op === 'is' || op === 'isNot') && choices.length >= 1 && choices.length <= 40;
  if (pickList && !other) {
    return (
      <select
        value={value}
        aria-label={label}
        title={label}
        onChange={(e) => {
          if (e.target.value === OTHER) setOther(true);
          else onCommit(e.target.value);
        }}
      >
        <option value="">value…</option>
        {value && !choices.includes(value) && <option value={value}>{value}</option>}
        {choices.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
        <option value={OTHER}>Other…</option>
      </select>
    );
  }
  const commit = (text: string) => {
    if (number && text.trim()) {
      const n = parseScheduleNumber(text, field);
      if (n === null) {
        setBad(true);
        return;
      }
      setBad(false);
      setOther(false);
      if (n !== value) onCommit(n);
      return;
    }
    setBad(false);
    setOther(false);
    if (text.trim() !== value) onCommit(text.trim());
  };
  const pick = field ? fieldPickLabel(field) : 'Value';
  const badTitle = field?.unit ? `${field.pick ?? field.label} takes a number in ${field.unit}` : `${field?.pick ?? field?.label ?? 'Value'} takes a number`;
  return (
    <>
      <input
        type="text"
        key={`v-${value}`}
        defaultValue={value}
        autoFocus={other}
        aria-label={label}
        aria-invalid={bad || undefined}
        className={bad ? 'sb-bad' : undefined}
        title={bad ? badTitle : pick}
        placeholder={number && field?.unit ? field.unit : 'value…'}
        list={number ? undefined : listId}
        onChange={(e) => {
          if (bad) setBad(false);
          // A datalist pick commits at once; typed text waits for Enter or blur.
          const inputType = (e.nativeEvent as InputEvent).inputType;
          const picked = inputType === undefined || inputType === 'insertReplacementText';
          if (picked && !number && !other && (op === 'is' || op === 'isNot') && e.target.value !== value && choices.includes(e.target.value)) commit(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit((e.target as HTMLInputElement).value);
        }}
        onBlur={(e) => commit(e.target.value)}
      />
      {!number && (
        <datalist id={listId}>
          {choices.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      )}
    </>
  );
};

/** "Every wall is listed": what a schedule with no filter lists. */
const everyLine = (sources: readonly ScheduleSource[]): string => {
  if (sources.length !== 1) return 'Every row is listed';
  if (sources[0] === 'opening') return 'Every door and window is listed';
  return `Every ${SCHEDULE_SOURCE_NOUNS[sources[0]].replace(/s\b/g, '')} is listed`;
};

export const ScheduleRail = ({ scheduleId }: { scheduleId: Id }) => <ScheduleRailOf key={scheduleId} scheduleId={scheduleId} />;

const ScheduleRailOf = ({ scheduleId }: { scheduleId: Id }) => {
  const sc = useStore((s) => hostModel(s).schedules?.[scheduleId]);
  const model = useStore(hostModel);
  const counts = useMemo(() => scheduleSourceCounts(model), [model]);
  const [several, setSeveral] = useState(false);
  const [note, setNote] = useState<{ text: string; def: ScheduleDefinition } | null>(null);
  if (!sc) return null;
  const def = sc.definition;
  // The note describes one retarget: an undo or any later edit retires it.
  const noteText = note && note.def === def ? note.text : null;
  const commit = (next: ScheduleDefinition) => {
    st().ensureHostActive();
    st().setProjectScheduleDefinition(scheduleId, next);
  };
  const retarget = (from: ScheduleDefinition, sources: ScheduleSource[], reseed: boolean) => {
    const r = retargetDefinition(from, sources, { reseed });
    commit(r.def);
    const stored = hostModel(st()).schedules?.[scheduleId]?.definition;
    setNote(r.dropped > 0 && stored ? { text: `Removed ${r.dropped} filter/sort settings these kinds do not have (Undo restores them)`, def: stored } : null);
  };
  const modelOnly = !!def && def.sources.every((s) => SCHEDULE_MODEL_SOURCES.includes(s));
  const isSeveral = !sc.report && !!def && (def.sources.length > 1 || (several && modelOnly));
  const value = sc.report ?? (isSeveral ? 'several' : def?.sources[0] ?? '');
  const onLists = (v: string) => {
    setNote(null);
    if ((SCHEDULE_REPORTS as readonly string[]).includes(v)) {
      setSeveral(false);
      st().ensureHostActive();
      st().setProjectScheduleReport(scheduleId, v as ScheduleReport);
      return;
    }
    if (v === 'several') {
      setSeveral(true);
      const modelKinds = def && def.sources.every((s) => SCHEDULE_MODEL_SOURCES.includes(s));
      if (modelKinds) {
        if (sc.report) commit(def);
      } else retarget(def ?? newScheduleDefinition(['wall']), ['wall'], true);
      return;
    }
    const kind = v as ScheduleSource;
    setSeveral(false);
    if (def && sameSources(def.sources, [kind])) {
      if (sc.report) commit(def);
      return;
    }
    retarget(def ?? newScheduleDefinition([kind]), [kind], true);
  };
  const kindOption = (s: ScheduleSource, zeroMark: boolean) => (
    <option key={s} value={s}>
      {SCHEDULE_SOURCE_SHORT_LABELS[s]}
      {zeroMark && counts[s] === 0 ? ' (none)' : ''}
    </option>
  );
  const lists = (
    <label className="settings-field rail-stack">
      <span>Lists</span>
      <select value={value} aria-label="Lists" title={noteText ?? LISTS_TITLE} onChange={(e) => onLists(e.target.value)}>
        <optgroup label="Elements">{SCHEDULE_MODEL_SOURCES.map((s) => kindOption(s, true))}</optgroup>
        <option value="several">Several kinds…</option>
        <optgroup label="Records">{SCHEDULE_RECORD_SOURCES.map((s) => kindOption(s, false))}</optgroup>
        <optgroup label="Reports">
          {SCHEDULE_REPORTS.map((r) => (
            <option key={r} value={r}>
              {SCHEDULE_REPORT_LABELS[r]}
            </option>
          ))}
        </optgroup>
      </select>
    </label>
  );
  const toggleKind = (s: ScheduleSource) => {
    if (!def) return;
    const on = def.sources.includes(s);
    if (on && def.sources.length === 1) return;
    const next = SCHEDULE_MODEL_SOURCES.filter((x) => (x === s ? !on : def.sources.includes(x)));
    retarget(def, next, false);
  };
  const kinds = isSeveral && def && (
    <details className="sp-grp" open>
      <summary>
        <span className="sp-grp-t">Kinds</span>
        <span className="sp-grp-s">{SCHEDULE_SOURCES.filter((s) => def.sources.includes(s)).map((s) => SCHEDULE_SOURCE_SHORT_LABELS[s]).join(' · ')}</span>
      </summary>
      <div className="sp-grp-b sb-kinds" role="group" aria-label="Kinds">
        {SCHEDULE_MODEL_SOURCES.map((s) => {
          const on = def.sources.includes(s);
          const last = on && def.sources.length === 1;
          const zero = counts[s] === 0;
          const title = last ? 'A schedule lists at least one kind' : zero ? `No ${SCHEDULE_SOURCE_NOUNS[s]} in this project` : undefined;
          return (
            <Fragment key={s}>
              <label className={zero ? 'zero' : undefined} title={title}>
                <input type="checkbox" checked={on} disabled={last} onChange={() => toggleKind(s)} />
                {SCHEDULE_SOURCE_SHORT_LABELS[s]}
              </label>
              <span className={`sb-kind-n${zero ? ' zero' : ''}`}>{counts[s]}</span>
            </Fragment>
          );
        })}
      </div>
    </details>
  );
  return (
    <>
      <PropCard title={sc.name} icon="labels">
        {lists}
        {kinds}
      </PropCard>
      {!sc.report && def && <DefinitionCards scheduleId={scheduleId} def={def} commit={commit} />}
    </>
  );
};

const DefinitionCards = ({ scheduleId, def, commit }: { scheduleId: Id; def: ScheduleDefinition; commit: (next: ScheduleDefinition) => void }) => {
  const focusKey = useScheduleColumnFocus(scheduleId);
  const model = useStore(hostModel);
  const fields = useMemo(() => fieldsForSources(def.sources), [def.sources]);
  const sources = def.sources;
  const choicesOf = (key: string): string[] => fieldValueChoices(model, sources, key);
  const has = (k: string) => fields.some((f) => f.key === k);

  // ---- filter
  const firstField =
    (has('element') && (sources.length > 1 || (sources.length === 1 && sources[0] === 'opening')) ? 'element' : undefined) ??
    (has('level') ? 'level' : undefined) ??
    (has('name') ? 'name' : undefined) ??
    fields[0]?.key ??
    'name';
  const newCondition = (): ScheduleCondition => ({ field: firstField, op: scheduleField(firstField)?.type === 'number' ? 'gt' : 'is', value: '' });
  const setCond = (path: [number] | [number, number], next: ScheduleCondition | null) => {
    const conditions = def.conditions.map((c) => (isConditionGroup(c) ? { ...c, conditions: [...c.conditions] } : c));
    if (path.length === 1) {
      if (next) conditions[path[0]] = next;
      else conditions.splice(path[0], 1);
    } else {
      const g = conditions[path[0]] as ScheduleConditionGroup;
      if (next) g.conditions[path[1]] = next;
      else g.conditions.splice(path[1], 1);
      if (g.conditions.length === 0) conditions.splice(path[0], 1);
    }
    commit({ ...def, conditions });
  };
  const condCount = def.conditions.reduce((n, c) => n + (isConditionGroup(c) ? c.conditions.length : 1), 0);
  const condRow = (c: ScheduleCondition, path: [number] | [number, number]) => {
    const f = scheduleField(c.field);
    const ops = opsForField(f);
    const n = path.map((x) => x + 1).join('.');
    const unset = opTakesValue(c.op) && !(c.value ?? '').trim();
    return (
      <div
        className={`sb-cond sb-cond-full${unset ? ' sb-cond-unset' : ''}`}
        key={path.join('.')}
        role="group"
        aria-label={`Condition ${n}`}
        title={unset ? 'Not filtering yet: pick a value' : undefined}
      >
        <FieldSelect
          value={c.field}
          fields={fields}
          sources={sources}
          label={`Condition ${n} field`}
          onChange={(k) => {
            const nf = scheduleField(k);
            const op: ScheduleOp = opsForField(nf).includes(c.op) ? c.op : nf?.type === 'number' ? 'gt' : 'is';
            setCond(path, { field: k, op, value: nf?.type === f?.type ? c.value : '' });
          }}
        />
        <select
          value={c.op}
          aria-label={`Condition ${n} operator`}
          title="Operator"
          className="sb-op"
          onChange={(e) => setCond(path, { ...c, op: e.target.value as ScheduleOp })}
        >
          {ops.map((o) => (
            <option key={o} value={o}>
              {SCHEDULE_OP_LABELS[o]}
            </option>
          ))}
        </select>
        {opTakesValue(c.op) ? (
          <ValueControl
            key={`${path.join('.')}|${c.field}|${c.op}|${condCount}`}
            field={f}
            op={c.op}
            value={c.value ?? ''}
            choices={choicesOf(c.field)}
            label={`Condition ${n} value`}
            onCommit={(v) => setCond(path, { ...c, value: v })}
          />
        ) : (
          <span className="sb-novalue" />
        )}
        <RowDel label="Remove condition" onClick={() => setCond(path, null)} />
      </div>
    );
  };
  const groupMatch = (value: 'all' | 'any', label: string, onChange: (m: 'all' | 'any') => void) => (
    <select value={value} aria-label={label} title={label} className="sb-match" onChange={(e) => onChange(e.target.value as 'all' | 'any')}>
      <option value="all">All of</option>
      <option value="any">Any of</option>
    </select>
  );
  const nConds = def.conditions.length;

  // ---- columns
  const moveColumn = (i: number, by: -1 | 1) => {
    const columns = [...def.columns];
    const j = i + by;
    if (j < 0 || j >= columns.length) return;
    [columns[i], columns[j]] = [columns[j], columns[i]];
    commit({ ...def, columns });
  };
  const setHeading = (key: string, text: string) => {
    const label = scheduleField(key)?.label ?? key;
    const headings = { ...(def.headings ?? {}) };
    const v = text.trim();
    if (!v || v === label) delete headings[key];
    else headings[key] = v;
    if ((def.headings?.[key] ?? '') === (headings[key] ?? '')) return;
    const d: ScheduleDefinition = { ...def, headings };
    if (!Object.keys(headings).length) delete d.headings;
    commit(d);
  };
  const unused = fields.filter((f) => !def.columns.includes(f.key));
  const addCount = () => commit({ ...def, columns: [...def.columns, 'count'] });

  // ---- sort and group
  const sort = def.sort ?? [];
  const setSort = (next: NonNullable<ScheduleDefinition['sort']>) => {
    const d: ScheduleDefinition = { ...def, sort: next };
    if (!next.length) delete d.sort;
    commit(d);
  };
  const hasSums = def.columns.some((k) => scheduleField(k)?.agg === 'sum');
  const nextSortField = ['level', 'name', 'mark', 'number'].find((k) => has(k) && !sort.some((s) => s.field === k)) ?? fields[0]?.key;

  return (
    <>
      <PropCard title="Filter" icon="filter">
        {nConds >= 2 && (
          <label className="settings-field">
            <span>Match</span>
            <select value={def.match} aria-label="Match" title="Match" onChange={(e) => commit({ ...def, match: e.target.value as 'all' | 'any' })}>
              <option value="all">All</option>
              <option value="any">Any</option>
            </select>
          </label>
        )}
        {def.conditions.map((c, i) =>
          isConditionGroup(c) ? (
            <div className="sb-group" key={`g${i}`} role="group" aria-label={`Group ${i + 1}`}>
              <div className="sb-match-row">
                {groupMatch(c.match, `Group ${i + 1} match`, (match) => {
                  const conditions = [...def.conditions];
                  conditions[i] = { ...c, match };
                  commit({ ...def, conditions });
                })}
                <span className="muted">in this group</span>
              </div>
              {c.conditions.map((x, j) => condRow(x, [i, j]))}
              <button
                type="button"
                className="settings-subaction"
                onClick={() => {
                  const conditions = [...def.conditions];
                  conditions[i] = { ...c, conditions: [...c.conditions, newCondition()] };
                  commit({ ...def, conditions });
                }}
              >
                + Condition
              </button>
            </div>
          ) : (
            condRow(c, [i])
          ),
        )}
        <div className="sb-actions">
          {nConds === 0 && <span className="sb-empty-line">{everyLine(sources)}</span>}
          <button type="button" className="settings-subaction" onClick={() => commit({ ...def, conditions: [...def.conditions, newCondition()] })}>
            + Condition
          </button>
          {nConds >= 2 && (
            <button
              type="button"
              className="settings-subaction"
              title="A bracketed set of conditions with its own All / Any"
              onClick={() =>
                commit({ ...def, conditions: [...def.conditions, { match: def.match === 'all' ? 'any' : 'all', conditions: [newCondition()] }] })
              }
            >
              {def.match === 'all' ? '+ Or group' : '+ And group'}
            </button>
          )}
        </div>
      </PropCard>
      <PropCard title="Columns" icon="grid">
        {def.columns.map((k, i) => (
          <ColumnRow
            key={k}
            k={k}
            i={i}
            heading={def.headings?.[k]}
            count={def.columns.length}
            focused={focusKey === k}
            onFocusRow={() => setScheduleColumnFocus({ scheduleId, key: k })}
            onMove={moveColumn}
            onRename={setHeading}
            onRemove={() => commit({ ...def, columns: def.columns.filter((x) => x !== k) })}
          />
        ))}
        {unused.length > 0 && (
          <label className="settings-field">
            <span>Add</span>
            <FieldSelect
              value=""
              fields={unused}
              sources={sources}
              label="Add column"
              none="Column…"
              onChange={(key) => key && commit({ ...def, columns: [...def.columns, key] })}
            />
          </label>
        )}
      </PropCard>
      <PropCard title="Sort and group" icon="layers">
        <label className="settings-field">
          <span>Group by</span>
          <FieldSelect
            value={def.groupBy ?? ''}
            fields={fields}
            sources={sources}
            label="Group by"
            none="None"
            onChange={(k) => {
              const d = { ...def };
              if (k) d.groupBy = k;
              else {
                delete d.groupBy;
                delete d.subtotals;
              }
              commit(d);
            }}
          />
        </label>
        {def.groupBy && hasSums && (
          <label className="settings-field" title="A subtotal row closes each group">
            <span>Subtotals</span>
            <input
              type="checkbox"
              checked={!!def.subtotals}
              onChange={(e) => {
                const d = { ...def };
                if (e.target.checked) d.subtotals = true;
                else delete d.subtotals;
                commit(d);
              }}
            />
          </label>
        )}
        {sort.map((s, i) => (
          <div className="sb-sort" key={`s${i}`} role="group" aria-label={`Sort ${i + 1}`}>
            <FieldSelect
              value={s.field}
              fields={fields}
              sources={sources}
              label={`Sort ${i + 1} field`}
              onChange={(field) => setSort(sort.map((x, j) => (j === i ? { ...x, field } : x)))}
            />
            <button
              type="button"
              className="param-del"
              aria-pressed={!!s.desc}
              aria-label={s.desc ? 'Descending' : 'Ascending'}
              title={s.desc ? 'Descending' : 'Ascending'}
              onClick={() => setSort(sort.map((x, j) => (j === i ? (x.desc ? { field: x.field } : { field: x.field, desc: true }) : x)))}
            >
              {s.desc ? '↓' : '↑'}
            </button>
            <RowDel label="Remove sort" onClick={() => setSort(sort.filter((_, j) => j !== i))} />
          </div>
        ))}
        <div className="sb-actions">
          {sort.length === 0 && <span className="sb-empty-line">Default order</span>}
          {sort.length < 3 && nextSortField && (
            <button type="button" className="settings-subaction" onClick={() => setSort([...sort, { field: nextSortField }])}>
              + Sort
            </button>
          )}
        </div>
        <label className="settings-field rail-stack" title="Merge alike: rows equal in every shown column become one; Qty counts them">
          <span>Rows</span>
          <select
            value={def.itemize === false ? 'merge' : 'each'}
            aria-label="Rows"
            onChange={(e) => {
              const d = { ...def };
              if (e.target.value === 'merge') {
                d.itemize = false;
                if (!def.columns.includes('count')) d.columns = [...def.columns, 'count'];
              } else delete d.itemize;
              commit(d);
            }}
          >
            <option value="each">One per element</option>
            <option value="merge">Merge alike (Qty)</option>
          </select>
        </label>
        {hasSums ? (
          <label className="settings-field" title="A total row closes the table">
            <span>Total row</span>
            <input
              type="checkbox"
              checked={!!def.totals}
              onChange={(e) => {
                const d = { ...def };
                if (e.target.checked) d.totals = true;
                else delete d.totals;
                commit(d);
              }}
            />
          </label>
        ) : (
          <div className="sb-actions">
            <span className="sb-empty-line">Totals need Qty, Area or Length</span>
            <button type="button" className="settings-subaction" title="Add a Qty column" onClick={addCount}>
              + Qty
            </button>
          </div>
        )}
      </PropCard>
    </>
  );
};

/** One column of the Columns card: its letter, its printed heading (double-click or F2 renames), move and remove. */
const ColumnRow = ({
  k,
  i,
  heading,
  count,
  focused,
  onFocusRow,
  onMove,
  onRename,
  onRemove,
}: {
  k: string;
  i: number;
  heading: string | undefined;
  count: number;
  /** The table's header click points here: the row highlights and scrolls into view. */
  focused: boolean;
  onFocusRow: () => void;
  onMove: (i: number, by: -1 | 1) => void;
  onRename: (key: string, text: string) => void;
  onRemove: () => void;
}) => {
  const f = scheduleField(k);
  const label = f?.label ?? k;
  const shown = heading ?? label;
  const [editing, setEditing] = useState(false);
  const cancelled = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);
  useEffect(() => {
    if (focused) rowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focused]);
  const finish = (text: string) => {
    setEditing(false);
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    onRename(k, text);
  };
  return (
    <div
      ref={rowRef}
      className={`sb-col${focused ? ' on' : ''}`}
      role="group"
      aria-label={`Column ${columnLetter(i)} ${shown}`}
      aria-current={focused || undefined}
      tabIndex={editing ? -1 : 0}
      onFocus={(e) => e.target === e.currentTarget && onFocusRow()}
      onKeyDown={(e) => {
        if (e.key === 'F2' && !editing) {
          e.preventDefault();
          setEditing(true);
        }
      }}
    >
      <span className="sb-col-letter">{columnLetter(i)}</span>
      <span className="sb-col-name" title={f ? fieldPickLabel(f) : k} onDoubleClick={() => setEditing(true)}>
        {editing ? (
          <input
            ref={inputRef}
            type="text"
            defaultValue={shown}
            placeholder={label}
            aria-label={`Column ${columnLetter(i)} heading`}
            autoFocus
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              else if (e.key === 'Escape') {
                cancelled.current = true;
                (e.target as HTMLInputElement).blur();
              }
            }}
            onBlur={(e) => finish(e.target.value)}
          />
        ) : (
          shown
        )}
      </span>
      <ArrowBtn label="↑" title="Move up (earlier column)" disabled={i === 0} onClick={() => onMove(i, -1)} />
      <ArrowBtn label="↓" title="Move down (later column)" disabled={i === count - 1} onClick={() => onMove(i, 1)} />
      <RowDel
        label="Remove column"
        title={count === 1 ? 'A schedule keeps one column' : 'Remove column'}
        disabled={count === 1}
        onClick={() => count > 1 && onRemove()}
      />
    </div>
  );
};
