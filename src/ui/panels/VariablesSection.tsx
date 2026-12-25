/**
 * **Variables** editors (v46, reworked v48). Variables are AUTHORED in the
 * revolve editor; a placed solid only carries the per-instance copies that
 * placement (or the link Distance dropdown) gave it. Two scopes:
 *  - {@link VariablesSection} — a placed revolve/prism's per-instance set,
 *    rendered inside the properties panel for the selected solid, and per
 *    member when its group is selected (`memberLabel` prefixes the rows).
 *    VALUE-ONLY: the name label and value input are the per-copy knob; rename
 *    and delete live in the Revolve editor. Renders nothing when the solid
 *    carries no variables.
 *  - {@link EditorVariablesSection} — a revolve editor's model-scoped table,
 *    rendered in the editor's navigator (right panel), always visible: named
 *    values local to the whole revolve, wired to targets (region radii, link
 *    distances) from each item's own properties. One variable may drive
 *    several items.
 * Editing a value re-derives the driven bodies immediately.
 */
import { useRef, useState, type ReactNode } from 'react';
import { type Id, type Variable, type VariableTarget, type Parameter, effectiveVariableValue, variableClamp, displayExpr, parameterOriginSuffix, FUNCTIONS } from '@core/index';
import type { SceneModel } from '@core/index';
import { useStore } from '@state/store';
import type { VariableOwner } from '@state/slices/variables';
import { FormulaInput, type FormulaCandidate } from './FormulaInput';
import { NumberInput } from '../NumberInput';

/**
 * Resolve a formula-referenced id's DISPLAY name for a read-only `ƒ = …`
 * tooltip/summary — never fed back into a formula (that's `paramCandidates`,
 * which must stay suffix-free since its text is typed verbatim and re-parsed
 * by exact name match). Checks variable tables first (a variable can share a
 * name with a parameter; variables shadow, matching the pre-existing lookup
 * order), and appends the origin-Space suffix ONLY for a parameter hit —
 * variables aren't project-global, so they never carry one.
 */
export const displayNameOf = (
  id: Id,
  varTables: (Record<Id, Variable> | undefined)[],
  parameters: Record<Id, Parameter>,
  activeSpaceId: Id,
  spaceName: (id: Id) => string | undefined,
): string | undefined => {
  for (const t of varTables) {
    const v = t?.[id];
    if (v) return v.name;
  }
  const p = parameters[id];
  return p ? p.name + parameterOriginSuffix(p, activeSpaceId, spaceName) : undefined;
};

/**
 * A togglable formula reference: every function, each in an expandable section
 * with a detailed explanation + example. Reads the {@link FUNCTIONS} registry so
 * it stays in sync as functions are added.
 */
export const FormulaHelp = ({ intro }: { intro?: string } = {}) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="formula-help">
      <button className="settings-subaction" onClick={() => setOpen((o) => !o)} title="Formula reference">
        {open ? '▾' : '▸'} Formula help
      </button>
      {open && (
        <div className="formula-help-body">
          <p className="muted small">
            {intro ?? 'A formula computes a value from other variables and parameters.'} Reference a name
            directly (<code>Height</code>) or bracket names with spaces (<code>[Corner radius]</code>).
            Operators <code>+ - * /</code> and parentheses work as usual.
          </p>
          {Object.entries(FUNCTIONS).map(([name, spec]) => (
            <details key={name} className="formula-help-fn">
              <summary>
                <code>{spec.signature}</code> — {spec.summary}
              </summary>
              <p className="muted small">{spec.detail}</p>
            </details>
          ))}
        </div>
      )}
    </div>
  );
};

/** Round a computed value for display (mm/deg are whole-ish in this UI). */
export const showNum = (n: number | undefined): string => (n === undefined ? '—' : String(Math.round(n * 100) / 100));

/** A "clamped to N" flag (v54) when a limit changed the value; else nothing. */
const ClampFlag = ({ m, table, id }: { m: SceneModel; table: Record<Id, Variable> | undefined; id: Id }) => {
  const c = variableClamp(m, table, id);
  if (!c || !c.clamped) return null;
  return (
    <span className="variable-clamped" title={`Clamped to ${showNum(c.effective)} (you set ${showNum(c.raw)})`}>
      ⚠ {showNum(c.effective)}
    </span>
  );
};

/** A placed solid's owner ref (the model-scoped kind renders elsewhere). */
type SolidOwner = Extract<VariableOwner, { id: Id }>;

/** Human label for one binding ("Section 2 radius", "Sweep angle", "Height"). */
const bindingLabel = (b: VariableTarget): string =>
  b.target === 'sectionRadius'
    ? `Section ${b.sectionIndex + 1} radius`
    : b.target === 'regionRadius'
      ? 'Region radius'
      : b.target === 'sweepAngle'
        ? 'Sweep angle'
        : b.target === 'tiltAngle'
          ? 'Tilt angle'
          : b.target === 'linkDistance'
            ? 'Link distance'
            : b.target === 'arcRadius'
              ? 'Arc radius'
              : b.target === 'arcSweep'
                ? 'Arc sweep'
                : b.target === 'memberArrayCount'
                  ? 'Copies'
                  : b.target === 'memberArraySpacing'
                    ? 'Copy spacing'
                    : b.target === 'memberVertex'
                      ? `Corner ${b.index + 1} ${b.coord === 0 ? 'X' : 'Y'}`
                      : b.target === 'memberTilt'
                        ? b.field === 'angle'
                          ? 'Tilt angle'
                          : 'Tilt line'
                        : 'Height';

const drivesTitle = (bindings: VariableTarget[], labelOf: (b: VariableTarget) => string): string =>
  bindings.length === 0 ? 'Drives nothing yet — bind it from a drawn shape or a link' : `Drives: ${bindings.map(labelOf).join(', ')}`;

export const VariablesSection = ({
  owner,
  memberLabel,
  hideTitle,
}: {
  owner: SolidOwner;
  /** Group listing: prefixes each row with the member's name (and suppresses the title). */
  memberLabel?: string;
  /** Suppress the "Variables" title without prefixing rows (a caller renders its own). */
  hideTitle?: boolean;
}) => {
  const model = useStore((s) => s.model);
  const record = useStore((s) =>
    owner.kind === 'revolve'
      ? s.model.revolves[owner.id]
      : owner.kind === 'group'
        ? s.model.groups[owner.id]
        : s.model.extrusions[owner.id],
  );
  const setVariableValue = useStore((s) => s.setVariableValue);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);

  if (!record) return null;
  // Hidden variables (v55) are kept out of a placed solid's properties — they
  // still drive the body, they're just not shown per instance (e.g. calculated
  // intermediates). Un-hide them in the Revolve editor.
  const vars: Variable[] = Object.values(record.variables ?? {}).filter((v) => !v.hidden);
  if (vars.length === 0) return null;

  return (
    <>
      {!memberLabel && !hideTitle && <div className="settings-title">Variables</div>}
      {vars.map((v) => (
        <label key={v.id} className="settings-field" title={drivesTitle(v.bindings, bindingLabel)}>
          <span className="variable-member">{memberLabel ? `${memberLabel} · ${v.name}` : v.name}</span>
          <span className="variable-value">
            {v.expr ? (
              // Calculated (v53): read-only, shows the live computed value with an ƒ marker.
              <input
                type="text"
                readOnly
                value={showNum(effectiveVariableValue(model, record.variables, v.id))}
                title={`ƒ = ${displayExpr(v.expr, (id) => displayNameOf(id, [model.variables, record.variables], model.parameters, activeSpaceId, (sid) => spaces[sid]?.name))}`}
              />
            ) : (
              <NumberInput value={v.value} onCommit={(n) => setVariableValue(owner, v.id, n)} />
            )}
            <span className="muted small">
              {v.expr ? 'ƒ ' : ''}
              {v.unit}
            </span>
            <ClampFlag m={model} table={record.variables} id={v.id} />
          </span>
        </label>
      ))}
    </>
  );
};

const MODEL_OWNER: VariableOwner = { kind: 'model' };

/** One ƒ= / min / max row: a fixed-width label so all three inputs align. */
export const AdvRow = ({
  label,
  fieldKey,
  initial,
  placeholder,
  candidates,
  onCommit,
}: {
  label: string;
  fieldKey: string;
  initial: string;
  placeholder: string;
  candidates: FormulaCandidate[];
  onCommit: (val: string) => void;
}) => (
  <div className="variable-adv">
    <span className="variable-adv-label small">{label}</span>
    <FormulaInput key={fieldKey} initial={initial} placeholder={placeholder} candidates={candidates} onCommit={onCommit} />
  </div>
);

/**
 * One editor variable row (v55, refined twice). A single row: name (bold,
 * slightly smaller, with a hover pencil to rename inline) · value · unit ·
 * show/hide · delete · expand. The expander reveals the formula (ƒ=) and the
 * min / max limits, each on its own row with aligned inputs; a calculated var
 * also shows a compact formula summary when collapsed. A plain variable
 * becomes calculated by typing a formula.
 */
const EditorVariableRow = ({
  v,
  candidates,
  nameOf,
  editNameOf,
  title,
}: {
  v: Variable;
  candidates: FormulaCandidate[];
  nameOf: (id: Id) => string | undefined;
  /** Suffix-free names for the EDITABLE formula fields (their text is re-parsed). */
  editNameOf: (id: Id) => string | undefined;
  title: string;
}) => {
  const model = useStore((s) => s.model);
  const variables = useStore((s) => s.model.variables);
  const setVariableValue = useStore((s) => s.setVariableValue);
  const setVariableExpr = useStore((s) => s.setVariableExpr);
  const setVariableLimit = useStore((s) => s.setVariableLimit);
  const renameVariable = useStore((s) => s.renameVariable);
  const deleteVariable = useStore((s) => s.deleteVariable);
  const setVariableHidden = useStore((s) => s.setVariableHidden);

  const calc = !!v.expr;
  const hasLimits = v.min !== undefined || v.max !== undefined;
  // Auto-open when the row has a formula or limits worth seeing/editing; the
  // user can still collapse it. Plain, limitless rows start collapsed.
  const [open, setOpen] = useState(hasLimits);
  const [editingName, setEditingName] = useState(false);
  const cancelRename = useRef(false); // Escape cancels; skip the blur commit.

  return (
    <div className={`variable-row-group${v.hidden ? ' variable-hidden' : ''}`} title={title}>
      {/* One row: name (+ hover-pencil rename) · value · unit · show/hide · delete · expand. */}
      <div className="variable-value-row">
        {editingName ? (
          <input
            type="text"
            className="variable-name-input"
            autoFocus
            defaultValue={v.name}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              else if (e.key === 'Escape') {
                cancelRename.current = true;
                setEditingName(false);
              }
            }}
            onBlur={(e) => {
              if (cancelRename.current) {
                cancelRename.current = false;
                return;
              }
              renameVariable(MODEL_OWNER, v.id, e.target.value);
              setEditingName(false);
            }}
          />
        ) : (
          <>
            <span className="variable-name-text" onDoubleClick={() => setEditingName(true)}>
              {v.name}
            </span>
            <button className="nav-mini variable-edit-btn" title="Rename variable" onClick={() => setEditingName(true)}>
              ✎
            </button>
          </>
        )}
        {calc ? (
          <input
            type="text"
            readOnly
            value={showNum(effectiveVariableValue(model, variables, v.id))}
            title={`ƒ = ${displayExpr(v.expr!, nameOf)}`}
          />
        ) : (
          <NumberInput value={v.value} onCommit={(n) => setVariableValue(MODEL_OWNER, v.id, n)} />
        )}
        <span className="muted small">{v.unit}</span>
        <ClampFlag m={model} table={variables} id={v.id} />
        <button
          className={`nav-mini${v.hidden ? ' on' : ''}`}
          title={v.hidden ? 'Hidden from placed properties — click to show' : 'Shown in placed properties — click to hide'}
          onClick={() => setVariableHidden(MODEL_OWNER, v.id, !v.hidden)}
        >
          {v.hidden ? '⊘' : '◉'}
        </button>
        <button
          className="nav-mini danger"
          title="Delete variable (keeps the current driven values)"
          onClick={() => deleteVariable(MODEL_OWNER, v.id)}
        >
          ×
        </button>
        <button
          className={`nav-mini${open ? ' on' : ''}`}
          title={open ? 'Hide formula & limits' : hasLimits || calc ? 'Edit formula & limits' : 'Add a formula or limits'}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? '▾' : '▸'}
        </button>
      </div>

      {/* Collapsed calculated var: a compact read-only formula summary. */}
      {calc && !open && (
        <div className="variable-summary muted small" title={`ƒ = ${displayExpr(v.expr!, nameOf)}`}>
          = {displayExpr(v.expr!, nameOf)}
          {hasLimits ? ' · limited' : ''}
        </div>
      )}

      {open && (
        <>
          {/* Formula (v53): a name-based expression over siblings + parameters. */}
          <AdvRow
            label="ƒ ="
            fieldKey={`${v.id}-expr-${v.expr ?? ''}`}
            initial={v.expr ? displayExpr(v.expr, editNameOf) : ''}
            placeholder="e.g. min([Height], [Radius]) / 2 - 5"
            candidates={candidates}
            onCommit={(val) => setVariableExpr(MODEL_OWNER, v.id, val.trim() === '' ? null : val)}
          />
          {/* Limits (v54): floor / ceiling — a literal or a formula, clamped on read. */}
          <AdvRow
            label="min"
            fieldKey={`${v.id}-min-${v.min ?? ''}`}
            initial={v.min ? displayExpr(v.min, editNameOf) : ''}
            placeholder="—"
            candidates={candidates}
            onCommit={(val) => setVariableLimit(MODEL_OWNER, v.id, 'min', val.trim() === '' ? null : val)}
          />
          <AdvRow
            label="max"
            fieldKey={`${v.id}-max-${v.max ?? ''}`}
            initial={v.max ? displayExpr(v.max, editNameOf) : ''}
            placeholder="—"
            candidates={candidates}
            onCommit={(val) => setVariableLimit(MODEL_OWNER, v.id, 'max', val.trim() === '' ? null : val)}
          />
        </>
      )}
    </div>
  );
};

/** Hidden calculated helpers, folded; their rows mount only while the group is open. */
const HelperGroup = ({ count, children }: { count: number; children: () => ReactNode }) => {
  const [open, setOpen] = useState(false);
  return (
    <details className="sp-grp" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <span className="sp-grp-t">Helpers</span>
        <span className="sp-grp-s">{count}</span>
      </summary>
      {open && <div className="sp-grp-b">{children()}</div>}
    </details>
  );
};

/**
 * A revolve editor's model-scoped variable table (v48, reworked v55) — lives in
 * the editor's navigator so it's always visible while the revolve is open. Plain
 * variables list first (under the panel's "Variables" header); calculated (ƒ,
 * read-only) ones follow under a "Calculated variables" divider, so a big
 * parametric set stays legible. Each row's formula and limits live behind a
 * per-row expander. "+ Add variable" creates an unbound named value; regions and
 * links bind to it from their own properties.
 */
export const EditorVariablesSection = () => {
  const variables = useStore((s) => s.model.variables);
  const extrusions = useStore((s) => s.model.extrusions);
  const parameters = useStore((s) => s.model.parameters);
  const addVariable = useStore((s) => s.addVariable);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const nameOf = (id: Id): string | undefined =>
    displayNameOf(id, [variables], parameters, activeSpaceId, (sid) => spaces[sid]?.name);
  // Editable fields: plain names, which compile back by exact match.
  const editNameOf = (id: Id): string | undefined => variables?.[id]?.name ?? parameters[id]?.name;

  // Autocomplete pool for the formula fields: functions + every parameter, plus
  // (per row) the sibling variables excluding the row's own variable.
  const fnCandidates: FormulaCandidate[] = Object.keys(FUNCTIONS).map((name) => ({ name, kind: 'fn' }));
  const paramCandidates: FormulaCandidate[] = Object.values(parameters).map((p) => ({ name: p.name, kind: 'param' }));
  // Tooltip labels resolve region names ("Radius of Region 2").
  const labelOf = (b: VariableTarget): string =>
    b.target === 'regionRadius'
      ? `radius of ${extrusions[b.regionId]?.name ?? 'a deleted region'}`
      : b.target === 'linkDistance'
        ? 'a link distance'
        : b.target === 'arcRadius'
          ? 'an arc radius'
          : b.target === 'arcSweep'
            ? 'an arc sweep'
            : bindingLabel(b).toLowerCase();

  const vars: Variable[] = Object.values(variables ?? {});
  const plain = vars.filter((v) => !v.expr);
  const calc = vars.filter((v) => v.expr && !v.hidden);
  // Hidden calculated helpers (a catalog door or window has hundreds) fold away.
  const helpers = vars.filter((v) => v.expr && v.hidden);
  // The sibling names for the formula fields, built once (a per-row list made the panel quadratic).
  const siblings: FormulaCandidate[] = vars.map((s) => ({ name: s.name, kind: 'var' as const }));
  const tail = [...paramCandidates, ...fnCandidates];
  const candidatesFor = (self: Variable): FormulaCandidate[] => [...siblings.filter((c) => c.name !== self.name), ...tail];
  const row = (v: Variable) => (
    <EditorVariableRow key={v.id} v={v} candidates={candidatesFor(v)} nameOf={nameOf} editNameOf={editNameOf} title={drivesTitle(v.bindings, labelOf)} />
  );

  return (
    <>
      {vars.length === 0 && (
        <p className="muted small revolve-nav-hint">
          {spaces[activeSpaceId]?.object
            ? 'Named values for this object. Pick one to drive a member placement or a datum; each placed copy gets its own value.'
            : "Named values local to this revolve. Link two edges, then pick the variable in the link's Distance dropdown: each placed copy gets its own value."}
        </p>
      )}
      {/* The panel's "Variables" header already labels the plain group, so only
          the calculated group needs its own divider. */}
      {plain.map(row)}
      {calc.length > 0 && <div className="settings-subtitle">Calculated variables</div>}
      {calc.map(row)}
      {helpers.length > 0 && <HelperGroup count={helpers.length}>{() => helpers.map(row)}</HelperGroup>}
      <div className="settings-field">
        <button
          className="settings-subaction"
          title="Create a named value, then pick it in a link's Distance dropdown"
          onClick={() => addVariable(MODEL_OWNER, null)}
        >
          + Add variable
        </button>
      </div>
      <FormulaHelp />
    </>
  );
};
