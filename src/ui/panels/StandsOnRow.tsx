/** What a plant or a planting area stands on: worked out, with the outcome named, or the user's own choice. */
import { useMemo } from 'react';
import { plantingStandsOn, type Plant, type PlantingArea } from '@core/index';
import { useStore } from '@state/store';

type Choice = Plant['ground'];

export const StandsOnRow = ({ rec, value, onChange }: { rec: Plant | PlantingArea; value: Choice; onChange: (v: Choice) => void }) => {
  const model = useStore((s) => s.model);
  const own = useMemo(() => plantingStandsOn(model, 'boundary' in rec ? { ...rec, standsOn: undefined } : { ...rec, ground: undefined }), [model, rec]);
  return (
    <label className="settings-field">
      <span>Stands on</span>
      <select aria-label="Stands on" value={value ?? ''} onChange={(e) => onChange((e.target.value || undefined) as Choice)}>
        <option value="">Auto: {own}</option>
        <option value="drape">Terrain</option>
        <option value="level">Storey</option>
      </select>
    </label>
  );
};
