/** Properties of a swept solid and of a lofted solid. */
import { planDisplaySettable, type Id, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { PropCard } from '../PropCard';
import { PlanDisplayField } from './shared';
import type { KindPanelEntry, KindPanelProps, PanelCtx } from './types';

/** A sweep or loft shows Plan display (v105) on a model plan, not as a group member (it follows the group). */
const showsPlanDisplay = (m: SceneModel, id: Id, ctx: PanelCtx): boolean => !ctx.isEditorSpace && planDisplaySettable(m, id);

const SweepPanel = ({ id, slot }: KindPanelProps) => {
  const sweep = useStore((s) => s.model.sweeps[id]);
  const renameSweep = useStore((s) => s.renameSweep);
  const deleteSweep = useStore((s) => s.deleteSweep);
  if (!sweep) return null;
  if (slot === 'name')
    return (
      <input
        type="text"
        className="prop-head-name"
        aria-label="Name"
        title="Name"
        key={sweep.id}
        defaultValue={sweep.name}
        onBlur={(e) => renameSweep(sweep.id, e.target.value)}
      />
    );
  if (slot === 'displayTail') return <PlanDisplayField ids={[sweep.id]} />;
  if (slot === 'actions')
    return (
      <div className="settings-actions">
        <button className="settings-subaction danger" onClick={() => deleteSweep(sweep.id)}>
          Delete sweep
        </button>
      </div>
    );
  return null;
};

export const sweepPanel: KindPanelEntry = {
  Panel: SweepPanel,
  slots: (m, id, ctx) => (m.sweeps[id] ? (showsPlanDisplay(m, id, ctx) ? ['name', 'displayTail', 'actions'] : ['name', 'actions']) : []),
  summary: (m, id) => (m.sweeps[id] ? '1 sweep' : null),
};

const LoftPanel = ({ id, slot }: KindPanelProps) => {
  const loft = useStore((s) => s.model.lofts[id]);
  const renameLoft = useStore((s) => s.renameLoft);
  const deleteLoft = useStore((s) => s.deleteLoft);
  if (!loft) return null;
  switch (slot) {
    case 'name':
      return (
        <input
          type="text"
          className="prop-head-name"
          aria-label="Name"
          title="Name"
          key={loft.id}
          defaultValue={loft.name}
          onBlur={(e) => renameLoft(loft.id, e.target.value)}
        />
      );
    case 'head':
      return (
        <PropCard title="Loft" icon="region">
          <label className="settings-field">
            <span>Sections</span>
            <span>{loft.sectionProfileIds.length}</span>
          </label>
        </PropCard>
      );
    case 'displayTail':
      return <PlanDisplayField ids={[loft.id]} />;
    case 'actions':
      return (
        <div className="settings-actions">
          <button className="settings-subaction danger" onClick={() => deleteLoft(loft.id)}>
            Delete loft
          </button>
        </div>
      );
    default:
      return null;
  }
};

export const loftPanel: KindPanelEntry = {
  Panel: LoftPanel,
  slots: (m, id, ctx) => (m.lofts[id] ? (showsPlanDisplay(m, id, ctx) ? ['name', 'head', 'displayTail', 'actions'] : ['name', 'head', 'actions']) : []),
  summary: (m, id) => (m.lofts[id] ? '1 loft' : null),
};
