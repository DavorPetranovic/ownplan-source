/**
 * Plan display by storey (v108, Dev Note 54795db2): the editable rule list
 * behind Properties > Display > Plan display > Advanced... Each row is one
 * storey or a storey range (From, To) with Cut or Projection; the first row
 * whose range holds a plan's storey wins, other storeys use the plain Plan
 * display. Every add, edit, reorder and delete is one undo step
 * (`setPlanDisplayRules`), written at once like the view preset dialog; the
 * rows follow the slab type layer list (up, down, remove).
 */
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { orderedLevels, planDisplayCarrierOf, type Id, type PlanDisplay, type PlanDisplayRule } from '@core/index';
import { useStore } from '@state/store';
import '../navigator/viewPresetDialog.css';
import './planDisplayRules.css';

const DISPLAY_LABEL: Record<PlanDisplay, string> = { cut: 'Cut', projection: 'Projection' };

export const PlanDisplayRulesDialog = ({ ids, onClose }: { ids: Id[]; onClose: () => void }) => {
  const model = useStore((s) => s.model);
  const activeLevelId = useStore((s) => s.activeLevelId);
  const setRules = useStore((s) => s.setPlanDisplayRules);
  const sheetRef = useRef<HTMLDivElement>(null);
  const first = ids.map((id) => planDisplayCarrierOf(model, id)).find(Boolean);
  const rules: PlanDisplayRule[] = first?.planDisplayRules ?? [];

  useEffect(() => {
    sheetRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);

  if (!first) return null;
  const write = (next: PlanDisplayRule[]) => setRules(ids, next);
  const patch = (i: number, p: Partial<PlanDisplayRule>) => {
    const r: PlanDisplayRule = { ...rules[i], ...p };
    if (!r.toLevelId || r.toLevelId === r.fromLevelId) delete r.toLevelId;
    write(rules.map((x, j) => (j === i ? r : x)));
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...rules];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    write(next);
  };
  const add = () => {
    const at = model.levels[activeLevelId] ? activeLevelId : Object.keys(model.levels)[0];
    write([...rules, { fromLevelId: at, display: first.planDisplay === 'projection' ? 'cut' : 'projection' }]);
  };
  const levelOptions = orderedLevels(model).map((l) => (
    <option key={l.id} value={l.id}>
      {l.name}
    </option>
  ));
  const plain = first.planDisplay ? DISPLAY_LABEL[first.planDisplay] : 'Follow plan';

  return createPortal(
    <div className="cmd-palette-backdrop" onPointerDown={onClose}>
      <div
        ref={sheetRef}
        className="vpd-sheet pdr-sheet"
        role="dialog"
        aria-label="Plan display by storey"
        tabIndex={-1}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="vpd-head">
          <b>Plan display by storey</b>
          <span className="vpd-grow" />
          <button type="button" className="vpd-x" title="Close" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        {rules.map((r, i) => (
          <div className="vpd-row pdr-row" key={i} data-rule={i}>
            <select aria-label={`Rule ${i + 1} from storey`} value={r.fromLevelId} onChange={(e) => patch(i, { fromLevelId: e.target.value })}>
              {levelOptions}
            </select>
            <span className="pdr-to">to</span>
            <select
              aria-label={`Rule ${i + 1} to storey`}
              value={r.toLevelId ?? ''}
              onChange={(e) => patch(i, { toLevelId: e.target.value || undefined })}
            >
              <option value="">Same</option>
              {levelOptions}
            </select>
            <select
              aria-label={`Rule ${i + 1} display`}
              value={r.display}
              onChange={(e) => patch(i, { display: e.target.value as PlanDisplay })}
            >
              <option value="cut">Cut</option>
              <option value="projection">Projection</option>
            </select>
            <button type="button" className="param-del" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
              {'↑'}
            </button>
            <button type="button" className="param-del" title="Move down" disabled={i === rules.length - 1} onClick={() => move(i, 1)}>
              {'↓'}
            </button>
            <button type="button" className="param-del danger" title="Remove rule" onClick={() => write(rules.filter((_, j) => j !== i))}>
              {'×'}
            </button>
          </div>
        ))}
        <div className="vpd-row">
          <button type="button" className="param-add-btn" title="Add a storey rule at the bottom" onClick={add}>
            + Rule
          </button>
        </div>
        <div className="vpd-use">Other storeys: {plain}. The first matching rule wins.</div>
      </div>
    </div>,
    document.body,
  );
};
