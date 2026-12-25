/**
 * The values of a lamp (v126): what the Lamp tool places next and what a placed
 * one has, in one set of rows. Only the rows its kind reads show.
 */
import { LAMP_KINDS, type LampKind } from '@core/index';
import type { LampToolDefaults } from '@state/slices/lampDefaults';
import { Num } from './PropNum';

const DEG = 180 / Math.PI;

export const LAMP_KIND_OPTIONS: readonly { id: LampKind; name: string }[] = LAMP_KINDS.map((id) => ({ id, name: { point: 'Point', spot: 'Spot', line: 'Line' }[id] }));

const turned = (rad: number): number => (((rad * DEG) % 360) + 360) % 360;

export const LampRows = ({ value: v, onChange }: { value: LampToolDefaults; onChange: (patch: Partial<LampToolDefaults>) => void }) => (
  <>
    <label className="settings-field">
      <span>Kind</span>
      <select aria-label="Kind" value={v.kind} onChange={(e) => onChange({ kind: e.target.value as LampKind })}>
        {LAMP_KIND_OPTIONS.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
    <Num label="Height" title="Above its storey" value={v.height} step={100} onChange={(x) => x !== null && onChange({ height: x })} />
    <Num label="Output" unit="lm" value={v.output} step={100} onChange={(x) => x !== null && onChange({ output: x })} />
    <Num label="Temperature" title="2700 K is warm, 4000 K neutral, 6500 K daylight" unit="K" value={v.temperature} step={100} onChange={(x) => x !== null && onChange({ temperature: x })} />
    {v.kind === 'spot' && (
      <>
        <Num label="Spot angle" unit="°" step={5} value={v.angle * DEG} onChange={(x) => x !== null && x > 0 && x <= 170 && onChange({ angle: x / DEG })} />
        <Num label="Tilt" title="0 points down, 180 points up" unit="°" step={5} value={v.tilt * DEG} onChange={(x) => x !== null && x >= 0 && x <= 180 && onChange({ tilt: x / DEG })} />
      </>
    )}
    {v.kind === 'line' && <Num label="Length" value={v.length} step={100} onChange={(x) => x !== null && onChange({ length: x })} />}
    {v.kind !== 'point' && <Num label="Rotation" unit="°" step={5} value={turned(v.rotation)} onChange={(x) => x !== null && onChange({ rotation: x / DEG })} />}
  </>
);
