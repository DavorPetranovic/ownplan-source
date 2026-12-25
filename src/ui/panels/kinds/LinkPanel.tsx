/**
 * Properties of an offset link: one Distance dropdown (Fixed, then
 * Parameters, then Variables: the revolve's model table in an editor, the
 * owning solid's instance set elsewhere). A variable wins over a parameter, so
 * picking either clears the other; "+ New variable…" seeds from the current
 * distance so nothing moves.
 */
import { NumberInput } from '../../NumberInput';
import { linkDistance, linkVariableOwner, linkVariableRecord, parameterOriginSuffix, type Parameter } from '@core/index';
import { useStore } from '@state/store';
import type { VariableOwner } from '@state/slices/variables';
import { PropCard } from '../PropCard';
import type { KindPanelEntry, KindPanelProps } from './types';

const LinkPanel = ({ id, slot, ctx }: KindPanelProps) => {
  const model = useStore((s) => s.model);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const assignLinkParameter = useStore((s) => s.assignLinkParameter);
  const setLinkDistance = useStore((s) => s.setLinkDistance);
  const addVariable = useStore((s) => s.addVariable);
  const setVariableValue = useStore((s) => s.setVariableValue);
  const deleteVariable = useStore((s) => s.deleteVariable);
  const bindVariable = useStore((s) => s.bindVariable);
  const unbindVariable = useStore((s) => s.unbindVariable);
  const link = model.links[id];
  if (!link || slot !== 'head') return null;
  const paramLabel = (p: Parameter) => p.name + parameterOriginSuffix(p, activeSpaceId, (sid) => spaces[sid]?.name);
  const parameters = Object.values(model.parameters);

  // Link-distance variable (v47): the link's driving variable + the owner scope
  // it lives in: the editor's model table (ref without ownerId, v48) or a placed
  // solid. With none bound yet, the owner of the DEPENDENT edge is where "Bind
  // to variable…" would create one (null for loose edges).
  const linkVarRef = link.distanceVariable ?? null;
  const linkVarOwner: VariableOwner | null = linkVarRef
    ? !linkVarRef.ownerId
      ? { kind: 'model' }
      : model.revolves[linkVarRef.ownerId]
        ? { kind: 'revolve', id: linkVarRef.ownerId }
        : model.extrusions[linkVarRef.ownerId]
          ? { kind: 'extrusion', id: linkVarRef.ownerId }
          : null
    : ctx.isEditorSpace
      ? { kind: 'model' }
      : linkVariableOwner(model, link);
  const linkVar = (linkVarRef && linkVariableRecord(model, linkVarRef)) || null;
  // Parallel + vertex links take variables; rigid links don't.
  const linkVarCandidates =
    (link.type === 'parallelOffset' || link.type === 'vertexOffset') && linkVarOwner
      ? Object.values(
          (linkVarOwner.kind === 'model'
            ? model.variables
            : linkVarOwner.kind === 'revolve'
              ? model.revolves[linkVarOwner.id]?.variables
              : model.extrusions[linkVarOwner.id]?.variables) ?? {},
        )
      : [];

  return (
    <PropCard title="Link" icon="link">
      <label className="settings-field">
        <span>Distance</span>
        <select
          value={linkVar ? `var:${linkVar.id}` : link.distanceParameterId ? `param:${link.distanceParameterId}` : ''}
          onChange={(e) => {
            const val = e.target.value;
            const unbind = () => {
              if (!linkVar || !linkVarOwner) return;
              // Only this link's binding goes; the variable stays if it
              // drives anything else (or lives in the editor's table).
              const b = { target: 'linkDistance' as const, linkId: link.id };
              if (linkVarOwner.kind === 'model' || linkVar.bindings.length > 1) unbindVariable(linkVarOwner, linkVar.id, b);
              else deleteVariable(linkVarOwner, linkVar.id);
            };
            const binding = { target: 'linkDistance' as const, linkId: link.id };
            if (val === '') {
              unbind();
              if (link.distanceParameterId) assignLinkParameter(link.id, null);
            } else if (val.startsWith('param:')) {
              unbind();
              assignLinkParameter(link.id, val.slice('param:'.length));
            } else if (val === '__newvar__') {
              if (linkVarOwner) addVariable(linkVarOwner, binding, 'Distance');
            } else if (val.startsWith('var:')) {
              if (linkVarOwner) bindVariable(linkVarOwner, val.slice('var:'.length), binding);
            }
          }}
        >
          <option value="">Fixed ({Math.round(linkDistance(model, link))} mm)</option>
          {parameters.length > 0 && (
            <optgroup label="Parameters">
              {parameters.map((p) => (
                <option key={p.id} value={`param:${p.id}`}>
                  {paramLabel(p)} ({p.value} {p.unit})
                </option>
              ))}
            </optgroup>
          )}
          {link.type !== 'rigidOffset' && linkVarOwner && (
            <optgroup label="Variables">
              {linkVarCandidates.map((v) => (
                <option key={v.id} value={`var:${v.id}`}>
                  {v.name} ({v.value} {v.unit})
                </option>
              ))}
              <option value="__newvar__">+ New variable…</option>
            </optgroup>
          )}
        </select>
      </label>
      {/* Fixed state: the distance is a plain number, so let it be typed
          directly (a rigid link rescales its offset vector to the new length). */}
      {!linkVar && !link.distanceParameterId && (
        <label className="settings-field" title="Fixed distance">
          <span>&nbsp;</span>
          <span className="variable-value">
            <NumberInput
              min={0}
              value={Math.round(linkDistance(model, link))}
              exact={linkDistance(model, link)}
              onCommit={(n) => setLinkDistance(link.id, n)}
            />
            <span className="muted small">mm</span>
          </span>
        </label>
      )}
      {/* With a variable driving the distance, its value is editable right
          here: on a placed instance this is the per-copy knob. */}
      {linkVar && linkVarOwner && (
        <label className="settings-field" title="Variable driving this link's distance">
          <span>{linkVar.name}</span>
          <span className="variable-value">
            <NumberInput
              value={linkVar.value}
              onCommit={(v) => setVariableValue(linkVarOwner, linkVar.id, v)}
            />
            <span className="muted small">{linkVar.unit}</span>
          </span>
        </label>
      )}
    </PropCard>
  );
};

export const linkPanel: KindPanelEntry = {
  Panel: LinkPanel,
  slots: (m, id) => (m.links[id] ? ['head'] : []),
  summary: (m, id) => (m.links[id] ? '1 link' : null),
};
