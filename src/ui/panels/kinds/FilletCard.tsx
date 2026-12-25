/**
 * A selected live fillet arc (v52): the rounded corner whose Radius dropdown
 * (Fixed / Parameters / Variables, the same shape as a link's Distance) drives
 * it. Driving it re-derives the corner with the tangent points sliding along
 * the walls (staying tangent). Picked as an edge, so it sits outside the
 * selection table and the Properties panel draws it for a sole selected edge.
 */
import {
  filletRadius,
  filletVariableOwner,
  linkVariableRecord,
  parameterOriginSuffix,
  type FilletLink,
  type Id,
  type Parameter,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import type { VariableOwner } from '@state/slices/variables';
import { PropCard } from '../PropCard';
import type { PanelCtx } from './types';

/** The live fillet whose arc is the one selected edge, or null. */
export const filletOfEdges = (model: SceneModel, edgeIds: readonly Id[]): FilletLink | null => {
  const sole = edgeIds.length === 1 ? edgeIds[0] : null;
  return sole ? Object.values(model.filletLinks ?? {}).find((f) => f.arcEdgeId === sole) ?? null : null;
};

export const FilletCard = ({ filletId, ctx }: { filletId: Id; ctx: PanelCtx }) => {
  const model = useStore((s) => s.model);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const assignFilletParameter = useStore((s) => s.assignFilletParameter);
  const addVariable = useStore((s) => s.addVariable);
  const deleteVariable = useStore((s) => s.deleteVariable);
  const bindVariable = useStore((s) => s.bindVariable);
  const unbindVariable = useStore((s) => s.unbindVariable);
  const fillet = model.filletLinks?.[filletId];
  if (!fillet) return null;
  const paramLabel = (p: Parameter) => p.name + parameterOriginSuffix(p, activeSpaceId, (sid) => spaces[sid]?.name);
  const parameters = Object.values(model.parameters);

  const filletVarRef = fillet.radiusVariable ?? null;
  const filletVarOwner: VariableOwner | null = filletVarRef
    ? !filletVarRef.ownerId
      ? { kind: 'model' }
      : model.revolves[filletVarRef.ownerId]
        ? { kind: 'revolve', id: filletVarRef.ownerId }
        : model.extrusions[filletVarRef.ownerId]
          ? { kind: 'extrusion', id: filletVarRef.ownerId }
          : null
    : ctx.isEditorSpace
      ? { kind: 'model' }
      : filletVariableOwner(model, fillet);
  const filletVar = (filletVarRef && linkVariableRecord(model, filletVarRef)) || null;
  const filletVarCandidates = filletVarOwner
    ? Object.values(
        (filletVarOwner.kind === 'model'
          ? model.variables
          : filletVarOwner.kind === 'revolve'
            ? model.revolves[filletVarOwner.id]?.variables
            : model.extrusions[filletVarOwner.id]?.variables) ?? {},
      )
    : [];

  return (
    <PropCard title="Fillet" icon="link">
      <label className="settings-field">
        <span>Radius</span>
        <select
          value={filletVar ? `var:${filletVar.id}` : fillet.radiusParameterId ? `param:${fillet.radiusParameterId}` : ''}
          onChange={(e) => {
            const val = e.target.value;
            const b = { target: 'filletRadius' as const, filletId: fillet.id };
            const unbind = () => {
              if (!filletVar || !filletVarOwner) return;
              if (filletVarOwner.kind === 'model' || filletVar.bindings.length > 1) unbindVariable(filletVarOwner, filletVar.id, b);
              else deleteVariable(filletVarOwner, filletVar.id);
            };
            if (val === '') {
              unbind();
              if (fillet.radiusParameterId) assignFilletParameter(fillet.id, null);
            } else if (val.startsWith('param:')) {
              unbind();
              assignFilletParameter(fillet.id, val.slice('param:'.length));
            } else if (val === '__newvar__') {
              if (filletVarOwner) addVariable(filletVarOwner, b, 'Radius');
            } else if (val.startsWith('var:')) {
              if (filletVarOwner) bindVariable(filletVarOwner, val.slice('var:'.length), b);
            }
          }}
        >
          <option value="">Fixed ({Math.round(filletRadius(model, fillet))} mm)</option>
          {parameters.length > 0 && (
            <optgroup label="Parameters">
              {parameters.map((p) => (
                <option key={p.id} value={`param:${p.id}`}>
                  {paramLabel(p)} ({p.value} {p.unit})
                </option>
              ))}
            </optgroup>
          )}
          {filletVarOwner && (
            <optgroup label="Variables">
              {filletVarCandidates.map((v) => (
                <option key={v.id} value={`var:${v.id}`}>
                  {v.name} ({v.value} {v.unit})
                </option>
              ))}
              <option value="__newvar__">+ New variable…</option>
            </optgroup>
          )}
        </select>
      </label>
    </PropCard>
  );
};
