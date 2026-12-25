/**
 * Palette of a selected **plant** (v124): the shared Move / Rotate / Mirror
 * pills and Delete. Its values are in Properties (panels/kinds/PlantPanel.tsx).
 */
import { plantName } from '@core/index';
import { useStore } from '@state/store';
import { PalRow, PalFill, PalDelete, TransformPills } from './pills';
import { PalHead } from './PalHead';

export const PlantActions = ({ plantId }: { plantId: string }) => {
  const plant = useStore((s) => s.model.plants?.[plantId] ?? null);
  const deletePlant = useStore((s) => s.deletePlant);
  const closePalette = useStore((s) => s.closePalette);
  if (!plant) return null;
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{plantName(plant)}</span>
      </PalHead>
      <TransformPills />
      <PalRow>
        <PalFill />
        <PalDelete
          label="Delete plant"
          onClick={() => {
            deletePlant(plantId);
            closePalette();
          }}
        />
      </PalRow>
    </div>
  );
};
