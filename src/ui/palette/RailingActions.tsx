/**
 * Palette of a selected **railing** (v95): height, type and baluster spacing
 * in place, then the shared Move / Rotate / Mirror pills (a free railing; a
 * hosted one follows its stair or slab, so its Move is off) and Delete. A railing whose balusters leave a gap over
 * 125 mm shows one warning line. Materials, post spacing, inset and the
 * storey are in Properties (panels/RailingProperties.tsx).
 */
import { RAILING_TYPES, RAILING_TYPE_LABELS, railingBalusterSpacing, railingGapWarning, railingLayout, type RailingType } from '@core/index';
import { useStore } from '@state/store';
import { NumberInput } from '../NumberInput';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills } from './pills';
import { PalHead } from './PalHead';

export const RailingActions = ({ railingId }: { railingId: string }) => {
  const railing = useStore((s) => s.model.railings?.[railingId] ?? null);
  const model = useStore((s) => s.model);
  const updateRailing = useStore((s) => s.updateRailing);
  const deleteRailing = useStore((s) => s.deleteRailing);
  const closePalette = useStore((s) => s.closePalette);
  if (!railing) return null;
  const warning = railingGapWarning(railingLayout(model, railing));
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{railing.name}</span>
      </PalHead>
      {warning && <div className="palette-note warn">{warning}</div>}
      <PalRow>
        <label className="pal-field narrow" title="Height of the top rail (mm); on a stair, above the pitch line">
          <span>H</span>
          <NumberInput aria-label="Height" value={Math.round(railing.height)} exact={railing.height} onCommit={(v) => updateRailing(railing.id, { height: v })} />
        </label>
        <label className="pal-field" title="Type">
          <select aria-label="Type" value={railing.type} onChange={(e) => updateRailing(railing.id, { type: e.target.value as RailingType })}>
            {RAILING_TYPES.map((t) => (
              <option key={t} value={t}>
                {RAILING_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        {railing.type === 'balusters' && (
          <label className="pal-field narrow" title="Baluster centres (mm)">
            <span>@</span>
            <NumberInput
              aria-label="Baluster spacing"
              value={Math.round(railingBalusterSpacing(railing))}
              onCommit={(v) => updateRailing(railing.id, { balusterSpacing: v })}
            />
          </label>
        )}
      </PalRow>
      {!railing.host && <TransformPills />}
      <PalRow>
        {railing.host && <PalBtn icon="move" label="Move" title={`This railing follows its ${railing.host.kind}`} disabled onClick={() => {}} />}
        <PalFill />
        <PalDelete
          label="Delete railing"
          onClick={() => {
            deleteRailing(railing.id);
            closePalette();
          }}
        />
      </PalRow>
    </div>
  );
};
