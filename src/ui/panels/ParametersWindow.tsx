/**
 * Floating **Parameters** editor (Options ▸ Parameters). Lists the project's
 * named parameters: plain ones first (editable value), then calculated ones
 * (v74: a formula over other parameters, value read-only). Each row's ▸
 * expander holds its `ƒ =` formula field; typing a formula makes a parameter
 * calculated, clearing it makes it plain again and keeps the last value.
 * Editing re-runs the solver so everything a parameter drives updates live. A
 * parameter that anything still uses (a binding, a variable formula, another
 * parameter's formula, in any Space) can't be deleted; the button says why.
 */
import { useMemo, useState } from 'react';
import { useStore } from '@state/store';
import { displayExpr, parameterInUse, parameterOriginSuffix, FUNCTIONS, type Id, type Parameter } from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';
import { AdvRow, FormulaHelp, showNum } from './VariablesSection';
import type { FormulaCandidate } from './FormulaInput';

/** A plain parameter's value field, committed on Enter or blur. */
const ValueField = ({ p }: { p: Parameter }) => {
  const setParameterValue = useStore((s) => s.setParameterValue);
  return <NumberInput value={p.value} onCommit={(n) => setParameterValue(p.id, n)} />;
};

const ParameterRow = ({
  p,
  inUse,
  candidates,
  nameOf,
  editNameOf,
  open,
  setOpen,
}: {
  p: Parameter;
  inUse: string | null;
  candidates: FormulaCandidate[];
  nameOf: (id: Id) => string | undefined;
  editNameOf: (id: Id) => string | undefined;
  /** Held by the window, so a row moving between groups keeps its expander open. */
  open: boolean;
  setOpen: (open: boolean) => void;
}) => {
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const setParameterExpr = useStore((s) => s.setParameterExpr);
  const renameParameter = useStore((s) => s.renameParameter);
  const deleteParameter = useStore((s) => s.deleteParameter);
  const calc = !!p.expr;
  // Origin provenance (v58): shown only when this parameter was created in a
  // DIFFERENT Space than the one being viewed, as a separate muted badge.
  const origin = parameterOriginSuffix(p, activeSpaceId, (id) => spaces[id]?.name).trim();
  const formula = calc ? displayExpr(p.expr!, nameOf) : '';

  return (
    <div className="param-row-group">
      <div className="param-row">
        <div className="param-name-group">
          <input
            key={p.name}
            className="param-name"
            type="text"
            defaultValue={p.name}
            title="Rename parameter"
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== p.name) renameParameter(p.id, v);
              else e.target.value = p.name;
            }}
          />
          {origin && (
            <span className="param-origin muted small" title={`Created in ${origin.slice(1, -1)}`}>
              {origin}
            </span>
          )}
        </div>
        <div className="value-input">
          {calc ? (
            <input type="text" readOnly value={showNum(p.value)} title={`ƒ = ${formula}`} />
          ) : (
            <ValueField p={p} />
          )}
          <span className="unit">
            {calc ? 'ƒ ' : ''}
            {p.unit}
          </span>
        </div>
        <button
          className="param-del danger"
          disabled={!!inUse}
          title={inUse ? `${inUse}: reassign it first` : 'Delete parameter'}
          onClick={() => deleteParameter(p.id)}
        >
          {'×'}
        </button>
        <button
          className="param-exp"
          title={open ? 'Hide formula' : calc ? 'Edit formula' : 'Add a formula'}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? '▾' : '▸'}
        </button>
      </div>
      {calc && !open && (
        <div className="variable-summary muted small" title={`ƒ = ${formula}`}>
          = {formula}
        </div>
      )}
      {open && (
        <AdvRow
          label="ƒ ="
          fieldKey={`${p.id}:${p.expr ?? ''}`}
          initial={calc ? displayExpr(p.expr!, editNameOf) : ''}
          placeholder="e.g. [Wall thickness] * 2 + 10"
          candidates={candidates}
          onCommit={(val) => setParameterExpr(p.id, val.trim() === '' ? null : val)}
        />
      )}
    </div>
  );
};

export const ParametersWindow = ({ onClose }: { onClose: () => void }) => {
  const model = useStore((s) => s.model);
  const inactiveSpaceData = useStore((s) => s.inactiveSpaceData);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const addParameter = useStore((s) => s.addParameter);

  const [name, setName] = useState('');
  const [value, setValue] = useState('100');
  const [kind, setKind] = useState<'distance' | 'angle'>('distance');
  const [openIds, setOpenIds] = useState<Record<Id, boolean>>({});

  const parameters = model.parameters;
  const list = Object.values(parameters);
  const plain = list.filter((p) => !p.expr);
  const calculated = list.filter((p) => p.expr);

  // The same check deleteParameter runs, over every Space, so the panel's
  // disabled state never disagrees with what delete allows.
  // One pass per model change, not one per row per render.
  const usage = useMemo(() => {
    const models = [model, ...Object.values(inactiveSpaceData).map((d) => d.model)];
    return new Map(Object.keys(model.parameters).map((id) => [id, parameterInUse(models, id)] as const));
  }, [model, inactiveSpaceData]);
  const nameOf = (id: Id): string | undefined => {
    const p = parameters[id];
    return p ? p.name + parameterOriginSuffix(p, activeSpaceId, (sid) => spaces[sid]?.name) : undefined;
  };
  const editNameOf = (id: Id): string | undefined => parameters[id]?.name;
  const fnCandidates: FormulaCandidate[] = Object.keys(FUNCTIONS).map((n) => ({ name: n, kind: 'fn' }));
  const candidatesFor = (selfId: Id): FormulaCandidate[] => [
    ...list.filter((p) => p.id !== selfId).map((p) => ({ name: p.name, kind: 'param' as const })),
    ...fnCandidates,
  ];

  const row = (p: Parameter) => (
    <ParameterRow
      key={p.id}
      p={p}
      inUse={usage.get(p.id) ?? null}
      candidates={candidatesFor(p.id)}
      nameOf={nameOf}
      editNameOf={editNameOf}
      open={!!openIds[p.id]}
      setOpen={(o) => setOpenIds((m) => ({ ...m, [p.id]: o }))}
    />
  );

  const submit = () => {
    const v = parseFloat(value);
    addParameter(name, Number.isFinite(v) ? v : 0, kind);
    setName('');
    setValue(kind === 'angle' ? '90' : '100');
  };

  return (
    <FloatingPalette
      title="Parameters"
      storageKey="cadd.parametersWindow.rect"
      defaultRect={{ x: 400, y: 180, w: 330, h: 320 }}
      onClose={onClose}
    >
      {list.length === 0 && <p className="muted">No parameters yet.</p>}

      {plain.map(row)}
      {calculated.length > 0 && (
        <>
          <div className="settings-subtitle">Calculated parameters</div>
          {calculated.map(row)}
        </>
      )}

      <div className="param-row param-add">
        <input
          className="param-name"
          type="text"
          placeholder="New parameter"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <div className="value-input">
          <input
            type="number"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit();
            }}
          />
          <button
            type="button"
            className="unit"
            title="Toggle distance (mm) / angle (deg)"
            onClick={() => setKind((k) => (k === 'distance' ? 'angle' : 'distance'))}
          >
            {kind === 'angle' ? 'deg' : 'mm'}
          </button>
        </div>
        <button className="param-add-btn" onClick={submit} title="Add parameter">
          Add
        </button>
      </div>
      <FormulaHelp intro="A formula computes a parameter from other parameters." />
    </FloatingPalette>
  );
};
