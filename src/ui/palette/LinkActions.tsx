import { useEffect, useRef, useState } from 'react';
import { useStore } from '@state/store';
import { linkDistance, linkVariableRecord, linkVariableOwner, parameterOriginSuffix } from '@core/index';
import type { PaletteState } from '@state/store';
import type { VariableOwner } from '@state/slices/variables';
import { PalRow, PalBtn, PalFill } from './pills';
import { NumberInput } from '../NumberInput';
import { PalHead } from './PalHead';

export const LinkActions = ({ palette }: { palette: PaletteState }) => {
  const linkId = palette.target.kind === 'link' ? palette.target.id : '';
  const model = useStore((s) => s.model);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const moveDim = useStore((s) => s.moveDim);
  const flipLinkSide = useStore((s) => s.flipLinkSide);
  const breakLink = useStore((s) => s.breakLink);
  const startMoveDim = useStore((s) => s.startMoveDim);
  const assignLinkParameter = useStore((s) => s.assignLinkParameter);
  const bindVariable = useStore((s) => s.bindVariable);
  const addVariable = useStore((s) => s.addVariable);
  const unbindVariable = useStore((s) => s.unbindVariable);
  const deleteVariable = useStore((s) => s.deleteVariable);
  const isEditor = useStore((s) => !!s.spaces[s.activeSpaceId]?.revolve || !!s.spaces[s.activeSpaceId]?.object);

  // A move-dimension command for this link takes over the whole palette.
  if (moveDim && moveDim.linkId === linkId) return <MoveDimControls />;

  const link = model.links[linkId];
  if (!link) return null;
  const rigid = link.type === 'rigidOffset';
  const parameters = Object.values(model.parameters);

  // Variables the distance can bind to — the editor's model table (revolve /
  // object editor), else the dependent solid's instance set. Rigid links don't
  // take variables. Mirrors the settings-panel Distance select.
  const varRef = link.distanceVariable ?? null;
  const varOwner: VariableOwner | null = varRef
    ? !varRef.ownerId
      ? { kind: 'model' }
      : model.revolves[varRef.ownerId]
        ? { kind: 'revolve', id: varRef.ownerId }
        : model.extrusions[varRef.ownerId]
          ? { kind: 'extrusion', id: varRef.ownerId }
          : model.groups[varRef.ownerId]
            ? { kind: 'group', id: varRef.ownerId }
            : null
    : rigid
      ? null
      : isEditor
        ? { kind: 'model' }
        : linkVariableOwner(model, link);
  const boundVar = varRef ? linkVariableRecord(model, varRef) : null;
  const varTable =
    varOwner?.kind === 'model'
      ? model.variables
      : varOwner?.kind === 'revolve'
        ? model.revolves[varOwner.id]?.variables
        : varOwner?.kind === 'group'
          ? model.groups[varOwner.id]?.variables
          : varOwner?.kind === 'extrusion'
            ? model.extrusions[varOwner.id]?.variables
            : undefined;
  const varCandidates = !rigid && varOwner ? Object.values(varTable ?? {}) : [];

  return (
    <div className="palette-body">
      <PalHead><span className="palette-title">{rigid ? `⤴ Rigid link` : `↔ Parallel link`}</span></PalHead>
      <div className="palette-note">
        {link.referenceEdgeId} → {link.dependentEdgeId} · {Math.round(linkDistance(model, link))} mm
      </div>

      {/* Drive the distance: Fixed, a named Parameter, or a Variable (the editor's
          model table, or the placed object's own — the same binding as the
          settings panel's Distance select). */}
      <div className="palette-label">Distance</div>
      <select
        value={boundVar ? `var:${boundVar.id}` : link.distanceParameterId ? `param:${link.distanceParameterId}` : ''}
        onChange={(e) => {
          const val = e.target.value;
          const binding = { target: 'linkDistance' as const, linkId };
          const unbind = () => {
            if (!boundVar || !varOwner) return;
            if (varOwner.kind === 'model' || boundVar.bindings.length > 1) unbindVariable(varOwner, boundVar.id, binding);
            else deleteVariable(varOwner, boundVar.id);
          };
          if (val === '') {
            unbind();
            if (link.distanceParameterId) assignLinkParameter(linkId, null);
          } else if (val.startsWith('param:')) {
            unbind();
            assignLinkParameter(linkId, val.slice('param:'.length));
          } else if (val === '__newvar__') {
            if (varOwner) addVariable(varOwner, binding, 'Distance');
          } else if (val.startsWith('var:')) {
            if (varOwner) bindVariable(varOwner, val.slice('var:'.length), binding);
          }
        }}
      >
        <option value="">Fixed ({Math.round(linkDistance(model, link))} mm)</option>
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
        {!rigid && varOwner && (
          <optgroup label="Variables">
            {varCandidates.map((v) => (
              <option key={v.id} value={`var:${v.id}`}>
                {v.name} ({v.value} {v.unit})
              </option>
            ))}
            <option value="__newvar__">+ New variable…</option>
          </optgroup>
        )}
      </select>
      {boundVar && varOwner && (
        <label className="palette-var-value" title={`Value of ${boundVar.name}`}>
          <span>{boundVar.name}</span>
          <NumberInput
            value={boundVar.value}
            disabled={!!boundVar.expr}
            onCommit={(v) => useStore.getState().setVariableValue(varOwner, boundVar.id, v)}
          />
        </label>
      )}
      {!boundVar && !link.distanceParameterId && (
        <label className="palette-var-value" title="Fixed distance (mm)">
          <span>mm</span>
          <NumberInput
            min={0}
            value={Math.round(linkDistance(model, link))}
            exact={linkDistance(model, link)}
            onCommit={(n) => useStore.getState().setLinkDistance(linkId, n)}
          />
        </label>
      )}

      {link.type !== 'parallelOffset' && (
        <div className="palette-note">Dependent keeps its own angle and moves as a whole.</div>
      )}
      <PalRow>
        {link.type === 'parallelOffset' && (
          <PalBtn icon="flipSwing" label={`Flip side (${link.side})`} onClick={() => flipLinkSide(linkId)} />
        )}
        <PalBtn icon="move" label="Move dimension" title="Slide the dimension along the edges" onClick={() => startMoveDim(linkId)} />
        <PalFill />
        <PalBtn icon="unlink" label="Break link" onClick={() => breakLink(linkId)} />
      </PalRow>
    </div>
  );
};

/**
 * Active "move dimension" UI. Slides the link's dimension marker laterally along
 * the edges (display-only offset). The cursor drives the offset live; Tab
 * focuses the field to type an exact value; Enter/click applies, Escape cancels.
 */
const MoveDimControls = () => {
  const moveDim = useStore((s) => s.moveDim);
  const setMoveDimOffset = useStore((s) => s.setMoveDimOffset);
  const beginMoveDimKeyboard = useStore((s) => s.beginMoveDimKeyboard);
  const commitMoveDim = useStore((s) => s.commitMoveDim);
  const cancelMoveDim = useStore((s) => s.cancelMoveDim);

  const inputRef = useRef<HTMLInputElement>(null);
  const [str, setStr] = useState('0');

  const offset = moveDim?.offset ?? 0;
  const keyboard = moveDim?.keyboard ?? false;

  // Mirror the live (cursor-driven) offset into the field until the user types.
  useEffect(() => {
    if (!keyboard) setStr(String(Math.round(offset)));
  }, [offset, keyboard]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelMoveDim();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commitMoveDim();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        beginMoveDimKeyboard();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [beginMoveDimKeyboard, commitMoveDim, cancelMoveDim]);

  const handleChange = (value: string) => {
    setStr(value);
    const n = parseFloat(value);
    if (Number.isFinite(n)) setMoveDimOffset(n);
  };

  return (
    <div className="palette-body pal-prompt">
      <PalHead><span className="palette-title">Move dimension</span></PalHead>
      <div className="palette-label">Lateral offset along the edges</div>
      <div className="move-fields">
        <label>
          <span>O</span>
          <input
            ref={inputRef}
            type="text"
            inputMode="decimal"
            value={str}
            onFocus={(e) => {
              beginMoveDimKeyboard();
              e.currentTarget.select();
            }}
            onChange={(e) => handleChange(e.target.value)}
          />
        </label>
      </div>
      <div className="palette-note">mm · click the plan or Enter to apply</div>
      <PalBtn icon="check" label="Apply" onClick={commitMoveDim} />
      <PalBtn icon="close" label="Cancel" onClick={cancelMoveDim} />
    </div>
  );
};
