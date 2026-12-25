/**
 * Properties of the next plant (v124): species, height and spread, and how
 * placed and copied plants vary. Picking a species takes its usual size. The
 * layer and the renovation rows come in as children (ToolProperties.tsx).
 */
import type { ReactNode } from 'react';
import { genericSpecies, plantSpecies, type PlantVary } from '@core/index';
import { useStore } from '@state/store';
import { PropCard } from './PropCard';
import { Num } from './PropNum';
import { SpeciesPicker } from './SpeciesPicker';

const VARY_LABELS: Record<PlantVary, string> = { none: 'None', turn: 'Turn', size: 'Turn and size' };

/** How copies of a plant differ from it: one setting for the tool and every copy. */
export const VaryRow = () => {
  const vary = useStore((s) => s.toolDefaults.plant.vary);
  const set = useStore((s) => s.setToolDefaults);
  return (
    <label className="settings-field">
      <span title="How a placed or copied plant differs from the last one">Vary</span>
      <select aria-label="Vary copies" value={vary} onChange={(e) => set('plant', { vary: e.target.value as PlantVary })}>
        {(Object.keys(VARY_LABELS) as PlantVary[]).map((v) => (
          <option key={v} value={v}>
            {VARY_LABELS[v]}
          </option>
        ))}
      </select>
    </label>
  );
};

export const PlantToolCard = ({ children }: { children?: ReactNode }) => {
  const v = useStore((s) => s.toolDefaults.plant);
  const set = useStore((s) => s.setToolDefaults);
  return (
    <PropCard title="New plant" icon="plant">
      <SpeciesPicker
        value={v.species}
        onChange={(id) => {
          const s = plantSpecies(id) ?? genericSpecies('tree');
          set('plant', { species: s.id, height: s.height[1], spread: s.spread[1] });
        }}
      />
      <Num label="Height" value={v.height} step={500} onChange={(x) => x !== null && set('plant', { height: x })} />
      <Num label="Spread" value={v.spread} step={500} onChange={(x) => x !== null && set('plant', { spread: x })} />
      <VaryRow />
      {children}
    </PropCard>
  );
};
