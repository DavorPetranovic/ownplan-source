/**
 * Properties of a planting area (v124): its kind, what grows there and how
 * tall; the finer values of the recipe under More; then its layer and its
 * renovation status. The recipe is what the file holds, the plants are worked
 * out from it.
 */
import {
  PLANTING_AREA_KINDS,
  PLANTING_KIND_LABEL,
  RENOVATION_STATUSES,
  grassDropoff,
  plantingAreaM2,
  type PlantingArea,
  type PlantingAreaKind,
  type RenovationStatus,
} from '@core/index';
import { useStore } from '@state/store';
import type { PlantingAreaPatch } from '@state/slices/plantingAreas';
import { NumberInput } from '../../NumberInput';
import { PlantMixTable } from '../PlantMixTable';
import { PropCard } from '../PropCard';
import { Num } from '../PropNum';
import { StandsOnRow } from '../StandsOnRow';
import { LayerOptions, RENO_LABELS } from './shared';
import type { KindPanelEntry, KindPanelProps } from './types';

const DEG = 180 / Math.PI;

/** The Kind row, of an area and of the tool. */
export const PlantingKindRow = ({ value, onChange }: { value: PlantingAreaKind | ''; onChange: (k: PlantingAreaKind) => void }) => (
  <label className="settings-field">
    <span>Kind</span>
    <select aria-label="Kind" value={value} onChange={(e) => onChange(e.target.value as PlantingAreaKind)}>
      {value === '' && <option value="">Mixed</option>}
      {PLANTING_AREA_KINDS.map((k) => (
        <option key={k} value={k}>
          {PLANTING_KIND_LABEL[k]}
        </option>
      ))}
    </select>
  </label>
);

/** A share of 0..1, typed in per cent. */
const Share = ({ label, value, title, onChange }: { label: string; value: number | undefined; title?: string; onChange: (v: number) => void }) => (
  <Num label={label} title={title} value={(value ?? 0) * 100} unit="%" step={5} onChange={(v) => v !== null && onChange(Math.min(100, Math.max(0, v)) / 100)} />
);

const BladeHeight = ({ height, onChange }: { height: [number, number] | undefined; onChange: (h: [number, number]) => void }) => {
  const [lo, hi] = height ?? [30, 50];
  return (
    <div className="settings-field">
      <span>Height</span>
      <span className="prop-num prop-range">
        <NumberInput aria-label="Lowest height" value={lo} step={10} onCommit={(v) => v > 0 && onChange([v, Math.max(v, hi)])} />
        <span className="prop-num-u">to</span>
        <NumberInput aria-label="Highest height" value={hi} step={10} onCommit={(v) => v > 0 && onChange([Math.min(v, lo), v])} />
        <span className="prop-num-u">mm</span>
      </span>
    </div>
  );
};

const More = ({ area: a, set }: { area: PlantingArea; set: (p: PlantingAreaPatch) => void }) => {
  const mow = a.mow ?? { width: 500, angle: 0, strength: 0 };
  const setMow = (p: Partial<typeof mow>) => {
    const next = { ...mow, ...p };
    set({ mow: next.strength > 0 ? next : undefined });
  };
  return (
    <details className="rail-more">
      <summary>More</summary>
      {a.kind !== 'plants' && <Share label="Cover" title="Share of a full growth of grass" value={a.cover ?? 1} onChange={(cover) => set({ cover })} />}
      {a.kind === 'meadow' && (
        <>
          <Share label="Flowers" value={a.flowers} onChange={(flowers) => set({ flowers })} />
          <Share label="Seed heads" value={a.seedHeads} onChange={(seedHeads) => set({ seedHeads })} />
        </>
      )}
      <Share label="Dryness" value={a.dryness} onChange={(dryness) => set({ dryness })} />
      {a.kind === 'lawn' && (
        <>
          <Share label="Mowing stripes" value={mow.strength} onChange={(strength) => setMow({ strength })} />
          {a.mow && (
            <>
              <Num label="Stripe width" value={mow.width} step={50} onChange={(v) => v !== null && v > 0 && setMow({ width: v })} />
              <Num label="Stripe direction" value={mow.angle * DEG} unit="°" step={5} onChange={(v) => v !== null && setMow({ angle: v / DEG })} />
            </>
          )}
        </>
      )}
      <Num
        label="Soft edge"
        title={a.kind !== 'plants' ? 'Negative extends grass outside the outline. Positive sets the automatic fade width.' : undefined}
        value={a.edgeSoftness ?? 0}
        step={50}
        onChange={(v) => v !== null && set({ edgeSoftness: v })}
      />
      {a.kind !== 'plants' && (
        <Num
          label="Dropoff"
          title="Width of the fade in height and density. Use 0 for a sharp edge or clear for automatic."
          value={a.edgeDropoff ?? null}
          nullable
          placeholder={`Auto (${grassDropoff(a)})`}
          step={25}
          onChange={(v) => (v === null || v >= 0) && set({ edgeDropoff: v ?? undefined })} />
      )}
      <Share label="Bare patches" value={a.barePatches} onChange={(barePatches) => set({ barePatches })} />
      <Share label="Leaf litter" value={a.leafLitter} onChange={(leafLitter) => set({ leafLitter })} />
      <label className="settings-field">
        <span>Ground</span>
        <select aria-label="Ground" value={a.ground ?? 'grass'} onChange={(e) => set({ ground: e.target.value as PlantingArea['ground'] })}>
          <option value="grass">Grass</option>
          <option value="bed">Bed</option>
          <option value="none">None</option>
        </select>
      </label>
      <StandsOnRow rec={a} value={a.standsOn} onChange={(standsOn) => set({ standsOn })} />
      <Num label="Seed" title="The same seed places the plants the same way" value={a.seed} unit="" step={1} onChange={(v) => v !== null && set({ seed: Math.round(v) })} />
    </details>
  );
};

const PlantingAreaPanel = ({ id, slot }: KindPanelProps) => {
  const a = useStore((s) => s.model.plantingAreas?.[id]);
  const update = useStore((s) => s.updatePlantingAreas);
  const remove = useStore((s) => s.deletePlantingArea);
  if (!a) return null;
  const set = (patch: PlantingAreaPatch) => update([id], patch);

  switch (slot) {
    case 'name':
      return (
        <input
          type="text"
          className="prop-head-name"
          aria-label="Name"
          title="Name"
          key={`${a.id}:${a.name}`}
          defaultValue={a.name}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v && v !== a.name) set({ name: v });
            else e.target.value = a.name;
          }}
        />
      );
    case 'head':
      return (
        <PropCard title="Planting area" icon="plantingArea">
          <PlantingKindRow value={a.kind} onChange={(kind) => set({ kind })} />
          <div className="settings-field">
            <span>Area</span>
            <span>{plantingAreaM2(a).toFixed(1)} m²</span>
          </div>
          {a.kind !== 'plants' && <BladeHeight height={a.height} onChange={(height) => set({ height })} />}
          {a.kind !== 'lawn' && (
            <>
              <PlantMixTable
                mix={a.mix ?? []}
                onChange={(mix) => set({ mix, ...(a.density === undefined ? { density: a.kind === 'meadow' ? 0.5 : 4 } : {}) })}
              />
              {!!a.mix?.length && <Num label="Density" value={a.density ?? 0} unit="/m²" step={0.5} onChange={(density) => density !== null && set({ density })} />}
            </>
          )}
          <More area={a} set={set} />
          <label className="settings-field">
            <span>Layer</span>
            <select aria-label="Layer" value={a.layerId ?? ''} onChange={(e) => set({ layerId: e.target.value || undefined })}>
              <option value="">No layer</option>
              <LayerOptions />
            </select>
          </label>
          <label className="settings-field">
            <span>Renovation</span>
            <select aria-label="Renovation" value={a.renovation ?? 'existing'} onChange={(e) => set({ renovation: e.target.value as RenovationStatus })}>
              {RENOVATION_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {RENO_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
        </PropCard>
      );
    case 'actions':
      return (
        <div className="settings-actions">
          <button className="settings-subaction danger" onClick={() => remove(id)}>
            Delete planting area
          </button>
        </div>
      );
    default:
      return null;
  }
};

export const plantingAreaPanel: KindPanelEntry = {
  Panel: PlantingAreaPanel,
  slots: (m, id) => (m.plantingAreas?.[id] ? ['name', 'head', 'actions'] : []),
  summary: (m, id) => (m.plantingAreas?.[id] ? '1 planting area' : null),
};
