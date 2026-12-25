/** Below ground: Hidden or Shown, on a section or elevation marker and on its view. */
import { useMemo } from 'react';
import { noGroundReason, type SceneModel, type SectionLine } from '@core/index';

export const BelowGroundField = ({ model, line, onChange }: { model: SceneModel; line: SectionLine; onChange: (hidden: boolean) => void }) => {
  // Read from the terrains and the line alone: an edit elsewhere does not look for the ground again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const none = useMemo(() => noGroundReason(model, line), [model.terrains, line]);
  return (
    <label className="settings-field">
      <span>Below ground</span>
      <select
        aria-label="Below ground"
        disabled={!!none}
        value={none ? '' : line.belowGround ?? 'shown'}
        title={none?.full ?? 'Whether cellars, footings and column feet show under the ground line of the terrain'}
        onChange={(e) => onChange(e.target.value === 'hidden')}
      >
        {none ? <option value="">{none.short}</option> : null}
        <option value="hidden">Hidden</option>
        <option value="shown">Shown</option>
      </select>
    </label>
  );
};
