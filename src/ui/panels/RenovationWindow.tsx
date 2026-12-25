/**
 * Floating **Renovation** editor (Options ▸ Renovation…). Master-detail for
 * the renovation filters — what each status does (show / hide / override) —
 * plus the model-wide **Override Styles** table underneath: the look of an
 * overridden status (line / fill / 3D colours + optional line type), defined
 * once and shared by every filter, Archicad-style. The seeded "Existing Plan"
 * filter can be edited but not deleted, so a view always has a safe target.
 */
import { useEffect, useState } from 'react';
import { useStore } from '@state/store';
import {
  DEFAULT_RENO_FILTER_ID,
  RENOVATION_STATUSES,
  type RenovationAction,
} from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { RENO_LABELS } from './SelectionSettingsPanel';
import { GestureColor } from '../GestureInput';

const ACTIONS: { id: RenovationAction; name: string }[] = [
  { id: 'show', name: 'Show' },
  { id: 'hide', name: 'Hide' },
  { id: 'override', name: 'Override' },
];

/** One optional override colour: a picker + a clear button ("as authored" when unset). */
const ColorField = ({
  label,
  value,
  title,
  onChange,
}: {
  label: string;
  value: string | undefined;
  title: string;
  onChange: (v: string | undefined) => void;
}) => (
  <label className="settings-field">
    <span>{label}</span>
    <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
      <GestureColor
        gestureKey={`renovation-color:${title}`}
        className="pen-swatch"
        value={value ?? '#94a3b8'}
        title={value ? title : `${title} — unset (as authored)`}
        onValue={(v) => onChange(v)}
      />
      <button
        className="param-del"
        disabled={!value}
        title="Clear (draw as authored)"
        onClick={() => onChange(undefined)}
      >
        {'×'}
      </button>
    </span>
  </label>
);

export const RenovationWindow = ({ onClose }: { onClose: () => void }) => {
  const filters = useStore((s) => s.model.renovationFilters);
  const styles = useStore((s) => s.model.renovationStyles);
  const lineTypes = useStore((s) => s.model.lineTypes);
  const addRenovationFilter = useStore((s) => s.addRenovationFilter);
  const updateRenovationFilter = useStore((s) => s.updateRenovationFilter);
  const deleteRenovationFilter = useStore((s) => s.deleteRenovationFilter);
  const updateRenovationStyle = useStore((s) => s.updateRenovationStyle);

  const list = Object.values(filters);
  const [selectedId, setSelectedId] = useState<string>(list[0]?.id ?? DEFAULT_RENO_FILTER_ID);
  // Keep the selection valid as filters are added/removed.
  useEffect(() => {
    if (!filters[selectedId]) setSelectedId(Object.keys(filters)[0] ?? DEFAULT_RENO_FILTER_ID);
  }, [filters, selectedId]);

  const f = filters[selectedId];
  const isDefault = f?.id === DEFAULT_RENO_FILTER_ID;

  return (
    <FloatingPalette
      title="Renovation"
      storageKey="cadd.renovationWindow.rect"
      defaultRect={{ x: 340, y: 150, w: 540, h: 480 }}
      minW={440}
      minH={340}
      onClose={onClose}
    >
      <div className="lines-editor">
        {/* Master: the filter list. */}
        <div className="lines-list">
          {list.map((r) => (
            <button
              key={r.id}
              className={`lines-list-item${r.id === selectedId ? ' active' : ''}`}
              onClick={() => setSelectedId(r.id)}
              title={r.name}
            >
              <span className="lines-list-name">{r.name}</span>
            </button>
          ))}
          <button
            className="param-add-btn lines-add"
            onClick={() => setSelectedId(addRenovationFilter())}
            title="Add a renovation filter"
          >
            + Filter
          </button>
        </div>

        {/* Detail: the selected filter's per-status actions + the shared styles. */}
        {f && (
          <div className="lines-detail">
            <label className="settings-field">
              <span>Name</span>
              <input
                type="text"
                key={f.id}
                defaultValue={f.name}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== f.name) updateRenovationFilter(f.id, { name: v });
                  else e.target.value = f.name;
                }}
              />
            </label>

            {RENOVATION_STATUSES.map((s) => (
              <label className="settings-field" key={s}>
                <span>{RENO_LABELS[s]}</span>
                <select
                  value={f.perStatus[s] ?? 'show'}
                  title={`What this filter does with ${RENO_LABELS[s].toLowerCase()} elements`}
                  onChange={(e) =>
                    updateRenovationFilter(f.id, {
                      perStatus: { ...f.perStatus, [s]: e.target.value as RenovationAction },
                    })
                  }
                >
                  {ACTIONS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}

            <label className="settings-field">
              <span />
              <button
                className="param-del danger"
                disabled={isDefault}
                title={isDefault ? 'The default filter cannot be deleted' : 'Delete this filter'}
                onClick={() => deleteRenovationFilter(f.id)}
              >
                Delete filter
              </button>
            </label>

            {/* Override Styles: model-wide, shared by every filter. */}
            <div className="settings-head" style={{ marginTop: 12 }}>
              <span>Override Styles</span>
            </div>
            <p className="muted small">
              The look of a status where a filter says “Override” — one table, shared by all filters.
            </p>
            {RENOVATION_STATUSES.map((s) => {
              const st = styles[s] ?? {};
              return (
                <div key={s} style={{ marginBottom: 8 }}>
                  <div className="muted small" style={{ marginBottom: 2 }}>{RENO_LABELS[s]}</div>
                  <ColorField
                    label="Lines"
                    value={st.color}
                    title={`${RENO_LABELS[s]} linework colour (2D + print)`}
                    onChange={(v) => updateRenovationStyle(s, { color: v })}
                  />
                  <ColorField
                    label="Fill"
                    value={st.fillColor}
                    title={`${RENO_LABELS[s]} 2D fill / poché tint`}
                    onChange={(v) => updateRenovationStyle(s, { fillColor: v })}
                  />
                  <ColorField
                    label="Fill bg"
                    value={st.fillBackground}
                    title={`${RENO_LABELS[s]} 2D fill background (unset: the fill tint colours the background too)`}
                    onChange={(v) => updateRenovationStyle(s, { fillBackground: v })}
                  />
                  <ColorField
                    label="3D"
                    value={st.materialColor}
                    title={`${RENO_LABELS[s]} 3D body tint`}
                    onChange={(v) => updateRenovationStyle(s, { materialColor: v })}
                  />
                  <label className="settings-field">
                    <span>Line type</span>
                    <select
                      value={st.lineTypeId ?? ''}
                      title={`${RENO_LABELS[s]} linework dash override`}
                      onChange={(e) => updateRenovationStyle(s, { lineTypeId: e.target.value || undefined })}
                    >
                      <option value="">As authored</option>
                      {Object.values(lineTypes).map((lt) => (
                        <option key={lt.id} value={lt.id}>
                          {lt.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </FloatingPalette>
  );
};
