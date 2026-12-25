/**
 * Palette of a selected **free form** (v119): Edit opens it in place (as a
 * double-click in 3D does), then the shared Move / Rotate / Mirror pills and
 * Delete. Its name, layer, renovation status and material are in Properties
 * (panels/kinds/FreeformPanel.tsx).
 */
import { useStore } from '@state/store';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills } from './pills';
import { PalHead } from './PalHead';

export const FreeformActions = ({ freeformId }: { freeformId: string }) => {
  const freeform = useStore((s) => s.model.freeforms?.[freeformId] ?? null);
  const enterFreeformEdit = useStore((s) => s.enterFreeformEdit);
  const deleteFreeform = useStore((s) => s.deleteFreeform);
  const closePalette = useStore((s) => s.closePalette);
  if (!freeform) return null;
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{freeform.name || 'Free form'}</span>
      </PalHead>
      <TransformPills />
      <PalRow>
        <PalBtn icon="open" label="Edit" title="Edit its faces in place (also double-click)" onClick={() => enterFreeformEdit(freeformId)} />
        <PalFill />
        <PalDelete
          label="Delete free form"
          onClick={() => {
            deleteFreeform(freeformId);
            closePalette();
          }}
        />
      </PalRow>
    </div>
  );
};
