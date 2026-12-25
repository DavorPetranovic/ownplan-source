/**
 * Properties of a free form (v119): its name, a summary (faces, solid or
 * open) with the Edit action, renovation status, layer and material. With a
 * face of the free form in edit selected, the panel shows that face's area
 * alone; with an edge selected, that edge's length alone.
 */
import { type RenovationStatus, formatArea, formatLength, freeformFaceArea, isClosedSolid } from '@core/index';
import { isFreeformEdge, vec3 } from '@core/freeform';
import { useStore } from '@state/store';
import { PropCard } from '../PropCard';
import { LayerOptions, RenoOptions } from './shared';
import type { KindPanelEntry, KindPanelProps } from './types';

const FreeformPanel = ({ id, slot, ctx }: KindPanelProps) => {
  const freeform = useStore((s) => s.model.freeforms?.[id]);
  const materials = useStore((s) => s.model.materials);
  const editing = useStore((s) => s.freeformEditId === id);
  const updateFreeform = useStore((s) => s.updateFreeform);
  const deleteFreeform = useStore((s) => s.deleteFreeform);
  const enterFreeformEdit = useStore((s) => s.enterFreeformEdit);
  if (!freeform) return null;
  const face = ctx.freeformFace ?? null;
  const edge = ctx.freeformEdge ?? null;
  const edgeEnds = edge && isFreeformEdge(freeform, edge[0], edge[1]) ? ([freeform.vertices[edge[0]], freeform.vertices[edge[1]]] as const) : null;

  switch (slot) {
    case 'name':
      return (
        <input
          type="text"
          className="prop-head-name"
          aria-label="Name"
          title="Name"
          key={freeform.id}
          defaultValue={freeform.name ?? ''}
          onBlur={(e) => updateFreeform(freeform.id, { name: e.target.value })}
        />
      );
    case 'head':
      if (face !== null)
        return (
          <PropCard title="Face" icon="freeform">
            <label className="settings-field">
              <span>Area</span>
              <span>{formatArea(freeformFaceArea(freeform, face))}</span>
            </label>
          </PropCard>
        );
      if (edgeEnds)
        return (
          <PropCard title="Edge" icon="freeform">
            <label className="settings-field">
              <span>Length</span>
              <span>{formatLength(vec3.distance(edgeEnds[0], edgeEnds[1]))}</span>
            </label>
          </PropCard>
        );
      return (
        <PropCard title="Free form" icon="freeform">
          <label className="settings-field">
            <span>Faces</span>
            <span>{freeform.faces.length}</span>
          </label>
          <label className="settings-field">
            <span>Body</span>
            <span>{isClosedSolid(freeform) ? 'Solid' : 'Open'}</span>
          </label>
          {!editing && (
            <div className="settings-actions">
              <button className="settings-subaction" title="Edit its faces in place (also double-click)" onClick={() => enterFreeformEdit(freeform.id)}>
                Edit
              </button>
            </div>
          )}
        </PropCard>
      );
    case 'displayTail':
      return (
        <>
          <label className="settings-field">
            <span>Renovation</span>
            <select
              aria-label="Renovation"
              value={freeform.renovation ?? 'existing'}
              onChange={(e) => updateFreeform(freeform.id, { renovation: e.target.value as RenovationStatus })}
            >
              <RenoOptions />
            </select>
          </label>
          <label className="settings-field">
            <span>Layer</span>
            <select aria-label="Layer" value={freeform.layerId ?? ''} onChange={(e) => updateFreeform(freeform.id, { layerId: e.target.value || null })}>
              <option value="">No layer</option>
              <LayerOptions />
            </select>
          </label>
          <label className="settings-field">
            <span>Material</span>
            <select aria-label="Material" value={freeform.materialId ?? ''} onChange={(e) => updateFreeform(freeform.id, { materialId: e.target.value || null })}>
              <option value="">Default</option>
              {Object.values(materials).map((mat) => (
                <option key={mat.id} value={mat.id}>
                  {mat.name}
                </option>
              ))}
            </select>
          </label>
        </>
      );
    case 'actions':
      return (
        <div className="settings-actions">
          <button className="settings-subaction danger" onClick={() => deleteFreeform(freeform.id)}>
            Delete free form
          </button>
        </div>
      );
    default:
      return null;
  }
};

export const freeformPanel: KindPanelEntry = {
  Panel: FreeformPanel,
  // A selected face or edge shows alone: the free form's own fields come back when it is let go.
  slots: (m, id, ctx) => {
    const ff = m.freeforms?.[id];
    if (!ff) return [];
    const edge = ctx.freeformEdge ?? null;
    const part = (ctx.freeformFace ?? null) !== null || (edge !== null && isFreeformEdge(ff, edge[0], edge[1]));
    return part ? ['head'] : ['name', 'head', 'displayTail', 'actions'];
  },
  summary: (m, id) => (m.freeforms?.[id] ? '1 free form' : null),
};
