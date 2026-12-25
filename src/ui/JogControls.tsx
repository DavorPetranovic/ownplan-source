/**
 * Heads-up banner for the jog-connector linking step that can follow a
 * push-pull. When a jog's two neighbouring faces shared no common offset link,
 * the dependent connector was left flat (collinear, zero-thickness return). This
 * banner steps through each such connector and lets the user give it a real
 * thickness by assigning an existing project parameter — or leave it flat.
 */

import { useStore } from '@state/store';
import { parameterOriginSuffix } from '@core/index';

export const JogControls = () => {
  const jog = useStore((s) => s.jog);
  const parameters = useStore((s) => s.model.parameters);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const linkJogParameter = useStore((s) => s.linkJogParameter);
  const skipJog = useStore((s) => s.skipJog);
  const cancelJog = useStore((s) => s.cancelJog);

  if (!jog) return null;
  const total = jog.items.length;
  const params = Object.values(parameters);

  return (
    <div className="reassign-hud">
      <div className="reassign-hud-row">
        <strong>Link jog connector</strong>
        <span className="muted small">
          {jog.index + 1} of {total}
        </span>
      </div>
      <div className="small">
        This jog's faces share no parameter. Assign one to give the return wall a
        thickness, or leave it flat.
      </div>
      <select
        defaultValue=""
        onChange={(e) => {
          if (e.target.value) linkJogParameter(e.target.value);
        }}
      >
        <option value="" disabled>
          Assign parameter…
        </option>
        {params.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {parameterOriginSuffix(p, activeSpaceId, (id) => spaces[id]?.name)} ({p.value} {p.unit})
          </option>
        ))}
      </select>
      <div className="reassign-hud-actions">
        <button onClick={() => linkJogParameter(null)}>Leave flat</button>
        <button onClick={skipJog}>Skip</button>
        <button className="subtle" onClick={cancelJog}>
          Cancel
        </button>
      </div>
    </div>
  );
};
