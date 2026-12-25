/**
 * A material's finish, folded under its row in the Materials window: a preset
 * (matte to mirror) and the numbers it stands for, and the surface properties
 * of v122 (clear coat, reflection strength, glow, glass tint).
 */
import {
  FINISH_PRESETS,
  finishPatchOf,
  finishPreset,
  finishPresetOf,
  surfaceValue,
  SURFACE_FIELDS,
  type SurfaceField,
  type SurfaceMaterial,
} from '@core/index';
import { GestureRange } from '../GestureInput';

const percent = (v: number): string => `${Math.round(v * 100)}%`;

const SURFACE_ROWS: { key: SurfaceField; label: string; hint: string; show?: (m: SurfaceMaterial) => boolean }[] = [
  { key: 'clearCoat', label: 'Clear coat', hint: 'A clear layer on top: lacquer, car paint, glazing' },
  { key: 'clearCoatRoughness', label: 'Coat roughness', hint: 'How dull the clear layer is', show: (m) => !!m.clearCoat },
  { key: 'reflection', label: 'Reflection', hint: 'How strongly it reflects; 100% is what the finish gives' },
  { key: 'glow', label: 'Glow', hint: 'Shines in its own colour: a light fitting, a sign' },
  { key: 'tint', label: 'Glass tint', hint: 'How far the glass colours what is behind it', show: (m) => (m.opacity ?? 1) < 1 && !m.cloth },
];

const Slider = ({ id, label, hint, value, max = 1, onValue }: { id: string; label: string; hint?: string; value: number; max?: number; onValue: (v: number) => void }) => (
  <label className="settings-field mat-finish">
    <span title={hint}>{label}</span>
    <GestureRange gestureKey={id} aria-label={label} min={0} max={max} step={0.01} value={value} onValue={(v) => onValue(Math.round(v * 100) / 100)} />
    <span className="muted small">{percent(value)}</span>
  </label>
);

export const MaterialFinishFields = ({ mat, onChange }: { mat: SurfaceMaterial; onChange: (patch: Partial<Omit<SurfaceMaterial, 'texture'>>) => void }) => {
  const preset = finishPresetOf(mat);
  return (
    <details className="mat-product">
      <summary>{`Finish · ${preset?.label ?? 'Custom'}`}</summary>
      <label className="settings-field mat-finish">
        <span>Finish</span>
        <select
          aria-label="Finish"
          value={preset?.id ?? ''}
          onChange={(e) => {
            const p = finishPreset(e.target.value);
            if (p) onChange(finishPatchOf(p));
          }}
        >
          {!preset && <option value="">Custom</option>}
          {/* Cloth is a choice between glass and a curtain: an opaque material has none to make. */}
          {FINISH_PRESETS.filter((p) => !p.cloth || mat.cloth || (mat.opacity ?? 1) < 1).map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <Slider id={`material-roughness:${mat.id}`} label="Roughness" value={mat.roughness} onValue={(roughness) => onChange({ roughness })} />
      <Slider id={`material-metalness:${mat.id}`} label="Metalness" value={mat.metalness} onValue={(metalness) => onChange({ metalness })} />
      {SURFACE_ROWS.filter((r) => !r.show || r.show(mat)).map(({ key, label, hint }) => (
        <Slider
          key={key}
          id={`material-${key}:${mat.id}`}
          label={label}
          hint={hint}
          max={SURFACE_FIELDS[key].max}
          value={mat[key] ?? SURFACE_FIELDS[key].none}
          onValue={(v) => onChange({ [key]: surfaceValue(key, v) })}
        />
      ))}
    </details>
  );
};
