/**
 * Floating **Links** editor (Options ▸ Links). Lists active parallel-offset
 * links and exposes a detail editor for the selected link: reference/dependent,
 * distance/parameter assignment, flip side, and break link.
 */
import { useStore } from '@state/store';
import { linkDistance, parameterOriginSuffix } from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';

export const LinksWindow = ({ onClose }: { onClose: () => void }) => {
  const model = useStore((s) => s.model);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const selectedLinkId = useStore((s) => s.selectedLinkId);
  const selectLink = useStore((s) => s.selectLink);
  const flipLinkSide = useStore((s) => s.flipLinkSide);
  const breakLink = useStore((s) => s.breakLink);
  const assignLinkParameter = useStore((s) => s.assignLinkParameter);
  const setLinkDistance = useStore((s) => s.setLinkDistance);

  const links = Object.values(model.links);
  const selected = selectedLinkId ? model.links[selectedLinkId] : undefined;
  const parameters = Object.values(model.parameters);

  return (
    <FloatingPalette
      title="Links"
      storageKey="cadd.linksWindow.rect"
      defaultRect={{ x: 420, y: 200, w: 320, h: 320 }}
      onClose={onClose}
    >
      {links.length === 0 && <p className="muted">No links yet.</p>}
      <ul className="link-list">
        {links.map((l) => (
          <li
            key={l.id}
            className={`link-item${selectedLinkId === l.id ? ' active' : ''}`}
            onClick={() => selectLink(l.id)}
          >
            <span>{`↔ ${l.referenceEdgeId} -> ${l.dependentEdgeId}`}</span>
            <span className="muted small">{Math.round(linkDistance(model, l))} mm</span>
          </li>
        ))}
      </ul>

      {selected && (
        <div className="link-detail">
          <h3>Selected Link</h3>
          <div className="kv">
            <span>Type</span>
            <span>{selected.type === 'rigidOffset' ? 'Rigid Offset' : 'Parallel Offset'}</span>
          </div>
          <div className="kv"><span>Reference</span><span>{selected.referenceEdgeId}</span></div>
          <div className="kv"><span>Dependent</span><span>{selected.dependentEdgeId}</span></div>
          {selected.type === 'parallelOffset' && (
            <div className="kv"><span>Side</span><span>{selected.side}</span></div>
          )}
          <div className="field-row">
            <label htmlFor="link-param">Distance</label>
            <select
              id="link-param"
              value={selected.distanceParameterId ?? ''}
              onChange={(e) => assignLinkParameter(selected.id, e.target.value || null)}
            >
              <option value="">Fixed ({Math.round(linkDistance(model, selected))} mm)</option>
              {parameters.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {parameterOriginSuffix(p, activeSpaceId, (id) => spaces[id]?.name)} ({p.value} {p.unit})
                </option>
              ))}
            </select>
          </div>
          {!selected.distanceParameterId && !selected.distanceVariable && (
            <div className="field-row">
              <label htmlFor="link-dist">Fixed (mm)</label>
              <NumberInput
                id="link-dist"
                min={0}
                value={Math.round(linkDistance(model, selected))}
                exact={linkDistance(model, selected)}
                onCommit={(n) => setLinkDistance(selected.id, n)}
              />
            </div>
          )}
          <div className="btn-row">
            {selected.type === 'parallelOffset' && (
              <button onClick={() => flipLinkSide(selected.id)}>Flip Side</button>
            )}
            <button className="danger" onClick={() => breakLink(selected.id)}>
              Break Link
            </button>
          </div>
        </div>
      )}
    </FloatingPalette>
  );
};
