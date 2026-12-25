/**
 * Action palette for a selected reference plane (datum) — the object editor's
 * elevation counterpart of {@link LinkActions}. Its **offset** is drivable Fixed /
 * Parameter / Variable (the same idiom as a plan link's distance), and **Link to
 * member** arms the two-click gesture: click a member's top or bottom in the
 * elevation and its face is pinned to this datum, following the datum's value.
 */
import { useStore } from '@state/store';
import { resolvedPlaneOffset, parameterOriginSuffix } from '@core/index';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { NumberInput } from '../NumberInput';
import { PalHead } from './PalHead';

const MODEL = { kind: 'model' } as const;
const AXIS_LABEL: Record<'x' | 'y' | 'z', string> = { z: 'Height (Z)', x: 'X face', y: 'Y face' };

export const DatumActions = ({ planeId }: { planeId: string }) => {
  const model = useStore((s) => s.model);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const setReferencePlaneOffset = useStore((s) => s.setReferencePlaneOffset);
  const assignPlaneParameter = useStore((s) => s.assignPlaneParameter);
  const removeReferencePlane = useStore((s) => s.removeReferencePlane);
  const beginDatumLink = useStore((s) => s.beginDatumLink);
  const datumLinkSource = useStore((s) => s.datumLinkSource);
  const addVariable = useStore((s) => s.addVariable);
  const bindVariable = useStore((s) => s.bindVariable);
  const unbindVariable = useStore((s) => s.unbindVariable);
  const deleteVariable = useStore((s) => s.deleteVariable);
  const setVariableValue = useStore((s) => s.setVariableValue);

  const plane = model.referencePlanes?.[planeId];
  if (!plane) return null;
  const parameters = Object.values(model.parameters);
  const vars = Object.values(model.variables ?? {});
  const boundVar = plane.offsetVariable ? model.variables?.[plane.offsetVariable.varId] : undefined;
  const offset = resolvedPlaneOffset(model, plane);
  const binding = { target: 'planeOffset' as const, planeId };
  const arming = datumLinkSource === planeId;

  const onOffsetSource = (val: string) => {
    const unbind = () => {
      if (!boundVar) return;
      if (boundVar.bindings.length > 1) unbindVariable(MODEL, boundVar.id, binding);
      else deleteVariable(MODEL, boundVar.id);
    };
    if (val === '') {
      unbind();
      if (plane.offsetParameterId) assignPlaneParameter(planeId, null);
    } else if (val.startsWith('param:')) {
      unbind();
      assignPlaneParameter(planeId, val.slice('param:'.length));
    } else if (val === '__newvar__') {
      addVariable(MODEL, binding, plane.name);
    } else if (val.startsWith('var:')) {
      bindVariable(MODEL, val.slice('var:'.length), binding);
    }
  };

  return (
    <div className="palette-body">
      <PalHead><span className="palette-title">⟚ Datum · {plane.name}</span></PalHead>
      <div className="palette-note">
        {AXIS_LABEL[plane.normal]} · {Math.round(offset)} mm
      </div>

      <div className="palette-label">Offset</div>
      <NumberInput
        value={Math.round(offset * 100) / 100}
        exact={offset}
        disabled={!!boundVar || !!plane.offsetParameterId}
        title={boundVar || plane.offsetParameterId ? 'driven' : 'Fixed offset (mm)'}
        onCommit={(v) => setReferencePlaneOffset(planeId, v)}
      />
      <select
        value={boundVar ? `var:${boundVar.id}` : plane.offsetParameterId ? `param:${plane.offsetParameterId}` : ''}
        onChange={(e) => onOffsetSource(e.target.value)}
      >
        <option value="">Fixed ({Math.round(offset)} mm)</option>
        {parameters.length > 0 && (
          <optgroup label="Parameters">
            {parameters.map((p) => (
              <option key={p.id} value={`param:${p.id}`}>
                {p.name}
                {parameterOriginSuffix(p, activeSpaceId, (id) => spaces[id]?.name)} ({p.value} {p.unit})
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label="Variables">
          {vars.map((v) => (
            <option key={v.id} value={`var:${v.id}`}>
              {v.name} ({v.value} {v.unit})
            </option>
          ))}
          <option value="__newvar__">+ New variable…</option>
        </optgroup>
      </select>
      {boundVar && (
        <label className="palette-var-value" title={`Value of ${boundVar.name}`}>
          <span>{boundVar.name}</span>
          <NumberInput
            value={boundVar.value}
            disabled={!!boundVar.expr}
            onCommit={(v) => setVariableValue(MODEL, boundVar.id, v)}
          />
        </label>
      )}

      {arming && <div className="palette-note active">Click a member's top or bottom</div>}
      <PalRow>
        <PalBtn
          icon="link"
          label="Link to member"
          title="Link this datum to a member's top or bottom (pick it next)"
          active={arming}
          disabled={arming}
          onClick={() => beginDatumLink(planeId)}
        />
        <PalFill />
        <PalDelete label="Delete datum" onClick={() => removeReferencePlane(planeId)} />
      </PalRow>
    </div>
  );
};
