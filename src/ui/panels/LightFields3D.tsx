/**
 * The light of a 3D style in the 3D Styles window: realistic light with its
 * sun, clouds and exposure, the rest of it under More, and the screen effects.
 * The caller says where an edit goes: a named style (saved with the project)
 * or the global default (this browser).
 */
import {
  DEFAULT_SUN_3D,
  EFFECTS_3D,
  EXPOSURE_STOPS,
  LIGHT_SOURCES_3D,
  TONE_MAPPINGS_3D,
  resolveLight3d,
  type Effects3D,
  type LightSource3D,
  type StyleLight3D,
  type ToneMapping3D,
} from '@core/index';
import { useStore } from '@state/store';
import { GestureRange } from '../GestureInput';
import { Num } from './PropNum';

const SOURCE_LABELS: Record<LightSource3D, string> = { sky: 'Sky', studio: 'Studio' };
const TONE_LABELS: Record<ToneMapping3D, string> = { aces: 'Film', agx: 'Soft', neutral: 'Neutral' };
const EFFECT_LABELS: Record<Effects3D, string> = { off: 'Off', ao: 'Corner shading', 'ao-ssr': 'Corner shading and reflections' };

const pad2 = (n: number) => String(n).padStart(2, '0');
const timeOf = (hour: number): string => {
  const min = Math.min(1439, Math.round(hour * 60));
  return `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
};

const Choice = <T extends string>({
  label,
  title,
  value,
  all,
  labels,
  onPick,
}: {
  label: string;
  title?: string;
  value: T;
  all: readonly T[];
  labels: Record<T, string>;
  onPick: (v: T) => void;
}) => (
  <label className="settings-field">
    <span title={title}>{label}</span>
    <select value={value} onChange={(e) => onPick(e.target.value as T)}>
      {all.map((k) => (
        <option key={k} value={k}>
          {labels[k]}
        </option>
      ))}
    </select>
  </label>
);

const Slider = ({
  label,
  title,
  gestureKey,
  value,
  min,
  max,
  step,
  word,
  onValue,
}: {
  label: string;
  title?: string;
  gestureKey: string;
  value: number;
  min: number;
  max: number;
  step: number;
  word: string;
  onValue: (v: number) => void;
}) => (
  <label className="settings-field">
    <span title={title}>{label}</span>
    <span className="settings-inline">
      <GestureRange gestureKey={gestureKey} aria-label={label} min={min} max={max} step={step} value={value} onValue={onValue} />
      <span className="muted small">{word}</span>
    </span>
  </label>
);

const percent = (v: number): string => `${Math.round(v * 100)} %`;

export const LightFields3D = ({ id, light, onChange }: { id: string; light: StyleLight3D | undefined; onChange: (patch: StyleLight3D) => void }) => {
  const l = resolveLight3d(light);
  const today = useStore((s) => s.solar.date);
  const { when } = l;
  const effects = <Choice label="Effects" value={l.effects} all={EFFECTS_3D} labels={EFFECT_LABELS} onPick={(v) => onChange({ effects: v })} />;
  return (
    <>
      <label className="settings-field">
        <span title="Daylight or studio light with a sky, sharp sun shadows and exposure">Realistic light</span>
        <input type="checkbox" checked={l.on} onChange={(e) => onChange({ on: e.target.checked })} />
      </label>
      {l.on && (
        <>
          <Choice
            label="Sun"
            title="The sun of the project's site, or one that stands still"
            value={when ? 'real' : 'fixed'}
            all={['real', 'fixed'] as const}
            labels={{ real: 'Date and time', fixed: 'Fixed' }}
            onPick={(v) => onChange({ when: v === 'real' ? { date: { ...today }, hour: 15 } : undefined })}
          />
          {when ? (
            <>
              <label className="settings-field">
                <span>Date</span>
                <input
                  type="date"
                  value={`${String(when.date.year).padStart(4, '0')}-${pad2(when.date.month)}-${pad2(when.date.day)}`}
                  onChange={(e) => {
                    const [year, month, day] = e.target.value.split('-').map(Number);
                    if (year && month && day) onChange({ when: { ...when, date: { year, month, day } } });
                  }}
                />
              </label>
              <Slider
                label="Time"
                gestureKey={`light3d-hour:${id}`}
                min={0}
                max={24}
                step={0.25}
                value={when.hour}
                word={timeOf(when.hour)}
                onValue={(hour) => onChange({ when: { ...when, hour } })}
              />
            </>
          ) : (
            <>
              <Num
                label="Direction"
                title="Degrees clockwise from the top of the plan"
                unit="°"
                step={5}
                value={Math.round(l.sun.azimuth)}
                onChange={(v) => onChange({ sun: { ...l.sun, azimuth: v ?? DEFAULT_SUN_3D.azimuth } })}
              />
              <Num
                label="Height"
                title="Degrees above the horizon"
                unit="°"
                step={5}
                value={Math.round(l.sun.altitude)}
                onChange={(v) => onChange({ sun: { ...l.sun, altitude: v ?? DEFAULT_SUN_3D.altitude } })}
              />
            </>
          )}
          {l.source === 'sky' && (
            <Slider label="Clouds" gestureKey={`light3d-clouds:${id}`} min={0} max={1} step={0.05} value={l.clouds} word={percent(l.clouds)} onValue={(clouds) => onChange({ clouds })} />
          )}
          <Slider
            label="Exposure"
            title="Stops brighter or darker than the automatic exposure"
            gestureKey={`light3d-exposure:${id}`}
            min={-EXPOSURE_STOPS}
            max={EXPOSURE_STOPS}
            step={0.1}
            value={l.exposure}
            word={`${l.exposure > 0 ? '+' : ''}${l.exposure.toFixed(1)}`}
            onValue={(exposure) => onChange({ exposure })}
          />
          <details className="rail-more">
            <summary>More</summary>
            <Choice label="Surroundings" value={l.source} all={LIGHT_SOURCES_3D} labels={SOURCE_LABELS} onPick={(source) => onChange({ source })} />
            <Choice
              label="Contrast"
              title="How bright light turns into screen colours"
              value={l.toneMapping}
              all={TONE_MAPPINGS_3D}
              labels={TONE_LABELS}
              onPick={(toneMapping) => onChange({ toneMapping })}
            />
            <label className="settings-field">
              <span title="Polish every floor and slab top, whatever its material's finish (Materials window)">All floors glossy</span>
              <input type="checkbox" checked={l.glossy} onChange={(e) => onChange({ glossy: e.target.checked })} />
            </label>
            {l.source === 'sky' && (
              <label className="settings-field">
                <span title="Walls and floors pass daylight on, and the camera opens up indoors. In trial: some rooms come out too dark">Room light</span>
                <input type="checkbox" checked={l.roomLight} onChange={(e) => onChange({ roomLight: e.target.checked })} />
              </label>
            )}
            <Slider
              label="Glow"
              title="Light around very bright spots"
              gestureKey={`light3d-bloom:${id}`}
              min={0}
              max={1}
              step={0.05}
              value={l.bloom}
              word={percent(l.bloom)}
              onValue={(bloom) => onChange({ bloom })}
            />
            {effects}
          </details>
        </>
      )}
      {!l.on && effects}
    </>
  );
};
