/**
 * The sheet template card's margin rows (`SpaceMaster.margins`): a "Uniform
 * margins" checkbox, then one Margins field (all four sides) while it is
 * checked, or Top, Right, Bottom and Left while it is not. Opens checked when
 * the four sides are equal. Each edit is one `setMasterMargins` (clamped to
 * the page in the store).
 */
import { useState } from 'react';
import { marginsUniform, masterMargins, uniformMarginLimit, type Id, type MasterMargins } from '@core/index';
import { useStore } from '@state/store';
import { Num } from './PropNum';

const SIDES = [
  ['top', 'Top'],
  ['right', 'Right'],
  ['bottom', 'Bottom'],
  ['left', 'Left'],
] as const;

export const TemplateMargins = ({ templateId }: { templateId: Id }) => {
  const master = useStore((s) => s.spaces[templateId]?.master ?? null);
  const m = masterMargins(master);
  const [uniform, setUniform] = useState(() => marginsUniform(m));
  if (!master) return null;
  const set = (next: MasterMargins) => useStore.getState().setMasterMargins(templateId, next);
  // A uniform value is capped at the smaller side limit, so the store never
  // clamps the two axes apart and the one field tells the truth.
  const all = (v: number): MasterMargins => {
    const u = Math.min(Math.max(v, 0), uniformMarginLimit(master.size));
    return { top: u, right: u, bottom: u, left: u };
  };
  // Ticked only while the sides really are equal: a later page-size change
  // can clamp a uniform value apart, and then the four fields show.
  const showUniform = uniform && marginsUniform(m);
  return (
    <>
      <label className="settings-field" title="One value for all four sides">
        <span>Uniform margins</span>
        <input
          type="checkbox"
          aria-label="Uniform margins"
          checked={showUniform}
          onChange={(e) => {
            setUniform(e.target.checked);
            // Turning it on evens the sides out to the top margin (capped to the page).
            if (e.target.checked && !marginsUniform(m)) set(all(m.top));
          }}
        />
      </label>
      {showUniform ? (
        <Num label="Margins" value={m.top} step={1} onChange={(v) => v !== null && set(all(v))} title="Inset of the margin guide from each page edge" />
      ) : (
        SIDES.map(([side, label]) => (
          <Num key={side} label={label} value={m[side]} step={1} onChange={(v) => v !== null && set({ ...m, [side]: v })} />
        ))
      )}
    </>
  );
};
