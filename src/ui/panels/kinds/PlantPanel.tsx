/**
 * Properties of a plant (v124): its species, size, turn and tree number; lean
 * and ground under More; then its layer and its renovation status, which reads
 * Retain / Remove / Proposed as a tree plan says it.
 */
import { RENOVATION_STATUSES, plantName, plantSymbolState, plantTrunk, type RenovationStatus } from '@core/index';
import { useStore } from '@state/store';
import type { PlantPatch } from '@state/slices/planting';
import { PropCard } from '../PropCard';
import { Num } from '../PropNum';
import { SpeciesPicker } from '../SpeciesPicker';
import { VaryRow } from '../PlantToolCard';
import { StandsOnRow } from '../StandsOnRow';
import { LayerOptions } from './shared';
import type { KindPanelEntry, KindPanelProps } from './types';

const DEG = 180 / Math.PI;

const PLANT_STATUS: Record<RenovationStatus, string> = { existing: 'Retain', demolition: 'Remove', proposed: 'Proposed' };

const PlantPanel = ({ id, slot }: KindPanelProps) => {
  const p = useStore((s) => s.model.plants?.[id]);
  const updatePlants = useStore((s) => s.updatePlants);
  const deletePlant = useStore((s) => s.deletePlant);
  if (!p) return null;
  const set = (patch: PlantPatch) => updatePlants([id], patch);
  const turn = ((((p.rotation ?? 0) * DEG) % 360) + 360) % 360;

  switch (slot) {
    case 'name':
      return (
        <input
          type="text"
          className="prop-head-name"
          aria-label="Name"
          title="Name"
          key={`${p.id}:${p.name ?? ''}:${p.speciesId}`}
          defaultValue={p.name ?? ''}
          placeholder={plantName({ ...p, name: undefined })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v !== (p.name ?? '')) set({ name: v || undefined });
          }}
        />
      );
    case 'head':
      return (
        <PropCard title="Plant" icon="plant">
          <SpeciesPicker value={p.speciesId} onChange={(speciesId) => set({ speciesId })} />
          <Num label="Height" value={p.height} step={500} onChange={(v) => v !== null && set({ height: v })} />
          <Num label="Spread" value={p.spread} step={500} onChange={(v) => v !== null && set({ spread: v })} />
          {p.form === 'tree' && (
            <Num label="Trunk" value={p.trunkDiameter ?? null} placeholder={`${plantTrunk(p)}`} nullable onChange={(v) => set({ trunkDiameter: v ?? undefined })} />
          )}
          <Num label="Rotation" value={turn} unit="°" step={5} onChange={(v) => v !== null && set({ rotation: v / DEG || undefined })} />
          <label className="settings-field">
            <span>Mark</span>
            <input
              type="text"
              aria-label="Mark"
              key={`${p.id}:${p.mark ?? ''}`}
              defaultValue={p.mark ?? ''}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v !== (p.mark ?? '')) set({ mark: v || undefined });
              }}
            />
          </label>
          <details className="rail-more">
            <summary>More</summary>
            {plantSymbolState(p) !== 'remove' && (
              <label className="settings-field" title="The crown on plans">
                <span>Fill</span>
                <select aria-label="Fill" value={p.planFill ?? ''} onChange={(e) => set({ planFill: e.target.value === 'none' ? 'none' : undefined })}>
                  <option value="">Default</option>
                  <option value="none">No fill</option>
                </select>
              </label>
            )}
            <Num
              label="Lean"
              value={(p.lean?.angle ?? 0) * DEG}
              unit="°"
              step={1}
              onChange={(v) => v !== null && Math.abs(v) < 90 && set({ lean: v ? { angle: v / DEG, direction: p.lean?.direction ?? 0 } : undefined })}
            />
            {p.lean && (
              <Num label="Lean towards" value={p.lean.direction * DEG} unit="°" step={5} onChange={(v) => v !== null && set({ lean: { angle: p.lean!.angle, direction: v / DEG } })} />
            )}
            <StandsOnRow rec={p} value={p.ground} onChange={(ground) => set({ ground })} />
            <Num label="Base offset" value={p.baseOffset ?? 0} step={50} onChange={(v) => v !== null && set({ baseOffset: v || undefined })} />
            <VaryRow />
          </details>
          <label className="settings-field">
            <span>Layer</span>
            <select aria-label="Layer" value={p.layerId ?? ''} onChange={(e) => set({ layerId: e.target.value || undefined })}>
              <option value="">No layer</option>
              <LayerOptions />
            </select>
          </label>
          <label className="settings-field">
            <span>Renovation</span>
            <select aria-label="Renovation" value={p.renovation ?? 'existing'} onChange={(e) => set({ renovation: e.target.value as RenovationStatus })}>
              {RENOVATION_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {PLANT_STATUS[s]}
                </option>
              ))}
            </select>
          </label>
        </PropCard>
      );
    case 'actions':
      return (
        <div className="settings-actions">
          <button className="settings-subaction danger" onClick={() => deletePlant(id)}>
            Delete plant
          </button>
        </div>
      );
    default:
      return null;
  }
};

export const plantPanel: KindPanelEntry = {
  Panel: PlantPanel,
  slots: (m, id) => (m.plants?.[id] ? ['name', 'head', 'actions'] : []),
  summary: (m, id) => (m.plants?.[id] ? '1 plant' : null),
};
