/** Properties of a placed revolve (lathe solid). */
import { NumberInput } from '../../NumberInput';
import { LEVEL_0_ID, planDisplaySettable, parameterOriginSuffix, type Parameter, type RenovationStatus } from '@core/index';
import { useStore } from '@state/store';
import { PropCard } from '../PropCard';
import { VariablesSection } from '../VariablesSection';
import { LayerOptions, LevelOptions, PlanDisplayField, RenoOptions } from './shared';
import { hasVisibleVars, type KindPanelEntry, type KindPanelProps, type PanelSlot } from './types';

const RevolvePanel = ({ id, slot, ctx }: KindPanelProps) => {
  const model = useStore((s) => s.model);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const renameRevolve = useStore((s) => s.renameRevolve);
  const setRevolveSweep = useStore((s) => s.setRevolveSweep);
  const setRevolveSweepParameter = useStore((s) => s.setRevolveSweepParameter);
  const setRevolveLevel = useStore((s) => s.setRevolveLevel);
  const setRevolveBaseOffset = useStore((s) => s.setRevolveBaseOffset);
  const setRevolveLayer = useStore((s) => s.setRevolveLayer);
  const setRevolveRenovation = useStore((s) => s.setRevolveRenovation);
  const deleteRevolve = useStore((s) => s.deleteRevolve);
  const revolve = model.revolves[id];
  if (!revolve) return null;
  // Parameters are project-global (v58): name each by its origin Space relative to this one.
  const paramLabel = (p: Parameter) => p.name + parameterOriginSuffix(p, activeSpaceId, (sid) => spaces[sid]?.name);

  switch (slot) {
    case 'name':
      return (
        <input
          type="text"
          className="prop-head-name"
          aria-label="Name"
          title="Name"
          key={revolve.id}
          defaultValue={revolve.name}
          onBlur={(e) => renameRevolve(revolve.id, e.target.value)}
        />
      );
    case 'head':
      return (
        <PropCard title="Revolve" icon="rotate">
          <label className="settings-field">
            <span>Sweep °</span>
            <NumberInput
              disabled={!!revolve.sweepAngleParameterId}
              value={Math.round((revolve.sweepAngle * 180) / Math.PI)}
              exact={(revolve.sweepAngle * 180) / Math.PI}
              onCommit={(deg) => setRevolveSweep(revolve.id, (deg * Math.PI) / 180)}
            />
          </label>
          <label className="settings-field">
            <span>Sweep param</span>
            <select
              value={revolve.sweepAngleParameterId ?? ''}
              onChange={(e) => setRevolveSweepParameter(revolve.id, e.target.value || null)}
            >
              <option value="">Fixed</option>
              {Object.values(model.parameters)
                .filter((p) => p.kind === 'angle')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {paramLabel(p)}
                  </option>
                ))}
            </select>
          </label>
        </PropCard>
      );
    case 'position':
      return (
        <>
          {!ctx.isEditorSpace && (
            <label className="settings-field">
              <span>Home storey</span>
              <select value={revolve.levelId ?? LEVEL_0_ID} onChange={(e) => setRevolveLevel(revolve.id, e.target.value)}>
                <LevelOptions />
              </select>
            </label>
          )}
          <label className="settings-field">
            <span>Height offset</span>
            <NumberInput
              value={Math.round(revolve.baseOffset ?? 0)}
              exact={revolve.baseOffset ?? 0}
              step={50}
              title="Base relative to the home storey (mm; +up, −down) — the whole lathe shifts"
              onCommit={(v) => setRevolveBaseOffset(revolve.id, v)}
            />
          </label>
        </>
      );
    case 'displayTail':
      return (
        <>
          <label className="settings-field">
            <span>Renovation</span>
            <select
              value={revolve.renovation ?? 'existing'}
              onChange={(e) => setRevolveRenovation(revolve.id, e.target.value as RenovationStatus)}
            >
              <RenoOptions />
            </select>
          </label>
          <label className="settings-field">
            <span>Layer</span>
            <select
              value={revolve.layerId ?? ''}
              title="Organizational layer — hiding the layer hides this revolve"
              onChange={(e) => setRevolveLayer(revolve.id, e.target.value || null)}
            >
              <option value="">No layer</option>
              <LayerOptions />
            </select>
          </label>
          {/* A group member follows its group (v108: a placed object carries the setting). */}
          {!ctx.isEditorSpace && planDisplaySettable(model, revolve.id) && <PlanDisplayField ids={[revolve.id]} />}
        </>
      );
    case 'tail':
      return (
        <PropCard title="Variables" icon="labels">
          <VariablesSection owner={{ kind: 'revolve', id: revolve.id }} hideTitle />
        </PropCard>
      );
    case 'actions':
      return (
        <div className="settings-actions">
          <button className="settings-subaction danger" onClick={() => deleteRevolve(revolve.id)}>
            Delete revolve
          </button>
        </div>
      );
    default:
      return null;
  }
};

export const revolvePanel: KindPanelEntry = {
  Panel: RevolvePanel,
  slots: (m, id) => {
    const r = m.revolves[id];
    if (!r) return [];
    const out: PanelSlot[] = ['name', 'head', 'position', 'displayTail', 'actions'];
    if (hasVisibleVars(r.variables)) out.push('tail');
    return out;
  },
  summary: (m, id) => (m.revolves[id] ? '1 revolve' : null),
};
