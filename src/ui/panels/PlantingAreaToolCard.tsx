/** Properties of the next planting area (v124): its kind. The layer and renovation rows come in as children. */
import type { ReactNode } from 'react';
import { useStore } from '@state/store';
import { PropCard } from './PropCard';
import { PlantingKindRow } from './kinds/PlantingAreaPanel';

export const PlantingAreaToolCard = ({ children }: { children?: ReactNode }) => {
  const kind = useStore((s) => s.toolDefaults.plantingArea.kind);
  const set = useStore((s) => s.setToolDefaults);
  return (
    <PropCard title="New planting area" icon="plantingArea">
      <PlantingKindRow value={kind} onChange={(k) => set('plantingArea', { kind: k })} />
      {children}
    </PropCard>
  );
};
