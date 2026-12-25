/**
 * Heads-up banner for the link-reassignment step that follows an edge split.
 * The split turns one edge into two halves; any link that pointed at the
 * original edge must be reassigned to one of those halves. This banner names
 * the current task and the user clicks a highlighted half in the plan to assign
 * it. Skip keeps the current half; Cancel ends the flow (links stay as-is).
 */

import { useStore } from '@state/store';

export const ReassignControls = () => {
  const reassign = useStore((s) => s.reassign);
  const skipReassign = useStore((s) => s.skipReassign);
  const cancelReassign = useStore((s) => s.cancelReassign);

  if (!reassign) return null;

  const total = reassign.tasks.length;
  const task = reassign.tasks[reassign.index];
  if (!task) return null;

  return (
    <div className="reassign-hud">
      <div className="reassign-hud-row">
        <strong>Reassign links</strong>
        <span className="muted small">
          {reassign.index + 1} of {total}
        </span>
      </div>
      <div className="small">
        Click a highlighted half to set the <strong>{task.role}</strong> edge of{' '}
        <code>{task.linkId}</code>.
      </div>
      <div className="reassign-hud-actions">
        <button onClick={skipReassign}>Skip</button>
        <button className="subtle" onClick={cancelReassign}>
          Cancel
        </button>
      </div>
    </div>
  );
};
