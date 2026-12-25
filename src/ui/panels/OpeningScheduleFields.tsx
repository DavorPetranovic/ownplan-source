/**
 * The schedule fields of a door or window (v103): frame, glazing, U-value and
 * SHGC. The object editor edits a type's values; an opening's card edits its
 * own overrides, with the type's values as placeholders (blank = the type's).
 */
import type { OpeningScheduleSpec, OpeningSpecPatch } from '@core/index';
import { Num } from './PropNum';

/** A text row that commits on blur or Enter when its value changed; blank reports null. */
export const TextRow = ({
  label,
  value,
  placeholder,
  title,
  onCommit,
}: {
  label: string;
  value: string;
  placeholder?: string;
  title?: string;
  onCommit: (v: string | null) => void;
}) => (
  <label className="settings-field" title={title}>
    <span>{label}</span>
    <input
      type="text"
      aria-label={label}
      key={`${label}-${value}`}
      defaultValue={value}
      placeholder={placeholder}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v !== value) onCommit(v || null);
      }}
    />
  </label>
);

const numText = (v: number | undefined): string | undefined => (v === undefined ? undefined : String(v));

export const OpeningSpecFields = ({
  value,
  inherited,
  onPatch,
}: {
  value: OpeningScheduleSpec | undefined;
  /** The type's values, shown as placeholders (an opening's card). */
  inherited?: OpeningScheduleSpec;
  onPatch: (patch: OpeningSpecPatch) => void;
}) => (
  <>
    <TextRow label="Frame" value={value?.frame ?? ''} placeholder={inherited?.frame} onCommit={(v) => onPatch({ frame: v })} />
    <TextRow
      label="Glazing"
      value={value?.glazing?.type ?? ''}
      placeholder={inherited?.glazing?.type}
      onCommit={(v) => onPatch({ glazingType: v })}
    />
    <Num
      label="U-value"
      unit="W/m²K"
      step={0.1}
      nullable
      value={value?.glazing?.uValue ?? null}
      placeholder={numText(inherited?.glazing?.uValue)}
      onChange={(v) => onPatch({ uValue: v })}
    />
    <Num
      label="SHGC"
      unit=""
      step={0.01}
      nullable
      value={value?.glazing?.shgc ?? null}
      placeholder={numText(inherited?.glazing?.shgc)}
      onChange={(v) => onPatch({ shgc: v })}
    />
  </>
);
