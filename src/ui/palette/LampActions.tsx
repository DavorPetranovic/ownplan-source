/**
 * Palette of a selected **lamp** (v126): the shared Move / Rotate / Mirror
 * pills and Delete. Its values are in Properties (panels/kinds/LampPanel.tsx).
 */
import { lampName } from '@core/index';
import { useStore } from '@state/store';
import { PalRow, PalFill, PalDelete, TransformPills } from './pills';
import { PalHead } from './PalHead';

export const LampActions = ({ lampId }: { lampId: string }) => {
  const lamp = useStore((s) => s.model.lamps?.[lampId] ?? null);
  const deleteLamp = useStore((s) => s.deleteLamp);
  const closePalette = useStore((s) => s.closePalette);
  if (!lamp) return null;
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{lampName(lamp)}</span>
      </PalHead>
      <TransformPills />
      <PalRow>
        <PalFill />
        <PalDelete
          label="Delete lamp"
          onClick={() => {
            deleteLamp(lampId);
            closePalette();
          }}
        />
      </PalRow>
    </div>
  );
};
