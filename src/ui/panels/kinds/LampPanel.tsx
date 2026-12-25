/**
 * Properties of a lamp (v126): on or off, its kind with the values that kind
 * reads, its mark, then its layer and its renovation status.
 */
import { LAMP_KIND_LABEL, lampAngle, lampLength, type RenovationStatus } from '@core/index';
import { useStore } from '@state/store';
import type { LampPatch } from '@state/slices/lamps';
import { LampRows } from '../LampRows';
import { PropCard } from '../PropCard';
import { Checks } from '../PropNum';
import { LayerOptions, RenoOptions } from './shared';
import type { KindPanelEntry, KindPanelProps } from './types';

const LampPanel = ({ id, slot }: KindPanelProps) => {
  const l = useStore((s) => s.model.lamps?.[id]);
  const updateLamps = useStore((s) => s.updateLamps);
  const deleteLamp = useStore((s) => s.deleteLamp);
  if (!l) return null;
  const set = (patch: LampPatch) => updateLamps([id], patch);

  switch (slot) {
    case 'name':
      return (
        <input
          type="text"
          className="prop-head-name"
          aria-label="Name"
          title="Name"
          key={`${l.id}:${l.name ?? ''}:${l.kind}`}
          defaultValue={l.name ?? ''}
          placeholder={LAMP_KIND_LABEL[l.kind]}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v !== (l.name ?? '')) set({ name: v || undefined });
          }}
        />
      );
    case 'head':
      return (
        <PropCard title="Lamp" icon="lamp">
          <Checks items={[{ label: 'On', checked: !l.off, onChange: (on) => set({ off: !on }) }]} />
          <LampRows
            value={{
              kind: l.kind,
              height: l.height,
              output: l.output,
              temperature: l.temperature,
              angle: lampAngle(l),
              tilt: l.tilt ?? 0,
              length: lampLength(l),
              rotation: l.rotation ?? 0,
            }}
            onChange={set}
          />
          <label className="settings-field">
            <span>Mark</span>
            <input
              type="text"
              aria-label="Mark"
              key={`${l.id}:${l.mark ?? ''}`}
              defaultValue={l.mark ?? ''}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v !== (l.mark ?? '')) set({ mark: v || undefined });
              }}
            />
          </label>
          <label className="settings-field">
            <span>Layer</span>
            <select aria-label="Layer" value={l.layerId ?? ''} onChange={(e) => set({ layerId: e.target.value || undefined })}>
              <option value="">No layer</option>
              <LayerOptions />
            </select>
          </label>
          <label className="settings-field">
            <span>Renovation</span>
            <select aria-label="Renovation" value={l.renovation ?? 'existing'} onChange={(e) => set({ renovation: e.target.value as RenovationStatus })}>
              <RenoOptions />
            </select>
          </label>
        </PropCard>
      );
    case 'actions':
      return (
        <div className="settings-actions">
          <button className="settings-subaction danger" onClick={() => deleteLamp(id)}>
            Delete lamp
          </button>
        </div>
      );
    default:
      return null;
  }
};

export const lampPanel: KindPanelEntry = {
  Panel: LampPanel,
  slots: (m, id) => (m.lamps?.[id] ? ['name', 'head', 'actions'] : []),
  summary: (m, id) => (m.lamps?.[id] ? '1 lamp' : null),
};
