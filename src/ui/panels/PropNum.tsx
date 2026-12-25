import { NumberInput } from '../NumberInput';

/**
 * Rows of a Properties card: one number, or a line of on/off switches. Shared
 * by the tool / element cards (ToolProperties.tsx) and the stair builders'
 * parameter panels (ui/stairs).
 */

/** One row of on/off switches, each a labelled checkbox. */
export const Checks = ({
  items,
}: {
  items: readonly { label: string; checked: boolean; onChange: (on: boolean) => void; title?: string }[];
}) => (
  <div className="settings-field prop-checks">
    {items.map((it) => (
      <label
        key={it.label}
        title={it.title}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 3, cursor: 'pointer', whiteSpace: 'nowrap' }}
      >
        <input type="checkbox" checked={it.checked} onChange={(e) => it.onChange(e.target.checked)} />
        {it.label}
      </label>
    ))}
  </div>
);

/** One numeric row, committed on Enter or blur. `value` null shows the placeholder; clearing the field reports null when `nullable`. */
export const Num = ({
  label,
  value,
  onChange,
  step = 10,
  unit = 'mm',
  placeholder,
  title,
  nullable = false,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  step?: number;
  unit?: string;
  placeholder?: string;
  title?: string;
  nullable?: boolean;
}) => (
  <div className="settings-field" title={title}>
    <span>{label}</span>
    <span className="prop-num">
      <NumberInput
        aria-label={label}
        value={value === null ? null : Math.round(value * 100) / 100}
        exact={value}
        step={step}
        placeholder={placeholder}
        onCommit={onChange}
        onCommitEmpty={nullable ? () => onChange(null) : undefined}
      />
      {unit && <span className="prop-num-u">{unit}</span>}
    </span>
  </div>
);
