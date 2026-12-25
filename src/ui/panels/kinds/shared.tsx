/** Small pieces several per-kind Properties panels share. */
import { useState } from 'react';
import type { Id, PlanDisplay, RenovationStatus } from '@core/index';
import { RENOVATION_STATUSES, orderedLayers, orderedLevels, planDisplayCarrierOf, planDisplayRulesSummary } from '@core/index';
import { useStore } from '@state/store';
import { PlanDisplayRulesDialog } from '../PlanDisplayRulesDialog';

/** Display names for the three renovation statuses (shared with the multi panel). */
export const RENO_LABELS: Record<RenovationStatus, string> = {
  existing: 'Existing',
  demolition: 'Demolition',
  proposed: 'Proposed',
};

/** The renovation options of a select. */
export const RenoOptions = () => (
  <>
    {RENOVATION_STATUSES.map((s) => (
      <option key={s} value={s}>
        {RENO_LABELS[s]}
      </option>
    ))}
  </>
);

/** The storeys, in order, as select options. */
export const LevelOptions = () => {
  const model = useStore((s) => s.model);
  return (
    <>
      {orderedLevels(model).map((l) => (
        <option key={l.id} value={l.id}>
          {l.name}
        </option>
      ))}
    </>
  );
};

/** The layers, in order, as select options. */
export const LayerOptions = () => {
  const model = useStore((s) => s.model);
  return (
    <>
      {orderedLayers(model).map((l) => (
        <option key={l.id} value={l.id}>
          {l.name}
        </option>
      ))}
    </>
  );
};

const ADVANCED = '__advanced__';
const MIXED = '__mixed__';

/**
 * How a floor plan draws revolves, sweeps, lofts, imported models or placed
 * objects (v105): follow the plan, always cut, or always their whole
 * projection; `ids` is the element, or every carrier of a multi-selection
 * (one undo step for all, a value that differs reads Mixed). Advanced… opens
 * the per-storey rules (v108); while rules are set the card shows them as one
 * line with Edit rules…, as the Storeys field shows Edit reach….
 */
export const PlanDisplayField = ({ ids }: { ids: Id[] }) => {
  const model = useStore((s) => s.model);
  const setPlanDisplay = useStore((s) => s.setPlanDisplay);
  const [open, setOpen] = useState(false);
  const els = ids.map((id) => planDisplayCarrierOf(model, id)).filter((el) => el !== undefined);
  if (els.length === 0) return null;
  const values = new Set(els.map((el) => el.planDisplay ?? ''));
  const value = values.size === 1 ? [...values][0] : MIXED;
  const ruleKeys = new Set(els.map((el) => JSON.stringify(el.planDisplayRules ?? [])));
  const summary = ruleKeys.size === 1 ? planDisplayRulesSummary(model, els[0].planDisplayRules) : 'Mixed';
  return (
    <>
      <label className="settings-field">
        <span>Plan display</span>
        <select
          aria-label="Plan display"
          value={value}
          title="Projection draws the whole element on plans; storey rules (Advanced…) override it on their storeys"
          onChange={(e) => {
            if (e.target.value === ADVANCED) setOpen(true);
            else setPlanDisplay(ids, (e.target.value || null) as PlanDisplay | null);
          }}
        >
          {value === MIXED && (
            <option value={MIXED} disabled>
              — Mixed —
            </option>
          )}
          <option value="">Follow plan</option>
          <option value="cut">Cut</option>
          <option value="projection">Projection</option>
          <option value={ADVANCED}>Advanced…</option>
        </select>
      </label>
      {summary && (
        <>
          <div className="settings-field">
            <span>By storey</span>
            <span className="pdr-summary" title={summary}>
              {summary}
            </span>
          </div>
          <label className="settings-field">
            <span />
            <button type="button" className="settings-subaction" onClick={() => setOpen(true)}>
              Edit rules…
            </button>
          </label>
        </>
      )}
      {open && <PlanDisplayRulesDialog ids={ids} onClose={() => setOpen(false)} />}
    </>
  );
};
