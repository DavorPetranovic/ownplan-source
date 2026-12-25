/**
 * Form rows over several elements at once: each shows the value the elements
 * share, or "Mixed", and reports the one value to give to all of them. Used by
 * the multi-selection panel and its per-kind fields (MultiKindFields.tsx).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Id } from '@core/index';
import { useStore } from '@state/store';
import { NumberInput } from '../NumberInput';

export const MIXED = '— Mixed —';

/** The shared value across `ids` (via `get`), or a "mixed" flag when they differ. */
export const sharedKey = (ids: readonly Id[], get: (id: Id) => string): { value: string; mixed: boolean } => {
  const set = new Set(ids.map(get));
  if (set.size <= 1) return { value: [...set][0] ?? '', mixed: false };
  return { value: '', mixed: true };
};

/** The one value every item shares (to a thousandth), or null when they differ. */
export const sharedNumber = <T,>(items: readonly T[], get: (item: T) => number): number | null => {
  const vals = items.map(get);
  return vals.length > 0 && vals.every((v) => Math.abs(v - vals[0]) < 1e-3) ? vals[0] : null;
};

/** One collapsible kind row: a header with count, body shown when expanded. */
export const KindGroup = ({
  title,
  count,
  defaultOpen = false,
  children,
}: {
  title: string;
  count: number;
  defaultOpen?: boolean;
  children: ReactNode;
}) => {
  // Until its header is clicked the group follows `defaultOpen`, as the selection grows or shrinks.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? defaultOpen;
  return (
    <section className="panel-section">
      <button type="button" className="panel-section-header" aria-expanded={open} onClick={() => setChosen(!open)}>
        <span className="panel-section-caret" aria-hidden>
          {open ? '▾' : '▸'}
        </span>
        <span className="panel-section-title">{title}</span>
        <span className="muted small" style={{ marginLeft: 'auto' }}>
          {count}
        </span>
      </button>
      {open && <div className="panel-section-body prop-card">{children}</div>}
    </section>
  );
};

/** A labeled <select> that shows a disabled "Mixed" entry when values differ. */
export const AttrSelect = ({
  label,
  value,
  mixed,
  blank,
  options,
  onChange,
}: {
  label: string;
  value: string;
  mixed: boolean;
  blank?: string; // label for the "cleared / inherit" choice (omit when always-set)
  options: readonly { id: string; name: string }[];
  onChange: (value: string) => void;
}) => (
  <label className="settings-field">
    <span>{label}</span>
    <select value={mixed ? '__mixed__' : value} onChange={(e) => onChange(e.target.value)}>
      {mixed && (
        <option value="__mixed__" disabled>
          {MIXED}
        </option>
      )}
      {blank !== undefined && <option value="">{blank}</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  </label>
);

/** A Material select (or another material slot) over several elements. */
export const MaterialAcross = ({
  label = 'Material',
  blank = 'Default',
  values,
  onChange,
}: {
  label?: string;
  blank?: string;
  values: readonly (Id | undefined)[];
  onChange: (id: Id | null) => void;
}) => {
  const materials = useStore((s) => s.model.materials);
  // A material deleted since reads as the default, which is what draws.
  const sk = sharedKey(values.map((v) => (v && materials[v] ? v : '')), (v) => v);
  return <AttrSelect label={label} blank={blank} options={Object.values(materials)} {...sk} onChange={(v) => onChange(v || null)} />;
};

/**
 * A number over several elements: the shared value, or blank with a "Mixed"
 * placeholder. Writes on Enter / blur (not per keystroke), so typing a value
 * into a mixed set is one undo step.
 */
export const NumberAcross = ({
  label,
  value,
  onCommit,
  onCommitEmpty,
  placeholder,
  disabled,
  min,
  step = 10,
  unit,
  title,
}: {
  label: string;
  value: number | null; // null = mixed, or (with a `placeholder`) shared and unset
  onCommit: (v: number) => void;
  onCommitEmpty?: () => void;
  placeholder?: string;
  disabled?: boolean;
  /** Smallest value accepted; a smaller one is dropped and the field re-syncs. */
  min?: number;
  step?: number;
  unit?: string;
  title?: string;
}) => (
  <label className="settings-field" title={title}>
    <span>{label}</span>
    <span className="prop-num">
      <NumberInput
        aria-label={label}
        value={value === null ? null : Math.round(value * 100) / 100}
        exact={value}
        mixed={value === null && placeholder === undefined}
        placeholder={value === null ? placeholder ?? 'Mixed' : undefined}
        min={min}
        step={step}
        disabled={disabled}
        onCommit={(v) => (min === undefined || v >= min) && onCommit(v)}
        onCommitEmpty={onCommitEmpty}
      />
      {unit && <span className="prop-num-u">{unit}</span>}
    </span>
  </label>
);

/** An on / off switch over several elements; a dash when they differ, and a click then turns all of them on. */
export const CheckAcross = ({
  label,
  values,
  title,
  onChange,
}: {
  label: string;
  values: readonly boolean[];
  title?: string;
  onChange: (on: boolean) => void;
}) => {
  const ref = useRef<HTMLInputElement>(null);
  const all = values.every(Boolean);
  const mixed = !all && values.some(Boolean);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = mixed;
  }, [mixed]);
  return (
    <label className="settings-field" title={title}>
      <span>{label}</span>
      <input ref={ref} type="checkbox" aria-label={label} checked={all} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
};

/** A text over several elements; written on Enter / blur when it was changed. */
export const TextAcross = ({
  label,
  value,
  mixed,
  onCommit,
}: {
  label: string;
  value: string;
  mixed: boolean;
  onCommit: (v: string) => void;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = draft.trim();
    setDraft(null);
    if (mixed ? v !== '' : v !== value) onCommit(v);
  };
  return (
    <label className="settings-field">
      <span>{label}</span>
      <input
        type="text"
        aria-label={label}
        value={draft ?? value}
        placeholder={mixed ? 'Mixed' : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          else if (e.key === 'Escape' && draft !== null) {
            setDraft(null);
            e.stopPropagation();
          }
        }}
      />
    </label>
  );
};
