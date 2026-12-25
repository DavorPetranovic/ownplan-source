/**
 * The right panel while an **object editor** Space is open (design option 1,
 * "Object header + tabs"). Unlike a revolve editor (which swaps the whole
 * Navigator), an object editor is a full modelling space, so this panel renders
 * *above* the normal project Navigator:
 *
 * - a header strip with the object's name and its verbs: Duplicate, Save, Close;
 * - the sketch-plane switch (Top / Front / Side);
 * - three tabs: Members (the list, plus the selected member's placement card),
 *   Variables and Datums.
 *
 * Edits in the editor are live (placed copies re-sync when a model is entered),
 * so Save keeps them and leaves the editor; Close leaves it the same way. Place
 * and Delete live on the definition's Navigator right-click menu (Dev Note
 * 8100cef5), with Duplicate.
 */
import { useState } from 'react';
import { useStore } from '@state/store';
import { variableFor, memberOffsetValues, resolvedPlaneOffset, type ObjectHostKind, type Variable, type VariableTarget } from '@core/index';
import { Icon } from '@ui/Icon';
import { NavRow } from './NavRow';
import { NumberInput } from '../NumberInput';
import { EditorVariablesSection } from './VariablesSection';
import { OpeningSpecFields } from './OpeningScheduleFields';

const MODEL = { kind: 'model' } as const;

/** A datum's axis (its normal): the row's short label and its tooltip. */
const AXIS_SHORT: Record<'x' | 'y' | 'z', string> = { z: 'Z', x: 'X', y: 'Y' };
const AXIS_LABEL: Record<'x' | 'y' | 'z', string> = { z: 'Height (Z)', x: 'X face', y: 'Y face' };

/** The four positioning axes of a member, and the binding target each drives. */
const AXES: { key: 'x' | 'y' | 'z' | 'rotation'; label: string; unit: string; target: VariableTarget['target'] }[] = [
  { key: 'x', label: 'X', unit: 'mm', target: 'memberOffsetX' },
  { key: 'y', label: 'Y', unit: 'mm', target: 'memberOffsetY' },
  { key: 'z', label: 'Z', unit: 'mm', target: 'memberOffsetZ' },
  { key: 'rotation', label: '↻', unit: '°', target: 'memberRotation' },
];

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * The driver chip of one value: "Fixed" or the variable's name, opening the
 * Fixed / variable / + New variable list (a native select drawn as a chip).
 */
const DriverChip = ({
  driver,
  vars,
  title,
  fixedLabel = 'Fixed',
  onPick,
}: {
  driver: Variable | undefined;
  vars: Variable[];
  title: string;
  fixedLabel?: string;
  onPick: (id: string) => void;
}) => (
  <span className={`obj-chip${driver ? '' : ' fixed'}`}>
    {driver && <Icon name="link" size={11} />}
    <select value={driver?.id ?? ''} title={title} onChange={(e) => onPick(e.target.value)}>
      <option value="">{fixedLabel}</option>
      {vars.map((v) => (
        <option key={v.id} value={v.id}>
          {v.name}
        </option>
      ))}
      <option value="__new">+ New variable…</option>
    </select>
  </span>
);

/**
 * One value of a placement row: the fixed value, or (driven) the variable's
 * own value, which this field then writes. A calculated variable is read-only.
 */
const ValueCell = ({
  value,
  unit,
  driver,
  fixedTitle,
  onFixed,
}: {
  value: number;
  unit: string;
  driver: Variable | undefined;
  fixedTitle: string;
  onFixed: (v: number) => void;
}) => {
  const setVariableValue = useStore((s) => s.setVariableValue);
  return (
    <td className="val">
      <NumberInput
        value={round2(driver ? (driver.value ?? 0) : value)}
        exact={driver ? (driver.value ?? 0) : value}
        readOnly={!!driver?.expr}
        title={driver ? (driver.expr ? `Calculated: ${driver.expr}` : `Value of ${driver.name}`) : fixedTitle}
        onCommit={(v) => {
          if (!driver) onFixed(v);
          else if (!driver.expr) setVariableValue(MODEL, driver.id, v);
        }}
      />{' '}
      <span className="muted small">{unit}</span>
    </td>
  );
};

/**
 * The selected member's placement card: X / Y / Z / rotation (and an
 * extrusion's height), each one value plus its driver chip. Binding a variable
 * lets one value drive several members (e.g. Width to every leg's X).
 */
const MemberPlacementCard = ({ memberId }: { memberId: string }) => {
  const model = useStore((s) => s.model);
  const setMemberOffset = useStore((s) => s.setMemberOffset);
  const setExtrusionHeight = useStore((s) => s.setExtrusionHeight);
  const setMemberArray = useStore((s) => s.setMemberArray);
  const addVariable = useStore((s) => s.addVariable);
  const bindVariable = useStore((s) => s.bindVariable);
  const unbindVariable = useStore((s) => s.unbindVariable);

  const vars = Object.values(model.variables ?? {});
  const eff = memberOffsetValues(model, memberId);
  const ex = model.extrusions[memberId];
  const name = ex?.name ?? model.revolves[memberId]?.name ?? model.filledRegions[memberId]?.name ?? 'Member';

  /** Re-point one slot: unbind the old driver, then bind, mint, or leave it Fixed. */
  const repoint = (driver: Variable | undefined, id: string, target: VariableTarget, newName: string) => {
    if (driver && id !== driver.id) unbindVariable(MODEL, driver.id, target);
    if (id === '__new') addVariable(MODEL, target, newName);
    else if (id && id !== driver?.id) bindVariable(MODEL, id, target);
  };

  const heightDriver = variableFor(model.variables, 'memberHeight', memberId);
  const arr = model.memberArrays?.[memberId];
  const countDriver = variableFor(model.variables, 'memberArrayCount', memberId);
  const spacingDriver = variableFor(model.variables, 'memberArraySpacing', memberId);

  return (
    <div className="obj-card">
      <div className="obj-card-h">
        {name}
        <span className="muted">placement</span>
      </div>
      <table className="obj-grid">
        <tbody>
          {AXES.map(({ key, label, unit, target }) => {
            const driver = variableFor(model.variables, target, memberId);
            const slot = { target, memberId } as VariableTarget;
            return (
              <tr key={key}>
                <td className="ax" title={`Offset ${label}`}>{label}</td>
                <ValueCell
                  value={key === 'rotation' ? eff.rotation : eff[key]}
                  unit={unit}
                  driver={driver}
                  fixedTitle={`Fixed offset ${label} (${unit})`}
                  onFixed={(v) => setMemberOffset(memberId, key, v)}
                />
                <td>
                  <DriverChip
                    driver={driver}
                    vars={vars}
                    title="Drive this axis by an object variable"
                    onPick={(id) => repoint(driver, id, slot, `${name} ${label}`)}
                  />
                </td>
              </tr>
            );
          })}
          {ex && (
            <tr>
              <td className="ax" title="Extrusion height">H</td>
              <ValueCell
                value={ex.height ?? 0}
                unit="mm"
                driver={heightDriver}
                fixedTitle="Fixed height (mm)"
                onFixed={(v) => setExtrusionHeight(memberId, v)}
              />
              <td>
                <DriverChip
                  driver={heightDriver}
                  vars={vars}
                  title="Drive the height by an object variable"
                  onPick={(id) =>
                    repoint(heightDriver, id, { target: 'memberHeight', memberId } as VariableTarget, `${ex.name} Height`)
                  }
                />
              </td>
            </tr>
          )}
          {arr ? (
            <>
              <tr>
                <td className="ax" title="Array: copies of this member along an axis of its own frame">⋯</td>
                <td className="val">
                  <select
                    value={arr.axis}
                    aria-label="Array axis"
                    title="The axis the copies step along (X and Y turn with the member)"
                    onChange={(e) => setMemberArray(memberId, { axis: e.target.value as 'x' | 'y' | 'z' })}
                  >
                    <option value="x">X</option>
                    <option value="y">Y</option>
                    <option value="z">Z</option>
                  </select>
                </td>
                <td>
                  <button className="obj-ib" title="Remove the array" onClick={() => setMemberArray(memberId, null)}>
                    <Icon name="close" size={12} />
                  </button>
                </td>
              </tr>
              <tr>
                <td className="ax" title="Number of copies (0 hides the member)">N</td>
                <ValueCell
                  value={arr.count}
                  unit="×"
                  driver={countDriver}
                  fixedTitle="Fixed number of copies"
                  onFixed={(v) => setMemberArray(memberId, { count: v })}
                />
                <td>
                  <DriverChip
                    driver={countDriver}
                    vars={vars}
                    title="Drive the number of copies by an object variable"
                    onPick={(id) =>
                      repoint(countDriver, id, { target: 'memberArrayCount', memberId } as VariableTarget, `${name} Count`)
                    }
                  />
                </td>
              </tr>
              <tr>
                <td className="ax" title="Distance between copies">↔</td>
                <ValueCell
                  value={arr.spacing}
                  unit="mm"
                  driver={spacingDriver}
                  fixedTitle="Fixed spacing (mm)"
                  onFixed={(v) => setMemberArray(memberId, { spacing: v })}
                />
                <td>
                  <DriverChip
                    driver={spacingDriver}
                    vars={vars}
                    title="Drive the spacing by an object variable"
                    onPick={(id) =>
                      repoint(spacingDriver, id, { target: 'memberArraySpacing', memberId } as VariableTarget, `${name} Spacing`)
                    }
                  />
                </td>
              </tr>
            </>
          ) : (
            <tr>
              <td className="ax">⋯</td>
              <td colSpan={2}>
                <button className="tool-btn" title="Repeat this member along an axis" onClick={() => setMemberArray(memberId, {})}>
                  + Array
                </button>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
};

/**
 * Alias card for a selected member's own variables (v56 phase 3): each member
 * variable can be driven by an object variable (`memberVariable`), so one value
 * drives several members (each leg's Radius from a shared LegRadius). Only for
 * a member that carries variables (e.g. a placed revolve leg).
 */
const MemberVariablesCard = ({ memberId }: { memberId: string }) => {
  const model = useStore((s) => s.model);
  const addVariable = useStore((s) => s.addVariable);
  const bindVariable = useStore((s) => s.bindVariable);
  const unbindVariable = useStore((s) => s.unbindVariable);

  const rec = model.revolves[memberId] ?? model.extrusions[memberId];
  const memberVars = Object.values(rec?.variables ?? {});
  if (memberVars.length === 0) return null;
  const objectVars = Object.values(model.variables ?? {});

  return (
    <div className="obj-card">
      <div className="obj-card-h">
        {rec?.name}
        <span className="muted">member variables</span>
      </div>
      <table className="obj-grid">
        <tbody>
          {memberVars.map((mv) => {
            const driver = variableFor(model.variables, 'memberVariable', mv.id);
            const target = { target: 'memberVariable', memberId, varId: mv.id } as VariableTarget;
            return (
              <tr key={mv.id}>
                <td className="nm" title={mv.name}>{mv.name}</td>
                <td className="val muted small">{round2(mv.value ?? 0)}</td>
                <td>
                  <DriverChip
                    driver={driver}
                    vars={objectVars}
                    fixedLabel="Not driven"
                    title="Drive this member variable by an object variable"
                    onPick={(id) => {
                      if (driver && id !== driver.id) unbindVariable(MODEL, driver.id, target);
                      if (id === '__new') addVariable(MODEL, target, mv.name);
                      else if (id && id !== driver?.id) bindVariable(MODEL, id, target);
                    }}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

/**
 * Datums tab (v57 reference planes): axis-aligned planes at a drivable offset.
 * Drive the offset by an object variable and pin a member to the same variable
 * (its Z / H chip) and both follow the datum. A row: name, axis, offset (one
 * value, the variable's when driven), driver chip, delete.
 */
const DatumsTab = () => {
  const model = useStore((s) => s.model);
  const addReferencePlane = useStore((s) => s.addReferencePlane);
  const setReferencePlaneOffset = useStore((s) => s.setReferencePlaneOffset);
  const renameReferencePlane = useStore((s) => s.renameReferencePlane);
  const removeReferencePlane = useStore((s) => s.removeReferencePlane);
  const addVariable = useStore((s) => s.addVariable);
  const bindVariable = useStore((s) => s.bindVariable);
  const unbindVariable = useStore((s) => s.unbindVariable);
  const setVariableValue = useStore((s) => s.setVariableValue);
  const [newAxis, setNewAxis] = useState<'x' | 'y' | 'z'>('z');

  const planes = Object.values(model.referencePlanes ?? {});
  const vars = Object.values(model.variables ?? {});

  return (
    <>
      {planes.length === 0 && (
        <p className="muted small revolve-nav-hint">
          A datum is a height (or face) a member can be pinned to: drive its offset by a variable, then
          pick that variable in a member’s Z or H.
        </p>
      )}
      {planes.map((p) => {
        const driver = variableFor(model.variables, 'planeOffset', p.id);
        const target = { target: 'planeOffset', planeId: p.id } as VariableTarget;
        return (
          <div className="obj-row" key={p.id}>
            <input
              key={p.name}
              className="space-name obj-datum-name"
              type="text"
              defaultValue={p.name}
              title={`Rename this datum (${AXIS_LABEL[p.normal]})`}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== p.name) renameReferencePlane(p.id, v);
                else e.target.value = p.name;
              }}
            />
            <span className="muted small" title={AXIS_LABEL[p.normal]}>{AXIS_SHORT[p.normal]}</span>
            <NumberInput
              className="obj-num"
              value={round2(driver ? (driver.value ?? 0) : resolvedPlaneOffset(model, p))}
              exact={driver ? (driver.value ?? 0) : resolvedPlaneOffset(model, p)}
              readOnly={!!driver?.expr}
              title={driver ? (driver.expr ? `Calculated: ${driver.expr}` : `Value of ${driver.name}`) : 'Offset along the normal (mm)'}
              onCommit={(v) => {
                if (!driver) setReferencePlaneOffset(p.id, v);
                else if (!driver.expr) setVariableValue(MODEL, driver.id, v);
              }}
            />
            <DriverChip
              driver={driver}
              vars={vars}
              title="Drive this datum's offset by an object variable"
              onPick={(id) => {
                if (driver && id !== driver.id) unbindVariable(MODEL, driver.id, target);
                if (id === '__new') addVariable(MODEL, target, p.name);
                else if (id && id !== driver?.id) bindVariable(MODEL, id, target);
              }}
            />
            <button className="obj-ib" title="Delete this datum" onClick={() => removeReferencePlane(p.id)}>
              <Icon name="close" size={12} />
            </button>
          </div>
        );
      })}
      <div className="obj-row">
        <select
          className="space-kind"
          value={newAxis}
          title="Axis the new datum is perpendicular to"
          onChange={(e) => setNewAxis(e.target.value as 'x' | 'y' | 'z')}
        >
          <option value="z">Height (Z)</option>
          <option value="x">X face</option>
          <option value="y">Y face</option>
        </select>
        <button className="tool-btn" title="Add a reference plane" onClick={() => addReferencePlane(newAxis, 0)}>
          + Datum
        </button>
      </div>
    </>
  );
};

/**
 * Sketch-plane switch (v57): the focused 2D tile shows the plan (Top, XY) or a
 * Front (XZ) / Left (YZ, seen from -X) / Right (YZ, seen from +X) elevation. Each tile keeps its own
 * plane; this switch turns the tile in hand. Transient view state.
 */
const SketchPlaneSwitch = () => {
  const plane = useStore((s) => s.objectSketchPlane);
  const setPlane = useStore((s) => s.setObjectSketchPlane);
  const focused = useStore((s) => s.objectMemberFocus !== null);
  const options: { key: 'top' | 'front' | 'side' | 'left'; label: string; title: string }[] = [
    { key: 'top', label: 'Top', title: 'Plan (XY)' },
    { key: 'front', label: 'Front', title: 'Front elevation (XZ)' },
    { key: 'left', label: 'Left', title: 'Left elevation (YZ, seen from -X)' },
    { key: 'side', label: 'Right', title: 'Right elevation (YZ, seen from +X)' },
  ];
  return (
    <div className="obj-view">
      <div className="seg" role="group" aria-label="Sketch plane">
        {options.map((o) => (
          <button
            key={o.key}
            className={`seg-btn${plane === o.key ? ' active' : ''}`}
            disabled={focused}
            title={focused ? 'A member is focused: Done first (a member profile is plan-XY only)' : o.title}
            aria-pressed={plane === o.key}
            onClick={() => setPlane(o.key)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
};

type Tab = 'members' | 'variables' | 'datums';

export const ObjectEditorPanel = () => {
  const spaces = useStore((s) => s.spaces);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const extrusions = useStore((s) => s.model.extrusions);
  const revolves = useStore((s) => s.model.revolves);
  const filledRegions = useStore((s) => s.model.filledRegions);
  const variableCount = useStore((s) => Object.keys(s.model.variables ?? {}).length);
  const datumCount = useStore((s) => Object.keys(s.model.referencePlanes ?? {}).length);
  const selectedExtrusionId = useStore((s) => s.selectedExtrusionId);
  const selectedRevolveId = useStore((s) => s.selectedRevolveId);
  const selectedFilledRegionId = useStore((s) => s.selectedFilledRegionId);
  const multiSelection = useStore((s) => s.multiSelection);
  const toggleInSelection = useStore((s) => s.toggleInSelection);
  const selectRevolve = useStore((s) => s.selectRevolve);
  const renameSpace = useStore((s) => s.renameSpace);
  const switchSpace = useStore((s) => s.switchSpace);
  const duplicateSpace = useStore((s) => s.duplicateSpace);
  const closeItem = useStore((s) => s.closeItem);
  const setNotice = useStore((s) => s.setNotice);
  const objectMemberFocus = useStore((s) => s.objectMemberFocus);
  const focusObjectMember = useStore((s) => s.focusObjectMember);
  const exitObjectMemberFocus = useStore((s) => s.exitObjectMemberFocus);
  const setSpaceObjectHost = useStore((s) => s.setSpaceObjectHost);
  const setOpeningTypeSpec = useStore((s) => s.setOpeningTypeSpec);
  const addFrameMembers = useStore((s) => s.addFrameMembers);
  const [tab, setTab] = useState<Tab>('members');

  const space = spaces[activeSpaceId];
  if (!space?.object) return null; // SidePanel gates on this; belt and braces

  const inMulti = (kind: string, id: string) => multiSelection.some((r) => r.kind === kind && r.id === id);
  const memberCount =
    Object.keys(extrusions).length + Object.keys(revolves).length + Object.keys(filledRegions).length;

  const duplicate = () => {
    const id = duplicateSpace(activeSpaceId);
    if (id) setNotice(`Duplicated as ${useStore.getState().spaces[id]?.name}.`);
  };

  // A row click toggles the member into the multi-selection: one member picked
  // that way gets its card too, as a canvas pick does.
  const soleMulti =
    multiSelection.length === 1 && ['extrusion', 'revolve', 'filledRegion'].includes(multiSelection[0].kind)
      ? multiSelection[0].id
      : null;
  const selectedMemberId = selectedRevolveId ?? selectedExtrusionId ?? selectedFilledRegionId ?? soleMulti;
  // While a member is focused its own card stays editable (that's the point),
  // but a DIFFERENT member's does not: repositioning a sibling is not part of
  // "shape this one profile".
  const showCard = !!selectedMemberId && (!objectMemberFocus || objectMemberFocus.memberId === selectedMemberId);

  const tabs: { key: Tab; label: string; n: number }[] = [
    { key: 'members', label: 'Members', n: memberCount },
    { key: 'variables', label: 'Variables', n: variableCount },
    { key: 'datums', label: 'Datums', n: datumCount },
  ];

  return (
    <section className="panel-section obj-panel" aria-label="Object editor">
      <div className="obj-head">
        <span className="obj-glyph" aria-hidden>
          ◈
        </span>
        <input
          key={space.name}
          className="obj-name"
          type="text"
          defaultValue={space.name}
          aria-label="Object name"
          title="Rename this object"
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v && v !== space.name) renameSpace(activeSpaceId, v);
            else e.target.value = space.name;
          }}
        />
        <button className="obj-ib" title="Duplicate object" aria-label="Duplicate object" onClick={duplicate}>
          <Icon name="duplicate" />
        </button>
        <button
          className="obj-ib"
          title="Save and close (edits are live; placed copies update)"
          aria-label="Save"
          onClick={closeItem}
        >
          <Icon name="save" />
        </button>
        <button className="obj-ib" title="Close editor (Esc)" aria-label="Close editor" onClick={closeItem}>
          <Icon name="close" />
        </button>
      </div>

      <SketchPlaneSwitch />

      <label className="settings-field" title="A door, window or skylight type: wall or roof openings can use it, sized by its Width, Height and WallThickness">
        <span>Hosted as</span>
        <select
          aria-label="Hosted as"
          value={space.object.host ?? ''}
          onChange={(e) => setSpaceObjectHost(activeSpaceId, (e.target.value || null) as ObjectHostKind | null)}
        >
          <option value="">None</option>
          <option value="door">Door</option>
          <option value="window">Window</option>
          <option value="skylight">Skylight</option>
        </select>
      </label>
      {space.object.host && (
        <details className="sp-grp">
          <summary>
            <span className="sp-grp-t">Schedule</span>
            <span className="sp-grp-s">{[space.object.spec?.frame, space.object.spec?.glazing?.type].filter(Boolean).join(' · ')}</span>
          </summary>
          <div className="sp-grp-b">
            <OpeningSpecFields value={space.object.spec} onPatch={(p) => setOpeningTypeSpec(activeSpaceId, p)} />
          </div>
        </details>
      )}

      <div className="obj-tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={`obj-tab${tab === t.key ? ' active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            <span className="obj-tab-n">{t.n}</span>
          </button>
        ))}
      </div>

      <div className="obj-tab-body" role="tabpanel">
        {tab === 'members' && (
          <>
            {memberCount === 0 && (
              <p className="muted small revolve-nav-hint">
                Draw a slab, place revolves (legs) or add fills here. Place the object from its right-click
                menu in the Navigator.
              </p>
            )}
            {objectMemberFocus && (
              <div className="nav-row-line revolve-nav-focus-bar">
                <span className="nav-label muted small">
                  Editing: {(extrusions[objectMemberFocus.memberId] ?? filledRegions[objectMemberFocus.memberId])?.name}
                </span>
                <button
                  className="nav-mini nav-mini-wide"
                  title="Done: back to the whole object"
                  onClick={exitObjectMemberFocus}
                >
                  Done
                </button>
              </div>
            )}
            {Object.values(revolves).map((r) => (
              <NavRow
                key={r.id}
                label={r.name}
                depth={1}
                icon="◑"
                active={selectedRevolveId === r.id || inMulti('revolve', r.id)}
                onClick={() => selectRevolve(r.id)}
                hoverAction={
                  r.source?.spaceId
                    ? { label: '✎', title: 'Open in its revolve editor', onClick: () => switchSpace(r.source!.spaceId) }
                    : undefined
                }
              />
            ))}
            {Object.values(extrusions).map((ex) => (
              <NavRow
                key={ex.id}
                label={ex.name}
                depth={1}
                icon="▰"
                active={
                  objectMemberFocus?.memberId === ex.id || selectedExtrusionId === ex.id || inMulti('extrusion', ex.id)
                }
                onClick={() => toggleInSelection({ kind: 'extrusion', id: ex.id })}
                hoverAction={{
                  label: '✎',
                  title: 'Open: edit its flat profile alone',
                  onClick: () => focusObjectMember(ex.id, 'extrusion'),
                }}
              />
            ))}
            {Object.values(filledRegions).map((fr) => (
              <NavRow
                key={fr.id}
                label={fr.name}
                depth={1}
                icon="▨"
                active={
                  objectMemberFocus?.memberId === fr.id ||
                  selectedFilledRegionId === fr.id ||
                  inMulti('filledRegion', fr.id)
                }
                onClick={() => toggleInSelection({ kind: 'filledRegion', id: fr.id })}
                hoverAction={{
                  label: '✎',
                  title: 'Open: edit its flat profile alone',
                  onClick: () => focusObjectMember(fr.id, 'filledRegion'),
                }}
              />
            ))}
            {space.object.host && !objectMemberFocus && (
              <div className="obj-row">
                <button
                  className="tool-btn"
                  title="Add jambs and a head (a window also gets a sill), sized by Width, Height, WallThickness and Frame"
                  onClick={() => addFrameMembers()}
                >
                  + Frame
                </button>
              </div>
            )}
            {showCard && selectedMemberId && (
              <>
                <MemberPlacementCard memberId={selectedMemberId} />
                <MemberVariablesCard memberId={selectedMemberId} />
              </>
            )}
          </>
        )}
        {tab === 'variables' && (
          <div className="revolve-nav-variables">
            <EditorVariablesSection />
          </div>
        )}
        {tab === 'datums' && <DatumsTab />}
      </div>
    </section>
  );
};
